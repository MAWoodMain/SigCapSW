import { applySoftFilterArrays, describeSoftFilter } from './dsp';
import { computePinnedSampleRange, RollWaveRing, RollWaveSnapshot } from './rollRing';
import { CaptureDataset, RollPoint, SoftFilterConfig } from './types';

export type ExportSourceId =
  | 'rec_wave'
  | 'rec_trend'
  | 'roll_wave'
  | 'roll_trend'
  | 'capture_wave';

export type ExportScope = 'viewport' | 'buffer';
export type ExportDelimiter = ',' | ';' | '\t';
export type ExportLineEnding = '\n' | '\r\n';
export type ExportTimeUnit = 's' | 'ms' | 'us';
export type ExportAbsTimeFormat = 'iso_utc' | 'iso_local' | 'epoch_s' | 'epoch_ms';
export type ExportPrecision = 'compact' | 'standard' | 'high';
export type ExportFilterMode = 'raw' | 'filtered';

export type WaveFieldKey =
  | 'index'
  | 'time'
  | 'abs_time'
  | 'v_volts'
  | 'i_amps'
  | 'power_w'
  | 'v_adc_mv'
  | 'i_adc_mv'
  | 'v_code'
  | 'i_code';

export type TrendFieldKey =
  | 'timestamp_iso'
  | 'rel_time_s'
  | 'v_rms'
  | 'i_rms'
  | 'real_power_w'
  | 'apparent_va'
  | 'power_factor'
  | 'freq_hz'
  | 'cycles'
  | 'v_adc_mv'
  | 'i_adc_mv'
  | 'v_noise_uv'
  | 'i_noise_uv'
  | 'rtt_ms'
  | 'dropped_samples';

export interface ExportConfig {
  source: ExportSourceId;
  scope: ExportScope;
  filterMode: ExportFilterMode;
  delimiter: ExportDelimiter;
  lineEnding: ExportLineEnding;
  timeUnit: ExportTimeUnit;
  absTimeFormat: ExportAbsTimeFormat;
  precision: ExportPrecision;
  includeMetadata: boolean;
  includeHeaderRow: boolean;
  waveFields: Record<WaveFieldKey, boolean>;
  trendFields: Record<TrendFieldKey, boolean>;
}

export const WAVE_FIELD_META: Array<{ key: WaveFieldKey; label: string; group: 'time' | 'eng' | 'adc' }> = [
  { key: 'index', label: 'Sample Index', group: 'time' },
  { key: 'time', label: 'Relative Time', group: 'time' },
  { key: 'abs_time', label: 'Absolute Time', group: 'time' },
  { key: 'v_volts', label: 'Voltage (V)', group: 'eng' },
  { key: 'i_amps', label: 'Current (A)', group: 'eng' },
  { key: 'power_w', label: 'Inst. Power (W)', group: 'eng' },
  { key: 'v_adc_mv', label: 'V ADC Input (mV)', group: 'adc' },
  { key: 'i_adc_mv', label: 'I ADC Input (mV)', group: 'adc' },
  { key: 'v_code', label: 'V ADC Code (u16)', group: 'adc' },
  { key: 'i_code', label: 'I ADC Code (u16)', group: 'adc' },
];

export const TREND_FIELD_META: Array<{ key: TrendFieldKey; label: string }> = [
  { key: 'timestamp_iso', label: 'Absolute Time' },
  { key: 'rel_time_s', label: 'Elapsed Time (s)' },
  { key: 'v_rms', label: 'Voltage RMS (V)' },
  { key: 'i_rms', label: 'Current RMS (A)' },
  { key: 'real_power_w', label: 'Real Power (W)' },
  { key: 'apparent_va', label: 'Apparent Power (VA)' },
  { key: 'power_factor', label: 'Power Factor' },
  { key: 'freq_hz', label: 'Mains Freq (Hz)' },
  { key: 'cycles', label: 'Cycles / Lock' },
  { key: 'v_adc_mv', label: 'V ADC Mean (mV)' },
  { key: 'i_adc_mv', label: 'I ADC Mean (mV)' },
  { key: 'v_noise_uv', label: 'V Noise (µV)' },
  { key: 'i_noise_uv', label: 'I Noise (µV)' },
  { key: 'rtt_ms', label: 'Transfer RTT (ms)' },
  { key: 'dropped_samples', label: 'Dropped Samples' },
];

