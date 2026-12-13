import { DEFAULT_MANUAL_Y, ManualYBounds, YScaleMode } from './axis';
import {
  clampRollWaveWindowMs,
  DEFAULT_ROLL_WAVE_MAX_SEC,
  ROLL_WAVE_MAX_SEC_OPTIONS,
  ROLL_WAVE_WINDOWS_MS,
  RollWaveMaxSec,
  RollWaveWindowMs,
  WAVE_BUDGET_MB_OPTIONS,
  WaveBudgetMb,
} from './rollRing';
import { TREND_INTERVALS_MS, TrendIntervalMs } from './trend';
import { CaptureOptions } from './types';

export type StoredGraphView = 'time' | 'fft' | 'split' | 'roll' | 'rec';
export type StoredRollSubMode = 'trend' | 'wave';
export type StoredRollTrendSec = 10 | 30 | 60 | 300;
export type StoredFftScope = 'viewport' | 'buffer';

export interface WorkbenchPrefs {
  captureOpts: CaptureOptions;
  liveIntervalMs: number;
  graphView: StoredGraphView;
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
  rollShowFft: boolean;
  rollShowP: boolean;
  rollShowF: boolean;
  showV: boolean;
  showI: boolean;
  showP: boolean;
  fftLog: boolean;
  fftScope: StoredFftScope;
  absTimeAxis: boolean;
  acCoupling: boolean;
  adcMillivolts: boolean;
  yScaleModeWave: YScaleMode;
  yScaleModeRoll: YScaleMode;
  manualY: ManualYBounds;
  dockCollapsed: boolean;
  autoReconnect: boolean;
  lastNetworkHost: string | null;
  wasConnectedNetwork: boolean;
}

export const DEFAULT_CAPTURE_OPTS: CaptureOptions = {
  count: 4096,
  rate_hz: 80000,
  mode: 'll',
  sclk_hz: 26666667,
  osr: 0,
};

export const DEFAULT_LIVE_INTERVAL_MS = 500;

export const DEFAULT_WORKBENCH_PREFS: WorkbenchPrefs = {
  captureOpts: { ...DEFAULT_CAPTURE_OPTS },
  liveIntervalMs: DEFAULT_LIVE_INTERVAL_MS,
  graphView: 'roll',
  rollSubMode: 'wave',
  rollWindowSec: 30,
  rollWaveWindowMs: 250,
  rollWaveMaxSec: DEFAULT_ROLL_WAVE_MAX_SEC,
  trendIntervalMs: 40,
  trendCycleLock: true,
  recBudgetMb: 256,
  recStopWhenFull: false,
  recShowFft: false,
  recSyncOverview: false,
  rollShowFft: true,
  rollShowP: true,
  rollShowF: false,
  showV: true,
  showI: true,
  showP: false,
  fftLog: true,
  fftScope: 'viewport',
  absTimeAxis: false,
  acCoupling: false,
  adcMillivolts: false,
  yScaleModeWave: 'sym',
  yScaleModeRoll: 'zero',
  manualY: { ...DEFAULT_MANUAL_Y },
  dockCollapsed: false,
  autoReconnect: true,
  lastNetworkHost: null,
  wasConnectedNetwork: false,
};

export const LS_PREFS_KEY = 'sigcap.prefs.v1';

const VALID_VIEWS: StoredGraphView[] = ['time', 'fft', 'split', 'roll', 'rec'];
const VALID_SUBMODES: StoredRollSubMode[] = ['trend', 'wave'];
const VALID_TREND_SECS: StoredRollTrendSec[] = [10, 30, 60, 300];
const VALID_YMODES: YScaleMode[] = ['sym', 'zero', 'fit', 'lock'];
const VALID_FFT_SCOPES: StoredFftScope[] = ['viewport', 'buffer'];

function isFiniteNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

