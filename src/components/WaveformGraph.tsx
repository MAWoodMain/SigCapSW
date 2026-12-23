import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AxisScale,
  computeFftDbAxis,
  computeNiceXTicks,
  computeNiceYAxis,
  formatAxisTick,
  ManualYBounds,
  step125Detent,
  YScaleMode,
} from '../lib/axis';
import {
  applySoftFilterArrays,
  computeFft,
  describeSoftFilter,
  FftResult,
  resolveActiveFilterFreqs,
} from '../lib/dsp';
import {
  computePinnedSampleRange,
  RollWaveSnapshot,
  WAVE_BUDGET_MB_OPTIONS,
  WaveBudgetMb,
} from '../lib/rollRing';
import { formatDurationSec } from '../lib/stats';
import { StoredFftScope } from '../lib/storage';
import { TREND_INTERVALS_MS, TrendIntervalMs } from '../lib/trend';
import { CaptureDataset, RollPoint, SoftFilterConfig } from '../lib/types';

export interface GraphDisplayPrefs {
  showV: boolean;
  showI: boolean;
  showP: boolean;
  trendIntervalMs: TrendIntervalMs;
  trendCycleLock: boolean;
  recBudgetMb: WaveBudgetMb;
  recStopWhenFull: boolean;
  recShowFft: boolean;
  recSyncOverview: boolean;
  fftLog: boolean;
  fftScope: StoredFftScope;
  absTimeAxis: boolean;
}

interface WaveformGraphProps {
  dataset: CaptureDataset | null;
  recHistory: RollPoint[];
  recWave: RollWaveSnapshot | null;
  recTotalDrops: number;
  recGapEvents: number;
  recZoom: { start: number; end: number };
  onChangeRecZoom: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>;
  onResetRecZoom: () => void;
  recViewportFixed: boolean;
  onSetRecViewportFixed: (fixed: boolean) => void;
  onClearRec: () => void;
  filterCfg: SoftFilterConfig;
  graphPrefs: GraphDisplayPrefs;
  onPatchGraphPrefs: (patch: Partial<GraphDisplayPrefs>) => void;
  yScaleMode: YScaleMode;
  manualY: ManualYBounds;
  connected: boolean;
  liveRunning: boolean;
  acCoupling: boolean;
  adcMillivolts: boolean;
  themeKey: string;
  onSetYScaleMode: (m: YScaleMode, snapshot?: { vMin: number; vMax: number; iMin: number; iMax: number }) => void;
  onUpdateManualY: (next: ManualYBounds) => void;
  onOpenAxisModal: () => void;
  onToggleLive: () => void;
  onToggleAc: () => void;
  onToggleAdcMv: () => void;
  onToggleFilter: () => void;
  onOpenFilter: () => void;
  onExportCsv: () => void;
  onOpenConnect: () => void;
  onStartDemo: () => void;
}

function getVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export const WaveformGraph: React.FC<WaveformGraphProps> = ({
  dataset,
  recHistory,
  recWave,
  recTotalDrops,
  recGapEvents,
  recZoom,
  onChangeRecZoom,
  onResetRecZoom,
  recViewportFixed,
  onSetRecViewportFixed,
  onClearRec,
  filterCfg,
  graphPrefs,
  onPatchGraphPrefs,
  yScaleMode,
  manualY,
  connected,
  liveRunning,
  acCoupling,
  adcMillivolts,
  themeKey,
  onSetYScaleMode,
  onUpdateManualY,
  onOpenAxisModal,
  onToggleLive,
  onToggleAc,
  onToggleAdcMv,
  onToggleFilter,
  onOpenFilter,
  onExportCsv,
  onOpenConnect,
  onStartDemo,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const {
    showV,
    showI,
    showP,
    trendIntervalMs,
    trendCycleLock,
    recBudgetMb,
    recStopWhenFull,
    recShowFft,
    recSyncOverview,
    fftLog,
    fftScope,
    absTimeAxis,
  } = graphPrefs;

  const setShowV = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ showV: fn(showV) });
  const setShowI = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ showI: fn(showI) });
  const setShowP = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ showP: fn(showP) });
  const setTrendIntervalMs = (v: TrendIntervalMs) => onPatchGraphPrefs({ trendIntervalMs: v });
  const setTrendCycleLock = (fn: (v: boolean) => boolean) =>
    onPatchGraphPrefs({ trendCycleLock: fn(trendCycleLock) });
  const setRecBudgetMb = (v: WaveBudgetMb) => onPatchGraphPrefs({ recBudgetMb: v });
  const setRecStopWhenFull = (fn: (v: boolean) => boolean) =>
    onPatchGraphPrefs({ recStopWhenFull: fn(recStopWhenFull) });
  const setRecShowFft = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ recShowFft: fn(recShowFft) });
  const setRecSyncOverview = (fn: (v: boolean) => boolean) =>
    onPatchGraphPrefs({ recSyncOverview: fn(recSyncOverview) });
  const setFftLog = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ fftLog: fn(fftLog) });
  const setFftScope = (v: StoredFftScope) => onPatchGraphPrefs({ fftScope: v });
  const setAbsTimeAxis = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ absTimeAxis: fn(absTimeAxis) });

  const [fftZoom, setFftZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const [recOvZoom, setRecOvZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const [hover, setHover] = useState<{ xFrac: number; yFrac: number } | null>(null);
  const [dragSel, setDragSel] = useState<{ target: 'overview' | 'wave' | 'fft'; x0Frac: number; x1Frac: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const [cursorInfo, setCursorInfo] = useState<string>('');

  const lastYBoundsRef = useRef<{ vMin: number; vMax: number; iMin: number; iMax: number }>({
    vMin: manualY.vMin,
    vMax: manualY.vMax,
    iMin: manualY.iMin,
    iMax: manualY.iMax,
  });

  const dragRef = useRef<{
    mode: 'select' | 'pan';
    target: 'overview' | 'wave' | 'fft';
    startX: number;
    startFrac: number;
    curFrac: number;
    movedPx: number;
    startZoom: { start: number; end: number };
  } | null>(null);

  useEffect(() => {
    if (!recWave || recWave.length === 0) {
      setRecOvZoom({ start: 0, end: 1 });
    }
  }, [recWave?.length]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSizeTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fsHz = recWave?.sampleRateHz || dataset?.header.achievedRateHz || dataset?.header.requestedRateHz || 80000;

  const filterKey = filterCfg.enabled
    ? `1|${filterCfg.target}|${filterCfg.notchEnabled ? filterCfg.notchFreqHz : 0}|${filterCfg.notch2Enabled ? filterCfg.notch2FreqHz : 0}|${filterCfg.notchQ}|${filterCfg.autoAliasChopper ? 1 : 0}|${filterCfg.lpfEnabled ? filterCfg.lpfCutoffHz : 0}`
    : '0';

  const recFftCacheRef = useRef<{
    tMs: number;
    version: number;
    sliceKey: string;
    adcMv: boolean;
    fKey: string;
    v: FftResult | null;
    i: FftResult | null;
    sourceLabel: string;
    emptyReason: string | null;
  }>({ tMs: 0, version: -1, sliceKey: '', adcMv: false, fKey: '', v: null, i: null, sourceLabel: 'VIEW', emptyReason: null });

  const waveFiltCacheRef = useRef<{
    ring: RollWaveSnapshot['ring'];
    startSampleId: number;
    visCount: number;
    adcMv: boolean;
    fKey: string;
    v: Float64Array;
    i: Float64Array;
  } | null>(null);

  const { fftV, fftI, fftFsHz, fftSourceLabel, fftEmptyReason } = useMemo(() => {
    if (!recShowFft || !recWave || recWave.length < 16) {
      return { fftV: null, fftI: null, fftFsHz: fsHz, fftSourceLabel: 'VIEW', fftEmptyReason: null };
    }
    const largestPow2 = (len: number, maxN: number) => {
      let n = 1;
      const cap = Math.min(len, maxN);
      while (n * 2 <= cap) n *= 2;
      return n >= 16 ? n : 0;
    };

    const ring = recWave.ring;
    const ringLen = Math.min(recWave.length, ring.length);
    const rFs = recWave.sampleRateHz || fsHz;
    const maxN = liveRunning && !recViewportFixed ? 8192 : 65536;
    const useViewport = fftScope === 'viewport';

    let startLog = 0;
    let count = ringLen;
    if (useViewport) {
      const { startSampleId: idx0, endSampleId: idx1 } = computePinnedSampleRange(0, ringLen, recZoom);
      const visCount = idx1 - idx0 + 1;
      const nFft = largestPow2(visCount, maxN);
      if (nFft < 16) {
        return {
          fftV: null,
          fftI: null,
          fftFsHz: rFs,
          fftSourceLabel: 'VIEW',
          fftEmptyReason: 'Viewport too narrow for FFT (<16 samples)',
        };
      }
      startLog = idx0 + Math.floor((visCount - nFft) / 2);
      count = nFft;
    } else {
      const nFft = largestPow2(ringLen, maxN);
      if (nFft < 16) {
        return { fftV: null, fftI: null, fftFsHz: rFs, fftSourceLabel: 'BUF', fftEmptyReason: null };
      }
      startLog = liveRunning ? ringLen - nFft : Math.floor((ringLen - nFft) / 2);
      count = nFft;
    }

    const sourceLabel = useViewport ? 'VIEW' : 'BUF';
    const startSampleId = ring.oldestSampleId + startLog;
    const sliceKey = `${sourceLabel}|${startSampleId}|${count}`;
    const cache = recFftCacheRef.current;
    const now = performance.now();
    const sliceChanged = cache.sliceKey !== sliceKey || cache.adcMv !== adcMillivolts || cache.fKey !== filterKey;
    const pinnedHit = recViewportFixed && useViewport && !sliceChanged;
    const needRecompute =
      !cache.v ||
      !cache.i ||
      sliceChanged ||
      (!pinnedHit && cache.version !== recWave.version && (now - cache.tMs >= 80 || !liveRunning));
    if (!needRecompute) {
      return {
        fftV: cache.v,
        fftI: cache.i,
        fftFsHz: rFs,
        fftSourceLabel: cache.sourceLabel,
        fftEmptyReason: cache.emptyReason,
      };
    }

    const padL = filterCfg.enabled ? Math.min(256, startLog) : 0;
    const padR = filterCfg.enabled ? Math.min(256, ringLen - (startLog + count)) : 0;
    const raw = ring.copySlice(startLog - padL, count + padL + padR, adcMillivolts);
    let segV = raw.v;
    let segI = raw.i;
    if (filterCfg.enabled) {
      const filt = applySoftFilterArrays(raw.v, raw.i, rFs, filterCfg);
      segV = filt.v.subarray(padL, padL + count);
      segI = filt.i.subarray(padL, padL + count);
    }
    const v = computeFft(segV, rFs, count);
    const i = computeFft(segI, rFs, count);
    recFftCacheRef.current = {
      tMs: now,
      version: recWave.version,
      sliceKey,
      adcMv: adcMillivolts,
      fKey: filterKey,
      v,
      i,
      sourceLabel,
      emptyReason: null,
    };
    return { fftV: v, fftI: i, fftFsHz: rFs, fftSourceLabel: sourceLabel, fftEmptyReason: null };
  }, [
    recShowFft,
    recWave,
    recZoom.start,
    recZoom.end,
    recViewportFixed,
    fftScope,
    adcMillivolts,
    filterKey,
    filterCfg,
    liveRunning,
    fsHz,
  ]);

  const stepLockedY = (dir: 1 | -1) => {
    const scaleRange = (lo: number, hi: number): [number, number] => {
      const span = Math.max(1e-4, hi - lo);
      const nextSpan = step125Detent(span, dir);
      if (Math.abs(lo) < span * 1e-6) return [0, nextSpan];
      if (Math.abs(lo + hi) < span * 1e-6) return [-nextSpan / 2, nextSpan / 2];
      const mid = (lo + hi) / 2;
      return [mid - nextSpan / 2, mid + nextSpan / 2];
    };
    const [vMin, vMax] = scaleRange(manualY.vMin, manualY.vMax);
    const [iMin, iMax] = scaleRange(manualY.iMin, manualY.iMax);
    onUpdateManualY({ ...manualY, vMin, vMax, iMin, iMax });
  };

  const ovPowerAxisActive = !adcMillivolts && showP;
  const curPadR = ovPowerAxisActive && showI ? 132 : 66;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(300, Math.floor(wrap.clientWidth));
    const H = Math.max(180, Math.floor(wrap.clientHeight));
    canvas.width = W * dpr;
    canvas.height = H * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = getVar('--bg-canvas', '#0d0f12');
    const gridMaj = getVar('--grid-major', 'rgba(255,255,255,0.11)');
    const gridMin = getVar('--grid-minor', 'rgba(255,255,255,0.04)');
    const textMuted = getVar('--text-muted', 'rgba(255,255,255,0.52)');
    const textPrim = getVar('--text-primary', '#f0f0f0');
    const colV = getVar('--metric-voltage', '#05bafa');
    const colI = getVar('--metric-current', '#22c55e');
    const colP = getVar('--metric-power', '#f6941f');
    const divider = getVar('--border-panel', 'rgba(255,255,255,0.2)');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const padL = 66;
    const padR = curPadR;
    const pw = W - padL - padR;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

    const drawNiceGrid = (top: number, height: number, yDivs: number, xTickFracs?: number[]) => {
      ctx.strokeStyle = gridMin;
      ctx.lineWidth = 1;
      for (let j = 0; j < yDivs; j++) {
        const yMid = top + ((j + 0.5) / yDivs) * height;
        ctx.beginPath();
        ctx.moveTo(padL, yMid);
        ctx.lineTo(W - padR, yMid);
        ctx.stroke();
      }
      if (xTickFracs && xTickFracs.length > 0) {
        ctx.strokeStyle = gridMin;
        for (let i = 0; i < xTickFracs.length - 1; i++) {
          const midF = (xTickFracs[i] + xTickFracs[i + 1]) * 0.5;
          if (midF > 0 && midF < 1) {
            const x = padL + midF * pw;
            ctx.beginPath();
            ctx.moveTo(x, top);
            ctx.lineTo(x, top + height);
            ctx.stroke();
          }
        }
        ctx.strokeStyle = gridMaj;
        for (const f of xTickFracs) {
          if (f < -1e-6 || f > 1 + 1e-6) continue;
          const x = padL + Math.max(0, Math.min(1, f)) * pw;
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, top + height);
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = gridMaj;
        for (let i = 0; i <= 10; i++) {
          const x = padL + (pw * i) / 10;
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, top + height);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = gridMaj;
      for (let j = 0; j <= yDivs; j++) {
        const y = top + (height * j) / yDivs;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
      }
      ctx.strokeStyle = divider;
      ctx.strokeRect(padL, top, pw, height);
    };

    const drawZeroLine = (top: number, height: number, ax: AxisScale) => {
      if (ax.min < 0 && ax.max > 0) {
        const y0 = top + height * (1 - (0 - ax.min) / (ax.max - ax.min));
        ctx.save();
        ctx.strokeStyle = textMuted;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(padL, y0);
        ctx.lineTo(W - padR, y0);
        ctx.stroke();
        ctx.restore();
      }
    };

    const drawYAxisLabels = (
      top: number,
      height: number,
      ax: AxisScale,
      side: 'left' | 'right' | 'right-outer',
      unit: string,
      color: string,
    ) => {
      if (side === 'right-outer') {
        const sepX = W - 66;
        ctx.save();
        ctx.strokeStyle = divider;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(sepX, top);
        ctx.lineTo(sepX, top + height);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = color;
      ctx.textAlign = side === 'left' ? 'right' : 'left';
      const x = side === 'left' ? padL - 6 : side === 'right-outer' ? W - 60 : W - padR + 6;
      const n = ax.ticks.length;
      for (let idx = 0; idx < n; idx++) {
        const val = ax.ticks[idx];
        const fracFromBottom = idx / Math.max(1, n - 1);
        const y = top + height * (1 - fracFromBottom);
        ctx.textBaseline = idx === n - 1 ? 'top' : idx === 0 ? 'bottom' : 'middle';
        ctx.fillText(formatAxisTick(val, ax.step, unit), x, y);
      }
    };

    const drawXTickLabels = (
      top: number,
      height: number,
      items: Array<{ frac: number; label: string }>,
    ) => {
      ctx.fillStyle = textMuted;
      ctx.textBaseline = 'top';
      let lastRightPx = -Infinity;
      for (let i = 0; i < items.length; i++) {
        const { frac, label } = items[i];
        const x = padL + frac * pw;
        let align: CanvasTextAlign = 'center';
        if (frac < 0.04) align = 'left';
        else if (frac > 0.96) align = 'right';
        const w = ctx.measureText(label).width;
        const leftPx = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
        if (leftPx < lastRightPx + 6) continue;
        ctx.textAlign = align;
        ctx.fillText(label, x, top + height + 4);
        lastRightPx = leftPx + w;
      }
    };

    const formatSpanSec = (dtSec: number): string => {
      if (dtSec >= 1) return `${dtSec.toFixed(3)} s`;
      if (dtSec >= 1e-3) return `${(dtSec * 1e3).toFixed(2)} ms`;
      return `${(dtSec * 1e6).toFixed(1)} µs`;
    };

    const formatWallClock = (tMs: number, spanSec: number, includeUs = false): string => {
      const totalUs = Math.round(tMs * 1000);
      const wholeMs = Math.floor(totalUs / 1000);
      const remUs = ((totalUs % 1000) + 1000) % 1000;
      const d = new Date(wholeMs);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      const ms = String(d.getMilliseconds()).padStart(3, '0');
      if (includeUs && spanSec < 0.05) {
        return `${hh}:${mm}:${ss}.${ms}${String(remUs).padStart(3, '0')}`;
      }
      if (spanSec < 1) return `${hh}:${mm}:${ss}.${ms}`;
      if (spanSec < 15) return `${hh}:${mm}:${ss}.${ms.slice(0, 1)}`;
      return `${hh}:${mm}:${ss}`;
    };

    const drawDragSelection = (
      top: number,
      height: number,
      x0Frac: number,
      x1Frac: number,
      spanLabel: string,
    ) => {
      const lo = Math.max(0, Math.min(1, Math.min(x0Frac, x1Frac)));
      const hi = Math.max(0, Math.min(1, Math.max(x0Frac, x1Frac)));
      const x0 = padL + lo * pw;
      const x1 = padL + hi * pw;
      if (x1 - x0 < 3) return;
      ctx.save();
      ctx.fillStyle = colV;
      ctx.globalAlpha = 0.16;
      ctx.fillRect(x0, top, x1 - x0, height);
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = colV;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x0, top);
      ctx.lineTo(x0, top + height);
      ctx.moveTo(x1, top);
      ctx.lineTo(x1, top + height);
      ctx.stroke();
      ctx.setLineDash([]);

      const pillText = `Δ ${spanLabel}`;
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(pillText).width;
      const pillW = tw + 12;
      const pillH = 18;
      const midX = (x0 + x1) * 0.5;
      const px = Math.max(padL + 4, Math.min(W - padR - pillW - 4, midX - pillW * 0.5));
      const py = top + 6;
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = bg;
      ctx.fillRect(px, py, pillW, pillH);
      ctx.strokeStyle = colV;
      ctx.lineWidth = 1;
      ctx.strokeRect(px, py, pillW, pillH);
      ctx.fillStyle = textPrim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, px + pillW * 0.5, py + pillH * 0.5);
      ctx.restore();
    };

    const renderFftPane = (
      fV: FftResult | null,
      fI: FftResult | null,
      specFsHz: number,
      top: number,
      height: number,
      vUnit: string,
      iUnit: string,
    ): string | null => {
      if (!fV || !fI || fV.freqsHz.length <= 2) {
        drawNiceGrid(top, height, 4);
        ctx.save();
        ctx.fillStyle = textMuted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fftEmptyReason ?? 'FFT waiting for samples…', padL + pw / 2, top + height / 2);
        ctx.restore();
        return null;
      }

      const bins = fV.freqsHz.length;
      const fNyq = specFsHz / 2;
      const b0 = Math.max(1, Math.floor(fftZoom.start * (bins - 1)));
      const b1 = Math.min(bins - 1, Math.max(b0 + 4, Math.ceil(fftZoom.end * (bins - 1))));

      let fftYAxis: AxisScale;
      if (fftLog) {
        let peakDb = -80;
        for (let k = b0; k <= b1; k++) {
          if (showV && fV.magDb[k] > peakDb) peakDb = fV.magDb[k];
          if (showI && fI.magDb[k] > peakDb) peakDb = fI.magDb[k];
        }
        fftYAxis = computeFftDbAxis(
          peakDb,
          manualY.useManualFftDb ? { min: manualY.fftDbMin, max: manualY.fftDbMax } : undefined,
        );
      } else {
        let peakLin = 1e-4;
        for (let k = b0; k <= b1; k++) {
          if (showV && fV.magRms[k] > peakLin) peakLin = fV.magRms[k];
          if (showI && fI.magRms[k] > peakLin) peakLin = fI.magRms[k];
        }
        fftYAxis = computeNiceYAxis(0, peakLin, 'zero', { minHalfSpan: 0.01 });
      }

      const f0Hz = (b0 * specFsHz) / fV.nFft;
      const f1Hz = (b1 * specFsHz) / fV.nFft;
      const useKhz = fNyq >= 2000;
      const fScale = useKhz ? 1e-3 : 1;
      const fUnit = useKhz ? 'kHz' : 'Hz';
      const fxTicks = computeNiceXTicks(f0Hz * fScale, f1Hz * fScale, 5);
      const fxItems = fxTicks.ticks.map((v) => ({
        frac: (v - f0Hz * fScale) / Math.max(1e-9, (f1Hz - f0Hz) * fScale),
        label: formatAxisTick(v, fxTicks.step, fUnit),
      }));

      drawNiceGrid(top, height, fftYAxis.divCount, fxItems.map((x) => x.frac));

      const xOfBin = (k: number) => padL + ((k - b0) / Math.max(1, b1 - b0)) * pw;
      const yOfVal = (v: number) => {
        const clamped = Math.max(fftYAxis.min, Math.min(fftYAxis.max, v));
        return top + height * (1 - (clamped - fftYAxis.min) / (fftYAxis.max - fftYAxis.min));
      };

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, top, pw, height);
      ctx.clip();

      const plotFft = (arr: Float64Array, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const span = b1 - b0 + 1;
        if (span <= pw * 2) {
          for (let k = b0; k <= b1; k++) {
            const x = xOfBin(k);
            const y = yOfVal(arr[k]);
            if (k === b0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        } else {
          for (let px = 0; px < pw; px++) {
            const a = b0 + Math.floor((px / pw) * span);
            const b = Math.min(b1, b0 + Math.floor(((px + 1) / pw) * span));
            let hi = -Infinity;
            for (let k = a; k <= b; k++) if (arr[k] > hi) hi = arr[k];
            const x = padL + px + 0.5;
            const y = yOfVal(hi);
            if (px === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      };

      if (showV) plotFft(fftLog ? fV.magDb : fV.magRms, colV);
      if (showI) plotFft(fftLog ? fI.magDb : fI.magRms, colI);
      ctx.restore();

      drawYAxisLabels(top, height, fftYAxis, 'left', fftLog ? 'dB' : '', textMuted);
      drawXTickLabels(top, height, fxItems);

      if (filterCfg.enabled) {
        const { notch1Hz, notch2Hz, lpfHz } = resolveActiveFilterFreqs(filterCfg, specFsHz);
        const drawFftMarker = (freqHz: number, label: string, color: string) => {
          const bin = (freqHz * fV.nFft) / specFsHz;
          if (bin < b0 || bin > b1) return;
          const x = xOfBin(bin);
          ctx.save();
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.65;
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, top + height);
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.9;
          ctx.textAlign = x > W - padR - 55 ? 'right' : 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(label, x + (x > W - padR - 55 ? -4 : 4), top + 5);
          ctx.restore();
        };
        if (notch1Hz !== null) drawFftMarker(notch1Hz, `N1 ${(notch1Hz / 1000).toFixed(1)}k`, colP);
        if (notch2Hz !== null) drawFftMarker(notch2Hz, `N2 ${(notch2Hz / 1000).toFixed(1)}k`, colP);
        if (lpfHz !== null) drawFftMarker(lpfHz, `LPF ${(lpfHz / 1000).toFixed(1)}k`, textPrim);
      }

      ctx.save();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const binHz = specFsHz / fV.nFft;
      const binStr = binHz >= 100 ? `${binHz.toFixed(0)} Hz/bin` : `${binHz.toFixed(2)} Hz/bin`;
      ctx.fillText(`FFT ${fftSourceLabel} · ${fV.nFft.toLocaleString()}-pt (${binStr})`, padL + 6, top + 5);
      ctx.restore();

      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      const pkVFStr = useKhz ? `${(fV.peakFreqHz / 1000).toFixed(2)} kHz` : `${fV.peakFreqHz.toFixed(1)} Hz`;
      const pkIFStr = useKhz ? `${(fI.peakFreqHz / 1000).toFixed(2)} kHz` : `${fI.peakFreqHz.toFixed(1)} Hz`;
      if (showV) {
        ctx.fillStyle = colV;
        ctx.fillText(`V pk: ${pkVFStr} (${fV.peakMagRms.toFixed(2)} ${vUnit})`, W - padR - 6, top + 5);
      }
      if (showI) {
        ctx.fillStyle = colI;
        ctx.fillText(
          `I pk: ${pkIFStr} (${fI.peakMagRms.toFixed(adcMillivolts ? 2 : 3)} ${iUnit})`,
          W - padR - 6,
          top + (showV ? 19 : 5),
        );
      }

      if (dragSel && dragSel.target === 'fft') {
        const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
        const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
        const selF0 = f0Hz + lo * (f1Hz - f0Hz);
        const selF1 = f0Hz + hi * (f1Hz - f0Hz);
        const df = Math.max(0, selF1 - selF0);
        const spanLbl = df >= 1000 ? `${(df / 1000).toFixed(2)} kHz` : `${df.toFixed(1)} Hz`;
        drawDragSelection(top, height, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
        const fmtF = (hz: number) => (useKhz ? `${(hz / 1000).toFixed(2)} kHz` : `${hz.toFixed(1)} Hz`);
        return `Zoom FFT X: ${fmtF(selF0)} → ${fmtF(selF1)} (Δ ${spanLbl}) · Release to zoom · Esc to cancel`;
      }

      if (!dragSel && hover && hover.yFrac * H >= top && hover.yFrac * H <= top + height) {
        const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
        const frac = (hx - padL) / pw;
        const k = Math.max(b0, Math.min(b1, Math.round(b0 + frac * (b1 - b0))));
        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, top);
        ctx.lineTo(hx, top + height);
        ctx.stroke();
        ctx.restore();

        const f = fV.freqsHz[k];
        const fStr = useKhz ? `${(f / 1000).toFixed(3)} kHz` : `${f.toFixed(1)} Hz`;
        return `FFT (${fV.nFft}-pt) ${fStr} · V=${fV.magRms[k].toFixed(3)} ${vUnit} (${fV.magDb[k].toFixed(1)} dB) · I=${fI.magRms[k].toFixed(4)} ${iUnit} (${fI.magDb[k].toFixed(1)} dB)`;
      }
      return null;
    };

    // ── RECORDER LAYOUT: OVERVIEW TREND + FULL RAW WAVEFORM (+ OPTIONAL FFT) ──
    const ovTop = 14;
    const ovH = recShowFft ? Math.floor((H - 92) * 0.25) : Math.floor((H - 64) * 0.34);
    const waveTop = ovTop + ovH + 28;
    const waveH = recShowFft ? Math.floor((H - 92) * 0.43) : H - waveTop - 24;
    const recFftTop = waveTop + waveH + 28;
    const recFftH = H - recFftTop - 24;
    const vUnit = adcMillivolts ? 'mV' : 'V';
    const iUnit = adcMillivolts ? 'mV' : 'A';

    if (!recWave || recWave.length < 2) {
      drawNiceGrid(ovTop, ovH, 3);
      drawNiceGrid(waveTop, waveH, 4);
      if (recShowFft) {
        renderFftPane(null, null, fsHz, recFftTop, recFftH, vUnit, iUnit);
      }
      setCursorInfo('Recorder ready — click REC (or press Space) to begin gapless waveform recording');
      return;
    }

    const ring = recWave.ring;
    const ringLen = Math.min(recWave.length, ring.length);
    const wFs = recWave.sampleRateHz || ring.sampleRateHz || 80000;
    const totalDurSec = ringLen / wFs;
    const tOriginMs = recWave.oldestTimeMs;
    const tEndMs = recWave.latestTimeMs;
    const totalSpanMs = Math.max(1, tEndMs - tOriginMs);

    const fmtElapsed = (sec: number): string => {
      if (sec >= 3600) {
        const hr = Math.floor(sec / 3600);
        const mn = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        return `${hr}:${String(mn).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }
      if (sec >= 60) {
        const mn = Math.floor(sec / 60);
        const s = sec - mn * 60;
        return `${mn}:${s < 10 ? '0' : ''}${s.toFixed(sec >= 300 ? 0 : 1)}`;
      }
      if (sec >= 1) return `${sec.toFixed(2)}s`;
      return `${(sec * 1000).toFixed(1)}ms`;
    };

    // 1) TOP PANE: OVERVIEW TREND
    const ovS = recSyncOverview ? recZoom.start : recOvZoom.start;
    const ovE = recSyncOverview ? recZoom.end : recOvZoom.end;
    const ovSpanFrac = Math.max(1e-8, ovE - ovS);
    const ovT0Ms = tOriginMs + ovS * totalSpanMs;
    const ovT1Ms = tOriginMs + ovE * totalSpanMs;
    const ovSpanMs = Math.max(1e-3, ovT1Ms - ovT0Ms);
    const ovStartSec = ovS * totalDurSec;
    const ovEndSec = ovE * totalDurSec;
    const ovDurSec = Math.max(1e-6, ovEndSec - ovStartSec);
    const isOvZoomed = ovS > 1e-4 || ovE < 1 - 1e-4;

    let ovFirstIdx = 0;
    for (let i = recHistory.length - 1; i >= 0; i--) {
      if (recHistory[i].tMs < ovT0Ms) {
        ovFirstIdx = i;
        break;
      }
      ovFirstIdx = i;
    }
    let ovLastIdx = recHistory.length - 1;
    for (let i = ovFirstIdx; i < recHistory.length; i++) {
      ovLastIdx = i;
      if (recHistory[i].tMs > ovT1Ms) break;
    }
    const ovPts = recHistory.length > 0 ? recHistory.slice(ovFirstIdx, ovLastIdx + 1) : [];

    const getOvV = (p: RollPoint) => (adcMillivolts ? p.vAdcMeanMv : p.vRms);
    const getOvI = (p: RollPoint) => (adcMillivolts ? p.iAdcMeanMv : p.iRms);
    const getOvP = (p: RollPoint) => p.realPowerW;

    let ovVMin = Infinity, ovVMax = -Infinity;
    let ovIMin = Infinity, ovIMax = -Infinity;
    let ovPMin = Infinity, ovPMax = -Infinity;
    for (const p of ovPts) {
      if ((p.tMs < ovT0Ms || p.tMs > ovT1Ms) && ovPts.length > 2) continue;
      const vv = getOvV(p), ii = getOvI(p), pp = getOvP(p);
      if (vv < ovVMin) ovVMin = vv;
      if (vv > ovVMax) ovVMax = vv;
      if (ii < ovIMin) ovIMin = ii;
      if (ii > ovIMax) ovIMax = ii;
      if (pp < ovPMin) ovPMin = pp;
      if (pp > ovPMax) ovPMax = pp;
    }
    if (!Number.isFinite(ovVMin)) {
      for (const p of ovPts) {
        const vv = getOvV(p), ii = getOvI(p), pp = getOvP(p);
        if (vv < ovVMin) ovVMin = vv;
        if (vv > ovVMax) ovVMax = vv;
        if (ii < ovIMin) ovIMin = ii;
        if (ii > ovIMax) ovIMax = ii;
        if (pp < ovPMin) ovPMin = pp;
        if (pp > ovPMax) ovPMax = pp;
      }
    }
    if (!Number.isFinite(ovVMin)) { ovVMin = 0; ovVMax = 1; }
    if (!Number.isFinite(ovIMin)) { ovIMin = 0; ovIMax = 1; }
    if (!Number.isFinite(ovPMin)) { ovPMin = 0; ovPMax = 1; }

    const ovVAxis = computeNiceYAxis(ovVMin, ovVMax, 'zero', { minHalfSpan: adcMillivolts ? 0.5 : 1.0 });
    const ovIAxis = computeNiceYAxis(ovIMin, ovIMax, 'zero', { forcedDivCount: ovVAxis.divCount, minHalfSpan: adcMillivolts ? 0.5 : 0.05 });
    const ovPAxis = computeNiceYAxis(ovPMin, ovPMax, 'zero', { forcedDivCount: ovVAxis.divCount, minHalfSpan: 0.5 });

    const ovXItems: Array<{ frac: number; label: string }> = [];
    if (absTimeAxis) {
      for (let i = 0; i <= 5; i++) {
        const f = i / 5;
        ovXItems.push({ frac: f, label: formatWallClock(ovT0Ms + f * ovSpanMs, ovDurSec) });
      }
    } else if (ovDurSec < 60) {
      const useSec = ovDurSec >= 0.9;
      const sc = useSec ? 1 : 1e3;
      const unit = useSec ? 's' : 'ms';
      const xt = computeNiceXTicks(ovStartSec * sc, ovEndSec * sc, 5);
      const sp = Math.max(1e-9, (ovEndSec - ovStartSec) * sc);
      for (const v of xt.ticks) {
        ovXItems.push({ frac: (v - ovStartSec * sc) / sp, label: formatAxisTick(v, xt.step, unit) });
      }
    } else {
      for (let i = 0; i <= 6; i++) {
        const f = i / 6;
        ovXItems.push({ frac: f, label: fmtElapsed(ovStartSec + f * ovDurSec) });
      }
    }
    drawNiceGrid(ovTop, ovH, ovVAxis.divCount, ovXItems.map((x) => x.frac));

    const xOfOvT = (tMs: number) => padL + ((tMs - ovT0Ms) / ovSpanMs) * pw;
    const yOfOv = (val: number, ax: AxisScale) => ovTop + ovH * (1 - (val - ax.min) / (ax.max - ax.min));

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, ovTop, pw, ovH);
    ctx.clip();

    const drawOvLine = (fn: (p: RollPoint) => number, ax: AxisScale, color: string, lw: number) => {
      if (ovPts.length === 0) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(ovPts.length / (pw * 2)));
      let started = false;
      for (let k = 0; k < ovPts.length; k += step) {
        const x = xOfOvT(ovPts[k].tMs);
        const y = yOfOv(fn(ovPts[k]), ax);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      const last = ovPts[ovPts.length - 1];
      ctx.lineTo(xOfOvT(last.tMs), yOfOv(fn(last), ax));
      ctx.stroke();
    };
    if (showP && !adcMillivolts) drawOvLine(getOvP, ovPAxis, colP, 1.5);
    if (showV) drawOvLine(getOvV, ovVAxis, colV, 1.6);
    if (showI) drawOvLine(getOvI, ovIAxis, colI, 1.6);

    if (!recSyncOverview) {
      const brFrac0 = (recZoom.start - ovS) / ovSpanFrac;
      const brFrac1 = (recZoom.end - ovS) / ovSpanFrac;
      if (brFrac1 >= 0 && brFrac0 <= 1) {
        const brX0 = padL + brFrac0 * pw;
        const brX1 = padL + brFrac1 * pw;
        const brW = Math.max(3, brX1 - brX0);
        ctx.fillStyle = colV;
        ctx.globalAlpha = 0.14;
        ctx.fillRect(brX0, ovTop, brW, ovH);
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = colV;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(brX0, ovTop + 0.5, brW, ovH - 1);
      }
    }
    ctx.restore();

    drawYAxisLabels(ovTop, ovH, ovVAxis, 'left', vUnit, showV ? colV : textMuted);
    if (showI) {
      drawYAxisLabels(ovTop, ovH, ovIAxis, 'right', iUnit, colI);
    }
    if (ovPowerAxisActive) {
      drawYAxisLabels(ovTop, ovH, ovPAxis, showI ? 'right-outer' : 'right', 'W', colP);
    } else if (!showI) {
      drawYAxisLabels(ovTop, ovH, ovIAxis, 'right', iUnit, textMuted);
    }
    // Use sample positions even when the overview and waveform zoom independently.
    ctx.save();
    ctx.fillStyle = getVar('--status-error', '#ef4444');
    for (const gap of ring.gaps) {
      const frac = (gap.sampleId - ring.oldestSampleId) / (ringLen - 1);
      if (frac >= ovS && frac <= ovE) {
        ctx.fillRect(padL + ((frac - ovS) / ovSpanFrac) * pw, ovTop + ovH - 7, 1, 7);
      }
    }
    ctx.restore();
    drawXTickLabels(ovTop, ovH, ovXItems);

    ctx.save();
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      recSyncOverview
        ? `OVERVIEW TREND (SYNC X) · ${fmtElapsed(ovStartSec)} → ${fmtElapsed(ovEndSec)} (Δ ${formatDurationSec(ovDurSec)}) · ${recHistory.length.toLocaleString()} pts`
        : isOvZoomed
          ? `OVERVIEW TREND · ${fmtElapsed(ovStartSec)} → ${fmtElapsed(ovEndSec)} (Δ ${formatDurationSec(ovDurSec)}) · Wheel zoom · MMB pan · Drag to jump raw`
          : `OVERVIEW TREND · ${formatDurationSec(totalDurSec)} (${recHistory.length.toLocaleString()} pts) · Wheel zoom · MMB pan · Drag to jump raw`,
      padL + 6,
      ovTop + 4,
    );
    ctx.restore();

    // 2) MIDDLE PANE: FULL-RESOLUTION RAW WAVEFORM
    const { startSampleId: idx0, endSampleId: idx1 } = computePinnedSampleRange(0, ringLen, recZoom);
    const visCount = idx1 - idx0 + 1;

    const filtLimit = liveRunning && !recViewportFixed ? 65_536 : 250_000;
    const canFilterSlice = filterCfg.enabled && visCount <= filtLimit;
    const skippedLiveFilt = filterCfg.enabled && !canFilterSlice;
    let decodedV: Float64Array | null = null;
    let decodedI: Float64Array | null = null;
    if (canFilterSlice) {
      const fc = waveFiltCacheRef.current;
      const startSampleId = ring.oldestSampleId + idx0;
      if (
        fc &&
        fc.ring === ring &&
        fc.startSampleId === startSampleId &&
        fc.visCount === visCount &&
        fc.adcMv === adcMillivolts &&
        fc.fKey === filterKey
      ) {
        decodedV = fc.v;
        decodedI = fc.i;
      } else {
        const padLft = Math.min(256, idx0);
        const padRgt = Math.min(256, ringLen - (idx0 + visCount));
        const rawSlice = ring.copySlice(idx0 - padLft, visCount + padLft + padRgt, adcMillivolts);
        const filtered = applySoftFilterArrays(rawSlice.v, rawSlice.i, wFs, filterCfg);
        decodedV = filtered.v.subarray(padLft, padLft + visCount);
        decodedI = filtered.i.subarray(padLft, padLft + visCount);
        waveFiltCacheRef.current = {
          ring,
          startSampleId,
          visCount,
          adcMv: adcMillivolts,
          fKey: filterKey,
          v: decodedV,
          i: decodedI,
        };
      }
    } else if (visCount <= pw * 2) {
      const rawSlice = ring.copySlice(idx0, visCount, adcMillivolts);
      decodedV = rawSlice.v;
      decodedI = rawSlice.i;
    }

    let vMean = 0;
    let iMean = 0;
    if (acCoupling) {
      if (decodedV && decodedI) {
        let sv = 0, si = 0;
        for (let k = 0; k < visCount; k++) { sv += decodedV[k]; si += decodedI[k]; }
        vMean = sv / visCount;
        iMean = si / visCount;
      } else {
        const step = Math.max(1, Math.floor(visCount / 8192));
        let sv = 0, si = 0, cnt = 0;
        for (let k = 0; k < visCount; k += step) {
          const sp = ring.getSampleAt(idx0 + k, adcMillivolts);
          sv += sp.v;
          si += sp.i;
          cnt++;
        }
        if (cnt > 0) { vMean = sv / cnt; iMean = si / cnt; }
      }
    }

    let vRawMin = Infinity, vRawMax = -Infinity;
    let iRawMin = Infinity, iRawMax = -Infinity;
    if (decodedV && decodedI) {
      for (let k = 0; k < visCount; k++) {
        const vv = decodedV[k] - vMean;
        const ii = decodedI[k] - iMean;
        if (vv < vRawMin) vRawMin = vv;
        if (vv > vRawMax) vRawMax = vv;
        if (ii < iRawMin) iRawMin = ii;
        if (ii > iRawMax) iRawMax = ii;
      }
    } else {
      const mm = ring.getMinMaxRange(idx0, visCount, adcMillivolts);
      vRawMin = mm.vMin - vMean;
      vRawMax = mm.vMax - vMean;
      iRawMin = mm.iMin - iMean;
      iRawMax = mm.iMax - iMean;
    }
    if (!Number.isFinite(vRawMin)) { vRawMin = -1; vRawMax = 1; }
    if (!Number.isFinite(iRawMin)) { iRawMin = -1; iRawMax = 1; }

    const vAxis = computeNiceYAxis(vRawMin, vRawMax, yScaleMode, {
      minHalfSpan: adcMillivolts ? 0.5 : 1.0,
      lockedBounds: [manualY.vMin, manualY.vMax],
    });
    const iAxis = computeNiceYAxis(iRawMin, iRawMax, yScaleMode, {
      forcedDivCount: vAxis.divCount,
      minHalfSpan: adcMillivolts ? 0.5 : 0.05,
      lockedBounds: [manualY.iMin, manualY.iMax],
    });
    lastYBoundsRef.current = { vMin: vAxis.min, vMax: vAxis.max, iMin: iAxis.min, iMax: iAxis.max };

    const t0S = idx0 / wFs;
    const t1S = idx1 / wFs;
    const durS = Math.max(1e-9, t1S - t0S);
    const xItems: Array<{ frac: number; label: string }> = [];
    if (absTimeAxis) {
      for (let i = 0; i <= 5; i++) {
        const f = i / 5;
        xItems.push({ frac: f, label: formatWallClock(tOriginMs + (t0S + f * durS) * 1000, durS) });
      }
    } else if (durS >= 60) {
      for (let i = 0; i <= 6; i++) {
        const f = i / 6;
        xItems.push({ frac: f, label: fmtElapsed(t0S + f * durS) });
      }
    } else {
      const useSec = durS >= 0.9;
      const xScale = useSec ? 1 : 1e3;
      const xUnit = useSec ? 's' : 'ms';
      const xt = computeNiceXTicks(t0S * xScale, t1S * xScale, 5);
      const span = Math.max(1e-9, (t1S - t0S) * xScale);
      for (const v of xt.ticks) {
        xItems.push({ frac: (v - t0S * xScale) / span, label: formatAxisTick(v, xt.step, xUnit) });
      }
    }

    drawNiceGrid(waveTop, waveH, vAxis.divCount, xItems.map((x) => x.frac));
    drawZeroLine(waveTop, waveH, vAxis);

    const yOfW = (val: number, ax: AxisScale) => waveTop + waveH * (1 - (val - ax.min) / (ax.max - ax.min));

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, waveTop, pw, waveH);
    ctx.clip();

    const firstId = ring.oldestSampleId + idx0;
    const visibleGaps = ring.gaps.filter((g) => g.sampleId >= firstId && g.sampleId < firstId + visCount);
    if (decodedV && decodedI) {
      const drawArr = (arr: Float64Array, dc: number, ax: AxisScale, color: string, lw: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        if (visCount <= pw * 2) {
          let boundary = 0;
          for (let k = 0; k < visCount; k++) {
            const x = padL + (k / Math.max(1, visCount - 1)) * pw;
            const y = yOfW(arr[k] - dc, ax);
            const afterGap = visibleGaps[boundary]?.sampleId === firstId + k;
            if (afterGap) boundary++;
            if (k === 0 || afterGap) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        } else {
          for (let px = 0; px < pw; px++) {
            const a = Math.floor((px / pw) * visCount);
            const b = Math.min(visCount - 1, Math.floor(((px + 1) / pw) * visCount));
            let lo = Infinity, hi = -Infinity;
            for (let k = a; k <= b; k++) {
              const v = arr[k] - dc;
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            const x = padL + px + 0.5;
            ctx.moveTo(x, yOfW(hi, ax));
            ctx.lineTo(x, yOfW(lo, ax));
          }
        }
        ctx.stroke();
      };
      if (showV) drawArr(decodedV, vMean, vAxis, colV, 1.5);
      if (showI) drawArr(decodedI, iMean, iAxis, colI, 1.4);
    } else {
      const buckets = ring.getPixelBuckets(idx0, visCount, pw, adcMillivolts);
      const drawBuckets = (loArr: Float32Array, hiArr: Float32Array, dc: number, ax: AxisScale, color: string, lw: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let px = 0; px < loArr.length; px++) {
          const x = padL + px + 0.5;
          ctx.moveTo(x, yOfW(hiArr[px] - dc, ax));
          ctx.lineTo(x, yOfW(loArr[px] - dc, ax));
        }
        ctx.stroke();
      };
      if (showV) drawBuckets(buckets.vLo, buckets.vHi, vMean, vAxis, colV, 1.5);
      if (showI) drawBuckets(buckets.iLo, buckets.iHi, iMean, iAxis, colI, 1.4);
    }

    if (visibleGaps.length) {
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = getVar('--status-error', '#ef4444');
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      let lastX = -Infinity;
      let labelEnd = -Infinity;
      for (const { sampleId, dropped } of visibleGaps) {
        const gx = padL + ((sampleId - firstId) / (visCount - 1)) * pw;
        // At overview scale, avoid painting over the entire waveform.
        if (gx - lastX < 1) continue;
        ctx.beginPath();
        ctx.moveTo(gx, waveTop);
        ctx.lineTo(gx, waveTop + (gx - lastX < 5 ? 12 : waveH));
        ctx.stroke();
        lastX = gx;
        const label = `GAP −${dropped.toLocaleString()}`;
        const width = ctx.measureText(label).width;
        const left = gx + width + 3 > W - padR ? gx - width - 3 : gx + 3;
        if (left > labelEnd) {
          ctx.fillText(label, left, waveTop + 14);
          labelEnd = left + width + 8;
        }
      }
      ctx.restore();
    }
    ctx.restore();

    drawYAxisLabels(waveTop, waveH, vAxis, 'left', vUnit, showV ? colV : textMuted);
    drawYAxisLabels(waveTop, waveH, iAxis, 'right', iUnit, showI ? colI : textMuted);
    drawXTickLabels(waveTop, waveH, xItems);

    ctx.save();
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const modeTag = recViewportFixed
      ? liveRunning
        ? ' [FIXED · REC LIVE]'
        : ' [FIXED]'
      : liveRunning
        ? ' [ROLLING]'
        : '';
    ctx.fillText(
      `RAW WAVEFORM${modeTag} · ${fmtElapsed(t0S)} → ${fmtElapsed(t1S)} (Δ ${formatDurationSec(durS)} · ${visCount.toLocaleString()} pts${skippedLiveFilt ? (liveRunning && !recViewportFixed ? ' · raw >65k live' : ' · raw >250k') : filterCfg.enabled ? ' · FLT ON' : ''})`,
      padL + 6,
      waveTop + 4,
    );
    ctx.restore();

    let recCursor =
      `REC ${formatDurationSec(totalDurSec)} · Viewport ${formatDurationSec(durS)} (${visCount.toLocaleString()} / ${ringLen.toLocaleString()} pts) · ` +
      `Drag Overview to jump · Drag Raw Wave to zoom X · Shift+drag or MMB to pan`;

    if (dragSel && dragSel.target === 'overview') {
      const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
      const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
      const dtSec = Math.max(0, (hi - lo) * ovDurSec);
      const spanLbl = formatSpanSec(dtSec);
      drawDragSelection(ovTop, ovH, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
      recCursor = `Jump Raw Wave: ${fmtElapsed(ovStartSec + lo * ovDurSec)} → ${fmtElapsed(ovStartSec + hi * ovDurSec)} (Δ ${spanLbl}) · Release to inspect · Esc to cancel`;
    } else if (dragSel && dragSel.target === 'wave') {
      const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
      const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
      const dtSec = Math.max(0, (hi - lo) * durS);
      const spanLbl = formatSpanSec(dtSec);
      drawDragSelection(waveTop, waveH, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
      recCursor = `Zoom Raw X: ${fmtElapsed(t0S + lo * durS)} → ${fmtElapsed(t0S + hi * durS)} (Δ ${spanLbl}) · Release to zoom · Esc to cancel`;
    } else if (!dragSel && hover) {
      const hy = hover.yFrac * H;
      const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
      const frac = (hx - padL) / pw;
      if (hy >= ovTop && hy <= ovTop + ovH && ovPts.length > 0) {
        const targetT = ovT0Ms + frac * ovSpanMs;
        let best = ovPts[0];
        let bestD = Math.abs(best.tMs - targetT);
        for (let k = 1; k < ovPts.length; k++) {
          const d = Math.abs(ovPts[k].tMs - targetT);
          if (d < bestD) { best = ovPts[k]; bestD = d; }
        }
        const bx = Math.max(padL, Math.min(W - padR, xOfOvT(best.tMs)));
        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx, ovTop);
        ctx.lineTo(bx, ovTop + ovH);
        ctx.stroke();
        ctx.restore();
        const elSec = Math.max(0, (best.tMs - tOriginMs) / 1000);
        const ovTimeStr = absTimeAxis ? formatWallClock(best.tMs, ovDurSec) : fmtElapsed(elSec);
        recCursor = `Overview @ ${ovTimeStr} · V=${getOvV(best).toFixed(1)} ${vUnit} · I=${getOvI(best).toFixed(3)} ${iUnit} · P=${best.realPowerW.toFixed(2)} W · PF=${best.powerFactor.toFixed(2)}`;
      } else if (hy >= waveTop && hy <= waveTop + waveH) {
        const kRel = Math.max(0, Math.min(visCount - 1, Math.round(frac * (visCount - 1))));
        const rawPt = ring.getSampleAt(idx0 + kRel, adcMillivolts);
        const vRawVal = decodedV ? decodedV[kRel] : rawPt.v;
        const iRawVal = decodedI ? decodedI[kRel] : rawPt.i;
        const vVal = vRawVal - vMean;
        const iVal = iRawVal - iMean;

        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, waveTop);
        ctx.lineTo(hx, waveTop + waveH);
        ctx.stroke();
        ctx.restore();

        if (showV) {
          ctx.fillStyle = colV;
          ctx.beginPath();
          ctx.arc(hx, yOfW(vVal, vAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (showI) {
          ctx.fillStyle = colI;
          ctx.beginPath();
          ctx.arc(hx, yOfW(iVal, iAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        const tSampleS = (idx0 + kRel) / wFs;
        const rawTimeStr = absTimeAxis
          ? formatWallClock(tOriginMs + tSampleS * 1000, durS, true)
          : fmtElapsed(tSampleS);
        const pW = adcMillivolts ? rawPt.vVolts * rawPt.iAmps : vRawVal * iRawVal;
        recCursor = `Raw @ ${rawTimeStr} (#${(idx0 + kRel).toLocaleString()}) · V=${vVal.toFixed(2)} ${vUnit} · I=${iVal.toFixed(4)} ${iUnit} · P=${pW.toFixed(2)} W`;
      }
    }

    if (recShowFft) {
      const fftCur = renderFftPane(fftV, fftI, fftFsHz, recFftTop, recFftH, vUnit, iUnit);
      if (fftCur) recCursor = fftCur;
    }

    setCursorInfo(recCursor);
  }, [
    recHistory,
    recWave,
    recZoom,
    recOvZoom,
    recShowFft,
    recSyncOverview,
    recViewportFixed,
    fftV,
    fftI,
    fftFsHz,
    fftSourceLabel,
    fftEmptyReason,
    fsHz,
    liveRunning,
    acCoupling,
    adcMillivolts,
    filterCfg,
    filterKey,
    yScaleMode,
    manualY,
    showV,
    showI,
    showP,
    fftLog,
    absTimeAxis,
    fftZoom,
    hover,
    dragSel,
    sizeTick,
    themeKey,
    curPadR,
    ovPowerAxisActive,
  ]);

  const activeWaveSamples = recWave ? Math.max(64, recWave.length) : 4096;
  const waveMinSpan = Math.max(1e-8, 24 / Math.max(64, activeWaveSamples));
  const ovMinSpan = Math.max(1e-4, 0.5 / Math.max(1, recWave?.durationSec ?? 10));
  const fftMinSpan = Math.max(0.002, 16 / Math.max(64, fftV?.freqsHz.length ?? 4096));

  const resolveDragTarget = (clientY: number, rect: DOMRect): 'overview' | 'wave' | 'fft' => {
    const yFrac = (clientY - rect.top) / Math.max(1, rect.height);
    if (recShowFft) {
      if (yFrac <= 0.27) return 'overview';
      return yFrac > 0.7 ? 'fft' : 'wave';
    }
    return yFrac <= 0.36 ? 'overview' : 'wave';
  };

  const clientXToPlotFrac = (clientX: number, rect: DOMRect): number => {
    const plotW = Math.max(1, rect.width - 66 - curPadR);
    return Math.max(0, Math.min(1, (clientX - rect.left - 66) / plotW));
  };

  const commitOrClearDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragSel(null);
    setIsPanning(false);
    if (!d || d.mode !== 'select' || d.movedPx < 6) return;
    const lo = Math.min(d.startFrac, d.curFrac);
    const hi = Math.max(d.startFrac, d.curFrac);
    if (hi - lo <= 1e-6) return;
    const minSpan = d.target === 'fft' ? fftMinSpan : waveMinSpan;
    const { start, end } = d.startZoom;
    const span = end - start;
    let s = start + lo * span;
    let en = start + hi * span;
    if (en - s < minSpan) {
      const mid = (s + en) * 0.5;
      s = mid - minSpan * 0.5;
      en = mid + minSpan * 0.5;
      if (s < 0) { en -= s; s = 0; }
      if (en > 1) { s -= en - 1; en = 1; }
    }
    const next = { start: Math.max(0, s), end: Math.min(1, en) };
    if (d.target === 'fft') setFftZoom(next);
    else onChangeRecZoom(next);
  };

  const updateDragFromClientX = (clientX: number, rect: DOMRect) => {
    const d = dragRef.current;
    if (!d) return;
    d.movedPx = Math.max(d.movedPx, Math.abs(clientX - d.startX));
    if (d.mode === 'pan') {
      const dx = (clientX - d.startX) / Math.max(1, rect.width - 66 - curPadR);
      const { start, end } = d.startZoom;
      const span = end - start;
      let s = start - dx * span;
      let en = end - dx * span;
      if (s < 0) { en -= s; s = 0; }
      if (en > 1) { s -= en - 1; en = 1; }
      const next = { start: Math.max(0, s), end: Math.min(1, en) };
      if (d.target === 'fft') setFftZoom(next);
      else if (d.target === 'overview') {
        if (recSyncOverview) onChangeRecZoom(next);
        else setRecOvZoom(next);
      } else {
        onChangeRecZoom(next);
      }
    } else {
      const curFrac = clientXToPlotFrac(clientX, rect);
      d.curFrac = curFrac;
      if (d.movedPx >= 4) {
        setDragSel({ target: d.target, x0Frac: d.startFrac, x1Frac: curFrac });
      }
    }
  };

  useEffect(() => {
    const onWinMouseMove = (e: MouseEvent) => {
      if (!dragRef.current || !canvasRef.current) return;
      updateDragFromClientX(e.clientX, canvasRef.current.getBoundingClientRect());
    };
    const onWinMouseUp = () => {
      if (dragRef.current) commitOrClearDrag();
    };
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragRef.current) {
        dragRef.current = null;
        setDragSel(null);
        setIsPanning(false);
      }
    };
    window.addEventListener('mousemove', onWinMouseMove);
    window.addEventListener('mouseup', onWinMouseUp);
    window.addEventListener('keydown', onWinKeyDown);
    return () => {
      window.removeEventListener('mousemove', onWinMouseMove);
      window.removeEventListener('mouseup', onWinMouseUp);
      window.removeEventListener('keydown', onWinKeyDown);
    };
  });

  const handleWheel: React.WheelEventHandler<HTMLCanvasElement> = (e) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = clientXToPlotFrac(e.clientX, rect);
    const factor = e.deltaY < 0 ? 0.68 : 1.45;
    const target = resolveDragTarget(e.clientY, rect);
    if (target === 'fft' && !recShowFft) return;
    const minSpan =
      target === 'fft'
        ? fftMinSpan
        : target === 'overview' && !recSyncOverview
          ? ovMinSpan
          : waveMinSpan;
    const setter =
      target === 'fft'
        ? setFftZoom
        : target === 'overview' && !recSyncOverview
          ? setRecOvZoom
          : onChangeRecZoom;
    setter((z) => {
      const span = z.end - z.start;
      const nextSpan = Math.max(minSpan, Math.min(1, span * factor));
      const anchor = z.start + frac * span;
      let s = anchor - frac * nextSpan;
      let en = s + nextSpan;
      if (s < 0) { en -= s; s = 0; }
      if (en > 1) { s -= en - 1; en = 1; }
      return { start: Math.max(0, s), end: Math.min(1, en) };
    });
  };

  const handleMouseDown: React.MouseEventHandler<HTMLCanvasElement> = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const target = resolveDragTarget(e.clientY, rect);
    if (target === 'fft' && !recShowFft) return;
    e.preventDefault();
    const mode: 'select' | 'pan' = e.button === 1 || e.shiftKey ? 'pan' : 'select';
    const frac = clientXToPlotFrac(e.clientX, rect);
    dragRef.current = {
      mode,
      target,
      startX: e.clientX,
      startFrac: frac,
      curFrac: frac,
      movedPx: 0,
      startZoom:
        target === 'overview'
          ? recSyncOverview
            ? recZoom
            : recOvZoom
          : target === 'fft'
            ? fftZoom
            : recZoom,
    };
    setIsPanning(mode === 'pan');
    setDragSel(null);
  };

  const handleMouseMove: React.MouseEventHandler<HTMLCanvasElement> = (e) => {
    if (dragRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setHover({
      xFrac: (e.clientX - rect.left) / rect.width,
      yFrac: (e.clientY - rect.top) / rect.height,
    });
  };

  const handleMouseUp = () => {
    commitOrClearDrag();
  };

  const zoomStep = (factor: number) => {
    onChangeRecZoom((z) => {
      const mid = (z.start + z.end) / 2;
      const nextSpan = Math.max(waveMinSpan, Math.min(1, (z.end - z.start) * factor));
      const s = Math.max(0, mid - nextSpan / 2);
      const en = Math.min(1, s + nextSpan);
      return { start: en - nextSpan < 0 ? 0 : en - nextSpan, end: en };
    });
  };

  const resetAllZoom = () => {
    onResetRecZoom();
    setRecOvZoom({ start: 0, end: 1 });
    setFftZoom({ start: 0, end: 1 });
  };

  return (
    <section className="instrument-panel graph-panel" aria-label="Waveform recorder and spectrum display">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>{recShowFft ? 'WAVEFORM RECORDER + FFT' : 'WAVEFORM RECORDER'}</span>
          <span
            className={`gap-pill ${recTotalDrops > 0 ? 'alert' : recWave?.atCapacity ? 'alert' : liveRunning ? 'ok' : ''}`}
            title={
              recTotalDrops > 0
                ? `${recTotalDrops.toLocaleString()} dropped sample(s) across ${recGapEvents} event(s)`
                : recWave?.atCapacity
                  ? 'Recording stopped because browser RAM budget was reached'
                  : liveRunning
                    ? 'Gapless full-rate raw recording active (0 dropped samples)'
                    : 'Recorder standby'
            }
          >
            {recTotalDrops > 0
              ? `⚠ GAP: ${recTotalDrops.toLocaleString()} DROPS (${recGapEvents})${recWave?.ring.unlocatedDrops ? ' · LOCATION UNKNOWN' : ''}`
              : recWave?.atCapacity
                ? 'BUFFER FULL'
                : liveRunning
                  ? '● RECORDING · 0 DROPS'
                  : recWave && recWave.length > 0
                    ? 'PAUSED'
                    : 'READY'}
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 400, opacity: 0.85 }}>
            {recWave && recWave.length > 0
              ? `${formatDurationSec(recWave.durationSec)} · ${(recWave.bytesUsed / 1048576).toFixed(1)}/${recBudgetMb} MB · ${(recWave.sampleRateHz / 1000).toFixed(0)} kSPS`
              : `Budget ${recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`}`}
          </span>
        </div>

        <div className="toolbar-sections">
          {/* Section 1: Capture & Buffer */}
          <div className="toolbar-section" role="group" aria-label="Capture and buffer controls">
            <span className="toolbar-section-label">Capture</span>
            <div className="toolbar-section-row">
              <button
                className={`btn ${liveRunning ? 'btn-stop' : 'btn-run'}`}
                disabled={!connected}
                onClick={onToggleLive}
                title="Start or stop continuous raw waveform recording (Space)"
              >
                {liveRunning ? '■ STOP' : '● REC'}
              </button>
              <div className="seg-group" role="group" aria-label="Recorder RAM budget and full policy">
                <select
                  className="seg-select"
                  value={recBudgetMb}
                  onChange={(e) => setRecBudgetMb(Number(e.target.value) as WaveBudgetMb)}
                  title="Maximum browser RAM allocated to raw 16-bit waveform slabs (4 bytes per sample pair)"
                  aria-label="Recorder RAM budget"
                >
                  {WAVE_BUDGET_MB_OPTIONS.map((mb) => {
                    const estRate = recWave?.sampleRateHz || fsHz || 80000;
                    const estSec = (mb * 1048576) / 4 / Math.max(1000, estRate);
                    const estStr =
                      estSec >= 3600
                        ? `${(estSec / 3600).toFixed(1)}h`
                        : `${(estSec / 60).toFixed(1)}m`;
                    return (
                      <option key={mb} value={mb}>
                        {mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`} (~{estStr})
                      </option>
                    );
                  })}
                </select>
                <button
                  className={`seg-btn ${!recStopWhenFull ? 'active' : ''}`}
                  onClick={() => setRecStopWhenFull((v) => !v)}
                  title={
                    recStopWhenFull
                      ? 'Stop automatically when RAM budget is full (click to switch to circular RING overwrite)'
                      : 'Circular RING: overwrites oldest 1 MB slab when RAM budget is full (click to switch to STOP FULL)'
                  }
                >
                  {recStopWhenFull ? 'STOP FULL' : 'RING'}
                </button>
              </div>
              <button
                className="btn"
                onClick={onClearRec}
                disabled={!recWave || recWave.length === 0}
                title="Clear recorded buffer and free browser RAM"
              >
                CLEAR
              </button>
            </div>
          </div>

          {/* Section 2: Timeline & Overview */}
          <div className="toolbar-section" role="group" aria-label="Timeline and overview controls">
            <span className="toolbar-section-label">Timeline</span>
            <div className="toolbar-section-row">
              <div className="seg-group" role="group" aria-label="Viewport tracking mode">
                <button
                  className={`seg-btn ${!recViewportFixed ? 'active' : ''}`}
                  onClick={() => onSetRecViewportFixed(false)}
                  title="Roll viewport with live incoming data (tracks the right edge while recording)"
                >
                  ROLL
                </button>
                <button
                  className={`seg-btn ${recViewportFixed ? 'active' : ''}`}
                  onClick={() => onSetRecViewportFixed(true)}
                  title="Hold viewport on a fixed time range so you can inspect it while recording continues"
                >
                  FIXED
                </button>
              </div>
              <button
                className={`btn ${recSyncOverview ? 'btn-active' : ''}`}
                onClick={() => setRecSyncOverview((v) => !v)}
                title={
                  recSyncOverview
                    ? 'Overview Trend X-axis is locked 1:1 to Raw Waveform zoom (click to unlock independent Overview)'
                    : 'Lock Overview Trend X-axis to match the Raw Waveform zoom timebase'
                }
              >
                SYNC X
              </button>
              <div className="seg-group" role="group" aria-label="Overview trend interval and cycle lock">
                <select
                  className="seg-select"
                  value={trendIntervalMs}
                  onChange={(e) => setTrendIntervalMs(Number(e.target.value) as TrendIntervalMs)}
                  title="Overview trend aggregation window (target duration per trend point)"
                  aria-label="Overview trend interval"
                >
                  {TREND_INTERVALS_MS.map((ms) => (
                    <option key={ms} value={ms}>
                      {ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`}
                    </option>
                  ))}
                </select>
                <button
                  className={`seg-btn ${trendCycleLock ? 'active' : ''}`}
                  onClick={() => setTrendCycleLock((v) => !v)}
                  title={
                    trendCycleLock
                      ? 'Cycle-locked: integrates exact full AC voltage cycles to eliminate partial-cycle RMS/power ripple (click for fixed time windows)'
                      : 'Fixed-time: integrates fixed millisecond intervals regardless of AC phase (click for AC cycle lock)'
                  }
                >
                  {trendCycleLock ? 'CYC' : 'TIME'}
                </button>
              </div>
              <button
                className={`btn ${absTimeAxis ? 'btn-active' : ''}`}
                onClick={() => setAbsTimeAxis((v) => !v)}
                title="Toggle X-axis labels between relative elapsed time (REL T) and estimated time (ABS T). Both count stored samples only, excluding gaps and pauses."
              >
                {absTimeAxis ? 'ABS T' : 'REL T'}
              </button>
              <div className="seg-group" role="group" aria-label="Horizontal zoom controls">
                <button className="seg-btn" onClick={() => zoomStep(0.5)} title="Zoom X-axis in 2× (or scroll wheel / click-drag a region)">
                  +
                </button>
                <button className="seg-btn" onClick={() => zoomStep(2.0)} title="Zoom X-axis out 2× (or scroll wheel down)">
                  −
                </button>
                <button className="seg-btn" onClick={resetAllZoom} title="Reset X-axis zoom to 100% full view (or double-click chart)">
                  100%
                </button>
              </div>
            </div>
          </div>

          {/* Section 3: Signal & Channels */}
          <div className="toolbar-section" role="group" aria-label="Channels and signal conditioning">
            <span className="toolbar-section-label">Signal</span>
            <div className="toolbar-section-row">
              <div className="seg-group" role="group" aria-label="Visible traces">
                <button
                  className={`seg-btn ${showV ? 'active' : ''}`}
                  style={{ color: showV ? 'var(--metric-voltage)' : undefined }}
                  onClick={() => setShowV((v) => !v)}
                  title="Show or hide Voltage (V) trace"
                >
                  V
                </button>
                <button
                  className={`seg-btn ${showI ? 'active' : ''}`}
                  style={{ color: showI ? 'var(--metric-current)' : undefined }}
                  onClick={() => setShowI((v) => !v)}
                  title="Show or hide Current (I) trace"
                >
                  I
                </button>
                <button
                  className={`seg-btn ${showP ? 'active' : ''}`}
                  style={{ color: showP ? 'var(--metric-power)' : undefined }}
                  onClick={() => setShowP((v) => !v)}
                  title="Show or hide Real Power (W) trace on the Overview Trend pane"
                >
                  P
                </button>
              </div>
              <div className="seg-group" role="group" aria-label="Coupling and units">
                <button
                  className={`seg-btn ${acCoupling ? 'active' : ''}`}
                  onClick={onToggleAc}
                  title={
                    acCoupling
                      ? 'AC-coupled: subtracts DC mean from displayed waveform (click for DC-coupled)'
                      : 'DC-coupled: includes DC offset on displayed waveform (click to subtract DC mean)'
                  }
                >
                  {acCoupling ? 'AC' : 'DC'}
                </button>
                <button
                  className={`seg-btn ${adcMillivolts ? 'active' : ''}`}
                  onClick={onToggleAdcMv}
                  title={
                    adcMillivolts
                      ? 'Showing raw isolated ADC input voltage in mV (click for calibrated V / A / W units)'
                      : 'Showing calibrated engineering units in V / A / W (click to inspect raw ADC mV)'
                  }
                >
                  {adcMillivolts ? 'ADC mV' : 'ENG'}
                </button>
              </div>
              <div className="seg-group" role="group" aria-label="DSP Soft Filter">
                <button
                  className={`seg-btn ${filterCfg.enabled ? 'active' : ''}`}
                  style={{ color: filterCfg.enabled ? 'var(--metric-power)' : undefined }}
                  onClick={onToggleFilter}
                  title={`Toggle non-destructive DSP soft filter (${describeSoftFilter(filterCfg, fsHz)})`}
                >
                  {filterCfg.enabled ? 'FLT ON' : 'FLT'}
                </button>
                <button
                  className="seg-btn"
                  onClick={onOpenFilter}
                  title="Configure chopper notch & low-pass soft filter"
                >
                  ⚙
                </button>
              </div>
            </div>
          </div>

          {/* Section 4: Y-Axis Scaling */}
          <div className="toolbar-section" role="group" aria-label="Y-axis scaling controls">
            <span className="toolbar-section-label">Y-Scale</span>
            <div className="toolbar-section-row">
              <div className="seg-group" role="group" aria-label="Y-axis scaling">
                {(
                  [
                    { id: 'sym', label: '±0', title: 'Symmetric ±0 oscilloscope scaling (1-2-5)' },
                    { id: 'zero', label: '0+', title: 'Auto-range including 0 on a gridline (1-2-5)' },
                    { id: 'fit', label: 'FIT', title: 'Tight auto-range around signal (0 optional, 1-2-5)' },
                    { id: 'lock', label: 'LOCK', title: 'Lock manual Y-axis scale' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    className={`seg-btn ${yScaleMode === opt.id ? 'active' : ''}`}
                    title={opt.title}
                    onClick={() =>
                      onSetYScaleMode(
                        opt.id,
                        opt.id === 'lock' ? lastYBoundsRef.current : undefined,
                      )
                    }
                  >
                    {opt.label}
                  </button>
                ))}
                {yScaleMode === 'lock' && (
                  <>
                    <button className="seg-btn" onClick={() => stepLockedY(-1)} title="Zoom Y in (smaller 1-2-5 scale)">
                      Y−
                    </button>
                    <button className="seg-btn" onClick={() => stepLockedY(1)} title="Zoom Y out (larger 1-2-5 scale)">
                      Y+
                    </button>
                  </>
                )}
                <button className="seg-btn" onClick={onOpenAxisModal} title="Manual Y-axis & FFT scale settings">
                  ⚙
                </button>
              </div>
            </div>
          </div>

          {/* Section 5: Spectrum */}
          <div className="toolbar-section" role="group" aria-label="FFT spectrum controls">
            <span className="toolbar-section-label">Spectrum</span>
            <div className="toolbar-section-row">
              <div className="seg-group" role="group" aria-label="FFT spectrum pane controls">
                <button
                  className={`seg-btn ${recShowFft ? 'active' : ''}`}
                  onClick={() => setRecShowFft((v) => !v)}
                  title="Show or hide FFT spectrum pane below the raw waveform"
                >
                  +FFT
                </button>
                {recShowFft && (
                  <>
                    <button
                      className={`seg-btn ${fftScope === 'viewport' ? 'active' : ''}`}
                      onClick={() => setFftScope('viewport')}
                      title="Compute FFT over the currently visible / zoomed raw waveform viewport"
                    >
                      VIEW
                    </button>
                    <button
                      className={`seg-btn ${fftScope === 'buffer' ? 'active' : ''}`}
                      onClick={() => setFftScope('buffer')}
                      title="Compute FFT over the recorded buffer"
                    >
                      BUF
                    </button>
                    <button
                      className="seg-btn"
                      onClick={() => setFftLog((l) => !l)}
                      title={
                        fftLog
                          ? 'FFT Y-axis in logarithmic decibels (click for linear RMS magnitude)'
                          : 'FFT Y-axis in linear RMS magnitude (click for logarithmic dB scale)'
                      }
                    >
                      {fftLog ? 'dB' : 'LIN'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Section 6: Data Export */}
          <div className="toolbar-section" role="group" aria-label="Data export">
            <span className="toolbar-section-label">Data</span>
            <div className="toolbar-section-row">
              <button
                className="btn"
                disabled={(!recWave || recWave.length === 0) && recHistory.length === 0}
                onClick={onExportCsv}
                title="Open Export modal to choose raw/trend source, columns, scope, and CSV/TSV formatting"
              >
                EXPORT…
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="graph-body">
        <div className="graph-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="graph-canvas"
            style={{ cursor: isPanning ? 'grabbing' : dragSel ? 'col-resize' : 'crosshair' }}
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => setHover(null)}
            onDoubleClick={resetAllZoom}
          />

          {(!recWave || recWave.length < 2) && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  pointerEvents: 'auto',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 5,
                  padding: '16px 22px',
                  textAlign: 'center',
                  maxWidth: 440,
                  boxShadow: 'var(--shadow-menu)',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
                  {!connected ? 'Connect a SigCap Instrument' : 'Waveform Recorder Ready'}
                </div>
                <p className="hint" style={{ marginBottom: 14 }}>
                  {!connected
                    ? 'Plug in via USB-C (WebSerial) to configure Wi-Fi or capture, connect over Local Network HTTP, or try Demo mode.'
                    : `Records full-rate 16-bit raw waveforms (4 B/pair) up to ${recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`} in browser RAM. Inspect any event in detail while recording continues.`}
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {!connected ? (
                    <>
                      <button className="btn btn-lg btn-primary" onClick={onOpenConnect}>
                        Connect USB / Network…
                      </button>
                      <button className="btn btn-lg" onClick={onStartDemo}>
                        Start Demo Mode
                      </button>
                    </>
                  ) : (
                    <button className="btn btn-lg btn-run" onClick={onToggleLive}>
                      Start Recording
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="graph-footer">
          <span>{cursorInfo || 'Hover over chart for exact sample / trend / FFT values · Scroll to zoom · Drag X to zoom · Shift+drag or MMB to pan'}</span>
          <span>
            {recWave && recWave.length > 0
              ? `REC · ${formatDurationSec(recWave.durationSec)} · ${(recWave.bytesUsed / 1048576).toFixed(1)}/${recBudgetMb} MB · ${recWave.length.toLocaleString()} raw pts · Drops ${recTotalDrops.toLocaleString()}`
              : 'Idle'}
          </span>
        </div>
      </div>
    </section>
  );
};