export const DEFAULT_WAVE_FIELDS: Record<WaveFieldKey, boolean> = {
  index: true,
  time: true,
  abs_time: true,
  v_volts: true,
  i_amps: true,
  power_w: true,
  v_adc_mv: false,
  i_adc_mv: false,
  v_code: false,
  i_code: false,
};

export const DEFAULT_TREND_FIELDS: Record<TrendFieldKey, boolean> = {
  timestamp_iso: true,
  rel_time_s: true,
  v_rms: true,
  i_rms: true,
  real_power_w: true,
  apparent_va: true,
  power_factor: true,
  freq_hz: true,
  cycles: true,
  v_adc_mv: false,
  i_adc_mv: false,
  v_noise_uv: false,
  i_noise_uv: false,
  rtt_ms: false,
  dropped_samples: true,
};

export interface PrecisionSpec {
  vDec: number;
  iDec: number;
  pDec: number;
  mvDec: number;
  tSecDec: number;
  tMsDec: number;
  tUsDec: number;
  pfDec: number;
  fDec: number;
}

export function getPrecisionSpec(p: ExportPrecision): PrecisionSpec {
  if (p === 'compact') {
    return { vDec: 2, iDec: 4, pDec: 2, mvDec: 2, tSecDec: 5, tMsDec: 2, tUsDec: 1, pfDec: 3, fDec: 2 };
  }
  if (p === 'high') {
    return { vDec: 6, iDec: 8, pDec: 6, mvDec: 5, tSecDec: 8, tMsDec: 5, tUsDec: 2, pfDec: 5, fDec: 4 };
  }
  return { vDec: 4, iDec: 6, pDec: 4, mvDec: 4, tSecDec: 7, tMsDec: 4, tUsDec: 1, pfDec: 4, fDec: 3 };
}

export function isTrendSource(src: ExportSourceId): boolean {
  return src === 'rec_trend' || src === 'roll_trend';
}

export function fileExtensionForDelimiter(delim: ExportDelimiter): string {
  return delim === '\t' ? 'tsv' : 'csv';
}

export function waveTimeHeader(unit: ExportTimeUnit): string {
  switch (unit) {
    case 's': return 'time_s';
    case 'ms': return 'time_ms';
    case 'us': return 'time_us';
  }
}

export function absTimeHeader(fmt: ExportAbsTimeFormat): string {
  switch (fmt) {
    case 'iso_utc': return 'timestamp_iso';
    case 'iso_local': return 'timestamp_local';
    case 'epoch_s': return 'epoch_s';
    case 'epoch_ms': return 'epoch_ms';
  }
}

/**
 * Format an absolute wall-clock timestamp with optional microsecond sub-millisecond precision
 * (important at 80 kSPS where consecutive samples are 12.5 µs apart).
 */
export function formatAbsTime(
  baseMs: number,
  offsetSec: number,
  fmt: ExportAbsTimeFormat,
  subMs = true,
): string {
  const totalUs = Math.round(baseMs * 1000 + offsetSec * 1e6);
  if (fmt === 'epoch_s') {
    return (totalUs / 1e6).toFixed(subMs ? 6 : 3);
  }
  if (fmt === 'epoch_ms') {
    return (totalUs / 1e3).toFixed(subMs ? 3 : 0);
  }
  const wholeMs = Math.floor(totalUs / 1000);
  const remUs = ((totalUs % 1000) + 1000) % 1000;
  const d = new Date(wholeMs);
  if (fmt === 'iso_utc') {
    const base = d.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
    return subMs ? `${base.slice(0, -1)}${String(remUs).padStart(3, '0')}Z` : base;
  }
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  const hr = String(d.getHours()).padStart(2, '0');
  const mn = String(d.getMinutes()).padStart(2, '0');
  const sc = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return subMs
    ? `${yr}-${mo}-${dy} ${hr}:${mn}:${sc}.${ms}${String(remUs).padStart(3, '0')}`
    : `${yr}-${mo}-${dy} ${hr}:${mn}:${sc}.${ms}`;
}

