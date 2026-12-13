import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSpectralAnalysisFromArrays,
  computeSpectralAnalysisFromRing,
  FundamentalMode,
  SpectralAnalysis,
} from '../lib/harmonics';
import {
  calcRollWaveBudgetMb,
  ROLL_WAVE_MAX_SEC_OPTIONS,
  RollWaveMaxSec,
  RollWaveSnapshot,
  RollWaveWindowMs,
} from '../lib/rollRing';
import {
  ComputedStats,
  computeRollRingStats,
  computeTrendStats,
  computeWaveformStatsFromArrays,
  formatDurationSec,
  formatEnergyJ,
  formatI2t,
  StatsScope,
} from '../lib/stats';
import { StoredRollSubMode, StoredRollTrendSec } from '../lib/storage';
import {
  AdcRegsResponse,
  CaptureDataset,
  CaptureOptions,
  DeviceStatus,
  LogEntry,
  RollPoint,
  SoftFilterConfig,
  TransportKind,
} from '../lib/types';
import { GraphViewMode } from './TopMenuBar';

interface BottomDockProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  logs: LogEntry[];
  onClearLogs: () => void;
  dataset: CaptureDataset | null;
  rollWave: RollWaveSnapshot | null;
  rollHistory: RollPoint[];
  recWave: RollWaveSnapshot | null;
  recZoom: { start: number; end: number };
  viewMode: GraphViewMode;
  rollSubMode: StoredRollSubMode;
  rollWindowSec: StoredRollTrendSec;
  rollWaveWindowMs: RollWaveWindowMs;
  rollWaveMaxSec: RollWaveMaxSec;
  onChangeRollWaveMaxSec: (s: RollWaveMaxSec) => void;
  waveZoom: { start: number; end: number };
  filterCfg: SoftFilterConfig;
  adcMillivolts: boolean;
  liveRunning: boolean;
  captureOpts: CaptureOptions;
  liveIntervalMs: number;
  onChangeCaptureOpts: (next: CaptureOptions) => void;
  onChangeLiveInterval: (ms: number) => void;
  onResetCaptureDefaults: () => void;
  transportKind: TransportKind;
  status: DeviceStatus | null;
  adcRegs: AdcRegsResponse | null;
  consoleLines: string[];
  onSendRawConsole?: (cmd: string) => Promise<void>;
  onRefreshStatus: () => void;
  onOpenWifi: () => void;
  onOpenAdc: () => void;
  onOpenCal: () => void;
}

function fmtV(val: number, adcMv: boolean, signed = false): string {
  const s = signed && val > 0 ? '+' : '';
  return `${s}${val.toFixed(2)} ${adcMv ? 'mV' : 'V'}`;
}

function fmtI(val: number, adcMv: boolean, signed = false): string {
  const s = signed && val > 0 ? '+' : '';
  if (adcMv) return `${s}${val.toFixed(2)} mV`;
  const a = Math.abs(val);
  if (a > 0 && a < 1e-3) return `${s}${(val * 1e6).toFixed(1)} µA`;
  if (a > 0 && a < 1) return `${s}${(val * 1000).toFixed(2)} mA`;
  return `${s}${val.toFixed(3)} A`;
}

function fmtPower(val: number, unit: 'W' | 'VA' | 'var', signed = false): string {
  const s = signed && val > 0 ? '+' : '';
  const a = Math.abs(val);
  if (a >= 1000) return `${s}${(val / 1000).toFixed(3)} k${unit}`;
  if (a > 0 && a < 1) return `${s}${(val * 1000).toFixed(1)} m${unit}`;
  return `${s}${val.toFixed(2)} ${unit}`;
}