export function sanitizePrefs(raw: unknown): WorkbenchPrefs {
  const def = DEFAULT_WORKBENCH_PREFS;
  if (!raw || typeof raw !== 'object') {
    return {
      ...def,
      captureOpts: { ...def.captureOpts },
      manualY: { ...def.manualY },
    };
  }
  const r = raw as Record<string, unknown>;

  const rawCap = (r.captureOpts && typeof r.captureOpts === 'object'
    ? r.captureOpts
    : {}) as Record<string, unknown>;
  const captureOpts: CaptureOptions = {
    count:
      isFiniteNum(rawCap.count) && rawCap.count >= 64 && rawCap.count <= 262144
        ? Math.round(rawCap.count)
        : def.captureOpts.count,
    rate_hz:
      isFiniteNum(rawCap.rate_hz) && rawCap.rate_hz >= 0 && rawCap.rate_hz <= 450000
        ? Math.round(rawCap.rate_hz)
        : def.captureOpts.rate_hz,
    mode: 'll',
    sclk_hz: 26666667,
    osr:
      isFiniteNum(rawCap.osr) && rawCap.osr >= 0 && rawCap.osr <= 64
        ? Math.round(rawCap.osr)
        : def.captureOpts.osr,
  };

  const rawMan = (r.manualY && typeof r.manualY === 'object'
    ? r.manualY
    : {}) as Record<string, unknown>;
  const manualY: ManualYBounds = {
    vMin: isFiniteNum(rawMan.vMin) ? rawMan.vMin : def.manualY.vMin,
    vMax: isFiniteNum(rawMan.vMax) ? rawMan.vMax : def.manualY.vMax,
    iMin: isFiniteNum(rawMan.iMin) ? rawMan.iMin : def.manualY.iMin,
    iMax: isFiniteNum(rawMan.iMax) ? rawMan.iMax : def.manualY.iMax,
    fftDbMin: isFiniteNum(rawMan.fftDbMin) ? rawMan.fftDbMin : def.manualY.fftDbMin,
    fftDbMax: isFiniteNum(rawMan.fftDbMax) ? rawMan.fftDbMax : def.manualY.fftDbMax,
    useManualFftDb:
      typeof rawMan.useManualFftDb === 'boolean'
        ? rawMan.useManualFftDb
        : def.manualY.useManualFftDb,
  };

  const graphView = VALID_VIEWS.includes(r.graphView as StoredGraphView)
    ? (r.graphView as StoredGraphView)
    : def.graphView;
  const rollSubMode = VALID_SUBMODES.includes(r.rollSubMode as StoredRollSubMode)
    ? (r.rollSubMode as StoredRollSubMode)
    : def.rollSubMode;
  const rollWindowSec = VALID_TREND_SECS.includes(r.rollWindowSec as StoredRollTrendSec)
    ? (r.rollWindowSec as StoredRollTrendSec)
    : def.rollWindowSec;
  const rollWaveMaxSec = (ROLL_WAVE_MAX_SEC_OPTIONS as readonly number[]).includes(
    r.rollWaveMaxSec as number,
  )
    ? (r.rollWaveMaxSec as RollWaveMaxSec)
    : def.rollWaveMaxSec;
  const rawRollWaveWindowMs = (ROLL_WAVE_WINDOWS_MS as readonly number[]).includes(
    r.rollWaveWindowMs as number,
  )
    ? (r.rollWaveWindowMs as RollWaveWindowMs)
    : def.rollWaveWindowMs;
  const rollWaveWindowMs = clampRollWaveWindowMs(rawRollWaveWindowMs, rollWaveMaxSec);
  const trendIntervalMs = (TREND_INTERVALS_MS as readonly number[]).includes(
    r.trendIntervalMs as number,
  )
    ? (r.trendIntervalMs as TrendIntervalMs)
    : def.trendIntervalMs;
  const recBudgetMb = (WAVE_BUDGET_MB_OPTIONS as readonly number[]).includes(
    r.recBudgetMb as number,
  )
    ? (r.recBudgetMb as WaveBudgetMb)
    : def.recBudgetMb;

  return {
    captureOpts,
    liveIntervalMs:
      isFiniteNum(r.liveIntervalMs) && r.liveIntervalMs >= 0 && r.liveIntervalMs <= 10000
        ? Math.round(r.liveIntervalMs)
        : def.liveIntervalMs,
    graphView,
    rollSubMode,
    rollWindowSec,
    rollWaveWindowMs,
    rollWaveMaxSec,
    trendIntervalMs,
    trendCycleLock:
      typeof r.trendCycleLock === 'boolean' ? r.trendCycleLock : def.trendCycleLock,
    recBudgetMb,
    recStopWhenFull:
      typeof r.recStopWhenFull === 'boolean' ? r.recStopWhenFull : def.recStopWhenFull,
    recShowFft: typeof r.recShowFft === 'boolean' ? r.recShowFft : def.recShowFft,
    recSyncOverview: typeof r.recSyncOverview === 'boolean' ? r.recSyncOverview : def.recSyncOverview,
    rollShowFft: typeof r.rollShowFft === 'boolean' ? r.rollShowFft : def.rollShowFft,
    rollShowP: typeof r.rollShowP === 'boolean' ? r.rollShowP : def.rollShowP,
    rollShowF: typeof r.rollShowF === 'boolean' ? r.rollShowF : def.rollShowF,
    showV: typeof r.showV === 'boolean' ? r.showV : def.showV,
    showI: typeof r.showI === 'boolean' ? r.showI : def.showI,
    showP: typeof r.showP === 'boolean' ? r.showP : def.showP,
    fftLog: typeof r.fftLog === 'boolean' ? r.fftLog : def.fftLog,
    fftScope: VALID_FFT_SCOPES.includes(r.fftScope as StoredFftScope)
      ? (r.fftScope as StoredFftScope)
      : def.fftScope,
    absTimeAxis: typeof r.absTimeAxis === 'boolean' ? r.absTimeAxis : def.absTimeAxis,
    acCoupling: typeof r.acCoupling === 'boolean' ? r.acCoupling : def.acCoupling,
    adcMillivolts: typeof r.adcMillivolts === 'boolean' ? r.adcMillivolts : def.adcMillivolts,
    yScaleModeWave: VALID_YMODES.includes(r.yScaleModeWave as YScaleMode)
      ? (r.yScaleModeWave as YScaleMode)
      : def.yScaleModeWave,
    yScaleModeRoll: VALID_YMODES.includes(r.yScaleModeRoll as YScaleMode)
      ? (r.yScaleModeRoll as YScaleMode)
      : def.yScaleModeRoll,
    manualY,
    dockCollapsed: typeof r.dockCollapsed === 'boolean' ? r.dockCollapsed : def.dockCollapsed,
    autoReconnect: typeof r.autoReconnect === 'boolean' ? r.autoReconnect : def.autoReconnect,
    lastNetworkHost:
      typeof r.lastNetworkHost === 'string' && r.lastNetworkHost.trim().length > 0
        ? r.lastNetworkHost.trim()
        : null,
    wasConnectedNetwork:
      typeof r.wasConnectedNetwork === 'boolean'
        ? r.wasConnectedNetwork
        : def.wasConnectedNetwork,
  };
}

export function loadPrefs(): WorkbenchPrefs {
  try {
    const raw = localStorage.getItem(LS_PREFS_KEY);
    if (!raw) return sanitizePrefs(null);
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return sanitizePrefs(null);
  }
}

export function savePrefs(prefs: WorkbenchPrefs): void {
  try {
    localStorage.setItem(LS_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}