function formatWaveTime(sampleIdx: number, fsHz: number, unit: ExportTimeUnit, spec: PrecisionSpec): string {
  const sec = sampleIdx / fsHz;
  switch (unit) {
    case 's': return sec.toFixed(spec.tSecDec);
    case 'ms': return (sec * 1e3).toFixed(spec.tMsDec);
    case 'us': return (sec * 1e6).toFixed(spec.tUsDec);
  }
}

export interface ExportDataBundle {
  rawDataset: CaptureDataset | null;
  rollWave: RollWaveSnapshot | null;
  rollHistory: RollPoint[];
  recWave: RollWaveSnapshot | null;
  recHistory: RollPoint[];
  waveZoom: { start: number; end: number };
  recZoom: { start: number; end: number };
  rollWaveWindowMs: number;
  rollWindowSec: number;
  filterCfg: SoftFilterConfig;
}

export interface ResolvedExportRange {
  rowCount: number;
  totalRows: number;
  durationSec: number;
  sampleRateHz: number;
  startIndex: number;
  canFilter: boolean;
  estimatedBytes: number;
}

export const MAX_FILTER_EXPORT_SAMPLES = 250_000;

export function resolveExportRange(cfg: ExportConfig, data: ExportDataBundle): ResolvedExportRange {
  const activeCols = isTrendSource(cfg.source)
    ? TREND_FIELD_META.filter((f) => cfg.trendFields[f.key]).length
    : WAVE_FIELD_META.filter((f) => cfg.waveFields[f.key]).length;
  const bytesPerRow = Math.max(8, activeCols * 10 + 2);

  if (cfg.source === 'rec_trend' || cfg.source === 'roll_trend') {
    const pts = cfg.source === 'rec_trend' ? data.recHistory : data.rollHistory;
    if (pts.length === 0) {
      return { rowCount: 0, totalRows: 0, durationSec: 0, sampleRateHz: 0, startIndex: 0, canFilter: false, estimatedBytes: 0 };
    }
    let slice = pts;
    if (cfg.scope === 'viewport') {
      if (cfg.source === 'roll_trend') {
        const latestT = pts[pts.length - 1].tMs;
        const fullWinMs = data.rollWindowSec * 1000;
        const tFullStart = latestT - fullWinMs;
        const tStart = tFullStart + data.waveZoom.start * fullWinMs;
        const tEnd = tFullStart + data.waveZoom.end * fullWinMs;
        slice = pts.filter((p) => p.tMs >= tStart && p.tMs <= tEnd);
      } else if (data.recWave && data.recWave.length > 0) {
        const tOrigin = data.recWave.oldestTimeMs;
        const spanMs = Math.max(1, data.recWave.latestTimeMs - tOrigin);
        const tStart = tOrigin + data.recZoom.start * spanMs;
        const tEnd = tOrigin + data.recZoom.end * spanMs;
        slice = pts.filter((p) => p.tMs >= tStart && p.tMs <= tEnd);
      }
    }
    const dur =
      slice.length >= 2 ? Math.max(0, (slice[slice.length - 1].tMs - slice[0].tMs) / 1000) : 0;
    return {
      rowCount: slice.length,
      totalRows: pts.length,
      durationSec: dur,
      sampleRateHz: 0,
      startIndex: 0,
      canFilter: false,
      estimatedBytes: slice.length * bytesPerRow + 256,
    };
  }

  if (cfg.source === 'capture_wave') {
    const ds = data.rawDataset;
    if (!ds || ds.vVolts.length === 0) {
      return { rowCount: 0, totalRows: 0, durationSec: 0, sampleRateHz: 0, startIndex: 0, canFilter: false, estimatedBytes: 0 };
    }
    const n = ds.vVolts.length;
    const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
    const idx0 = cfg.scope === 'viewport' ? Math.max(0, Math.floor(data.waveZoom.start * (n - 1))) : 0;
    const idx1 =
      cfg.scope === 'viewport'
        ? Math.min(n - 1, Math.max(idx0 + 1, Math.ceil(data.waveZoom.end * (n - 1))))
        : n - 1;
    const count = idx1 - idx0 + 1;
    return {
      rowCount: count,
      totalRows: n,
      durationSec: count / fs,
      sampleRateHz: fs,
      startIndex: idx0,
      canFilter: count <= MAX_FILTER_EXPORT_SAMPLES,
      estimatedBytes: count * bytesPerRow + 256,
    };
  }

  const snap = cfg.source === 'rec_wave' ? data.recWave : data.rollWave;
  if (!snap || snap.length === 0) {
    return { rowCount: 0, totalRows: 0, durationSec: 0, sampleRateHz: 0, startIndex: 0, canFilter: false, estimatedBytes: 0 };
  }
  const ringLen = snap.length;
  const fs = snap.sampleRateHz || 80000;
  let startLog = 0;
  let count = ringLen;
  if (cfg.scope === 'viewport') {
    if (cfg.source === 'rec_wave') {
      const { startSampleId: idx0, endSampleId: idx1 } = computePinnedSampleRange(0, ringLen, data.recZoom);
      startLog = idx0;
      count = idx1 - idx0 + 1;
    } else {
      const winLen = Math.min(ringLen, Math.max(2, Math.round((fs * data.rollWaveWindowMs) / 1000)));
      const winBase = ringLen - winLen;
      const idx0 = Math.max(0, Math.floor(data.waveZoom.start * (winLen - 1)));
      const idx1 = Math.min(winLen - 1, Math.max(idx0 + 1, Math.ceil(data.waveZoom.end * (winLen - 1))));
      startLog = winBase + idx0;
      count = idx1 - idx0 + 1;
    }
  }
  return {
    rowCount: count,
    totalRows: ringLen,
    durationSec: count / fs,
    sampleRateHz: fs,
    startIndex: startLog,
    canFilter: count <= MAX_FILTER_EXPORT_SAMPLES,
    estimatedBytes: count * bytesPerRow + 256,
  };
}

