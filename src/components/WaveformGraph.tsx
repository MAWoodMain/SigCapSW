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
  getRollWavePresets,
  RollWaveMaxSec,
  RollWaveSnapshot,
  RollWaveWindowMs,
  WAVE_BUDGET_MB_OPTIONS,
  WaveBudgetMb,
} from '../lib/rollRing';
import { formatDurationSec } from '../lib/stats';
import { StoredFftScope, StoredRollSubMode, StoredRollTrendSec } from '../lib/storage';
import { TREND_INTERVALS_MS, TrendIntervalMs } from '../lib/trend';
import { CaptureDataset, RollPoint, SoftFilterConfig } from '../lib/types';
import { GraphViewMode } from './TopMenuBar';

export interface GraphDisplayPrefs {
  showV: boolean;
  showI: boolean;
  showP: boolean;
  rollShowP: boolean;
  rollShowF: boolean;
  rollShowFft: boolean;
  rollSubMode: StoredRollSubMode;
  rollWindowSec: StoredRollTrendSec;
  rollWaveWindowMs: RollWaveWindowMs;
  rollWaveMaxSec: RollWaveMaxSec;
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
  rollHistory: RollPoint[];
  rollWave: RollWaveSnapshot | null;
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
  rollHz: number;
  streamGapless: boolean;
  streamTotalDrops: number;
  streamGapEvents: number;
  filterCfg: SoftFilterConfig;
  graphPrefs: GraphDisplayPrefs;
  onPatchGraphPrefs: (patch: Partial<GraphDisplayPrefs>) => void;
  waveZoom: { start: number; end: number };
  onChangeWaveZoom: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>;
  yScaleMode: YScaleMode;
  manualY: ManualYBounds;
  connected: boolean;
  liveRunning: boolean;
  busy: boolean;
  viewMode: GraphViewMode;
  acCoupling: boolean;
  adcMillivolts: boolean;
  themeKey: string;
  onSetViewMode: (v: GraphViewMode) => void;
  onSetYScaleMode: (m: YScaleMode, snapshot?: { vMin: number; vMax: number; iMin: number; iMax: number }) => void;
  onUpdateManualY: (next: ManualYBounds) => void;
  onOpenAxisModal: () => void;
  onToggleLive: () => void;
  onSingleCapture: () => void;
  onToggleAc: () => void;
  onToggleAdcMv: () => void;
  onToggleFilter: () => void;
  onOpenFilter: () => void;
  onExportCsv: () => void;
  onClearRoll: () => void;
  onOpenConnect: () => void;
  onStartDemo: () => void;
}

function getVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function seriesMinMax(arr: Float64Array, startIdx: number, endIdx: number, dcOffset: number): [number, number] {
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = startIdx; i <= endIdx; i++) {
    const val = arr[i] - dcOffset;
    if (val < mn) mn = val;
    if (val > mx) mx = val;
  }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return [-1, 1];
  return [mn, mx];
}

