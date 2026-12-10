import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeFft } from '../lib/dsp';
import { CaptureDataset } from '../lib/types';
import { GraphViewMode } from './TopMenuBar';

interface WaveformGraphProps {
  dataset: CaptureDataset | null;
  connected: boolean;
  liveRunning: boolean;
  busy: boolean;
  viewMode: GraphViewMode;
  acCoupling: boolean;
  adcMillivolts: boolean;
  themeKey: string;
  onSetViewMode: (v: GraphViewMode) => void;
  onToggleLive: () => void;
  onSingleCapture: () => void;
  onToggleAc: () => void;
  onToggleAdcMv: () => void;
  onExportCsv: () => void;
  onOpenConnect: () => void;
  onStartDemo: () => void;
}

function getVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function niceBounds(arr: Float64Array, startIdx: number, endIdx: number, dcOffset: number): [number, number] {
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = startIdx; i <= endIdx; i++) {
    const val = arr[i] - dcOffset;
    if (val < mn) mn = val;
    if (val > mx) mx = val;
  }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return [-1, 1];
  const span = mx - mn;
  const pad = span > 1e-6 ? span * 0.14 : Math.max(Math.abs(mx) * 0.2, 0.05);
  return [mn - pad, mx + pad];
}

export const WaveformGraph: React.FC<WaveformGraphProps> = ({
  dataset,
  connected,
  liveRunning,
  busy,
  viewMode,
  acCoupling,
  adcMillivolts,
  themeKey,
  onSetViewMode,
  onToggleLive,
  onSingleCapture,
  onToggleAc,
  onToggleAdcMv,
  onExportCsv,
  onOpenConnect,
  onStartDemo,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [showV, setShowV] = useState(true);
  const [showI, setShowI] = useState(true);
  const [showP, setShowP] = useState(false);
  const [fftLog, setFftLog] = useState(true);
  const [zoom, setZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const [hover, setHover] = useState<{ xFrac: number; yFrac: number } | null>(null);
  const [sizeTick, setSizeTick] = useState(0);
  const dragRef = useRef<{ startX: number; startZoom: { start: number; end: number } } | null>(null);

  // Reset zoom if dataset sample count changes drastically
  const lastCountRef = useRef<number>(0);
  useEffect(() => {
    const cnt = dataset?.header.sampleCount ?? 0;
    if (cnt !== lastCountRef.current) {
      lastCountRef.current = cnt;
      setZoom({ start: 0, end: 1 });
    }
  }, [dataset?.header.sampleCount]);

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

  const fftV = useMemo(() => {
    if (!vSeries || viewMode === 'time') return null;
    return computeFft(vSeries, fsHz, 8192);
  }, [vSeries, fsHz, viewMode]);

  const fftI = useMemo(() => {
    if (!iSeries || viewMode === 'time') return null;
    return computeFft(iSeries, fsHz, 8192);
  }, [iSeries, fsHz, viewMode]);

  // Draw canvas
  const [cursorInfo, setCursorInfo] = useState<string>('Scroll to zoom · Drag to pan · Double-click to fit');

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
    const gridMaj = getVar('--grid-major', 'rgba(255,255,255,0.1)');
    const gridMin = getVar('--grid-minor', 'rgba(255,255,255,0.04)');
    const textMuted = getVar('--text-muted', 'rgba(255,255,255,0.5)');
    const textPrim = getVar('--text-primary', '#f0f0f0');
    const colV = getVar('--metric-voltage', '#05bafa');
    const colI = getVar('--metric-current', '#22c55e');
    const colP = getVar('--metric-power', '#f6941f');
    const divider = getVar('--border-panel', 'rgba(255,255,255,0.18)');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const padL = 62;
    const padR = 62;

    const drawGrid = (top: number, height: number) => {
      const pw = W - padL - padR;
      ctx.strokeStyle = gridMin;
      ctx.lineWidth = 1;
      for (let i = 1; i < 20; i++) {
        const x = padL + (pw * i) / 20;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + height);
        ctx.stroke();
      }
      ctx.strokeStyle = gridMaj;
      for (let i = 0; i <= 10; i++) {
        const x = padL + (pw * i) / 10;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + height);
        ctx.stroke();
      }
      for (let j = 0; j <= 4; j++) {
        const y = top + (height * j) / 4;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
      }
      ctx.strokeStyle = divider;
      ctx.strokeRect(padL, top, pw, height);
    };

    if (!dataset || !vSeries || !iSeries) {
      drawGrid(14, H - 36);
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

    const pw = W - padL - padR;
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';

    let nextCursor = `Window: ${((zoom.end - zoom.start) * 100).toFixed(0)}% · Scroll to zoom, drag to pan, double-click to fit`;

    // ── TIME DOMAIN PLOT ──────────────────────────────────────────────
    if (showTime) {
      drawGrid(timeTop, timeH);
      const n = vSeries.length;
      const idx0 = Math.max(0, Math.floor(zoom.start * (n - 1)));
      const idx1 = Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(zoom.end * (n - 1))));
      const visCount = idx1 - idx0 + 1;

      const [vMin, vMax] = niceBounds(vSeries, idx0, idx1, vDc);
      const [iMin, iMax] = niceBounds(iSeries, idx0, idx1, iDc);

      const yOf = (val: number, mn: number, mx: number) => timeTop + timeH * (1 - (val - mn) / (mx - mn));

      // Zero reference dashed line if zero in range
      if (vMin < 0 && vMax > 0) {
        const y0 = yOf(0, vMin, vMax);
        ctx.save();
        ctx.strokeStyle = divider;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(padL, y0);
        ctx.lineTo(W - padR, y0);
        ctx.stroke();
        ctx.restore();
      }

      // Peak-preserving decimated trace plotter
      const drawTrace = (
        arr: Float64Array,
        dc: number,
        mn: number,
        mx: number,
        color: string,
        lineWidth: number,
      ) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        if (visCount <= pw * 2) {
          for (let k = idx0; k <= idx1; k++) {
            const x = padL + ((k - idx0) / Math.max(1, visCount - 1)) * pw;
            const y = yOf(arr[k] - dc, mn, mx);
            if (k === idx0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        } else {
          // Min/max vertical bar per pixel column preserves narrow spikes cleanly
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
            ctx.moveTo(x, yOf(hi, mn, mx));
            ctx.lineTo(x, yOf(lo, mn, mx));
          }
        }
        ctx.stroke();
      };

      if (showP && !adcMillivolts) {
        const pArr = new Float64Array(visCount);
        for (let k = 0; k < visCount; k++) {
          pArr[k] = (dataset.vVolts[idx0 + k] - vDc) * (dataset.iAmps[idx0 + k] - iDc);
        }
        const [pMin, pMax] = niceBounds(pArr, 0, visCount - 1, 0);
        ctx.save();
        ctx.globalAlpha = 0.65;
        drawTrace(pArr, 0, pMin, pMax, colP, 1.25);
        ctx.restore();
      }
      if (showV) drawTrace(vSeries, vDc, vMin, vMax, colV, 1.6);
      if (showI) drawTrace(iSeries, iDc, iMin, iMax, colI, 1.5);

      // Left axis labels (Voltage)
      ctx.fillStyle = showV ? colV : textMuted;
      ctx.textAlign = 'right';
      for (let j = 0; j <= 4; j++) {
        const val = vMax - ((vMax - vMin) * j) / 4;
        const y = timeTop + (timeH * j) / 4;
        ctx.textBaseline = j === 0 ? 'top' : j === 4 ? 'bottom' : 'middle';
        ctx.fillText(`${val.toFixed(Math.abs(vMax - vMin) < 10 ? 2 : 1)} ${vUnit}`, padL - 6, y);
      }

      // Right axis labels (Current)
      ctx.fillStyle = showI ? colI : textMuted;
      ctx.textAlign = 'left';
      for (let j = 0; j <= 4; j++) {
        const val = iMax - ((iMax - iMin) * j) / 4;
        const y = timeTop + (timeH * j) / 4;
        ctx.textBaseline = j === 0 ? 'top' : j === 4 ? 'bottom' : 'middle';
        ctx.fillText(`${val.toFixed(Math.abs(iMax - iMin) < 5 ? 2 : 1)} ${iUnit}`, W - padR + 6, y);
      }

      // Bottom time axis labels
      ctx.fillStyle = textMuted;
      ctx.textBaseline = 'top';
      const totalDurationS = (idx1 - idx0) / fsHz;
      const useMs = totalDurationS >= 0.002;
      for (let i = 0; i <= 5; i++) {
        const frac = i / 5;
        const tS = (idx0 + frac * (idx1 - idx0)) / fsHz;
        const x = padL + frac * pw;
        ctx.textAlign = i === 0 ? 'left' : i === 5 ? 'right' : 'center';
        const lbl = useMs ? `${(tS * 1000).toFixed(2)} ms` : `${(tS * 1e6).toFixed(0)} µs`;
        ctx.fillText(lbl, x, timeTop + timeH + 4);
      }

      // Hover crosshair in Time plot
      if (hover && hover.yFrac * H >= timeTop && hover.yFrac * H <= timeTop + timeH) {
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
          ctx.arc(hx, yOf(vVal, vMin, vMax), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (showI) {
          ctx.fillStyle = colI;
          ctx.beginPath();
          ctx.arc(hx, yOf(iVal, iMin, iMax), 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        const tS = k / fsHz;
        const tStr = useMs ? `${(tS * 1000).toFixed(3)} ms` : `${(tS * 1e6).toFixed(1)} µs`;
        const pW = dataset.vVolts[k] * dataset.iAmps[k];
        nextCursor = `Sample #${k} (${tStr}) · V=${vVal.toFixed(3)} ${vUnit} · I=${iVal.toFixed(4)} ${iUnit} · P=${pW.toFixed(2)} W`;
      }
    }

    // ── FFT SPECTRUM PLOT ─────────────────────────────────────────────
    if (showFft && fftV && fftI && fftV.freqsHz.length > 2) {
      drawGrid(fftTop, fftH);
      const bins = fftV.freqsHz.length;
      const fNyq = fsHz / 2;
      const b0 = Math.max(1, Math.floor(zoom.start * (bins - 1)));
      const b1 = Math.min(bins - 1, Math.max(b0 + 2, Math.ceil(zoom.end * (bins - 1))));

      let yMin = fftLog ? -90 : 0;
      let yMax = fftLog ? 45 : 1;
      if (fftLog) {
        let peakDb = -80;
        for (let k = b0; k <= b1; k++) {
          if (showV && fftV.magDb[k] > peakDb) peakDb = fftV.magDb[k];
          if (showI && fftI.magDb[k] > peakDb) peakDb = fftI.magDb[k];
        }
        yMax = Math.ceil((peakDb + 8) / 10) * 10;
        yMin = yMax - 100;
      } else {
        let peakLin = 1e-4;
        for (let k = b0; k <= b1; k++) {
          if (showV && fftV.magRms[k] > peakLin) peakLin = fftV.magRms[k];
          if (showI && fftI.magRms[k] > peakLin) peakLin = fftI.magRms[k];
        }
        yMax = peakLin * 1.15;
      }

      const xOfBin = (k: number) => padL + ((k - b0) / Math.max(1, b1 - b0)) * pw;
      const yOfVal = (v: number) => {
        const clamped = Math.max(yMin, Math.min(yMax, v));
        return fftTop + fftH * (1 - (clamped - yMin) / (yMax - yMin));
      };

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

      if (showV) plotFft(fftLog ? fftV.magDb : fftV.magRms, colV);
      if (showI) plotFft(fftLog ? fftI.magDb : fftI.magRms, colI);

      // Left axis labels
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      for (let j = 0; j <= 4; j++) {
        const val = yMax - ((yMax - yMin) * j) / 4;
        const y = fftTop + (fftH * j) / 4;
        ctx.textBaseline = j === 0 ? 'top' : j === 4 ? 'bottom' : 'middle';
        ctx.fillText(fftLog ? `${val.toFixed(0)} dB` : `${val.toFixed(2)}`, padL - 6, y);
      }

      // Bottom frequency axis
      ctx.textBaseline = 'top';
      const useKhz = fNyq >= 2000;
      for (let i = 0; i <= 5; i++) {
        const frac = i / 5;
        const f = ((b0 + frac * (b1 - b0)) * fsHz) / fftV.nFft;
        const x = padL + frac * pw;
        ctx.textAlign = i === 0 ? 'left' : i === 5 ? 'right' : 'center';
        ctx.fillText(useKhz ? `${(f / 1000).toFixed(1)} kHz` : `${f.toFixed(0)} Hz`, x, fftTop + fftH + 4);
      }

      // Peak badge
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = colV;
      const pkFStr = useKhz ? `${(fftV.peakFreqHz / 1000).toFixed(2)} kHz` : `${fftV.peakFreqHz.toFixed(1)} Hz`;
      ctx.fillText(`V peak: ${pkFStr} (${fftV.peakMagRms.toFixed(2)} ${vUnit})`, W - padR - 6, fftTop + 5);

      // Hover crosshair in FFT plot
      if (hover && hover.yFrac * H >= fftTop && hover.yFrac * H <= fftTop + fftH) {
        const hx = Math.max(padL, Math.min(W - padR, hover.xFrac * W));
        const frac = (hx - padL) / pw;
        const k = Math.max(b0, Math.min(b1, Math.round(b0 + frac * (b1 - b0))));
        ctx.save();
        ctx.strokeStyle = textPrim;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, fftTop);
        ctx.lineTo(hx, fftTop + fftH);
        ctx.stroke();
        ctx.restore();

        const f = fftV.freqsHz[k];
        const fStr = useKhz ? `${(f / 1000).toFixed(3)} kHz` : `${f.toFixed(1)} Hz`;
        nextCursor = `FFT bin ${fStr} · V=${fftV.magRms[k].toFixed(3)} ${vUnit} (${fftV.magDb[k].toFixed(1)} dB) · I=${fftI.magRms[k].toFixed(4)} ${iUnit} (${fftI.magDb[k].toFixed(1)} dB)`;
      }
    }

    setCursorInfo(nextCursor);
  }, [dataset, vSeries, iSeries, fftV, fftI, fsHz, viewMode, acCoupling, adcMillivolts, showV, showI, showP, fftLog, zoom, hover, sizeTick, themeKey]);

  const handleWheel: React.WheelEventHandler<HTMLCanvasElement> = (e) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left - 62) / Math.max(1, rect.width - 124)));
    const factor = e.deltaY < 0 ? 0.72 : 1.38;
    setZoom((z) => {
      const span = z.end - z.start;
      const nextSpan = Math.max(0.005, Math.min(1, span * factor));
      const anchor = z.start + frac * span;
      let s = anchor - frac * nextSpan;
      let en = s + nextSpan;
      if (s < 0) { en -= s; s = 0; }
      if (en > 1) { s -= en - 1; en = 1; }
      return { start: Math.max(0, s), end: Math.min(1, en) };
    });
  };

  const handleMouseDown: React.MouseEventHandler<HTMLCanvasElement> = (e) => {
    dragRef.current = { startX: e.clientX, startZoom: zoom };
  };

  const handleMouseMove: React.MouseEventHandler<HTMLCanvasElement> = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHover({
      xFrac: (e.clientX - rect.left) / rect.width,
      yFrac: (e.clientY - rect.top) / rect.height,
    });
    if (dragRef.current) {
      const dx = (e.clientX - dragRef.current.startX) / Math.max(1, rect.width - 124);
      const { start, end } = dragRef.current.startZoom;
      const span = end - start;
      let s = start - dx * span;
      let en = end - dx * span;
      if (s < 0) { en -= s; s = 0; }
      if (en > 1) { s -= en - 1; en = 1; }
      setZoom({ start: Math.max(0, s), end: Math.min(1, en) });
    }
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  const zoomStep = (factor: number) => {
    setZoom((z) => {
      const mid = (z.start + z.end) / 2;
      const nextSpan = Math.max(0.005, Math.min(1, (z.end - z.start) * factor));
      const s = Math.max(0, mid - nextSpan / 2);
      const en = Math.min(1, s + nextSpan);
      return { start: en - nextSpan < 0 ? 0 : en - nextSpan, end: en };
    });
  };

  return (
    <section className="instrument-panel graph-panel" aria-label="Realtime waveform and FFT graph">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>
            {viewMode === 'time' ? 'REALTIME WAVEFORM' : viewMode === 'fft' ? 'FFT SPECTRUM' : 'WAVEFORM + FFT SPECTRUM'}
          </span>
          {dataset && (
            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 400, opacity: 0.7 }}>
              #{dataset.id} · {dataset.header.sampleCount.toLocaleString()} pts · {(fsHz / 1000).toFixed(1)} kSPS
            </span>
          )}
        </div>

        <div className="instrument-controls">
          <button
            className={`btn ${liveRunning ? 'btn-stop' : 'btn-run'}`}
            disabled={!connected}
            onClick={onToggleLive}
            title="Start or stop continuous capture loop (Space)"
          >
            {liveRunning ? '■ STOP' : '● LIVE'}
          </button>
          <button
            className="btn"
            disabled={!connected || busy}
            onClick={onSingleCapture}
            title="Acquire one capture block (S)"
          >
            SINGLE
          </button>

          <div className="seg-group" role="group" aria-label="Graph view">
            {(['time', 'fft', 'split'] as GraphViewMode[]).map((m) => (
              <button
                key={m}
                className={`seg-btn ${viewMode === m ? 'active' : ''}`}
                onClick={() => onSetViewMode(m)}
              >
                {m.toUpperCase()}
              </button>
            ))}
          </div>

          <button
            className={`btn ${showV ? 'btn-active' : ''}`}
            style={{ color: showV ? 'var(--metric-voltage)' : undefined }}
            onClick={() => setShowV((v) => !v)}
          >
            V
          </button>
          <button
            className={`btn ${showI ? 'btn-active' : ''}`}
            style={{ color: showI ? 'var(--metric-current)' : undefined }}
            onClick={() => setShowI((v) => !v)}
          >
            I
          </button>
          {viewMode !== 'fft' && (
            <button
              className={`btn ${showP ? 'btn-active' : ''}`}
              style={{ color: showP ? 'var(--metric-power)' : undefined }}
              onClick={() => setShowP((v) => !v)}
            >
              P
            </button>
          )}
          <button className={`btn ${acCoupling ? 'btn-active' : ''}`} onClick={onToggleAc} title="Subtract DC mean">
            {acCoupling ? 'AC' : 'DC'}
          </button>
          <button className={`btn ${adcMillivolts ? 'btn-active' : ''}`} onClick={onToggleAdcMv} title="Toggle engineering units vs raw ADC input mV">
            {adcMillivolts ? 'ADC mV' : 'ENG'}
          </button>
          {viewMode !== 'time' && (
            <button className="btn" onClick={() => setFftLog((l) => !l)}>
              {fftLog ? 'dB' : 'LIN'}
            </button>
          )}
          <button className="btn" onClick={() => zoomStep(0.6)} title="Zoom in">+</button>
          <button className="btn" onClick={() => zoomStep(1.6)} title="Zoom out">−</button>
          <button className="btn" onClick={() => setZoom({ start: 0, end: 1 })} title="Reset zoom">FIT</button>
          <button className="btn" disabled={!dataset} onClick={onExportCsv} title="Download CSV">
            CSV
          </button>
        </div>
      </div>

      <div className="graph-body">
        <div className="graph-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="graph-canvas"
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={() => {
              dragRef.current = null;
              setHover(null);
            }}
            onDoubleClick={() => setZoom({ start: 0, end: 1 })}
          />

          {!dataset && (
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
                  maxWidth: 420,
                  boxShadow: 'var(--shadow-menu)',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
                  {connected ? 'Ready to Capture' : 'Connect a SigCap REV A Instrument'}
                </div>
                <p className="hint" style={{ marginBottom: 14 }}>
                  {connected
                    ? 'Click LIVE for continuous oscilloscope updates or SINGLE to capture a high-speed block.'
                    : 'Plug in via USB-C (WebSerial) to capture or provision Wi-Fi, connect over Local Network HTTP, or try Demo mode.'}
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {connected ? (
                    <>
                      <button className="btn btn-lg btn-run" onClick={onToggleLive}>● Start Live Sweep</button>
                      <button className="btn btn-lg" onClick={onSingleCapture}>Single Capture</button>
                    </>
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
            {dataset
              ? `Transfer ${dataset.transferMs.toFixed(0)} ms · Dropped ${dataset.header.droppedSamples} · CRC 0x${dataset.header.payloadCrc32.toString(16).toUpperCase().padStart(8, '0')}`
              : 'SigCap REV A · Dual ADS8681W 16-bit SAR'}
          </span>
        </div>
      </div>
    </section>
  );
};