function buildTrendChunks(
  points: RollPoint[],
  cfg: ExportConfig,
  sourceName: string,
  maxRows?: number,
): string[] {
  const delim = cfg.delimiter;
  const eol = cfg.lineEnding;
  const spec = getPrecisionSpec(cfg.precision);
  const f = cfg.trendFields;
  const cols: string[] = [];
  if (f.timestamp_iso) cols.push(absTimeHeader(cfg.absTimeFormat));
  if (f.rel_time_s) cols.push('rel_time_s');
  if (f.v_rms) cols.push('v_rms');
  if (f.i_rms) cols.push('i_rms');
  if (f.real_power_w) cols.push('real_power_w');
  if (f.apparent_va) cols.push('apparent_va');
  if (f.power_factor) cols.push('power_factor');
  if (f.freq_hz) cols.push('freq_hz');
  if (f.cycles) cols.push('cycles', 'cycle_locked');
  if (f.v_adc_mv) cols.push('v_adc_mv');
  if (f.i_adc_mv) cols.push('i_adc_mv');
  if (f.v_noise_uv) cols.push('v_noise_uv');
  if (f.i_noise_uv) cols.push('i_noise_uv');
  if (f.rtt_ms) cols.push('rtt_ms');
  if (f.dropped_samples) cols.push('dropped_samples');

  const chunks: string[] = [];
  const headerLines: string[] = [];
  if (cfg.includeMetadata) {
    const totalDropped = points.reduce((acc, p) => acc + (p.droppedSamples || 0), 0);
    headerLines.push(
      `# SigCap REV A export=${sourceName} scope=${cfg.scope} points=${points.length} total_dropped=${totalDropped}`,
    );
  }
  if (cfg.includeHeaderRow) {
    headerLines.push(cols.join(delim));
  }
  if (headerLines.length > 0) {
    chunks.push(headerLines.join(eol) + eol);
  }

  const limit = maxRows !== undefined ? Math.min(points.length, maxRows) : points.length;
  const t0 = points[0]?.tMs ?? Date.now();
  const batchSize = 4096;
  for (let start = 0; start < limit; start += batchSize) {
    const end = Math.min(limit, start + batchSize);
    const lines: string[] = new Array(end - start);
    for (let k = start; k < end; k++) {
      const p = points[k];
      const row: string[] = [];
      if (f.timestamp_iso) row.push(formatAbsTime(p.tMs, 0, cfg.absTimeFormat, false));
      if (f.rel_time_s) row.push(((p.tMs - t0) / 1000).toFixed(3));
      if (f.v_rms) row.push(p.vRms.toFixed(spec.vDec));
      if (f.i_rms) row.push(p.iRms.toFixed(spec.iDec));
      if (f.real_power_w) row.push(p.realPowerW.toFixed(spec.pDec));
      if (f.apparent_va) row.push(p.apparentPowerVa.toFixed(spec.pDec));
      if (f.power_factor) row.push(p.powerFactor.toFixed(spec.pfDec));
      if (f.freq_hz) row.push(p.estFreqHz !== null ? p.estFreqHz.toFixed(spec.fDec) : '');
      if (f.cycles) row.push(p.cycles !== undefined ? String(p.cycles) : '', p.cycleLocked ? '1' : '0');
      if (f.v_adc_mv) row.push(p.vAdcMeanMv.toFixed(spec.mvDec));
      if (f.i_adc_mv) row.push(p.iAdcMeanMv.toFixed(spec.mvDec));
      if (f.v_noise_uv) row.push(p.vAdcNoiseUv.toFixed(2));
      if (f.i_noise_uv) row.push(p.iAdcNoiseUv.toFixed(2));
      if (f.rtt_ms) row.push(p.transferMs.toFixed(1));
      if (f.dropped_samples) row.push(String(p.droppedSamples ?? 0));
      lines[k - start] = row.join(delim);
    }
    chunks.push(lines.join(eol) + eol);
  }
  return chunks;
}