function fmtFreq(hz: number): string {
  if (hz >= 10000) return `${(hz / 1000).toFixed(2)} kHz`;
  if (hz >= 1000) return `${(hz / 1000).toFixed(3)} kHz`;
  return `${hz.toFixed(hz < 100 ? 2 : 1)} Hz`;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  collapsed,
  onToggleCollapse,
  logs,
  onClearLogs,
  dataset,
  rollWave,
  rollHistory,
  recWave,
  recZoom,
  viewMode,
  rollSubMode,
  rollWindowSec,
  rollWaveWindowMs,
  rollWaveMaxSec,
  onChangeRollWaveMaxSec,
  waveZoom,
  filterCfg,
  adcMillivolts,
  liveRunning,
  captureOpts,
  liveIntervalMs,
  onChangeCaptureOpts,
  onChangeLiveInterval,
  onResetCaptureDefaults,
  transportKind,
  status,
  adcRegs,
  consoleLines,
  onSendRawConsole,
  onRefreshStatus,
  onOpenWifi,
  onOpenAdc,
  onOpenCal,
}) => {
  const [leftTab, setLeftTab] = useState<'stats' | 'harmonics' | 'log'>('stats');
  const [statsScope, setStatsScope] = useState<StatsScope>('viewport');
  const [fundMode, setFundMode] = useState<FundamentalMode>('auto');
  const [peakCh, setPeakCh] = useState<'i' | 'v'>('i');
  const [maxHarm, setMaxHarm] = useState<15 | 25>(15);
  const [tab, setTab] = useState<'capture' | 'device' | 'console'>('capture');
  const [cmdText, setCmdText] = useState('');

  // Throttle live statistics & harmonic recalculation to ~4 Hz while streaming so 80 kSPS stays effortless;
  // when paused (or on any zoom/scope/filter change), recompute immediately.
  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    if (!liveRunning || collapsed || (leftTab !== 'stats' && leftTab !== 'harmonics')) return;
    const id = window.setInterval(() => setLiveTick((t) => t + 1), 250);
    return () => window.clearInterval(id);
  }, [liveRunning, collapsed, leftTab]);

  // Keep latest live data in refs so live streaming only recomputes on liveTick (not every 40 ms chunk)
  const latestDataRef = useRef({ dataset, rollWave, rollHistory, recWave });
  latestDataRef.current = { dataset, rollWave, rollHistory, recWave };

  const pausedDataVersion = liveRunning
    ? liveTick
    : `${dataset?.id ?? 0}|${rollWave?.version ?? 0}|${rollHistory.length}|${recWave?.version ?? 0}`;

  const filterKey = filterCfg.enabled
    ? `1|${filterCfg.target}|${filterCfg.notchEnabled ? filterCfg.notchFreqHz : 0}|${filterCfg.notch2Enabled ? filterCfg.notch2FreqHz : 0}|${filterCfg.notchQ}|${filterCfg.autoAliasChopper ? 1 : 0}|${filterCfg.lpfEnabled ? filterCfg.lpfCutoffHz : 0}`
    : '0';

  const stats: ComputedStats = useMemo(() => {
    if (collapsed || leftTab !== 'stats') return null;
    const { dataset: ds, rollWave: rw, rollHistory: rh, recWave: rcw } = latestDataRef.current;

    if (viewMode === 'rec') {
      if (!rcw || rcw.length < 2) return null;
      const ring = rcw.ring;
      const ringLen = ring.length;
      if (statsScope === 'buffer') {
        return computeRollRingStats({
          ring,
          startLogical: 0,
          count: ringLen,
          scope: 'buffer',
          adcMillivolts,
          filterCfg,
          liveRunning,
        });
      }
      const idx0 = Math.max(0, Math.min(ringLen - 2, Math.round(recZoom.start * (ringLen - 1))));
      const idx1 = Math.min(ringLen - 1, Math.max(idx0 + 1, Math.round(recZoom.end * (ringLen - 1))));
      return computeRollRingStats({
        ring,
        startLogical: idx0,
        count: idx1 - idx0 + 1,
        scope: 'viewport',
        adcMillivolts,
        filterCfg,
        liveRunning,
      });
    }

    if (viewMode === 'roll' && rollSubMode === 'trend') {
      if (rh.length === 0) return null;
      if (statsScope === 'buffer') {
        return computeTrendStats(rh, rh.length, 'buffer', adcMillivolts);
      }
      const latestT = rh[rh.length - 1].tMs;
      const fullWinMs = rollWindowSec * 1000;
      const tFullStart = latestT - fullWinMs;
      const tStart = tFullStart + waveZoom.start * fullWinMs;
      const tEnd = tFullStart + waveZoom.end * fullWinMs;
      const visible = rh.filter((p) => p.tMs >= tStart && p.tMs <= tEnd);
      return computeTrendStats(visible.length > 0 ? visible : rh.slice(-1), rh.length, 'viewport', adcMillivolts);
    }

    if (viewMode === 'roll' && rollSubMode === 'wave') {
      if (!rw || rw.length < 2) return null;
      const ring = rw.ring;
      const ringLen = ring.length;
      if (statsScope === 'buffer') {
        return computeRollRingStats({
          ring,
          startLogical: 0,
          count: ringLen,
          scope: 'buffer',
          adcMillivolts,
          filterCfg,
          liveRunning,
        });
      }
      const wFs = ring.sampleRateHz || 80000;
      const targetWinPts = Math.max(2, Math.round((wFs * rollWaveWindowMs) / 1000));
      const winLen = Math.min(ringLen, targetWinPts);
      const winBase = ringLen - winLen;
      const idx0 = Math.max(0, Math.floor(waveZoom.start * (winLen - 1)));
      const idx1 = Math.min(winLen - 1, Math.max(idx0 + 1, Math.ceil(waveZoom.end * (winLen - 1))));
      return computeRollRingStats({
        ring,
        startLogical: winBase + idx0,
        count: idx1 - idx0 + 1,
        scope: 'viewport',
        adcMillivolts,
        filterCfg,
        liveRunning,
      });
    }

    // TIME / SPLIT / FFT capture dataset
    if (!ds || ds.vVolts.length < 2) return null;
    const n = ds.vVolts.length;
    const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
    const idx0 = statsScope === 'viewport' ? Math.max(0, Math.floor(waveZoom.start * (n - 1))) : 0;
    const idx1 =
      statsScope === 'viewport'
        ? Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(waveZoom.end * (n - 1))))
        : n - 1;
    const vVolts = ds.vVolts.subarray(idx0, idx1 + 1);
    const iAmps = ds.iAmps.subarray(idx0, idx1 + 1);
    const vDisp = adcMillivolts ? ds.vAdcMv.subarray(idx0, idx1 + 1) : vVolts;
    const iDisp = adcMillivolts ? ds.iAdcMv.subarray(idx0, idx1 + 1) : iAmps;
    return computeWaveformStatsFromArrays({
      vDisp,
      iDisp,
      vVolts,
      iAmps,
      sampleRateHz: fs,
      scope: statsScope,
      sourceLabel: `Capture #${ds.id}`,
      totalBufferSamples: n,
      filtered: filterCfg.enabled,
      adcMillivolts,
      gapCount: ds.header.droppedSamples > 0 ? 1 : 0,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    collapsed,
    leftTab,
    statsScope,
    viewMode,
    rollSubMode,
    rollWindowSec,
    rollWaveWindowMs,
    waveZoom.start,
    waveZoom.end,
    recZoom.start,
    recZoom.end,
    adcMillivolts,
    filterKey,
    liveRunning,
    pausedDataVersion,
  ]);

  const spectral: SpectralAnalysis | null = useMemo(() => {
    if (collapsed || leftTab !== 'harmonics') return null;
    const { dataset: ds, rollWave: rw, recWave: rcw } = latestDataRef.current;

    if (viewMode === 'rec') {
      if (!rcw || rcw.length < 16) return null;
      const ring = rcw.ring;
      const ringLen = ring.length;
      if (statsScope === 'buffer') {
        return computeSpectralAnalysisFromRing({
          ring,
          startLogical: 0,
          count: ringLen,
          scope: 'buffer',
          adcMillivolts,
          filterCfg,
          liveRunning,
          fundamentalMode: fundMode,
          maxHarmonic: maxHarm,
        });
      }
      const idx0 = Math.max(0, Math.min(ringLen - 2, Math.round(recZoom.start * (ringLen - 1))));
      const idx1 = Math.min(ringLen - 1, Math.max(idx0 + 1, Math.round(recZoom.end * (ringLen - 1))));
      return computeSpectralAnalysisFromRing({
        ring,
        startLogical: idx0,
        count: idx1 - idx0 + 1,
        scope: 'viewport',
        adcMillivolts,
        filterCfg,
        liveRunning,
        fundamentalMode: fundMode,
        maxHarmonic: maxHarm,
      });
    }

    if (viewMode === 'roll') {
      if (!rw || rw.length < 16) return null;
      const ring = rw.ring;
      const ringLen = ring.length;
      if (statsScope === 'buffer' || rollSubMode === 'trend') {
        return computeSpectralAnalysisFromRing({
          ring,
          startLogical: 0,
          count: ringLen,
          scope: statsScope === 'buffer' ? 'buffer' : 'viewport',
          adcMillivolts,
          filterCfg,
          liveRunning,
          fundamentalMode: fundMode,
          maxHarmonic: maxHarm,
        });
      }
      const wFs = ring.sampleRateHz || 80000;
      const targetWinPts = Math.max(16, Math.round((wFs * rollWaveWindowMs) / 1000));
      const winLen = Math.min(ringLen, targetWinPts);
      const winBase = ringLen - winLen;
      const idx0 = Math.max(0, Math.floor(waveZoom.start * (winLen - 1)));
      const idx1 = Math.min(winLen - 1, Math.max(idx0 + 1, Math.ceil(waveZoom.end * (winLen - 1))));
      return computeSpectralAnalysisFromRing({
        ring,
        startLogical: winBase + idx0,
        count: idx1 - idx0 + 1,
        scope: 'viewport',
        adcMillivolts,
        filterCfg,
        liveRunning,
        fundamentalMode: fundMode,
        maxHarmonic: maxHarm,
      });
    }

    // TIME / SPLIT / FFT capture dataset
    if (!ds || ds.vVolts.length < 16) return null;
    const n = ds.vVolts.length;
    const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
    const idx0 = statsScope === 'viewport' ? Math.max(0, Math.floor(waveZoom.start * (n - 1))) : 0;
    const idx1 =
      statsScope === 'viewport'
        ? Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(waveZoom.end * (n - 1))))
        : n - 1;
    const vVolts = ds.vVolts.subarray(idx0, idx1 + 1);
    const iAmps = ds.iAmps.subarray(idx0, idx1 + 1);
    const vDisp = adcMillivolts ? ds.vAdcMv.subarray(idx0, idx1 + 1) : vVolts;
    const iDisp = adcMillivolts ? ds.iAdcMv.subarray(idx0, idx1 + 1) : iAmps;
    return computeSpectralAnalysisFromArrays({
      vDisp,
      iDisp,
      vVolts,
      iAmps,
      sampleRateHz: fs,
      scope: statsScope,
      totalBufferSamples: n,
      adcMillivolts,
      filtered: filterCfg.enabled,
      fundamentalMode: fundMode,
      maxHarmonic: maxHarm,
      maxFftN: liveRunning ? 16384 : 65536,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    collapsed,
    leftTab,
    statsScope,
    fundMode,
    maxHarm,
    viewMode,
    rollSubMode,
    rollWaveWindowMs,
    waveZoom.start,
    waveZoom.end,
    recZoom.start,
    recZoom.end,
    adcMillivolts,
    filterKey,
    liveRunning,
    pausedDataVersion,
  ]);

  if (collapsed) {
    return (
      <section className="bottom-dock collapsed">
        <div className="instrument-panel">
          <div className="instrument-header">
            <div className="instrument-title">
              <span>STATISTICS, HARMONICS, EVENT LOG &amp; INSPECTOR ({logs.length} events)</span>
            </div>
            <div className="instrument-controls">
              <button className="btn" onClick={onToggleCollapse} title="Expand bottom statistics, harmonics, log, and capture inspector dock">
                ▲ EXPAND DOCK
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const submitConsole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmdText.trim() || !onSendRawConsole) return;
    const c = cmdText.trim();
    setCmdText('');
    await onSendRawConsole(c);
  };

  return (
    <section className="bottom-dock" aria-label="Statistics, event log, and instrument inspector">
      {/* Left panel: Tabbed Statistics + Event & Capture Log */}
      <div className="instrument-panel">
        <div className="instrument-header">
          <div className="seg-group" role="tablist" aria-label="Statistics, harmonics, and event log tabs">
            <button
              className={`seg-btn ${leftTab === 'stats' ? 'active' : ''}`}
              role="tab"
              aria-selected={leftTab === 'stats'}
              onClick={() => setLeftTab('stats')}
              title="Waveform & power statistics (RMS, DC, peak-to-peak, crest factor, P/S/Q, PF, energy, I²t)"
            >
              STATISTICS
            </button>
            <button
              className={`seg-btn ${leftTab === 'harmonics' ? 'active' : ''}`}
              role="tab"
              aria-selected={leftTab === 'harmonics'}
              onClick={() => setLeftTab('harmonics')}
              title="Harmonic Analyzer (THD, H1–H25, phase, power) and Top-15 Spectral Peak Table"
            >
              HARMONICS &amp; PEAKS
            </button>
            <button
              className={`seg-btn ${leftTab === 'log' ? 'active' : ''}`}
              role="tab"
              aria-selected={leftTab === 'log'}
              onClick={() => setLeftTab('log')}
              title="Live connection, capture, calibration, and stream gap event log"
            >
              EVENT LOG ({logs.length})
            </button>
          </div>
          <div className="instrument-controls">
            {leftTab === 'stats' || leftTab === 'harmonics' ? (
              <>
                {leftTab === 'harmonics' && (
                  <div className="seg-group" role="group" aria-label="Fundamental frequency mode">
                    {(['auto', 50, 60] as const).map((m) => (
                      <button
                        key={String(m)}
                        className={`seg-btn ${fundMode === m ? 'active' : ''}`}
                        onClick={() => setFundMode(m)}
                        title={
                          m === 'auto'
                            ? 'Auto-detect fundamental frequency from signal'
                            : `Lock fundamental to ${m} Hz`
                        }
                      >
                        {m === 'auto' ? 'f₁ AUTO' : `${m}Hz`}
                      </button>
                    ))}
                  </div>
                )}
                <div className="seg-group" role="group" aria-label="Analysis range scope">
                  <button
                    className={`seg-btn ${statsScope === 'viewport' ? 'active' : ''}`}
                    onClick={() => setStatsScope('viewport')}
                    title="Compute over the currently visible/zoomed graph viewport"
                  >
                    VIEWPORT
                  </button>
                  <button
                    className={`seg-btn ${statsScope === 'buffer' ? 'active' : ''}`}
                    onClick={() => setStatsScope('buffer')}
                    title="Compute over the retained buffer"
                  >
                    BUFFER
                  </button>
                </div>
              </>
            ) : (
              <button className="btn" onClick={onClearLogs} title="Clear all entries from the event log">
                CLEAR
              </button>
            )}
            <button className="btn" onClick={onToggleCollapse} title="Collapse dock for taller graph">▼ HIDE</button>
          </div>
        </div>

        {leftTab === 'stats' ? (
          <div className="stats-body">
            {!stats ? (
              <div className="stats-empty">
                No signal data yet — start LIVE or take a SINGLE capture to inspect viewport &amp; buffer statistics.
              </div>
            ) : stats.kind === 'waveform' ? (
              <>
                <div className="stats-meta">
                  <span className="stats-pill accent">
                    {stats.scope === 'viewport' ? 'VIEWPORT' : 'WHOLE BUFFER'}
                  </span>
                  <span>
                    {stats.sampleCount.toLocaleString()}
                    {stats.scope === 'viewport' && stats.sampleCount !== stats.totalBufferSamples
                      ? ` / ${stats.totalBufferSamples.toLocaleString()}`
                      : ''}{' '}
                    pts
                  </span>
                  <span>·</span>
                  <span>{formatDurationSec(stats.durationSec)}</span>
                  <span>·</span>
                  <span>{(stats.sampleRateHz / 1000).toFixed(1)} kSPS</span>
                  {stats.filtered ? (
                    <span className="stats-pill flt">FLT ON</span>
                  ) : stats.filterSkippedReason ? (
                    <span className="stats-pill warn" title="Slice exceeds on-the-fly filter cap; stats computed on raw samples">
                      {stats.filterSkippedReason.toUpperCase()}
                    </span>
                  ) : (
                    <span className="stats-pill">RAW</span>
                  )}
                  {stats.gapCount > 0 && (
                    <span className="stats-pill err">⚠ {stats.gapCount} GAP{stats.gapCount > 1 ? 'S' : ''}</span>
                  )}
                </div>

                <div className="stats-grid">
                  <table className="stats-table">
                    <thead>
                      <tr>
                        <th title="Time-domain waveform metric">METRIC</th>
                        <th
                          className="num"
                          style={{ color: 'var(--metric-voltage)' }}
                          title={stats.adcMillivolts ? 'Voltage channel raw ADC input (mV)' : 'Isolated voltage channel (V)'}
                        >
                          VOLTAGE ({stats.adcMillivolts ? 'mV' : 'V'})
                        </th>
                        <th
                          className="num"
                          style={{ color: 'var(--metric-current)' }}
                          title={stats.adcMillivolts ? 'Current channel raw ADC input (mV)' : 'Isolated shunt current channel (A)'}
                        >
                          CURRENT ({stats.adcMillivolts ? 'mV' : 'A'})
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td title="True root-mean-square magnitude including DC component: √(mean(x²))">RMS (Total)</td>
                        <td className="num">{fmtV(stats.v.rms, stats.adcMillivolts)}</td>
                        <td className="num">{fmtI(stats.i.rms, stats.adcMillivolts)}</td>
                      </tr>
                      <tr>
                        <td title="AC-coupled RMS (standard deviation σ around the DC mean): √(mean((x − mean)²))">AC RMS (σ)</td>
                        <td className="num">{fmtV(stats.v.acRms, stats.adcMillivolts)}</td>
                        <td className="num">{fmtI(stats.i.acRms, stats.adcMillivolts)}</td>
                      </tr>
                      <tr>
                        <td title="Arithmetic average (DC offset) over the analyzed window">Mean (DC)</td>
                        <td className="num">{fmtV(stats.v.mean, stats.adcMillivolts, true)}</td>
                        <td className="num">{fmtI(stats.i.mean, stats.adcMillivolts, true)}</td>
                      </tr>
                      <tr>
                        <td title="Minimum and maximum instantaneous sample values in the window">Min / Max</td>
                        <td className="num">
                          {stats.v.min.toFixed(1)} / {stats.v.max >= 0 ? '+' : ''}{stats.v.max.toFixed(1)}
                        </td>
                        <td className="num">
                          {fmtI(stats.i.min, stats.adcMillivolts)} / {fmtI(stats.i.max, stats.adcMillivolts, true)}
                        </td>
                      </tr>
                      <tr>
                        <td title="Full peak-to-peak excursion (Max − Min)">Peak-to-Peak</td>
                        <td className="num">{fmtV(stats.v.pkPk, stats.adcMillivolts)}</td>
                        <td className="num">{fmtI(stats.i.pkPk, stats.adcMillivolts)}</td>
                      </tr>
                      <tr>
                        <td title="Ratio of peak absolute value to RMS (1.41× for a pure sine; >2.5× for rectifier-capacitor spikes)">Crest Factor</td>
                        <td className="num">{stats.v.crestFactor.toFixed(2)}×</td>
                        <td className="num">{stats.i.crestFactor.toFixed(2)}×</td>
                      </tr>
                    </tbody>
                  </table>

                  <table className="stats-table">
                    <thead>
                      <tr>
                        <th title="Power, energy, let-through, and grid timing metrics">POWER &amp; TIMING</th>
                        <th className="num" style={{ color: 'var(--metric-power)' }} title="Computed over the selected scope">VALUE</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td title="Active (real) power: P = mean(v[k] × i[k])">Real Power (P)</td>
                        <td className="num">{fmtPower(stats.realPowerW, 'W', true)}</td>
                      </tr>
                      <tr>
                        <td title="Apparent Power S = Vrms × Irms and non-active power Q = √(S² − P²)">Apparent / Q</td>
                        <td className="num">
                          {fmtPower(stats.apparentPowerVa, 'VA')} · {fmtPower(stats.reactivePowerVar, 'var')}
                        </td>
                      </tr>
                      <tr>
                        <td title="True Power Factor (P / S), combining both phase displacement and harmonic distortion">Power Factor</td>
                        <td className="num">{stats.powerFactor.toFixed(3)}</td>
                      </tr>
                      <tr>
                        <td title="Maximum positive (consumed) and negative (returned) instantaneous power v[k] × i[k]">Peak Inst. P</td>
                        <td className="num">
                          {fmtPower(stats.peakPosPowerW, 'W', true)} / {fmtPower(stats.peakNegPowerW, 'W')}
                        </td>
                      </tr>
                      <tr>
                        <td title="Cumulative real energy integrated over the analyzed window: ∫ v(t)·i(t) dt">Window Energy</td>
                        <td className="num">{formatEnergyJ(stats.energyJ)}</td>
                      </tr>
                      <tr>
                        <td title="Current-squared-time thermal let-through energy ∫ i²(t) dt (useful for inrush & fuse sizing)">I²t (Let-thru)</td>
                        <td className="num">{formatI2t(stats.i2tA2s)}</td>
                      </tr>
                      <tr>
                        <td title="Fundamental AC line frequency estimated via LPF + zero-crossing least-squares regression">Mains Freq</td>
                        <td className="num" style={{ color: stats.estFreqHz ? 'var(--metric-freq)' : 'var(--text-muted)' }}>
                          {stats.estFreqHz !== null
                            ? `${stats.estFreqHz.toFixed(3)} Hz (${stats.freqCycles} cyc)`
                            : '— (<1 cyc)'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                <div className="stats-meta">
                  <span className="stats-pill accent">
                    {stats.scope === 'viewport'
                      ? waveZoom.start > 1e-4 || waveZoom.end < 1 - 1e-4
                        ? 'VIEWPORT (ZOOM)'
                        : `VIEWPORT (${rollWindowSec >= 60 ? `${rollWindowSec / 60}m` : `${rollWindowSec}s`})`
                      : 'WHOLE BUFFER'}
                  </span>
                  <span>
                    {stats.pointCount.toLocaleString()}
                    {stats.scope === 'viewport' && stats.pointCount !== stats.totalBufferPoints
                      ? ` / ${stats.totalBufferPoints.toLocaleString()}`
                      : ''}{' '}
                    pts
                  </span>
                  <span>·</span>
                  <span>{formatDurationSec(stats.durationSec)}</span>
                  <span>·</span>
                  <span>Energy {formatEnergyJ(stats.energyJ)}</span>
                  {stats.totalDrops > 0 && (
                    <span className="stats-pill err">⚠ {stats.totalDrops.toLocaleString()} DROPS</span>
                  )}
                </div>

                <table className="stats-table">
                  <thead>
                    <tr>
                      <th title="Aggregated trend channel">TREND SERIES</th>
                      <th className="num" title="Minimum value across trend points in scope">MIN</th>
                      <th className="num" title="Arithmetic mean across trend points in scope">MEAN</th>
                      <th className="num" title="Maximum value across trend points in scope">MAX</th>
                      <th className="num" title="Standard deviation (spread/ripple) across trend points in scope">σ (STD)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td style={{ color: 'var(--metric-voltage)' }}>
                        Voltage ({stats.adcMillivolts ? 'ADC mV' : 'Vrms'})
                      </td>
                      <td className="num">{stats.v.min.toFixed(2)}</td>
                      <td className="num">{stats.v.mean.toFixed(2)}</td>
                      <td className="num">{stats.v.max.toFixed(2)}</td>
                      <td className="num">{stats.v.std.toFixed(3)}</td>
                    </tr>
                    <tr>
                      <td style={{ color: 'var(--metric-current)' }}>
                        Current ({stats.adcMillivolts ? 'ADC mV' : 'Irms'})
                      </td>
                      <td className="num">{fmtI(stats.i.min, stats.adcMillivolts)}</td>
                      <td className="num">{fmtI(stats.i.mean, stats.adcMillivolts)}</td>
                      <td className="num">{fmtI(stats.i.max, stats.adcMillivolts)}</td>
                      <td className="num">{fmtI(stats.i.std, stats.adcMillivolts)}</td>
                    </tr>
                    <tr>
                      <td style={{ color: 'var(--metric-power)' }}>Real Power (W)</td>
                      <td className="num">{stats.p.min.toFixed(2)}</td>
                      <td className="num">{stats.p.mean.toFixed(2)}</td>
                      <td className="num">{stats.p.max.toFixed(2)}</td>
                      <td className="num">{stats.p.std.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Power Factor</td>
                      <td className="num">{stats.pf.min.toFixed(3)}</td>
                      <td className="num">{stats.pf.mean.toFixed(3)}</td>
                      <td className="num">{stats.pf.max.toFixed(3)}</td>
                      <td className="num">{stats.pf.std.toFixed(3)}</td>
                    </tr>
                    <tr>
                      <td style={{ color: 'var(--metric-freq)' }}>Mains Freq (Hz)</td>
                      <td className="num">{stats.freq ? stats.freq.min.toFixed(3) : '—'}</td>
                      <td className="num">{stats.freq ? stats.freq.mean.toFixed(3) : '—'}</td>
                      <td className="num">{stats.freq ? stats.freq.max.toFixed(3) : '—'}</td>
                      <td className="num">{stats.freq ? `${(stats.freq.std * 1000).toFixed(1)} mHz` : '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            )}
          </div>
        ) : leftTab === 'harmonics' ? (
          <div className="stats-body">
            {!spectral || spectral.nFft === 0 ? (
              <div className="stats-empty">
                No raw waveform data yet — start LIVE, record in REC, or take a SINGLE capture to inspect harmonics and spectral peaks.
              </div>
            ) : (
              <>
                <div className="stats-meta">
                  <span
                    className="stats-pill accent"
                    title={
                      spectral.scope === 'viewport'
                        ? 'Harmonics & peaks computed over the currently visible/zoomed graph viewport'
                        : 'Harmonics & peaks computed over the retained buffer'
                    }
                  >
                    {spectral.scope === 'viewport' ? 'VIEWPORT' : 'BUFFER'}
                  </span>
                  <span title="Detected or locked fundamental AC frequency f₁ and exact integer cycle count used for leak-free harmonic DFT">
                    f₁{' '}
                    <strong style={{ color: 'var(--metric-freq)' }}>
                      {spectral.fundamentalHz !== null ? `${spectral.fundamentalHz.toFixed(2)} Hz` : '—'}
                    </strong>
                    {spectral.harmonicCycles > 0 ? ` (${spectral.harmonicCycles} cyc)` : ''}
                  </span>
                  <span>·</span>
                  <span title="Voltage Total Harmonic Distortion relative to fundamental H1: √(Σ V_h²) / V₁ × 100%">
                    THD<sub>V</sub>{' '}
                    <strong style={{ color: 'var(--metric-voltage)' }}>
                      {spectral.thdVPct !== null ? `${spectral.thdVPct.toFixed(2)}%` : '—'}
                    </strong>
                  </span>
                  <span>·</span>
                  <span
                    title={
                      spectral.thdIOddPct !== null && spectral.thdIEvenPct !== null
                        ? `Current Total Harmonic Distortion (THD_F) — Odd harmonics: ${spectral.thdIOddPct.toFixed(1)}% · Even harmonics: ${spectral.thdIEvenPct.toFixed(1)}%`
                        : 'Current Total Harmonic Distortion relative to fundamental H1 (THD_F)'
                    }
                  >
                    THD<sub>I</sub>{' '}
                    <strong style={{ color: 'var(--metric-current)' }}>
                      {spectral.thdIPct !== null ? `${spectral.thdIPct.toFixed(1)}%` : '—'}
                    </strong>
                  </span>
                  {spectral.displacementPf !== null && (
                    <>
                      <span>·</span>
                      <span title="Displacement Power Factor cos(φ₁) from fundamental V–I phase shift, and Distortion Factor I₁ / I_ac_rms (True PF ≈ DPF × DF)">
                        DPF {spectral.displacementPf.toFixed(3)}
                        {spectral.distortionFactor !== null ? ` · DF ${spectral.distortionFactor.toFixed(3)}` : ''}
                      </span>
                    </>
                  )}
                  <span>·</span>
                  <span title="Hann-windowed radix-2 FFT size and frequency bin spacing (fs / N) used for the Spectral Peak Table">
                    FFT {spectral.nFft.toLocaleString()} ({spectral.binHz.toFixed(spectral.binHz < 10 ? 2 : 1)} Hz/bin)
                  </span>
                  {spectral.filtered ? (
                    <span className="stats-pill flt" title="Analysis computed after applying the active DSP soft filter">FLT ON</span>
                  ) : (
                    <span className="stats-pill" title="Analysis computed directly on unfiltered raw samples">RAW</span>
                  )}
                </div>

                <div className="harmonics-grid">
                  {/* Left: Harmonic Analyzer */}
                  <div className="harmonics-pane">
                    <div className="harmonics-subhead">
                      <span title="Exact integer-cycle Goertzel DFT evaluated at multiples of f₁ (zero inter-harmonic spectral leakage)">
                        HARMONIC ANALYZER (H1–H{maxHarm})
                      </span>
                      <div className="seg-group" role="group" aria-label="Max harmonic order">
                        {([15, 25] as const).map((h) => (
                          <button
                            key={h}
                            className={`seg-btn ${maxHarm === h ? 'active' : ''}`}
                            onClick={() => setMaxHarm(h)}
                            title={`Display harmonic orders H1 through H${h}`}
                          >
                            H{h}
                          </button>
                        ))}
                      </div>
                    </div>
                    {spectral.harmonics.length === 0 ? (
                      <div className="stats-empty" style={{ padding: '8px 2px' }}>
                        Need ≥ 1 full fundamental cycle in window (or set f₁ to 50/60 Hz).
                      </div>
                    ) : (
                      <div className="harmonics-scroll">
                        <table className="stats-table harmonics-table">
                          <thead>
                            <tr>
                              <th title="Harmonic order (integer multiple of fundamental f₁; H1 = fundamental, odd orders dominate symmetric non-linear loads)">
                                H
                              </th>
                              <th className="num" title="Harmonic frequency (order × f₁)">
                                FREQ
                              </th>
                              <th
                                className="num"
                                style={{ color: 'var(--metric-voltage)' }}
                                title={
                                  spectral.adcMillivolts
                                    ? 'Voltage ADC RMS magnitude (mV) at this harmonic — hover cell for %H1 and dBc'
                                    : 'Line voltage RMS magnitude (V) at this harmonic — hover cell for %H1 and dBc'
                                }
                              >
                                V ({spectral.adcMillivolts ? 'mV' : 'V'})
                              </th>
                              <th
                                className="num"
                                style={{ color: 'var(--metric-current)' }}
                                title={
                                  spectral.adcMillivolts
                                    ? 'Current ADC RMS magnitude (mV) at this harmonic — hover cell for %H1 and dBc'
                                    : 'Load current RMS magnitude (A/mA) at this harmonic — hover cell for %H1 and dBc'
                                }
                              >
                                I ({spectral.adcMillivolts ? 'mV' : 'A'})
                              </th>
                              <th
                                className="num"
                                title="Current harmonic magnitude as a percentage of fundamental current H1 (I_h / I₁ × 100%)"
                              >
                                %H1<sub>I</sub>
                              </th>
                              <th
                                className="num"
                                title="Phase angle of Current relative to Voltage at this harmonic (−180°..+180°; negative = inductive/lagging, positive = capacitive/leading)"
                              >
                                ∠I−V
                              </th>
                              <th
                                className="num"
                                style={{ color: 'var(--metric-power)' }}
                                title="Real power contributed at this harmonic: P_h = V_h × I_h × cos(∠I−V)"
                              >
                                P (W)
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {spectral.harmonics.map((row) => {
                              const barPct = Math.max(0, Math.min(100, row.iPctOfFund));
                              return (
                                <tr key={row.order} className={row.order === 1 ? 'harm-row-fund' : ''}>
                                  <td>H{row.order}</td>
                                  <td className="num">{fmtFreq(row.freqHz)}</td>
                                  <td className="num" title={`${row.vPctOfFund.toFixed(2)}% of H1 (${row.vDbc.toFixed(1)} dBc)`}>
                                    {spectral.adcMillivolts
                                      ? `${row.vRms.toFixed(2)}`
                                      : row.vRms >= 10
                                        ? row.vRms.toFixed(1)
                                        : row.vRms.toFixed(2)}
                                  </td>
                                  <td className="num" title={`${row.iPctOfFund.toFixed(1)}% of H1 (${row.iDbc.toFixed(1)} dBc)`}>
                                    {fmtI(row.iRms, spectral.adcMillivolts)}
                                  </td>
                                  <td className="num harm-bar-cell">
                                    <div className="harm-bar-wrap">
                                      <div className="harm-bar-fill" style={{ width: `${barPct}%` }} />
                                      <span>{row.iPctOfFund.toFixed(row.iPctOfFund >= 10 ? 1 : 2)}%</span>
                                    </div>
                                  </td>
                                  <td className="num">
                                    {row.phaseDeg !== null
                                      ? `${row.phaseDeg >= 0 ? '+' : ''}${row.phaseDeg.toFixed(1)}°`
                                      : '—'}
                                  </td>
                                  <td className="num">
                                    {Math.abs(row.powerW) >= 0.01
                                      ? `${row.powerW >= 0 ? '+' : ''}${row.powerW.toFixed(2)}`
                                      : '0.00'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Right: Top-N Spectral Peak Table */}
                  <div className="harmonics-pane">
                    <div className="harmonics-subhead">
                      <span title="Top local spectral maxima across the full FFT bandwidth (DC to Nyquist) with parabolic sub-bin frequency interpolation">
                        SPECTRAL PEAK TABLE (TOP {(peakCh === 'i' ? spectral.peaksI : spectral.peaksV).length})
                      </span>
                      <div className="seg-group" role="group" aria-label="Peak table channel">
                        <button
                          className={`seg-btn ${peakCh === 'i' ? 'active' : ''}`}
                          style={{ color: peakCh === 'i' ? 'var(--metric-current)' : undefined }}
                          onClick={() => setPeakCh('i')}
                          title="Show top spectral peaks for the Current channel"
                        >
                          CURRENT
                        </button>
                        <button
                          className={`seg-btn ${peakCh === 'v' ? 'active' : ''}`}
                          style={{ color: peakCh === 'v' ? 'var(--metric-voltage)' : undefined }}
                          onClick={() => setPeakCh('v')}
                          title="Show top spectral peaks for the Voltage channel"
                        >
                          VOLTAGE
                        </button>
                      </div>
                    </div>
                    <div className="harmonics-scroll">
                      <table className="stats-table harmonics-table">
                        <thead>
                          <tr>
                            <th title="Peak rank sorted by descending RMS magnitude">#</th>
                            <th className="num" title="Parabolically interpolated peak frequency across Hann-windowed FFT">
                              FREQ
                            </th>
                            <th
                              className="num"
                              style={{ color: peakCh === 'i' ? 'var(--metric-current)' : 'var(--metric-voltage)' }}
                              title="Interpolated single-sided RMS magnitude of the spectral peak (hover cell for absolute dB)"
                            >
                              MAG RMS
                            </th>
                            <th className="num" title="Decibels relative to the #1 strongest peak (0.0 dBc = dominant tone)">
                              dBc
                            </th>
                            <th
                              className="num"
                              title="Tone classification: H1 = fundamental, Hn = harmonic, SUB = sub-harmonic (< f₁), CHOP = AMC chopper/alias, INTER = interharmonic / switching spur"
                            >
                              TAG
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {(peakCh === 'i' ? spectral.peaksI : spectral.peaksV).length === 0 ? (
                            <tr>
                              <td colSpan={5} style={{ color: 'var(--text-muted)', padding: '8px 6px' }}>
                                No spectral peaks above noise floor.
                              </td>
                            </tr>
                          ) : (
                            (peakCh === 'i' ? spectral.peaksI : spectral.peaksV).map((pk) => {
                              const tagTip =
                                pk.tagKind === 'fund'
                                  ? 'Fundamental AC frequency (H1)'
                                  : pk.tagKind === 'harm'
                                    ? `Integer harmonic of fundamental (${pk.tag})`
                                    : pk.tagKind === 'chop'
                                      ? 'AMC3302/AMC3330 isolated amplifier chopper tone or Nyquist alias'
                                      : pk.tagKind === 'sub'
                                        ? 'Sub-harmonic / low-frequency modulation below fundamental f₁'
                                        : 'Interharmonic or switching tone (non-integer multiple of f₁)';
                              return (
                                <tr key={pk.rank} className={pk.rank === 1 ? 'harm-row-fund' : ''}>
                                  <td>{pk.rank}</td>
                                  <td className="num">{fmtFreq(pk.freqHz)}</td>
                                  <td className="num" title={`${pk.magDb.toFixed(1)} dB`}>
                                    {peakCh === 'i'
                                      ? fmtI(pk.magRms, spectral.adcMillivolts)
                                      : fmtV(pk.magRms, spectral.adcMillivolts)}
                                  </td>
                                  <td className="num">{pk.dbc.toFixed(1)}</td>
                                  <td className="num">
                                    <span
                                      title={tagTip}
                                      className={`stats-pill ${
                                        pk.tagKind === 'fund'
                                          ? 'accent'
                                          : pk.tagKind === 'chop'
                                            ? 'warn'
                                            : pk.tagKind === 'sub'
                                              ? 'flt'
                                              : ''
                                      }`}
                                    >
                                      {pk.tag}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="log-table-wrap">
            <table className="log-table">
              <thead>
                <tr>
                  <th style={{ width: 84 }}>TIME</th>
                  <th style={{ width: 52 }}>SRC</th>
                  <th style={{ width: 96 }}>EVENT</th>
                  <th>DETAILS</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--text-muted)', padding: '12px 8px' }}>
                      Waiting for device activity…
                    </td>
                  </tr>
                ) : (
                  logs.map((entry) => (
                    <tr
                      key={entry.id}
                      className={
                        entry.level === 'error'
                          ? 'log-row-error'
                          : entry.level === 'warn'
                            ? 'log-row-warn'
                            : entry.level === 'ok'
                              ? 'log-row-ok'
                              : ''
                      }
                    >
                      <td style={{ color: 'var(--text-muted)' }}>{entry.time}</td>
                      <td style={{ fontWeight: 600 }}>{entry.source}</td>
                      <td>{entry.type}</td>
                      <td title={entry.message}>{entry.message}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Right panel: Quick Capture / Device Info / USB Console Inspector */}
      <div className="instrument-panel">
        <div className="instrument-header">
          <div className="seg-group" role="tablist">
            <button
              className={`seg-btn ${tab === 'capture' ? 'active' : ''}`}
              onClick={() => setTab('capture')}
              title="Sample rate, oversampling, burst size, roll window, and quick device dialogs"
            >
              CAPTURE
            </button>
            <button
              className={`seg-btn ${tab === 'device' ? 'active' : ''}`}
              onClick={() => setTab('device')}
              title="Board revision, firmware version, memory, Wi-Fi RSSI, ADC ranges, and Core-1 stream stats"
            >
              DEVICE INFO
            </button>
            <button
              className={`seg-btn ${tab === 'console' ? 'active' : ''}`}
              onClick={() => setTab('console')}
              title="Interactive USB Serial/JTAG CLI console (available when connected over USB)"
            >
              USB CONSOLE
            </button>
          </div>
          <div className="instrument-controls">
            {tab === 'device' && (
              <button
                className="btn"
                disabled={transportKind === 'disconnected'}
                onClick={onRefreshStatus}
                title="Re-query device status and ADC registers"
              >
                ↻ REFRESH
              </button>
            )}
          </div>
        </div>

        <div className="inspector-body">
          {tab === 'capture' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="form-grid">
                <div className="field">
                  <label>Sample Rate / Ch</label>
                  <select
                    className="select"
                    value={captureOpts.rate_hz}
                    onChange={(e) =>
                      onChangeCaptureOpts({
                        ...captureOpts,
                        rate_hz: Number(e.target.value),
                        mode: 'll',
                        sclk_hz: 26666667,
                      })
                    }
                    title="Simultaneous output sample rate per channel (lower rates enable higher hardware OSR and lower current noise floor)"
                  >
                    <option value={5000}>5 kSPS (64× OSR · ~7 mA floor)</option>
                    <option value={10000}>10 kSPS (34× OSR · ~9 mA floor)</option>
                    <option value={20000}>20 kSPS (17× OSR · ~13 mA floor)</option>
                    <option value={40000}>40 kSPS (7× OSR · ~20 mA floor)</option>
                    <option value={50000}>50 kSPS (5× OSR · ~23 mA floor)</option>
                    <option value={80000}>80 kSPS (2× OSR · gapless max)</option>
                    <option value={100000}>100 kSPS (1× · near ceiling)</option>
                    <option value={125000}>125 kSPS (stress test · may drop)</option>
                    <option value={150000}>150 kSPS (stress test · will drop)</option>
                    <option value={250000}>250 kSPS (burst FFT only)</option>
                    <option value={0}>MAX (~428 kSPS burst only)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Burst Sample Pairs</label>
                  <select
                    className="select"
                    value={captureOpts.count}
                    onChange={(e) => onChangeCaptureOpts({ ...captureOpts, count: Number(e.target.value) })}
                    title="Number of simultaneous V+I sample pairs per single-shot or burst capture (up to 262,144 pairs in ESP32-S3 PSRAM)"
                  >
                    {[200, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144].map((n) => (
                      <option key={n} value={n}>{n.toLocaleString()} pairs ({((n * 4) / 1024).toFixed(n < 256 ? 1 : 0)} KiB)</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>Burst Poll Interval</label>
                  <select
                    className="select"
                    value={liveIntervalMs}
                    onChange={(e) => onChangeLiveInterval(Number(e.target.value))}
                    title="Delay between consecutive captures in non-streaming LIVE burst modes (TIME / FFT / SPLIT)"
                  >
                    <option value={0}>Max (0 ms)</option>
                    <option value={50}>50 ms</option>
                    <option value={100}>100 ms</option>
                    <option value={250}>250 ms</option>
                    <option value={500}>500 ms</option>
                    <option value={1000}>1.0 s</option>
                  </select>
                </div>

                <div className="field">
                  <label>Hardware Oversampling (OSR)</label>
                  <select
                    className="select"
                    value={captureOpts.osr ?? 0}
                    onChange={(e) =>
                      onChangeCaptureOpts({ ...captureOpts, osr: Number(e.target.value) })
                    }
                    title="Core-1 IRAM LL-2SDO boxcar oversampling reduces AMC3302 aliased noise before decimation"
                  >
                    <option value={0}>Auto (max 0-drop: 2×@80k .. 64×@5k)</option>
                    <option value={1}>Off — 1× Raw (unaveraged)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Roll Wave Max Window</label>
                  <select
                    className="select"
                    value={rollWaveMaxSec}
                    onChange={(e) => onChangeRollWaveMaxSec(Number(e.target.value) as RollWaveMaxSec)}
                    title="Maximum timebase selectable in ROLL WAVE scope view (auto-sizes the browser Uint16 ring buffer)"
                  >
                    {ROLL_WAVE_MAX_SEC_OPTIONS.map((sec) => {
                      const estRate = rollWave?.sampleRateHz || captureOpts.rate_hz || 80000;
                      const estPts = sec * estRate;
                      const ptsLbl =
                        estPts >= 1_000_000
                          ? `${(estPts / 1_000_000).toFixed(1)}M`
                          : `${Math.round(estPts / 1000)}k`;
                      const estMb = calcRollWaveBudgetMb(sec, estRate);
                      return (
                        <option key={sec} value={sec}>
                          {sec >= 60 ? `${sec / 60} min (${sec}s)` : `${sec} s`}
                          {sec === 30 ? ' · Default' : ''} ({ptsLbl} pts · ~{estMb} MB)
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn"
                  onClick={onResetCaptureDefaults}
                  title="Restore default capture & rolling view settings (80 kSPS, 2× Auto OSR, ROLL WAVE + FFT)"
                >
                  ↺ Capture Defaults
                </button>
                <button
                  className="btn"
                  disabled={transportKind === 'disconnected'}
                  onClick={onOpenWifi}
                  title="Configure Wi-Fi station SSID, password, hostname, and auto-connect in NVS"
                >
                  Wi-Fi Setup…
                </button>
                <button
                  className="btn"
                  disabled={transportKind === 'disconnected'}
                  onClick={onOpenAdc}
                  title="Select ADS8681W input voltage ranges and inspect/clear AVDD alarms"
                >
                  ADC Ranges…
                </button>
                <button
                  className="btn"
                  disabled={transportKind === 'disconnected'}
                  onClick={onOpenCal}
                  title="Run zero-offset or AC RMS span calibration and persist constants to NVS"
                >
                  Calibration…
                </button>
              </div>
            </div>
          )}

          {tab === 'device' && (
            status ? (
              <table className="kv-table">
                <tbody>
                  <tr><td>Board / FW</td><td>{status.board} {status.rev} · v{status.fw_version} ({status.idf_version})</td></tr>
                  <tr><td>MCU / MAC</td><td>ESP32-S3 {status.chip_rev} @ {status.cpu_mhz} MHz · {status.mac}</td></tr>
                  <tr><td>Memory</td><td>Flash {(status.flash_bytes / 1048576).toFixed(0)} MB · PSRAM {(status.psram_bytes / 1048576).toFixed(0)} MB ({(status.free_psram_bytes / 1024).toFixed(0)} KiB free)</td></tr>
                  <tr><td>Power / Temp</td><td>{status.power_source} · Die {status.temp_c?.toFixed(1) ?? 'N/A'} °C · Reset {status.reset_reason}</td></tr>
                  <tr><td>Wi-Fi / mDNS</td><td>{status.wifi.mode.toUpperCase()} · {status.wifi.ssid || '—'} · {status.wifi.ip} · {status.wifi.mdns_name}{status.wifi.connected ? ` (${status.wifi.rssi} dBm, TX ${status.wifi.tx_power_dbm} dBm)` : ` (TX ${status.wifi.tx_power_dbm} dBm)`}</td></tr>
                  <tr><td>ADC Ranges</td><td>I: {status.adc?.i_range_name ?? '—'} · V: {status.adc?.v_range_name ?? '—'}</td></tr>
                  {adcRegs && (
                    <tr><td>ADC Alarms</td><td>U7=0x{adcRegs.current.alarm.toString(16).padStart(4, '0')} · U8=0x{adcRegs.voltage.alarm.toString(16).padStart(4, '0')}</td></tr>
                  )}
                  {status.stream_stats && (
                    <tr>
                      <td>Last Stream</td>
                      <td>
                        {(status.stream_stats.eff_rate_hz / 1000).toFixed(1)} kSPS
                        {status.stream_stats.eff_osr && status.stream_stats.eff_osr > 1 ? ` (${status.stream_stats.eff_osr}× OSR)` : ''} ·
                        drops(late:{status.stream_stats.drop_late} rvs:{status.stream_stats.drop_rvs} sram:{status.stream_stats.drop_sram} psram:{status.stream_stats.drop_psram}) ·
                        ISR {(status.stream_stats.max_isr_ns / 1000).toFixed(1)} µs ·
                        dt {(status.stream_stats.max_dt_ns / 1000).toFixed(1)} µs
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <p className="hint">Connect a device over USB or Network to inspect live hardware telemetry.</p>
            )
          )}

          {tab === 'console' && (
            <div className="console-box">
              <div className="console-log">
                {consoleLines.length === 0
                  ? (transportKind === 'usb' ? 'Connected to USB Serial/JTAG. Enter any firmware command below.' : 'Raw console is available when connected via USB WebSerial.')
                  : consoleLines.slice(-80).join('\n')}
              </div>
              <form className="console-input-row" onSubmit={submitConsole}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  disabled={transportKind !== 'usb'}
                  placeholder={transportKind === 'usb' ? 'Send CLI command (e.g. info, adc regs, selftest)…' : 'Connect USB to use console'}
                  value={cmdText}
                  onChange={(e) => setCmdText(e.target.value)}
                />
                <button
                  className="btn btn-lg"
                  type="submit"
                  disabled={transportKind !== 'usb'}
                  title="Send CLI command over USB Serial/JTAG"
                >
                  Send
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