export const WaveformGraph: React.FC<WaveformGraphProps> = ({
  dataset,
  rollHistory,
  rollWave,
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
  rollHz,
  streamGapless,
  streamTotalDrops,
  streamGapEvents,
  filterCfg,
  graphPrefs,
  onPatchGraphPrefs,
  waveZoom: zoom,
  onChangeWaveZoom: setZoom,
  yScaleMode,
  manualY,
  connected,
  liveRunning,
  busy,
  viewMode,
  acCoupling,
  adcMillivolts,
  themeKey,
  onSetViewMode,
  onSetYScaleMode,
  onUpdateManualY,
  onOpenAxisModal,
  onToggleLive,
  onSingleCapture,
  onToggleAc,
  onToggleAdcMv,
  onToggleFilter,
  onOpenFilter,
  onExportCsv,
  onClearRoll,
  onOpenConnect,
  onStartDemo,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const {
    showV,
    showI,
    showP,
    rollShowP,
    rollShowF,
    rollShowFft,
    rollSubMode,
    rollWindowSec,
    rollWaveWindowMs,
    rollWaveMaxSec,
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
  const setRollShowP = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ rollShowP: fn(rollShowP) });
  const setRollShowF = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ rollShowF: fn(rollShowF) });
  const setRollShowFft = (fn: (v: boolean) => boolean) => onPatchGraphPrefs({ rollShowFft: fn(rollShowFft) });
  const setRollSubMode = (v: StoredRollSubMode) => onPatchGraphPrefs({ rollSubMode: v });
  const setRollWindowSec = (v: StoredRollTrendSec) => onPatchGraphPrefs({ rollWindowSec: v });
  const setRollWaveWindowMs = (v: RollWaveWindowMs) => onPatchGraphPrefs({ rollWaveWindowMs: v });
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

  const [rollClockMs, setRollClockMs] = useState<number>(() => Date.now());
  const [fftZoom, setFftZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const [recOvZoom, setRecOvZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const [hover, setHover] = useState<{ xFrac: number; yFrac: number } | null>(null);
  const [dragSel, setDragSel] = useState<{ target: 'overview' | 'wave' | 'fft'; x0Frac: number; x1Frac: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);
  const dragRef = useRef<{
    mode: 'select' | 'pan';
    target: 'overview' | 'wave' | 'fft';
    startX: number;
    startFrac: number;
    curFrac: number;
    movedPx: number;
    startZoom: { start: number; end: number };
  } | null>(null);

  // Track last rendered V & I Y-bounds so clicking LOCK snapshots them seamlessly
  const lastYBoundsRef = useRef<{ vMin: number; vMax: number; iMin: number; iMax: number }>({
    vMin: manualY.vMin,
    vMax: manualY.vMax,
    iMin: manualY.iMin,
    iMax: manualY.iMax,
  });

  // Smooth ~30 fps right-to-left clock scroll while live rolling trend is active
  useEffect(() => {
    if (viewMode !== 'roll' || rollSubMode !== 'trend' || !liveRunning) return;
    let rafId = 0;
    let lastPaint = 0;
    const step = (ts: number) => {
      if (ts - lastPaint >= 33) {
        lastPaint = ts;
        setRollClockMs(Date.now());
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [viewMode, rollSubMode, liveRunning]);

  useEffect(() => {
    if (rollHistory.length > 0) {
      setRollClockMs(Math.max(Date.now(), rollHistory[rollHistory.length - 1].tMs));
    }
  }, [rollHistory]);

  const lastCountRef = useRef<number>(0);
  useEffect(() => {
    const cnt = dataset?.header.sampleCount ?? 0;
    if (cnt !== lastCountRef.current) {
      lastCountRef.current = cnt;
      setZoom({ start: 0, end: 1 });
    }
  }, [dataset?.header.sampleCount]);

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

  const fsHz = dataset ? dataset.header.achievedRateHz || dataset.header.requestedRateHz || 1000 : 1000;

  const vSeries = useMemo(() => {
    if (!dataset) return null;
    return adcMillivolts ? dataset.vAdcMv : dataset.vVolts;
  }, [dataset, adcMillivolts]);

  const iSeries = useMemo(() => {
    if (!dataset) return null;
    return adcMillivolts ? dataset.iAdcMv : dataset.iAmps;
  }, [dataset, adcMillivolts]);

  // Stable key for filter config so paused ROLL WAVE & FFT caches invalidate instantly on any FLT tweak
  const filterKey = filterCfg.enabled
    ? `1|${filterCfg.target}|${filterCfg.notchEnabled ? filterCfg.notchFreqHz : 0}|${filterCfg.notch2Enabled ? filterCfg.notch2FreqHz : 0}|${filterCfg.notchQ}|${filterCfg.autoAliasChopper ? 1 : 0}|${filterCfg.lpfEnabled ? filterCfg.lpfCutoffHz : 0}`
    : '0';

  // Live FFT for FFT/SPLIT (from single dataset) OR ROLL + FFT (from rollWave viewport or tail + on-the-fly FLT)
  const rollFftCacheRef = useRef<{
    tMs: number;
    version: number;
    sliceKey: string;
    adcMv: boolean;
    fKey: string;
    v: FftResult | null;
    i: FftResult | null;
    sourceLabel: string;
    emptyReason: string | null;
  }>({ tMs: 0, version: -1, sliceKey: '', adcMv: false, fKey: '', v: null, i: null, sourceLabel: 'TAIL', emptyReason: null });

  // Cached filtered slice for ROLL WAVE / REC so mouse-hover & FIXED view never recompute filtfilt
  const rollWaveFiltCacheRef = useRef<{
    ring: RollWaveSnapshot['ring'];
    startSampleId: number;
    visCount: number;
    adcMv: boolean;
    fKey: string;
    v: Float64Array;
    i: Float64Array;
  } | null>(null);

  const { fftV, fftI, fftFsHz, fftSourceLabel, fftEmptyReason } = useMemo(() => {
    const largestPow2 = (len: number, maxN: number) => {
      let n = 1;
      const cap = Math.min(len, maxN);
      while (n * 2 <= cap) n *= 2;
      return n >= 16 ? n : 0;
    };

    if (viewMode === 'time') {
      return { fftV: null, fftI: null, fftFsHz: fsHz, fftSourceLabel: 'VIEW', fftEmptyReason: null };
    }
    const maxN = liveRunning ? 8192 : 65536;

    if (viewMode === 'roll' || viewMode === 'rec') {
      const activeSnap = viewMode === 'rec' ? recWave : rollWave;
      const showFftNow = viewMode === 'rec' ? recShowFft : rollShowFft;
      const nonViewLabel = viewMode === 'roll' ? 'TAIL' : 'BUF';
      if (!showFftNow || !activeSnap || activeSnap.length < 16) {
        return {
          fftV: null,
          fftI: null,
          fftFsHz: activeSnap?.sampleRateHz || fsHz,
          fftSourceLabel: (viewMode === 'rec' || rollSubMode === 'wave') && fftScope === 'viewport' ? 'VIEW' : nonViewLabel,
          fftEmptyReason: null,
        };
      }
      const rFs = activeSnap.sampleRateHz || fsHz;
      const ring = activeSnap.ring;
      const ringLen = ring.length;
      const useViewport = (viewMode === 'rec' || rollSubMode === 'wave') && fftScope === 'viewport';

      let startLog = 0;
      let count = ringLen;
      if (useViewport) {
        const zCur = viewMode === 'rec' ? recZoom : zoom;
        const winLen =
          viewMode === 'rec'
            ? ringLen
            : Math.min(ringLen, Math.max(2, Math.round((rFs * rollWaveWindowMs) / 1000)));
        const winBase = ringLen - winLen;
        const idx0 =
          viewMode === 'rec'
            ? Math.max(0, Math.min(winLen - 2, Math.round(zCur.start * (winLen - 1))))
            : Math.max(0, Math.floor(zCur.start * (winLen - 1)));
        const idx1 =
          viewMode === 'rec'
            ? Math.min(winLen - 1, Math.max(idx0 + 1, Math.round(zCur.end * (winLen - 1))))
            : Math.min(winLen - 1, Math.max(idx0 + 1, Math.ceil(zCur.end * (winLen - 1))));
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
        // Center the power-of-2 Hann window inside the zoomed viewport
        startLog = winBase + idx0 + Math.floor((visCount - nFft) / 2);
        count = nFft;
      } else {
        const nFft = largestPow2(ringLen, maxN);
        if (nFft < 16) {
          return { fftV: null, fftI: null, fftFsHz: rFs, fftSourceLabel: nonViewLabel, fftEmptyReason: null };
        }
        startLog = viewMode === 'roll' || liveRunning ? ringLen - nFft : Math.floor((ringLen - nFft) / 2);
        count = nFft;
      }

      const sourceLabel = useViewport ? 'VIEW' : nonViewLabel;
      const startSampleId = ring.oldestSampleId + startLog;
      const sliceKey = `${viewMode}|${sourceLabel}|${startSampleId}|${count}`;
      const cache = rollFftCacheRef.current;
      const now = performance.now();
      const sliceChanged = cache.sliceKey !== sliceKey || cache.adcMv !== adcMillivolts || cache.fKey !== filterKey;
      const pinnedRecHit = viewMode === 'rec' && recViewportFixed && useViewport && !sliceChanged;
      const needRecompute =
        !cache.v ||
        !cache.i ||
        sliceChanged ||
        (!pinnedRecHit && cache.version !== activeSnap.version && (now - cache.tMs >= 80 || !liveRunning));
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
      rollFftCacheRef.current = {
        tMs: now,
        version: activeSnap.version,
        sliceKey,
        adcMv: adcMillivolts,
        fKey: filterKey,
        v,
        i,
        sourceLabel,
        emptyReason: null,
      };
      return { fftV: v, fftI: i, fftFsHz: rFs, fftSourceLabel: sourceLabel, fftEmptyReason: null };
    }

    if (!vSeries || !iSeries) {
      return { fftV: null, fftI: null, fftFsHz: fsHz, fftSourceLabel: fftScope === 'viewport' ? 'VIEW' : 'BUF', fftEmptyReason: null };
    }

    const n = vSeries.length;
    if (fftScope === 'viewport') {
      const idx0 = Math.max(0, Math.floor(zoom.start * (n - 1)));
      const idx1 = Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(zoom.end * (n - 1))));
      const visCount = idx1 - idx0 + 1;
      const nFft = largestPow2(visCount, maxN);
      if (nFft < 16) {
        return {
          fftV: null,
          fftI: null,
          fftFsHz: fsHz,
          fftSourceLabel: 'VIEW',
          fftEmptyReason: 'Viewport too narrow for FFT (<16 samples)',
        };
      }
      const off = idx0 + Math.floor((visCount - nFft) / 2);
      return {
        fftV: computeFft(vSeries.subarray(off, off + nFft), fsHz, nFft),
        fftI: computeFft(iSeries.subarray(off, off + nFft), fsHz, nFft),
        fftFsHz: fsHz,
        fftSourceLabel: 'VIEW',
        fftEmptyReason: null,
      };
    }

    const nFft = largestPow2(n, maxN);
    if (nFft < 16) {
      return { fftV: null, fftI: null, fftFsHz: fsHz, fftSourceLabel: 'BUF', fftEmptyReason: null };
    }
    return {
      fftV: computeFft(vSeries.subarray(0, nFft), fsHz, nFft),
      fftI: computeFft(iSeries.subarray(0, nFft), fsHz, nFft),
      fftFsHz: fsHz,
      fftSourceLabel: 'BUF',
      fftEmptyReason: null,
    };
  }, [
    viewMode,
    rollSubMode,
    rollShowFft,
    rollWave,
    recWave,
    recShowFft,
    recZoom.start,
    recZoom.end,
    recViewportFixed,
    rollWaveWindowMs,
    zoom.start,
    zoom.end,
    fftScope,
    adcMillivolts,
    filterKey,
    filterCfg,
    liveRunning,
    vSeries,
    iSeries,
    fsHz,
  ]);

  const [cursorInfo, setCursorInfo] = useState<string>('Drag to zoom X · Shift+drag to pan · Scroll to zoom · Double-click to fit');

  // Step locked Y-bounds up or down by one clean 1-2-5 detent around center (or 0 if anchored at 0)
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
    const colF = getVar('--metric-freq', '#c86bff');
    const divider = getVar('--border-panel', 'rgba(255,255,255,0.2)');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const powerAxisActive =
      !adcMillivolts &&
      ((viewMode === 'roll' && rollSubMode === 'trend' && rollShowP) ||
        ((viewMode === 'time' || viewMode === 'split') && showP));
    const freqNeedsOuterRight =
      viewMode === 'roll' &&
      rollSubMode === 'trend' &&
      rollShowF &&
      showV &&
      ((showI && !powerAxisActive) || (!showI && powerAxisActive));
    const padL = 66;
    const padR = (powerAxisActive && showI) || freqNeedsOuterRight ? 132 : 66;
    const pw = W - padL - padR;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

    /**
     * Draw horizontal gridlines matching exact Y-axis divisions and vertical gridlines
     * matching exact 1-2-5 X-axis tick positions (with subtle half-step minor verticals).
     */
    const drawNiceGrid = (
      top: number,
      height: number,
      yDivs: number,
      xTickFracs?: number[],
    ) => {
      // Minor horizontal subdivisions (half-steps)
      ctx.strokeStyle = gridMin;
      ctx.lineWidth = 1;
      for (let j = 0; j < yDivs; j++) {
        const yMid = top + ((j + 0.5) / yDivs) * height;
        ctx.beginPath();
        ctx.moveTo(padL, yMid);
        ctx.lineTo(W - padR, yMid);
        ctx.stroke();
      }

      // Vertical gridlines
      if (xTickFracs && xTickFracs.length > 0) {
        // Minor vertical subdivisions halfway between major ticks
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

      // Major horizontal gridlines aligned 1:1 with Y ticks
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
        // Subtle vertical divider separating inner Current axis from outer Power axis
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

    /**
     * Shared FFT spectrum renderer used by FFT, SPLIT, and ROLL + LIVE FFT modes.
     * Returns an optional cursor string when the user hovers inside the FFT plot.
     */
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
        ctx.fillText(fftEmptyReason ?? 'Live FFT waiting for samples…', padL + pw / 2, top + height / 2);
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

      // Top-left FFT source & resolution badge (VIEW vs TAIL/BUF + N-pt + Hz/bin)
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

    // ── ROLLING STRIP-CHART / WAVEFORM TAPE MODE (+ OPTIONAL LIVE FFT) ─
    if (viewMode === 'roll') {
      const plotTop = 14;
      const plotH = rollShowFft ? Math.floor((H - 58) * 0.57) : H - 38;
      const rollFftTop = plotTop + plotH + 28;
      const rollFftH = H - rollFftTop - 24;
      const vUnitRoll = adcMillivolts ? 'mV' : 'V';
      const iUnitRoll = adcMillivolts ? 'mV' : 'A';

      if (rollSubMode === 'trend') {
        if (rollHistory.length === 0) {
          drawNiceGrid(plotTop, plotH, 5);
          setCursorInfo('Rolling strip-chart ready — start LIVE to stream real-time V / I / Power');
          return;
        }

        const fullWinMs = rollWindowSec * 1000;
        const latestT = rollHistory[rollHistory.length - 1].tMs;
        const tNow = liveRunning ? Math.max(rollClockMs, latestT) : latestT;
        const tFullStart = tNow - fullWinMs;
        const tStart = tFullStart + zoom.start * fullWinMs;
        const tEnd = tFullStart + zoom.end * fullWinMs;
        const winMs = Math.max(1, tEnd - tStart);

        let firstIdx = 0;
        for (let i = rollHistory.length - 1; i >= 0; i--) {
          if (rollHistory[i].tMs < tStart) {
            firstIdx = i;
            break;
          }
          firstIdx = i;
        }
        let lastIdx = rollHistory.length - 1;
        for (let i = firstIdx; i < rollHistory.length; i++) {
          lastIdx = i;
          if (rollHistory[i].tMs > tEnd) break;
        }
        const pts = rollHistory.slice(firstIdx, lastIdx + 1);

        const getV = (p: RollPoint) => (adcMillivolts ? p.vAdcMeanMv : p.vRms);
        const getI = (p: RollPoint) => (adcMillivolts ? p.iAdcMeanMv : p.iRms);
        const getP = (p: RollPoint) => p.realPowerW;
        const vUnit = adcMillivolts ? 'mV' : 'V';
        const iUnit = adcMillivolts ? 'mV' : 'A';

        const minMaxOf = (fn: (p: RollPoint) => number): [number, number] => {
          let mn = Infinity;
          let mx = -Infinity;
          for (const p of pts) {
            if ((p.tMs < tStart || p.tMs > tEnd) && pts.length > 1) continue;
            const v = fn(p);
            if (v < mn) mn = v;
            if (v > mx) mx = v;
          }
          if (!Number.isFinite(mn) || !Number.isFinite(mx)) {
            for (const p of pts) {
              const v = fn(p);
              if (v < mn) mn = v;
              if (v > mx) mx = v;
            }
          }
          return Number.isFinite(mn) && Number.isFinite(mx) ? [mn, mx] : [0, 1];
        };

        const [vRawMin, vRawMax] = minMaxOf(getV);
        const [iRawMin, iRawMax] = minMaxOf(getI);
        const [pRawMin, pRawMax] = minMaxOf(getP);
        let fRawMin = Infinity;
        let fRawMax = -Infinity;
        for (const p of pts) {
          if ((p.tMs < tStart || p.tMs > tEnd) && pts.length > 1) continue;
          if (p.estFreqHz !== null && Number.isFinite(p.estFreqHz)) {
            if (p.estFreqHz < fRawMin) fRawMin = p.estFreqHz;
            if (p.estFreqHz > fRawMax) fRawMax = p.estFreqHz;
          }
        }
        const hasFreqPts = Number.isFinite(fRawMin) && Number.isFinite(fRawMax);
        if (!hasFreqPts) {
          fRawMin = 49.9;
          fRawMax = 50.1;
        }

        const vAxis = computeNiceYAxis(vRawMin, vRawMax, yScaleMode, {
          minHalfSpan: adcMillivolts ? 0.5 : 1.0,
          lockedBounds: [manualY.vMin, manualY.vMax],
        });
        const iAxis = computeNiceYAxis(iRawMin, iRawMax, yScaleMode, {
          forcedDivCount: vAxis.divCount,
          minHalfSpan: adcMillivolts ? 0.5 : 0.05,
          lockedBounds: [manualY.iMin, manualY.iMax],
        });
        const pAxis = computeNiceYAxis(pRawMin, pRawMax, yScaleMode === 'lock' ? 'zero' : yScaleMode, {
          forcedDivCount: vAxis.divCount,
          minHalfSpan: 0.5,
        });
        // Frequency axis: ±0 centers symmetrically on 50/60 Hz nominal, 0+ anchors nominal on a gridline,
        // FIT zooms tightly around live grid drift (never squashed down to 0 Hz).
        const midF = (fRawMin + fRawMax) * 0.5;
        const nomF = midF >= 45 && midF <= 55 ? 50 : midF > 55 && midF <= 65 ? 60 : null;
        const fAxisMode: YScaleMode = yScaleMode === 'lock' ? 'fit' : yScaleMode;
        const fAxis: AxisScale =
          nomF !== null && fAxisMode !== 'fit'
            ? (() => {
                const rel = computeNiceYAxis(fRawMin - nomF, fRawMax - nomF, fAxisMode, {
                  forcedDivCount: vAxis.divCount,
                  minHalfSpan: 0.05,
                });
                return {
                  ...rel,
                  min: rel.min + nomF,
                  max: rel.max + nomF,
                  ticks: rel.ticks.map((t) => t + nomF),
                };
              })()
            : computeNiceYAxis(fRawMin, fRawMax, 'fit', {
                forcedDivCount: vAxis.divCount,
                minHalfSpan: 0.05,
              });

        lastYBoundsRef.current = { vMin: vAxis.min, vMax: vAxis.max, iMin: iAxis.min, iMax: iAxis.max };

        // Clean round rolling X ticks when unzoomed, or nice 1-2-5 ticks when zoomed
        const isZoomedTrend = zoom.start > 1e-4 || zoom.end < 1 - 1e-4;
        const xItems: Array<{ frac: number; label: string }> = [];
        if (absTimeAxis) {
          const xDivs = 5;
          for (let i = 0; i <= xDivs; i++) {
            const frac = i / xDivs;
            xItems.push({ frac, label: formatWallClock(tStart + frac * winMs, winMs / 1000) });
          }
        } else if (!isZoomedTrend) {
          const xDivs = rollWindowSec === 10 ? 5 : rollWindowSec === 30 ? 6 : rollWindowSec === 60 ? 6 : 5;
          for (let i = 0; i <= xDivs; i++) {
            const frac = i / xDivs;
            const agoSec = rollWindowSec * (1 - frac);
            const lbl =
              i === xDivs
                ? 'NOW'
                : rollWindowSec >= 120
                  ? `-${Math.round(agoSec / 60)}m`
                  : `-${Math.round(agoSec)}s`;
            xItems.push({ frac, label: lbl });
          }
        } else {
          const leftAgoMs = -(tNow - tStart);
          const rightAgoMs = -(tNow - tEnd);
          const useSec = winMs >= 1500;
          const xScale = useSec ? 1e-3 : 1;
          const xUnit = useSec ? 's' : 'ms';
          const xTicks = computeNiceXTicks(leftAgoMs * xScale, rightAgoMs * xScale, 5);
          const xSpan = Math.max(1e-6, (rightAgoMs - leftAgoMs) * xScale);
          for (const v of xTicks.ticks) {
            xItems.push({
              frac: (v - leftAgoMs * xScale) / xSpan,
              label: Math.abs(v) < xTicks.step * 1e-6 ? 'NOW' : formatAxisTick(v, xTicks.step, xUnit),
            });
          }
        }

        drawNiceGrid(plotTop, plotH, vAxis.divCount, xItems.map((x) => x.frac));
        drawZeroLine(plotTop, plotH, vAxis);

        const xOfT = (t: number) => padL + ((t - tStart) / winMs) * pw;
        const yOf = (val: number, ax: AxisScale) => plotTop + plotH * (1 - (val - ax.min) / (ax.max - ax.min));

        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, plotTop, pw, plotH);
        ctx.clip();

        const drawRollSeries = (
          fn: (p: RollPoint) => number,
          ax: AxisScale,
          color: string,
          width: number,
          fillAlpha: number,
        ) => {
          if (pts.length === 0) return;
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          let firstX = padL;
          let lastX = padL;
          let lastY = plotTop + plotH;
          for (let i = 0; i < pts.length; i++) {
            const x = xOfT(pts[i].tMs);
            const y = yOf(fn(pts[i]), ax);
            if (i === 0) {
              firstX = x;
              ctx.moveTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
            lastX = x;
            lastY = y;
          }
          ctx.stroke();

          if (fillAlpha > 0 && pts.length > 1) {
            ctx.save();
            const baseVal = ax.min <= 0 && ax.max >= 0 ? 0 : ax.min;
            const yBase = yOf(baseVal, ax);
            ctx.lineTo(lastX, yBase);
            ctx.lineTo(firstX, yBase);
            ctx.closePath();
            ctx.fillStyle = color;
            ctx.globalAlpha = fillAlpha;
            ctx.fill();
            ctx.restore();
          }

          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(lastX, lastY, 3.2, 0, Math.PI * 2);
          ctx.fill();
        };

        if (rollShowP && !adcMillivolts) drawRollSeries(getP, pAxis, colP, 1.8, 0.07);
        if (showV) drawRollSeries(getV, vAxis, colV, 2.0, 0.08);
        if (showI) drawRollSeries(getI, iAxis, colI, 1.9, 0.06);

        if (rollShowF && hasFreqPts) {
          // Nominal 50/60 Hz grid reference line
          const midF = (fRawMin + fRawMax) * 0.5;
          const nomF = midF >= 45 && midF <= 55 ? 50 : midF > 55 && midF <= 65 ? 60 : null;
          if (nomF !== null && nomF >= fAxis.min && nomF <= fAxis.max) {
            const yNom = yOf(nomF, fAxis);
            ctx.save();
            ctx.strokeStyle = colF;
            ctx.globalAlpha = 0.45;
            ctx.lineWidth = 1.2;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(padL, yNom);
            ctx.lineTo(W - padR, yNom);
            ctx.stroke();
            ctx.fillStyle = colF;
            ctx.globalAlpha = 0.8;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillText(`${nomF.toFixed(2)} Hz nom`, padL + 6, yNom - 2);
            ctx.restore();
          }

          // Plot mains frequency series (breaking cleanly across null/DC intervals)
          ctx.save();
          ctx.strokeStyle = colF;
          ctx.lineWidth = 2.0;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          let segOpen = false;
          let lastFx = padL;
          let lastFy = plotTop + plotH / 2;
          let drewAny = false;
          for (let i = 0; i < pts.length; i++) {
            const fVal = pts[i].estFreqHz;
            if (fVal === null || !Number.isFinite(fVal)) {
              segOpen = false;
              continue;
            }
            const x = xOfT(pts[i].tMs);
            const y = yOf(fVal, fAxis);
            if (!segOpen) {
              ctx.moveTo(x, y);
              segOpen = true;
            } else {
              ctx.lineTo(x, y);
            }
            lastFx = x;
            lastFy = y;
            drewAny = true;
          }
          ctx.stroke();
          if (drewAny) {
            ctx.fillStyle = colF;
            ctx.beginPath();
            ctx.arc(lastFx, lastFy, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // Draw prominent red vertical markers wherever a stream gap/drop occurred
        const colErr = getVar('--status-error', '#ef4444');
        for (const p of pts) {
          if (p.droppedSamples > 0) {
            const gx = xOfT(p.tMs);
            if (gx >= padL && gx <= W - padR) {
              ctx.save();
              ctx.strokeStyle = colErr;
              ctx.lineWidth = 1.5;
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              ctx.moveTo(gx, plotTop);
              ctx.lineTo(gx, plotTop + plotH);
              ctx.stroke();
              ctx.fillStyle = colErr;
              ctx.textAlign = gx > W - padR - 42 ? 'right' : 'left';
              ctx.textBaseline = 'top';
              ctx.fillText(`GAP +${p.droppedSamples}`, gx + (gx > W - padR - 42 ? -3 : 3), plotTop + 4);
              ctx.restore();
            }
          }
        }
        ctx.restore();

        // Smart axis assignment for V, I, P, and F
        const showPNow = rollShowP && !adcMillivolts;
        let freqAxisPlaced = false;
        if (showV) {
          drawYAxisLabels(plotTop, plotH, vAxis, 'left', vUnit, colV);
        } else if (rollShowF) {
          drawYAxisLabels(plotTop, plotH, fAxis, 'left', 'Hz', colF);
          freqAxisPlaced = true;
        } else {
          drawYAxisLabels(plotTop, plotH, vAxis, 'left', vUnit, textMuted);
        }

        if (showI) {
          drawYAxisLabels(plotTop, plotH, iAxis, 'right', iUnit, colI);
          if (showPNow) {
            drawYAxisLabels(plotTop, plotH, pAxis, 'right-outer', 'W', colP);
          } else if (rollShowF && !freqAxisPlaced) {
            drawYAxisLabels(plotTop, plotH, fAxis, 'right-outer', 'Hz', colF);
            freqAxisPlaced = true;
          }
        } else if (showPNow) {
          drawYAxisLabels(plotTop, plotH, pAxis, 'right', 'W', colP);
          if (rollShowF && !freqAxisPlaced) {
            drawYAxisLabels(plotTop, plotH, fAxis, 'right-outer', 'Hz', colF);
            freqAxisPlaced = true;
          }
        } else if (rollShowF && !freqAxisPlaced) {
          drawYAxisLabels(plotTop, plotH, fAxis, 'right', 'Hz', colF);
          freqAxisPlaced = true;
        } else {
          drawYAxisLabels(plotTop, plotH, iAxis, 'right', iUnit, textMuted);
        }

        // If all 4 traces (V, I, P, F) are enabled simultaneously, show crisp top-right F scale badge
        if (rollShowF && !freqAxisPlaced) {
          ctx.save();
          ctx.fillStyle = colF;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'top';
          ctx.fillText(
            `F: ${fAxis.min.toFixed(2)}–${fAxis.max.toFixed(2)} Hz (${formatAxisTick(fAxis.step, fAxis.step, 'Hz/div')})`,
            W - padR - 6,
            plotTop + 5,
          );
          ctx.restore();
        }
        drawXTickLabels(plotTop, plotH, xItems);

        const aggLbl = `${trendIntervalMs >= 1000 ? `${trendIntervalMs / 1000}s` : `${trendIntervalMs}ms`} ${trendCycleLock ? 'CYC' : 'FIX'}`;
        let rollCursor =
          `Rolling ${isZoomedTrend ? formatSpanSec(winMs / 1000) : rollWindowSec >= 120 ? `${rollWindowSec / 60}m` : `${rollWindowSec}s`} (${aggLbl}) · ` +
          `${showV ? formatAxisTick(vAxis.step, vAxis.step, `${vUnit}/div`) : ''}` +
          `${showV && showI ? ' · ' : ''}${showI ? formatAxisTick(iAxis.step, iAxis.step, `${iUnit}/div`) : ''}` +
          `${showPNow ? ` · ${formatAxisTick(pAxis.step, pAxis.step, 'W/div')}` : ''}` +
          `${rollShowF ? ` · ${formatAxisTick(fAxis.step, fAxis.step, 'Hz/div')}` : ''} · ${pts.length} pts`;

        if (dragSel && dragSel.target === 'wave') {
          const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
          const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
          const dtSec = Math.max(0, ((hi - lo) * winMs) / 1000);
          const spanLbl = formatSpanSec(dtSec);
          drawDragSelection(plotTop, plotH, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
          const agoLSec = Math.max(0, (tNow - (tStart + lo * winMs)) / 1000);
          const agoRSec = Math.max(0, (tNow - (tStart + hi * winMs)) / 1000);
          rollCursor = `Zoom X: -${agoLSec.toFixed(2)}s → -${agoRSec.toFixed(2)}s (Δ ${spanLbl}) · Release to zoom · Esc to cancel`;
        } else if (!dragSel && hover && hover.yFrac * H >= plotTop && hover.yFrac * H <= plotTop + plotH) {
          const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
          const targetT = tStart + ((hx - padL) / pw) * winMs;
          let best = pts[0];
          let bestDiff = Math.abs(best.tMs - targetT);
          for (let i = 1; i < pts.length; i++) {
            const d = Math.abs(pts[i].tMs - targetT);
            if (d < bestDiff) {
              best = pts[i];
              bestDiff = d;
            }
          }
          const bx = Math.max(padL, Math.min(W - padR, xOfT(best.tMs)));
          ctx.save();
          ctx.strokeStyle = textPrim;
          ctx.globalAlpha = 0.45;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(bx, plotTop);
          ctx.lineTo(bx, plotTop + plotH);
          ctx.stroke();
          ctx.restore();

          if (showV) {
            ctx.fillStyle = colV;
            ctx.beginPath();
            ctx.arc(bx, yOf(getV(best), vAxis), 4, 0, Math.PI * 2);
            ctx.fill();
          }
          if (showI) {
            ctx.fillStyle = colI;
            ctx.beginPath();
            ctx.arc(bx, yOf(getI(best), iAxis), 4, 0, Math.PI * 2);
            ctx.fill();
          }
          if (rollShowP && !adcMillivolts) {
            ctx.fillStyle = colP;
            ctx.beginPath();
            ctx.arc(bx, yOf(getP(best), pAxis), 4, 0, Math.PI * 2);
            ctx.fill();
          }
          if (rollShowF && best.estFreqHz !== null && Number.isFinite(best.estFreqHz)) {
            ctx.fillStyle = colF;
            ctx.beginPath();
            ctx.arc(bx, yOf(best.estFreqHz, fAxis), 4, 0, Math.PI * 2);
            ctx.fill();
          }

          const ago = Math.max(0, (tNow - best.tMs) / 1000);
          const cycTag = best.cycleLocked && best.cycles ? `${best.cycles} cyc · ` : '';
          const timeLbl = absTimeAxis ? formatWallClock(best.tMs, winMs / 1000) : `-${ago.toFixed(2)}s`;
          rollCursor =
            `${timeLbl} · ${cycTag}V=${getV(best).toFixed(adcMillivolts ? 2 : 1)} ${vUnit} · ` +
            `I=${getI(best).toFixed(adcMillivolts ? 2 : 3)} ${iUnit} · ` +
            `P=${best.realPowerW.toFixed(1)} W · PF=${best.powerFactor.toFixed(2)} · ` +
            `${best.estFreqHz !== null ? `F=${best.estFreqHz.toFixed(3)} Hz · ` : ''}RTT ${best.transferMs.toFixed(0)} ms`;
        }

        if (rollShowFft) {
          const fftCur = renderFftPane(fftV, fftI, fftFsHz, rollFftTop, rollFftH, vUnitRoll, iUnitRoll);
          if (fftCur) rollCursor = fftCur;
        }

        setCursorInfo(rollCursor);
        return;
      }

      // ── ROLLING WAVEFORM TAPE SUB-MODE (Uint16 slab ring + pyramid) ──
      if (!rollWave || rollWave.length < 2) {
        drawNiceGrid(plotTop, plotH, 4);
        if (rollShowFft) {
          renderFftPane(null, null, fsHz, rollFftTop, rollFftH, vUnitRoll, iUnitRoll);
        }
        setCursorInfo('Rolling waveform tape ready — start LIVE to stream continuous waveforms');
        return;
      }

      const ring = rollWave.ring;
      const ringLen = ring.length;
      const wFs = ring.sampleRateHz || 20000;

      const targetWinPts = Math.max(2, Math.round((wFs * rollWaveWindowMs) / 1000));
      const winLen = Math.min(ringLen, targetWinPts);
      const winBase = ringLen - winLen; // logical offset from oldest retained sample
      const idx0 = Math.max(0, Math.floor(zoom.start * (winLen - 1)));
      const idx1 = Math.min(winLen - 1, Math.max(idx0 + 1, Math.ceil(zoom.end * (winLen - 1))));
      const visCount = idx1 - idx0 + 1;
      const baseLog = winBase + idx0;

      // Non-destructive on-the-fly soft filtering on the contiguous visible slice (+ 256-sample margins)
      const filtLimit = liveRunning ? 65_536 : 250_000;
      const canFilterSlice = filterCfg.enabled && visCount <= filtLimit;
      const skippedLiveFilt = filterCfg.enabled && !canFilterSlice;
      let decodedV: Float64Array | null = null;
      let decodedI: Float64Array | null = null;
      if (canFilterSlice) {
        const fc = rollWaveFiltCacheRef.current;
        const startSampleId = ring.oldestSampleId + baseLog;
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
          const padLft = Math.min(256, baseLog);
          const padRgt = Math.min(256, ringLen - (baseLog + visCount));
          const rawSlice = ring.copySlice(baseLog - padLft, visCount + padLft + padRgt, adcMillivolts);
          const filtered = applySoftFilterArrays(rawSlice.v, rawSlice.i, wFs, filterCfg);
          decodedV = filtered.v.subarray(padLft, padLft + visCount);
          decodedI = filtered.i.subarray(padLft, padLft + visCount);
          rollWaveFiltCacheRef.current = {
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
        const rawSlice = ring.copySlice(baseLog, visCount, adcMillivolts);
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
            const sp = ring.getSampleAt(baseLog + k, adcMillivolts);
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
        const mm = ring.getMinMaxRange(baseLog, visCount, adcMillivolts);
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

      const tLeftAgoMs = -((winLen - 1 - idx0) / wFs) * 1000;
      const tRightAgoMs = -((winLen - 1 - idx1) / wFs) * 1000;
      const rollWaveLatestMs = rollWave.latestTimeMs || Date.now();
      const visDurSecWave = Math.max(1e-6, (tRightAgoMs - tLeftAgoMs) * 1e-3);
      const useSec = tRightAgoMs - tLeftAgoMs >= 900;
      const xScale = useSec ? 1e-3 : 1;
      const xUnit = useSec ? 's' : 'ms';
      const xTicks = computeNiceXTicks(tLeftAgoMs * xScale, tRightAgoMs * xScale, 5);
      const xSpan = Math.max(1e-6, (tRightAgoMs - tLeftAgoMs) * xScale);
      const xItems = absTimeAxis
        ? Array.from({ length: 6 }, (_, i) => {
            const frac = i / 5;
            const tMs = rollWaveLatestMs + tLeftAgoMs + frac * (tRightAgoMs - tLeftAgoMs);
            return { frac, label: formatWallClock(tMs, visDurSecWave) };
          })
        : xTicks.ticks.map((v) => ({
            frac: (v - tLeftAgoMs * xScale) / xSpan,
            label: Math.abs(v) < xTicks.step * 1e-6 ? 'NOW' : formatAxisTick(v, xTicks.step, xUnit),
          }));

      drawNiceGrid(plotTop, plotH, vAxis.divCount, xItems.map((x) => x.frac));
      drawZeroLine(plotTop, plotH, vAxis);

      const yOf = (val: number, ax: AxisScale) => plotTop + plotH * (1 - (val - ax.min) / (ax.max - ax.min));

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, plotTop, pw, plotH);
      ctx.clip();

      if (decodedV && decodedI) {
        const drawArr = (arr: Float64Array, dc: number, ax: AxisScale, color: string, lw: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.beginPath();
          if (visCount <= pw * 2) {
            for (let k = 0; k < visCount; k++) {
              const x = padL + (k / Math.max(1, visCount - 1)) * pw;
              const y = yOf(arr[k] - dc, ax);
              if (k === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
          } else {
            for (let px = 0; px < pw; px++) {
              const a = Math.floor((px / pw) * visCount);
              const b = Math.min(visCount - 1, Math.floor(((px + 1) / pw) * visCount));
              let lo = Infinity;
              let hi = -Infinity;
              for (let k = a; k <= b; k++) {
                const v = arr[k] - dc;
                if (v < lo) lo = v;
                if (v > hi) hi = v;
              }
              const x = padL + px + 0.5;
              ctx.moveTo(x, yOf(hi, ax));
              ctx.lineTo(x, yOf(lo, ax));
            }
          }
          ctx.stroke();
        };
        if (showV) drawArr(decodedV, vMean, vAxis, colV, 1.5);
        if (showI) drawArr(decodedI, iMean, iAxis, colI, 1.4);
      } else {
        const buckets = ring.getPixelBuckets(baseLog, visCount, pw, adcMillivolts);
        const drawBuckets = (loArr: Float32Array, hiArr: Float32Array, dc: number, ax: AxisScale, color: string, lw: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.beginPath();
          for (let px = 0; px < loArr.length; px++) {
            const x = padL + px + 0.5;
            ctx.moveTo(x, yOf(hiArr[px] - dc, ax));
            ctx.lineTo(x, yOf(loArr[px] - dc, ax));
          }
          ctx.stroke();
        };
        if (showV) drawBuckets(buckets.vLo, buckets.vHi, vMean, vAxis, colV, 1.5);
        if (showI) drawBuckets(buckets.iLo, buckets.iHi, iMean, iAxis, colI, 1.4);
      }

      if (ring.gapSampleIds.length > 0) {
        const colErr = getVar('--status-error', '#ef4444');
        const visStartSampleId = ring.oldestSampleId + baseLog;
        const visEndSampleId = visStartSampleId + visCount - 1;
        for (const gId of ring.gapSampleIds) {
          if (gId < visStartSampleId || gId > visEndSampleId) continue;
          const gx = padL + ((gId - visStartSampleId) / Math.max(1, visCount - 1)) * pw;
          ctx.save();
          ctx.strokeStyle = colErr;
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(gx, plotTop);
          ctx.lineTo(gx, plotTop + plotH);
          ctx.stroke();
          ctx.fillStyle = colErr;
          ctx.textAlign = gx > W - padR - 36 ? 'right' : 'left';
          ctx.textBaseline = 'top';
          ctx.fillText('GAP', gx + (gx > W - padR - 36 ? -3 : 3), plotTop + 4);
          ctx.restore();
        }
      }
      ctx.restore();

      const vUnit = adcMillivolts ? 'mV' : 'V';
      const iUnit = adcMillivolts ? 'mV' : 'A';
      drawYAxisLabels(plotTop, plotH, vAxis, 'left', vUnit, showV ? colV : textMuted);
      drawYAxisLabels(plotTop, plotH, iAxis, 'right', iUnit, showI ? colI : textMuted);
      drawXTickLabels(plotTop, plotH, xItems);

      const winLbl = rollWaveWindowMs >= 1000 ? `${rollWaveWindowMs / 1000}s` : `${rollWaveWindowMs}ms`;
      let waveCursor =
        `Rolling waveform (${winLbl}${skippedLiveFilt ? (liveRunning ? ', raw >65k live' : ', raw >250k') : ''}) · ` +
        `${formatAxisTick(vAxis.step, vAxis.step, `${vUnit}/div`)} · ` +
        `${visCount.toLocaleString()} / ${ringLen.toLocaleString()} pts @ ${(wFs / 1000).toFixed(1)} kSPS`;

      if (dragSel && dragSel.target === 'wave') {
        const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
        const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
        const visDurSec = (tRightAgoMs - tLeftAgoMs) * 1e-3;
        const dtSec = Math.max(0, (hi - lo) * visDurSec);
        const spanLbl = formatSpanSec(dtSec);
        drawDragSelection(plotTop, plotH, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
        const selLMs = tLeftAgoMs + lo * (tRightAgoMs - tLeftAgoMs);
        const selRMs = tLeftAgoMs + hi * (tRightAgoMs - tLeftAgoMs);
        const fmtAgo = (ms: number) => (Math.abs(ms) >= 1000 ? `${(ms / 1000).toFixed(3)} s` : `${ms.toFixed(2)} ms`);
        waveCursor = `Zoom X: ${fmtAgo(selLMs)} → ${fmtAgo(selRMs)} (Δ ${spanLbl}) · Release to zoom · Esc to cancel`;
      } else if (!dragSel && hover && hover.yFrac * H >= plotTop && hover.yFrac * H <= plotTop + plotH) {
        const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
        const frac = (hx - padL) / pw;
        const kRel = Math.max(0, Math.min(visCount - 1, Math.round(frac * (visCount - 1))));
        const rawPt = ring.getSampleAt(baseLog + kRel, adcMillivolts);
        const vRawVal = decodedV ? decodedV[kRel] : rawPt.v;
        const iRawVal = decodedI ? decodedI[kRel] : rawPt.i;
        const vVal = vRawVal - vMean;
        const iVal = iRawVal - iMean;

        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, plotTop);
        ctx.lineTo(hx, plotTop + plotH);
        ctx.stroke();
        ctx.restore();

        if (showV) {
          ctx.fillStyle = colV;
          ctx.beginPath();
          ctx.arc(hx, yOf(vVal, vAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (showI) {
          ctx.fillStyle = colI;
          ctx.beginPath();
          ctx.arc(hx, yOf(iVal, iAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        const agoMs = ((winLen - 1 - (idx0 + kRel)) / wFs) * 1000;
        const tStr = absTimeAxis
          ? formatWallClock(rollWaveLatestMs - agoMs, visDurSecWave, true)
          : agoMs >= 1000
            ? `-${(agoMs / 1000).toFixed(4)} s`
            : `-${agoMs.toFixed(3)} ms`;
        const pW = adcMillivolts ? rawPt.vVolts * rawPt.iAmps : vRawVal * iRawVal;
        waveCursor = `${tStr} · V=${vVal.toFixed(2)} ${vUnit} · I=${iVal.toFixed(4)} ${iUnit} · P=${pW.toFixed(2)} W`;
      }

      if (rollShowFft) {
        const fftCur = renderFftPane(fftV, fftI, fftFsHz, rollFftTop, rollFftH, vUnit, iUnit);
        if (fftCur) waveCursor = fftCur;
      }
      setCursorInfo(waveCursor);
      return;
    }

    // ── LONG-DURATION RECORDER MODE (OVERVIEW TREND + FULL RAW WAVEFORM) ──
    if (viewMode === 'rec') {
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
        setCursorInfo('Long-duration recorder ready — click ● REC to record minutes/hours of full-rate raw waveforms');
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

      // 1) TOP PANE: OVERVIEW TREND (independent scroll zoom & MMB pan, OR locked 1:1 to Raw Waveform X)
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
        const ovDivs = 5;
        for (let i = 0; i <= ovDivs; i++) {
          const f = i / ovDivs;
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
        const ovDivs = 6;
        for (let i = 0; i <= ovDivs; i++) {
          const f = i / ovDivs;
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
      if (rollShowP && !adcMillivolts) drawOvLine(getOvP, ovPAxis, colP, 1.5);
      if (showV) drawOvLine(getOvV, ovVAxis, colV, 1.6);
      if (showI) drawOvLine(getOvI, ovIAxis, colI, 1.6);

      // Highlight current raw-waveform viewport bracket on the overview timeline (hidden when locked 1:1)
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
      drawYAxisLabels(ovTop, ovH, ovIAxis, 'right', iUnit, showI ? colI : textMuted);
      drawXTickLabels(ovTop, ovH, ovXItems);

      ctx.save();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(
        recSyncOverview
          ? `OVERVIEW TREND (LOCKED X) · ${fmtElapsed(ovStartSec)} → ${fmtElapsed(ovEndSec)} (Δ ${formatDurationSec(ovDurSec)}) · ${recHistory.length.toLocaleString()} pts`
          : isOvZoomed
            ? `OVERVIEW TREND · ${fmtElapsed(ovStartSec)} → ${fmtElapsed(ovEndSec)} (Δ ${formatDurationSec(ovDurSec)}) · Wheel zoom · MMB pan · Drag to jump raw`
            : `OVERVIEW TREND · ${formatDurationSec(totalDurSec)} (${recHistory.length.toLocaleString()} pts) · Wheel zoom · MMB pan · Drag to jump raw`,
        padL + 6,
        ovTop + 4,
      );
      ctx.restore();

      // 2) BOTTOM/MIDDLE PANE: FULL-RESOLUTION RAW WAVEFORM
      const idx0 = Math.max(0, Math.min(ringLen - 2, Math.round(recZoom.start * (ringLen - 1))));
      const idx1 = Math.min(ringLen - 1, Math.max(idx0 + 1, Math.round(recZoom.end * (ringLen - 1))));
      const visCount = idx1 - idx0 + 1;

      const filtLimit = liveRunning && !recViewportFixed ? 65_536 : 250_000;
      const canFilterSlice = filterCfg.enabled && visCount <= filtLimit;
      const skippedLiveFilt = filterCfg.enabled && !canFilterSlice;
      let decodedV: Float64Array | null = null;
      let decodedI: Float64Array | null = null;
      if (canFilterSlice) {
        const fc = rollWaveFiltCacheRef.current;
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
          rollWaveFiltCacheRef.current = {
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

      if (decodedV && decodedI) {
        const drawArr = (arr: Float64Array, dc: number, ax: AxisScale, color: string, lw: number) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.beginPath();
          if (visCount <= pw * 2) {
            for (let k = 0; k < visCount; k++) {
              const x = padL + (k / Math.max(1, visCount - 1)) * pw;
              const y = yOfW(arr[k] - dc, ax);
              if (k === 0) ctx.moveTo(x, y);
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

      if (ring.gapSampleIds.length > 0) {
        const colErr = getVar('--status-error', '#ef4444');
        const visStartId = ring.oldestSampleId + idx0;
        const visEndId = visStartId + visCount - 1;
        for (const gId of ring.gapSampleIds) {
          if (gId < visStartId || gId > visEndId) continue;
          const gx = padL + ((gId - visStartId) / Math.max(1, visCount - 1)) * pw;
          ctx.save();
          ctx.strokeStyle = colErr;
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(gx, waveTop);
          ctx.lineTo(gx, waveTop + waveH);
          ctx.stroke();
          ctx.fillStyle = colErr;
          ctx.textAlign = gx > W - padR - 36 ? 'right' : 'left';
          ctx.textBaseline = 'top';
          ctx.fillText('GAP', gx + (gx > W - padR - 36 ? -3 : 3), waveTop + 4);
          ctx.restore();
        }
      }
      ctx.restore();

      drawYAxisLabels(waveTop, waveH, vAxis, 'left', vUnit, showV ? colV : textMuted);
      drawYAxisLabels(waveTop, waveH, iAxis, 'right', iUnit, showI ? colI : textMuted);
      drawXTickLabels(waveTop, waveH, xItems);

      ctx.save();
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(
        `RAW WAVEFORM${recViewportFixed ? (liveRunning ? ' [📌 FIXED · REC LIVE]' : ' [📌 FIXED]') : liveRunning ? ' [▶ ROLLING]' : ''} · ${fmtElapsed(t0S)} → ${fmtElapsed(t1S)} (Δ ${formatDurationSec(durS)} · ${visCount.toLocaleString()} pts${skippedLiveFilt ? (liveRunning && !recViewportFixed ? ' · raw >65k live' : ' · raw >250k') : filterCfg.enabled ? ' · FLT ON' : ''})`,
        padL + 6,
        waveTop + 4,
      );
      ctx.restore();

      let recCursor =
        `REC ${formatDurationSec(totalDurSec)} · Viewport ${formatDurationSec(durS)} (${visCount.toLocaleString()} / ${ringLen.toLocaleString()} pts) · ` +
        `Drag Overview to jump · Drag Raw Wave to zoom X · Shift+drag to pan`;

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
      return;
    }

    if (!dataset || !vSeries || !iSeries) {
      drawNiceGrid(14, H - 36, 4);
      setCursorInfo('No waveform captured yet');
      return;
    }

    const vUnit = adcMillivolts ? 'mV' : 'V';
    const iUnit = adcMillivolts ? 'mV' : 'A';
    const vDc = acCoupling ? (adcMillivolts ? dataset.metrics.vAdcMeanMv : dataset.metrics.vDc) : 0;
    const iDc = acCoupling ? (adcMillivolts ? dataset.metrics.iAdcMeanMv : dataset.metrics.iDc) : 0;

    const showTime = viewMode === 'time' || viewMode === 'split';
    const showFft = viewMode === 'fft' || viewMode === 'split';
    const timeTop = 14;
    const timeH = viewMode === 'split' ? Math.floor((H - 58) * 0.57) : H - 38;
    const fftTop = viewMode === 'split' ? timeTop + timeH + 28 : 14;
    const fftH = viewMode === 'split' ? H - fftTop - 24 : H - 38;

    let nextCursor = `Window: ${((zoom.end - zoom.start) * 100).toFixed(0)}% · Drag to zoom X · Shift+drag to pan · Double-click to fit`;

    // ── TIME DOMAIN PLOT ──────────────────────────────────────────────
    if (showTime) {
      const n = vSeries.length;
      const idx0 = Math.max(0, Math.floor(zoom.start * (n - 1)));
      const idx1 = Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(zoom.end * (n - 1))));
      const visCount = idx1 - idx0 + 1;

      const [vRawMin, vRawMax] = seriesMinMax(vSeries, idx0, idx1, vDc);
      const [iRawMin, iRawMax] = seriesMinMax(iSeries, idx0, idx1, iDc);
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

      // Clean 1-2-5 time X-axis ticks (ms / µs) or absolute wall-clock timestamps
      const t0S = idx0 / fsHz;
      const t1S = idx1 / fsHz;
      const durS = Math.max(1e-9, t1S - t0S);
      const capStartMs = (dataset.timestampMs || Date.now()) - (n / fsHz) * 1000;
      const useMs = durS >= 0.002;
      const tScale = useMs ? 1e3 : 1e6;
      const tUnit = useMs ? 'ms' : 'µs';
      const xTicks = computeNiceXTicks(t0S * tScale, t1S * tScale, 5);
      const xItems = absTimeAxis
        ? Array.from({ length: 6 }, (_, i) => {
            const frac = i / 5;
            return { frac, label: formatWallClock(capStartMs + (t0S + frac * durS) * 1000, durS) };
          })
        : xTicks.ticks.map((v) => ({
            frac: (v - t0S * tScale) / Math.max(1e-9, (t1S - t0S) * tScale),
            label: formatAxisTick(v, xTicks.step, tUnit),
          }));

      drawNiceGrid(timeTop, timeH, vAxis.divCount, xItems.map((x) => x.frac));
      drawZeroLine(timeTop, timeH, vAxis);

      const yOf = (val: number, ax: AxisScale) => timeTop + timeH * (1 - (val - ax.min) / (ax.max - ax.min));

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, timeTop, pw, timeH);
      ctx.clip();

      const drawTrace = (
        arr: Float64Array,
        dc: number,
        ax: AxisScale,
        color: string,
        lineWidth: number,
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        if (visCount <= pw * 2) {
          for (let k = idx0; k <= idx1; k++) {
            const x = padL + ((k - idx0) / Math.max(1, visCount - 1)) * pw;
            const y = yOf(arr[k] - dc, ax);
            if (k === idx0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        } else {
          for (let px = 0; px < pw; px++) {
            const a = idx0 + Math.floor((px / pw) * visCount);
            const b = Math.min(idx1, idx0 + Math.floor(((px + 1) / pw) * visCount));
            let lo = Infinity;
            let hi = -Infinity;
            for (let k = a; k <= b; k++) {
              const v = arr[k] - dc;
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            const x = padL + px + 0.5;
            ctx.moveTo(x, yOf(hi, ax));
            ctx.lineTo(x, yOf(lo, ax));
          }
        }
        ctx.stroke();
      };

      let timePAxis: AxisScale | null = null;
      if (showP && !adcMillivolts) {
        const pArr = new Float64Array(visCount);
        for (let k = 0; k < visCount; k++) {
          pArr[k] = (dataset.vVolts[idx0 + k] - vDc) * (dataset.iAmps[idx0 + k] - iDc);
        }
        const [pMin, pMax] = seriesMinMax(pArr, 0, visCount - 1, 0);
        timePAxis = computeNiceYAxis(pMin, pMax, yScaleMode === 'lock' ? 'sym' : yScaleMode, {
          forcedDivCount: vAxis.divCount,
          minHalfSpan: 0.5,
        });
        ctx.save();
        ctx.globalAlpha = 0.72;
        drawTrace(pArr, 0, timePAxis, colP, 1.35);
        ctx.restore();
      }
      if (showV) drawTrace(vSeries, vDc, vAxis, colV, 1.6);
      if (showI) drawTrace(iSeries, iDc, iAxis, colI, 1.5);
      ctx.restore();

      drawYAxisLabels(timeTop, timeH, vAxis, 'left', vUnit, showV ? colV : textMuted);
      if (showI) {
        drawYAxisLabels(timeTop, timeH, iAxis, 'right', iUnit, colI);
        if (timePAxis) {
          drawYAxisLabels(timeTop, timeH, timePAxis, 'right-outer', 'W', colP);
        }
      } else if (timePAxis) {
        drawYAxisLabels(timeTop, timeH, timePAxis, 'right', 'W', colP);
      } else {
        drawYAxisLabels(timeTop, timeH, iAxis, 'right', iUnit, textMuted);
      }
      drawXTickLabels(timeTop, timeH, xItems);

      nextCursor =
        `${formatAxisTick(vAxis.step, vAxis.step, `${vUnit}/div`)} · ` +
        `${formatAxisTick(iAxis.step, iAxis.step, `${iUnit}/div`)}` +
        `${timePAxis ? ` · ${formatAxisTick(timePAxis.step, timePAxis.step, 'W/div')}` : ''} · ` +
        `${formatAxisTick(xTicks.step, xTicks.step, `${tUnit}/div`)}`;

      if (dragSel && dragSel.target === 'wave') {
        const lo = Math.min(dragSel.x0Frac, dragSel.x1Frac);
        const hi = Math.max(dragSel.x0Frac, dragSel.x1Frac);
        const dtSec = Math.max(0, (hi - lo) * durS);
        const spanLbl = formatSpanSec(dtSec);
        drawDragSelection(timeTop, timeH, dragSel.x0Frac, dragSel.x1Frac, spanLbl);
        const selT0 = t0S + lo * durS;
        const selT1 = t0S + hi * durS;
        const fmtT = (s: number) => (useMs ? `${(s * 1000).toFixed(3)} ms` : `${(s * 1e6).toFixed(1)} µs`);
        nextCursor = `Zoom X: ${fmtT(selT0)} → ${fmtT(selT1)} (Δ ${spanLbl}) · Release to zoom · Esc to cancel`;
      } else if (!dragSel && hover && hover.yFrac * H >= timeTop && hover.yFrac * H <= timeTop + timeH) {
        const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
        const frac = (hx - padL) / pw;
        const k = Math.max(idx0, Math.min(idx1, Math.round(idx0 + frac * (idx1 - idx0))));
        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, timeTop);
        ctx.lineTo(hx, timeTop + timeH);
        ctx.stroke();
        ctx.restore();

        const vVal = vSeries[k] - vDc;
        const iVal = iSeries[k] - iDc;
        if (showV) {
          ctx.fillStyle = colV;
          ctx.beginPath();
          ctx.arc(hx, yOf(vVal, vAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (showI) {
          ctx.fillStyle = colI;
          ctx.beginPath();
          ctx.arc(hx, yOf(iVal, iAxis), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        const tS = k / fsHz;
        const tStr = absTimeAxis
          ? formatWallClock(capStartMs + tS * 1000, durS, true)
          : useMs
            ? `${(tS * 1000).toFixed(3)} ms`
            : `${(tS * 1e6).toFixed(1)} µs`;
        const pW = dataset.vVolts[k] * dataset.iAmps[k];
        nextCursor = `Sample #${k} (${tStr}) · V=${vVal.toFixed(3)} ${vUnit} · I=${iVal.toFixed(4)} ${iUnit} · P=${pW.toFixed(2)} W`;
      }
    }

    // ── FFT SPECTRUM PLOT ─────────────────────────────────────────────
    if (showFft) {
      const fftCur = renderFftPane(fftV, fftI, fftFsHz, fftTop, fftH, vUnit, iUnit);
      if (fftCur) nextCursor = fftCur;
    }

    setCursorInfo(nextCursor);
  }, [
    dataset,
    vSeries,
    iSeries,
    fftV,
    fftI,
    fftFsHz,
    fftSourceLabel,
    fftEmptyReason,
    fsHz,
    viewMode,
    rollHistory,
    rollWave,
    recHistory,
    recWave,
    recZoom,
    recOvZoom,
    recShowFft,
    recSyncOverview,
    recViewportFixed,
    rollSubMode,
    rollWindowSec,
    rollWaveWindowMs,
    rollWaveMaxSec,
    trendIntervalMs,
    trendCycleLock,
    rollClockMs,
    rollShowP,
    rollShowF,
    rollShowFft,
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
    zoom,
    fftZoom,
    hover,
    dragSel,
    sizeTick,
    themeKey,
  ]);

  const curPowerActive =
    !adcMillivolts &&
    ((viewMode === 'roll' && rollSubMode === 'trend' && rollShowP) ||
      ((viewMode === 'time' || viewMode === 'split') && showP));
  const curFreqOuter =
    viewMode === 'roll' &&
    rollSubMode === 'trend' &&
    rollShowF &&
    showV &&
    ((showI && !curPowerActive) || (!showI && curPowerActive));
  const curPadR = (curPowerActive && showI) || curFreqOuter ? 132 : 66;

  // Compute dynamic minimum X-zoom span so you can zoom all the way down to ~24 individual samples
  // (e.g. ~300 µs inside a 5-second or 1-hour capture at 80 kSPS!)
  const activeWaveSamples =
    viewMode === 'rec' && recWave
      ? Math.max(64, recWave.length)
      : viewMode === 'roll' && rollSubMode === 'wave' && rollWave
        ? Math.min(rollWave.length, Math.max(64, Math.round((rollWave.sampleRateHz * rollWaveWindowMs) / 1000)))
        : dataset?.header.sampleCount ?? 4096;
  const waveMinSpan =
    viewMode === 'roll' && rollSubMode === 'trend'
      ? Math.max(0.002, 0.2 / Math.max(1, rollWindowSec))
      : Math.max(1e-8, 24 / Math.max(64, activeWaveSamples));
  const ovMinSpan = Math.max(1e-4, 0.5 / Math.max(1, recWave?.durationSec ?? 10));
  const fftMinSpan = Math.max(0.002, 16 / Math.max(64, fftV?.freqsHz.length ?? 4096));

  const resolveDragTarget = (clientY: number, rect: DOMRect): 'overview' | 'wave' | 'fft' => {
    const yFrac = (clientY - rect.top) / Math.max(1, rect.height);
    if (viewMode === 'rec') {
      if (recShowFft) {
        if (yFrac <= 0.27) return 'overview';
        return yFrac > 0.7 ? 'fft' : 'wave';
      }
      return yFrac <= 0.36 ? 'overview' : 'wave';
    }
    if (viewMode === 'fft') return 'fft';
    const hasSplitFft = viewMode === 'split' || (viewMode === 'roll' && rollShowFft);
    if (hasSplitFft && yFrac > 0.57) return 'fft';
    return 'wave';
  };

  const canZoomTarget = (target: 'overview' | 'wave' | 'fft'): boolean => {
    if (target === 'overview') return viewMode === 'rec';
    if (target === 'fft') {
      return viewMode === 'fft' || viewMode === 'split' || (viewMode === 'roll' && rollShowFft) || (viewMode === 'rec' && recShowFft);
    }
    return viewMode !== 'fft';
  };

  const clientXToPlotFrac = (clientX: number, rect: DOMRect): number => {
    const plotW = Math.max(1, rect.width - 66 - curPadR);
    return Math.max(0, Math.min(1, (clientX - rect.left - 66) / plotW));
  };

  const setActiveWaveZoom = (next: { start: number; end: number } | ((prev: { start: number; end: number }) => { start: number; end: number })) => {
    if (viewMode === 'rec') onChangeRecZoom(next);
    else setZoom(next);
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
    else if (d.target === 'overview') onChangeRecZoom(next);
    else setActiveWaveZoom(next);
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
      } else setActiveWaveZoom(next);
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
    if (!canZoomTarget(target)) return;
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
          : viewMode === 'rec'
            ? onChangeRecZoom
            : setZoom;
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
    if (!canZoomTarget(target)) return;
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
            : viewMode === 'rec'
              ? recZoom
              : zoom,
    };
    if (mode === 'pan') {
      setIsPanning(true);
      setDragSel(null);
    } else {
      setDragSel(null);
    }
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
    const targetFft = viewMode === 'fft';
    const minSpan = targetFft ? fftMinSpan : waveMinSpan;
    const setter = targetFft ? setFftZoom : viewMode === 'rec' ? onChangeRecZoom : setZoom;
    setter((z) => {
      const mid = (z.start + z.end) / 2;
      const nextSpan = Math.max(minSpan, Math.min(1, (z.end - z.start) * factor));
      const s = Math.max(0, mid - nextSpan / 2);
      const en = Math.min(1, s + nextSpan);
      return { start: en - nextSpan < 0 ? 0 : en - nextSpan, end: en };
    });
  };

  const resetAllZoom = () => {
    if (viewMode === 'rec') {
      onResetRecZoom();
      setRecOvZoom({ start: 0, end: 1 });
    } else {
      setZoom({ start: 0, end: 1 });
    }
    setFftZoom({ start: 0, end: 1 });
  };

  return (
    <section className="instrument-panel graph-panel" aria-label="Realtime waveform and FFT graph">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>
            {viewMode === 'time'
              ? 'REALTIME WAVEFORM'
              : viewMode === 'fft'
                ? 'FFT SPECTRUM'
                : viewMode === 'rec'
                  ? recShowFft
                    ? 'LONG-DURATION RECORDER + FFT'
                    : 'LONG-DURATION RECORDER'
                  : viewMode === 'roll'
                    ? rollSubMode === 'trend'
                      ? rollShowFft
                        ? 'ROLLING STRIP-CHART + LIVE FFT'
                        : 'ROLLING STRIP-CHART'
                      : rollShowFft
                        ? 'ROLLING WAVEFORM + LIVE FFT'
                        : 'ROLLING WAVEFORM TAPE'
                    : 'WAVEFORM + FFT SPECTRUM'}
          </span>
          {viewMode === 'rec' ? (
            <>
              <span
                className={`gap-pill ${recTotalDrops > 0 ? 'alert' : liveRunning ? 'ok' : ''}`}
                title={
                  recTotalDrops > 0
                    ? `${recTotalDrops.toLocaleString()} dropped sample(s) across ${recGapEvents} event(s)`
                    : liveRunning
                      ? 'Gapless raw recording in progress (4 bytes/pair Uint16 slabs)'
                      : 'Recorder idle'
                }
              >
                {recTotalDrops > 0
                  ? `⚠ GAP: ${recTotalDrops.toLocaleString()} DROPS`
                  : liveRunning
                    ? '● RECORDING · 0 DROPS'
                    : recWave && recWave.length > 0
                      ? '■ RECORDED · 0 DROPS'
                      : 'READY'}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 400, opacity: 0.85 }}>
                {recWave && recWave.length > 0
                  ? `${formatDurationSec(recWave.durationSec)} · ${(recWave.bytesUsed / 1048576).toFixed(1)}/${recBudgetMb} MB · ${(recWave.sampleRateHz / 1000).toFixed(0)} kSPS`
                  : `Budget ${recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`}`}
              </span>
            </>
          ) : viewMode === 'roll' ? (
            <>
              <span
                className={`gap-pill ${streamTotalDrops > 0 ? 'alert' : streamGapless ? 'ok' : ''}`}
                title={
                  streamTotalDrops > 0
                    ? `${streamTotalDrops.toLocaleString()} sample(s) dropped across ${streamGapEvents} event(s) — click CLR to reset counter`
                    : streamGapless
                      ? 'Core-1 IRAM continuous stream verified gapless (0 dropped samples)'
                      : 'Waiting for continuous stream'
                }
              >
                {streamTotalDrops > 0
                  ? `⚠ GAP: ${streamTotalDrops.toLocaleString()} DROPS (${streamGapEvents})`
                  : streamGapless
                    ? '● GAPLESS · 0 DROPS'
                    : 'BURST'}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 400, opacity: 0.8 }}>
                {rollHz > 0 ? `${rollHz.toFixed(1)} chk/s` : 'IDLE'}
                {dataset ? ` · ${(fsHz / 1000).toFixed(1)} kSPS` : ''}
              </span>
            </>
          ) : (
            dataset && (
              <>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 400, opacity: 0.7 }}>
                  #{dataset.id} · {dataset.header.sampleCount.toLocaleString()} pts · {(fsHz / 1000).toFixed(1)} kSPS
                </span>
                {dataset.header.droppedSamples > 0 && (
                  <span className="gap-pill alert">
                    ⚠ GAP: {dataset.header.droppedSamples} DROPS
                  </span>
                )}
              </>
            )
          )}
        </div>

        <div className="instrument-controls">
          <button
            className={`btn ${liveRunning ? 'btn-stop' : 'btn-run'}`}
            disabled={!connected}
            onClick={onToggleLive}
            title={
              viewMode === 'rec'
                ? 'Start or stop long-duration raw waveform recording (Space)'
                : 'Start or stop continuous capture loop (Space)'
            }
          >
            {liveRunning ? '■ STOP' : viewMode === 'rec' ? '● REC' : '● LIVE'}
          </button>
          {viewMode !== 'rec' && (
            <button
              className="btn"
              disabled={!connected || busy}
              onClick={onSingleCapture}
              title="Acquire one capture block (S)"
            >
              SINGLE
            </button>
          )}

          <div className="seg-group" role="group" aria-label="Graph view">
            {(
              [
                { id: 'time', title: 'Single-shot / live oscilloscope time-domain waveform view' },
                { id: 'fft', title: 'Full-pane FFT frequency spectrum view (Hann-windowed RMS)' },
                { id: 'split', title: 'Split view: time-domain waveform above FFT spectrum' },
                { id: 'roll', title: 'Live rolling scope view (continuous waveform tape or RMS/Power trend)' },
                { id: 'rec', title: 'Dedicated long-duration raw waveform & trend recorder (minutes to hours)' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                className={`seg-btn ${viewMode === m.id ? 'active' : ''}`}
                onClick={() => onSetViewMode(m.id)}
                title={m.title}
              >
                {m.id.toUpperCase()}
              </button>
            ))}
          </div>

          {viewMode === 'rec' && (
            <>
              <div className="seg-group" role="group" aria-label="Recorder RAM budget and full policy">
                <select
                  className="seg-select"
                  value={recBudgetMb}
                  onChange={(e) => setRecBudgetMb(Number(e.target.value) as WaveBudgetMb)}
                  title="Maximum browser RAM allocated to raw 16-bit waveform slabs (4 bytes/sample pair)"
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
              <div className="seg-group" role="group" aria-label="Recorder trend interval and cycle lock">
                <select
                  className="seg-select"
                  value={trendIntervalMs}
                  onChange={(e) => setTrendIntervalMs(Number(e.target.value) as TrendIntervalMs)}
                  title="Overview trend aggregation interval"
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
                      ? 'Cycle-locked: integrates exact full AC voltage cycles (zero-crossing to zero-crossing) to eliminate partial-cycle RMS/power ripple'
                      : 'Fixed-time: integrates fixed millisecond intervals regardless of AC phase'
                  }
                >
                  {trendCycleLock ? 'CYC LOCK' : 'FIXED'}
                </button>
              </div>
              <div className="seg-group" role="group" aria-label="Recorder viewport tracking">
                <button
                  className={`seg-btn ${!recViewportFixed ? 'active' : ''}`}
                  onClick={() => onSetRecViewportFixed(false)}
                  title="Roll viewport with incoming live data (tracks the right edge while recording)"
                >
                  ▶ ROLL
                </button>
                <button
                  className={`seg-btn ${recViewportFixed ? 'active' : ''}`}
                  onClick={() => onSetRecViewportFixed(true)}
                  title="Pin viewport to a fixed section so you can inspect it while recording continues"
                >
                  📌 FIXED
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
                {recSyncOverview ? '🔒 SYNC X' : 'SYNC X'}
              </button>
              <button
                className={`btn ${recShowFft ? 'btn-active' : ''}`}
                onClick={() => setRecShowFft((v) => !v)}
                title="Toggle FFT spectrum pane below recorded raw waveform"
              >
                +FFT
              </button>
              <button
                className="btn"
                onClick={onClearRec}
                disabled={!recWave || recWave.length === 0}
                title="Clear recorded buffer and free browser RAM"
              >
                CLR
              </button>
            </>
          )}

          {viewMode === 'roll' && (
            <>
              <div className="seg-group" role="group" aria-label="Rolling sub-mode">
                <button
                  className={`seg-btn ${rollSubMode === 'trend' ? 'active' : ''}`}
                  onClick={() => {
                    setRollSubMode('trend');
                    setZoom({ start: 0, end: 1 });
                  }}
                  title="Scroll Vrms / Irms / Power strip-chart"
                >
                  TREND
                </button>
                <button
                  className={`seg-btn ${rollSubMode === 'wave' ? 'active' : ''}`}
                  onClick={() => {
                    setRollSubMode('wave');
                    setZoom({ start: 0, end: 1 });
                  }}
                  title="Scroll continuous stitched raw waveform tape"
                >
                  WAVE
                </button>
                <button
                  className={`seg-btn ${rollShowFft ? 'active' : ''}`}
                  onClick={() => setRollShowFft((v) => !v)}
                  title="Toggle live-updating FFT spectrum below rolling plot"
                >
                  +FFT
                </button>
              </div>
              {rollSubMode === 'trend' ? (
                <>
                  <div className="seg-group" role="group" aria-label="Rolling trend window">
                    {([10, 30, 60, 300] as const).map((sec) => (
                      <button
                        key={sec}
                        className={`seg-btn ${rollWindowSec === sec ? 'active' : ''}`}
                        onClick={() => {
                          setRollWindowSec(sec);
                          setZoom({ start: 0, end: 1 });
                        }}
                        title={`Show last ${sec >= 60 ? `${sec / 60} minute${sec > 60 ? 's' : ''}` : `${sec} seconds`} on the rolling trend chart`}
                      >
                        {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                      </button>
                    ))}
                  </div>
                  <div className="seg-group" role="group" aria-label="Trend aggregation interval and cycle lock">
                    <select
                      className="seg-select"
                      value={trendIntervalMs}
                      onChange={(e) => setTrendIntervalMs(Number(e.target.value) as TrendIntervalMs)}
                      title="Trend aggregation window (target duration per trend point)"
                      aria-label="Trend aggregation interval"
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
                          ? 'Cycle-locked: integrates exact full AC voltage cycles (zero-crossing to zero-crossing) to eliminate partial-cycle RMS/power ripple'
                          : 'Fixed-time: integrates fixed millisecond intervals regardless of AC phase'
                      }
                    >
                      {trendCycleLock ? 'CYC LOCK' : 'FIXED'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="seg-group" role="group" aria-label="Rolling waveform window">
                  {(() => {
                    const presets = getRollWavePresets(rollWaveMaxSec);
                    const opts = presets.includes(rollWaveWindowMs)
                      ? presets
                      : [...presets, rollWaveWindowMs].sort((a, b) => a - b);
                    return opts.map((ms) => (
                      <button
                        key={ms}
                        className={`seg-btn ${rollWaveWindowMs === ms ? 'active' : ''}`}
                        onClick={() => {
                          setRollWaveWindowMs(ms);
                          setZoom({ start: 0, end: 1 });
                        }}
                        title={`Display last ${ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`} of continuous waveform ring (max ${rollWaveMaxSec} s in Capture Settings)`}
                      >
                        {ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`}
                      </button>
                    ));
                  })()}
                </div>
              )}
              <button className="btn" onClick={onClearRoll} title="Clear rolling history buffer">
                CLR
              </button>
            </>
          )}

          {/* Y-Axis 1-2-5 Auto-Range / Zero-Anchor / Lock Controls */}
          {viewMode !== 'fft' && (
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
          )}

          <button
            className={`btn ${showV ? 'btn-active' : ''}`}
            style={{ color: showV ? 'var(--metric-voltage)' : undefined }}
            onClick={() => setShowV((v) => !v)}
            title="Show or hide Voltage (V) trace"
          >
            V
          </button>
          <button
            className={`btn ${showI ? 'btn-active' : ''}`}
            style={{ color: showI ? 'var(--metric-current)' : undefined }}
            onClick={() => setShowI((v) => !v)}
            title="Show or hide Current (I) trace"
          >
            I
          </button>
          {viewMode !== 'fft' && (viewMode !== 'roll' || rollSubMode === 'trend') && (
            <button
              className={`btn ${(viewMode === 'roll' ? rollShowP : showP) ? 'btn-active' : ''}`}
              style={{ color: (viewMode === 'roll' ? rollShowP : showP) ? 'var(--metric-power)' : undefined }}
              onClick={() => (viewMode === 'roll' ? setRollShowP((v) => !v) : setShowP((v) => !v))}
              title={
                viewMode === 'roll'
                  ? 'Show or hide Real Power (W) trace on trend chart'
                  : 'Show or hide instantaneous Power (V × I, W) trace'
              }
            >
              P
            </button>
          )}
          {viewMode === 'roll' && rollSubMode === 'trend' && (
            <button
              className={`btn ${rollShowF ? 'btn-active' : ''}`}
              style={{ color: rollShowF ? 'var(--metric-freq)' : undefined }}
              onClick={() => setRollShowF((v) => !v)}
              title="Show or hide live mains frequency (Hz) trace"
            >
              F
            </button>
          )}
          {(viewMode !== 'roll' || rollSubMode === 'wave') && (
            <button
              className={`btn ${acCoupling ? 'btn-active' : ''}`}
              onClick={onToggleAc}
              title={
                acCoupling
                  ? 'AC-coupled: subtracts DC mean from displayed waveform (click for DC-coupled)'
                  : 'DC-coupled: includes DC offset on displayed waveform (click to subtract DC mean)'
              }
            >
              {acCoupling ? 'AC' : 'DC'}
            </button>
          )}
          {viewMode !== 'fft' && (
            <button
              className={`btn ${absTimeAxis ? 'btn-active' : ''}`}
              onClick={() => setAbsTimeAxis((v) => !v)}
              title="Toggle X-axis labels between relative elapsed time (REL T) and absolute wall-clock time (ABS T)"
            >
              {absTimeAxis ? 'ABS T' : 'REL T'}
            </button>
          )}
          <button
            className={`btn ${adcMillivolts ? 'btn-active' : ''}`}
            onClick={onToggleAdcMv}
            title={
              adcMillivolts
                ? 'Showing raw isolated ADC input voltage in mV (click to switch to calibrated V / A / W engineering units)'
                : 'Showing calibrated engineering units in V / A / W (click to inspect raw ADC input mV)'
            }
          >
            {adcMillivolts ? 'ADC mV' : 'ENG'}
          </button>
          <div className="seg-group" role="group" aria-label="DSP Soft Filter">
            <button
              className={`seg-btn ${filterCfg.enabled ? 'active' : ''}`}
              style={{ color: filterCfg.enabled ? 'var(--metric-power)' : undefined }}
              onClick={onToggleFilter}
              title={`Toggle DSP soft filter (${describeSoftFilter(filterCfg, fsHz)})`}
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
          {(viewMode === 'fft' || viewMode === 'split' || (viewMode === 'roll' && rollShowFft) || (viewMode === 'rec' && recShowFft)) && (
            <>
              {(viewMode === 'fft' || viewMode === 'split' || viewMode === 'rec' || (viewMode === 'roll' && rollSubMode === 'wave')) && (
                <div className="seg-group" role="group" aria-label="FFT source window">
                  <button
                    className={`seg-btn ${fftScope === 'viewport' ? 'active' : ''}`}
                    onClick={() => setFftScope('viewport')}
                    title="Compute FFT over the currently visible / zoomed waveform viewport"
                  >
                    FFT VIEW
                  </button>
                  <button
                    className={`seg-btn ${fftScope === 'buffer' ? 'active' : ''}`}
                    onClick={() => setFftScope('buffer')}
                    title={
                      viewMode === 'roll'
                        ? 'Compute FFT over the latest tail of the rolling buffer'
                        : 'Compute FFT over the recorded/captured buffer'
                    }
                  >
                    {viewMode === 'roll' ? 'TAIL' : 'BUF'}
                  </button>
                </div>
              )}
              <button
                className="btn"
                onClick={() => setFftLog((l) => !l)}
                title={
                  fftLog
                    ? 'FFT Y-axis in logarithmic decibels (20·log10 RMS) — click for linear RMS magnitude'
                    : 'FFT Y-axis in linear RMS magnitude — click for logarithmic dB scale'
                }
              >
                {fftLog ? 'dB' : 'LIN'}
              </button>
            </>
          )}
          <button className="btn" onClick={() => zoomStep(0.5)} title="Zoom X-axis in 2× (or scroll wheel / click-drag a region)">+</button>
          <button className="btn" onClick={() => zoomStep(2.0)} title="Zoom X-axis out 2× (or scroll wheel down)">−</button>
          <button className="btn" onClick={resetAllZoom} title="Reset X-axis zoom to 100% full view (or double-click chart)">100%</button>
          <button
            className="btn"
            disabled={
              viewMode === 'rec'
                ? (!recWave || recWave.length === 0) && recHistory.length === 0
                : viewMode === 'roll'
                  ? rollHistory.length === 0 && (!rollWave || rollWave.length === 0)
                  : !dataset
            }
            onClick={onExportCsv}
            title="Open Export modal to choose source, fields, scope, and CSV/TSV formatting"
          >
            EXPORT…
          </button>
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
            onMouseLeave={() => {
              setHover(null);
            }}
            onDoubleClick={resetAllZoom}
          />

          {((viewMode !== 'rec' && !dataset) || (viewMode === 'rec' && (!recWave || recWave.length < 2))) && (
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
                  {!connected
                    ? 'Connect a SigCap REV A Instrument'
                    : viewMode === 'rec'
                      ? 'Long-Duration Raw Waveform Recorder'
                      : 'Ready to Capture'}
                </div>
                <p className="hint" style={{ marginBottom: 14 }}>
                  {!connected
                    ? 'Plug in via USB-C (WebSerial) to capture or provision Wi-Fi, connect over Local Network HTTP, or try Demo mode.'
                    : viewMode === 'rec'
                      ? `Stores compact 16-bit raw ADC slabs (4 B/pair) up to ${recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`} in browser RAM — separate from Scope mode. View full-duration trend on top and drag anywhere to inspect raw samples below.`
                      : 'Click LIVE for continuous oscilloscope updates or SINGLE to capture a high-speed block.'}
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {connected ? (
                    viewMode === 'rec' ? (
                      <button className="btn btn-lg btn-run" onClick={onToggleLive}>
                        ● Start Long Recording ({recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`})
                      </button>
                    ) : (
                      <>
                        <button className="btn btn-lg btn-run" onClick={onToggleLive}>● Start Live Sweep</button>
                        <button className="btn btn-lg" onClick={onSingleCapture}>Single Capture</button>
                      </>
                    )
                  ) : (
                    <>
                      <button className="btn btn-lg btn-primary" onClick={onOpenConnect}>Connect USB / Network…</button>
                      <button className="btn btn-lg" onClick={onStartDemo}>Launch Demo Signal</button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="graph-statusbar">
          <span>{cursorInfo}</span>
          <span>
            {viewMode === 'rec'
              ? recWave && recWave.length > 0
                ? `${liveRunning ? 'REC' : 'STOPPED'} · ${formatDurationSec(recWave.durationSec)} · ${(recWave.bytesUsed / 1048576).toFixed(1)}/${recBudgetMb} MB · ${recWave.length.toLocaleString()} raw pts · Drops ${recTotalDrops.toLocaleString()}`
                : `Recorder idle · Budget ${recBudgetMb >= 1024 ? `${recBudgetMb / 1024} GB` : `${recBudgetMb} MB`} (${recStopWhenFull ? 'Stop when full' : 'Circular ring'})`
              : viewMode === 'roll'
                ? `${rollHz > 0 ? `${rollHz.toFixed(1)} chk/s` : 'Idle'} · ${rollHistory.length} pts · Drops ${streamTotalDrops.toLocaleString()}${dataset ? ` · ${(fsHz * 4 / 1024).toFixed(0)} KiB/s` : ''}`
                : dataset
                  ? `Transfer ${dataset.transferMs.toFixed(0)} ms · Dropped ${dataset.header.droppedSamples} · CRC 0x${dataset.header.payloadCrc32.toString(16).toUpperCase().padStart(8, '0')}`
                  : 'SigCap REV A · Dual ADS8681W 16-bit SAR'}
          </span>
        </div>
      </div>
    </section>
  );
};