function buildWaveHeaderChunks(
  cfg: ExportConfig,
  metaLine: string,
  includeGaps = false,
): string[] {
  const delim = cfg.delimiter;
  const eol = cfg.lineEnding;
  const f = cfg.waveFields;
  const cols: string[] = [];
  if (f.index) cols.push('index');
  if (f.time) cols.push(waveTimeHeader(cfg.timeUnit));
  if (f.abs_time) cols.push(absTimeHeader(cfg.absTimeFormat));
  if (f.v_volts) cols.push('v_volts');
  if (f.i_amps) cols.push('i_amps');
  if (f.power_w) cols.push('power_w');
  if (f.v_adc_mv) cols.push('v_adc_mv');
  if (f.i_adc_mv) cols.push('i_adc_mv');
  if (f.v_code) cols.push('v_code');
  if (f.i_code) cols.push('i_code');
  if (includeGaps) cols.push('dropped_before');

  const lines: string[] = [];
  if (cfg.includeMetadata) lines.push(metaLine);
  if (cfg.includeHeaderRow) lines.push(cols.join(delim));
  return lines.length > 0 ? [lines.join(eol) + eol] : [];
}

function buildWaveChunksFromRing(
  ring: RollWaveRing,
  startLog: number,
  count: number,
  cfg: ExportConfig,
  filterCfg: SoftFilterConfig,
  sourceName: string,
  maxRows?: number,
): string[] {
  const fs = ring.sampleRateHz || 80000;
  const delim = cfg.delimiter;
  const eol = cfg.lineEnding;
  const spec = getPrecisionSpec(cfg.precision);
  const f = cfg.waveFields;
  const useFilt = cfg.filterMode === 'filtered' && count <= MAX_FILTER_EXPORT_SAMPLES;
  const activeFilterDesc = useFilt ? describeSoftFilter({ ...filterCfg, enabled: true }, fs) : 'raw';
  const startTimeMs = ring.oldestTimeMs + (startLog / fs) * 1000;
  const metaLine = `# SigCap REV A export=${sourceName} scope=${cfg.scope} samples=${count} rate_hz=${fs} signal=${useFilt ? `filtered(${activeFilterDesc})` : 'raw'}`;
  // Export the count on the first retained row, even at a viewport edge.
  const firstId = ring.oldestSampleId + startLog;
  const gaps = ring.gaps.filter((g) => g.sampleId >= firstId && g.sampleId < firstId + count);
  let cursor = 0;
  const gapAt = (offset: number) =>
    gaps[cursor]?.sampleId === firstId + offset ? String(gaps[cursor++].dropped) : '0';
  const warning = ring.unlocatedDrops ? ' legacy_loss_position=unknown' : '';
  const chunks = buildWaveHeaderChunks(cfg, metaLine + warning, gaps.length > 0);

  const emitCount = maxRows !== undefined ? Math.min(count, maxRows) : count;
  if (emitCount <= 0) return chunks;

  if (useFilt) {
    const padL = Math.min(256, startLog);
    const padR = Math.min(256, ring.length - (startLog + count));
    const rawEng = ring.copySlice(startLog - padL, count + padL + padR, false);
    const filtEng = applySoftFilterArrays(rawEng.v, rawEng.i, fs, { ...filterCfg, enabled: true });
    const vArr = filtEng.v.subarray(padL, padL + emitCount);
    const iArr = filtEng.i.subarray(padL, padL + emitCount);

    let vMvArr: Float64Array | null = null;
    let iMvArr: Float64Array | null = null;
    if (f.v_adc_mv || f.i_adc_mv) {
      const rawMv = ring.copySlice(startLog - padL, count + padL + padR, true);
      const filtMv = applySoftFilterArrays(rawMv.v, rawMv.i, fs, { ...filterCfg, enabled: true });
      vMvArr = filtMv.v.subarray(padL, padL + emitCount);
      iMvArr = filtMv.i.subarray(padL, padL + emitCount);
    }

    const needCodes = f.v_code || f.i_code;
    const vCodesOut = needCodes ? new Uint16Array(emitCount) : null;
    const iCodesOut = needCodes ? new Uint16Array(emitCount) : null;
    if (needCodes && vCodesOut && iCodesOut) {
      let dst = 0;
      ring.forEachSegment(startLog, emitCount, (vc, ic, off, take) => {
        vCodesOut.set(vc.subarray(off, off + take), dst);
        iCodesOut.set(ic.subarray(off, off + take), dst);
        dst += take;
      });
    }

    const batchSize = 8192;
    for (let s = 0; s < emitCount; s += batchSize) {
      const end = Math.min(emitCount, s + batchSize);
      const lines: string[] = new Array(end - s);
      for (let k = s; k < end; k++) {
        const row: string[] = [];
        const vv = vArr[k];
        const ii = iArr[k];
        if (f.index) row.push(String(startLog + k));
        if (f.time) row.push(formatWaveTime(k, fs, cfg.timeUnit, spec));
        if (f.abs_time) row.push(formatAbsTime(startTimeMs, k / fs, cfg.absTimeFormat, true));
        if (f.v_volts) row.push(vv.toFixed(spec.vDec));
        if (f.i_amps) row.push(ii.toFixed(spec.iDec));
        if (f.power_w) row.push((vv * ii).toFixed(spec.pDec));
        if (f.v_adc_mv) row.push((vMvArr ? vMvArr[k] : 0).toFixed(spec.mvDec));
        if (f.i_adc_mv) row.push((iMvArr ? iMvArr[k] : 0).toFixed(spec.mvDec));
        if (f.v_code) row.push(String(vCodesOut ? vCodesOut[k] : 0));
        if (f.i_code) row.push(String(iCodesOut ? iCodesOut[k] : 0));
        if (gaps.length) row.push(gapAt(k));
        lines[k - s] = row.join(delim);
      }
      chunks.push(lines.join(eol) + eol);
    }
    return chunks;
  }

  // Zero-copy streaming from Uint16 slabs in 8,192-row string chunks (handles multi-million-row exports safely!)
  let emitted = 0;
  let batch: string[] = [];
  ring.forEachSegment(startLog, emitCount, (vc, ic, off, take, sc) => {
    const vZ = sc.vZeroCode;
    const vS = sc.vVoltsPerCode;
    const iZ = sc.iZeroCode;
    const iS = sc.iAmpsPerCode;
    const vMv = sc.vLsbMv;
    const iMv = sc.iLsbMv;
    for (let j = 0; j < take; j++) {
      const cV = vc[off + j];
      const cI = ic[off + j];
      const vv = (cV - vZ) * vS;
      const ii = (cI - iZ) * iS;
      const row: string[] = [];
      if (f.index) row.push(String(startLog + emitted));
      if (f.time) row.push(formatWaveTime(emitted, fs, cfg.timeUnit, spec));
      if (f.abs_time) row.push(formatAbsTime(startTimeMs, emitted / fs, cfg.absTimeFormat, true));
      if (f.v_volts) row.push(vv.toFixed(spec.vDec));
      if (f.i_amps) row.push(ii.toFixed(spec.iDec));
      if (f.power_w) row.push((vv * ii).toFixed(spec.pDec));
      if (f.v_adc_mv) row.push(((cV - 32768) * vMv).toFixed(spec.mvDec));
      if (f.i_adc_mv) row.push(((cI - 32768) * iMv).toFixed(spec.mvDec));
      if (f.v_code) row.push(String(cV));
      if (f.i_code) row.push(String(cI));
      if (gaps.length) row.push(gapAt(emitted));
      batch.push(row.join(delim));
      emitted++;
      if (batch.length >= 8192) {
        chunks.push(batch.join(eol) + eol);
        batch = [];
      }
    }
  });
  if (batch.length > 0) {
    chunks.push(batch.join(eol) + eol);
  }
  return chunks;
}

function buildWaveChunksFromDataset(
  ds: CaptureDataset,
  startIdx: number,
  count: number,
  cfg: ExportConfig,
  filterCfg: SoftFilterConfig,
  maxRows?: number,
): string[] {
  const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
  const delim = cfg.delimiter;
  const eol = cfg.lineEnding;
  const spec = getPrecisionSpec(cfg.precision);
  const f = cfg.waveFields;
  const useFilt = cfg.filterMode === 'filtered' && count <= MAX_FILTER_EXPORT_SAMPLES;
  const activeFilterDesc = useFilt ? describeSoftFilter({ ...filterCfg, enabled: true }, fs) : 'raw';
  const startTimeMs = (ds.timestampMs || Date.now()) - ((ds.vVolts.length - startIdx) / fs) * 1000;
  const metaLine = `# SigCap REV A export=capture_${ds.id} scope=${cfg.scope} samples=${count} rate_hz=${fs} dropped=${ds.header.droppedSamples} signal=${useFilt ? `filtered(${activeFilterDesc})` : 'raw'} crc32=0x${ds.header.payloadCrc32.toString(16).toUpperCase()}`;
  const chunks = buildWaveHeaderChunks(cfg, metaLine);

  const emitCount = maxRows !== undefined ? Math.min(count, maxRows) : count;
  if (emitCount <= 0) return chunks;

  let vArr = ds.vVolts.subarray(startIdx, startIdx + emitCount);
  let iArr = ds.iAmps.subarray(startIdx, startIdx + emitCount);
  let vMvArr = ds.vAdcMv.subarray(startIdx, startIdx + emitCount);
  let iMvArr = ds.iAdcMv.subarray(startIdx, startIdx + emitCount);

  if (useFilt) {
    const padL = Math.min(256, startIdx);
    const padR = Math.min(256, ds.vVolts.length - (startIdx + count));
    const filtEng = applySoftFilterArrays(
      ds.vVolts.subarray(startIdx - padL, startIdx + count + padR),
      ds.iAmps.subarray(startIdx - padL, startIdx + count + padR),
      fs,
      { ...filterCfg, enabled: true },
    );
    vArr = filtEng.v.subarray(padL, padL + emitCount);
    iArr = filtEng.i.subarray(padL, padL + emitCount);
    if (f.v_adc_mv || f.i_adc_mv) {
      const filtMv = applySoftFilterArrays(
        ds.vAdcMv.subarray(startIdx - padL, startIdx + count + padR),
        ds.iAdcMv.subarray(startIdx - padL, startIdx + count + padR),
        fs,
        { ...filterCfg, enabled: true },
      );
      vMvArr = filtMv.v.subarray(padL, padL + emitCount);
      iMvArr = filtMv.i.subarray(padL, padL + emitCount);
    }
  }

  const batchSize = 8192;
  for (let s = 0; s < emitCount; s += batchSize) {
    const end = Math.min(emitCount, s + batchSize);
    const lines: string[] = new Array(end - s);
    for (let k = s; k < end; k++) {
      const absIdx = startIdx + k;
      const vv = vArr[k];
      const ii = iArr[k];
      const row: string[] = [];
      if (f.index) row.push(String(absIdx));
      if (f.time) row.push(formatWaveTime(k, fs, cfg.timeUnit, spec));
      if (f.abs_time) row.push(formatAbsTime(startTimeMs, k / fs, cfg.absTimeFormat, true));
      if (f.v_volts) row.push(vv.toFixed(spec.vDec));
      if (f.i_amps) row.push(ii.toFixed(spec.iDec));
      if (f.power_w) row.push((vv * ii).toFixed(spec.pDec));
      if (f.v_adc_mv) row.push(vMvArr[k].toFixed(spec.mvDec));
      if (f.i_adc_mv) row.push(iMvArr[k].toFixed(spec.mvDec));
      if (f.v_code) row.push(String(ds.vCodes[absIdx]));
      if (f.i_code) row.push(String(ds.iCodes[absIdx]));
      lines[k - s] = row.join(delim);
    }
    chunks.push(lines.join(eol) + eol);
  }
  return chunks;
}

/**
 * Generate export chunks (pass `maxRows` for instant live preview in the modal, or omit for full download).
 */
export function buildExportChunks(
  cfg: ExportConfig,
  data: ExportDataBundle,
  maxRows?: number,
): { chunks: string[]; rowCount: number } {
  const range = resolveExportRange(cfg, data);
  if (range.rowCount <= 0) return { chunks: [], rowCount: 0 };

  if (cfg.source === 'rec_trend' || cfg.source === 'roll_trend') {
    const pts = cfg.source === 'rec_trend' ? data.recHistory : data.rollHistory;
    let slice = pts;
    if (cfg.scope === 'viewport') {
      if (cfg.source === 'roll_trend') {
        const latestT = pts[pts.length - 1].tMs;
        const fullWinMs = data.rollWindowSec * 1000;
        const tFullStart = latestT - fullWinMs;
        const tStart = tFullStart + data.waveZoom.start * fullWinMs;
        const tEnd = tFullStart + data.waveZoom.end * fullWinMs;
        slice = pts.filter((p) => p.tMs >= tStart && p.tMs <= tEnd);
      } else if (data.recWave && data.recWave.length > 0) {
        const tOrigin = data.recWave.oldestTimeMs;
        const spanMs = Math.max(1, data.recWave.latestTimeMs - tOrigin);
        const tStart = tOrigin + data.recZoom.start * spanMs;
        const tEnd = tOrigin + data.recZoom.end * spanMs;
        slice = pts.filter((p) => p.tMs >= tStart && p.tMs <= tEnd);
      }
    }
    return {
      chunks: buildTrendChunks(slice, cfg, cfg.source, maxRows),
      rowCount: slice.length,
    };
  }

  if (cfg.source === 'capture_wave' && data.rawDataset) {
    return {
      chunks: buildWaveChunksFromDataset(
        data.rawDataset,
        range.startIndex,
        range.rowCount,
        cfg,
        data.filterCfg,
        maxRows,
      ),
      rowCount: range.rowCount,
    };
  }

  const snap = cfg.source === 'rec_wave' ? data.recWave : data.rollWave;
  if (!snap) return { chunks: [], rowCount: 0 };
  return {
    chunks: buildWaveChunksFromRing(
      snap.ring,
      range.startIndex,
      range.rowCount,
      cfg,
      data.filterCfg,
      cfg.source,
      maxRows,
    ),
    rowCount: range.rowCount,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
