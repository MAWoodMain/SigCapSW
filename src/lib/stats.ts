import { applySoftFilterArrays, estimateMainsFrequency } from './dsp';
import { RollWaveRing } from './rollRing';
import { RollPoint, SoftFilterConfig } from './types';

export type StatsScope = 'viewport' | 'buffer';

export interface ChannelStats {
  rms: number;
  acRms: number;
  mean: number;
  min: number;
  max: number;
  pkPk: number;
  crestFactor: number;
}

export interface WaveformStats {
  kind: 'waveform';
  scope: StatsScope;
  sourceLabel: string;
  sampleCount: number;
  totalBufferSamples: number;
  sampleRateHz: number;
  durationSec: number;
  filtered: boolean;
  filterSkippedReason: string | null;
  adcMillivolts: boolean;
  gapCount: number;
  v: ChannelStats;
  i: ChannelStats;
  realPowerW: number;
  apparentPowerVa: number;
  reactivePowerVar: number;
  powerFactor: number;
  peakPosPowerW: number;
  peakNegPowerW: number;
  energyJ: number;
  i2tA2s: number;
  estFreqHz: number | null;
  freqCycles: number;
}

export interface ScalarSummary {
  min: number;
  mean: number;
  max: number;
  std: number;
  count: number;
}

export interface TrendStats {
  kind: 'trend';
  scope: StatsScope;
  pointCount: number;
  totalBufferPoints: number;
  durationSec: number;
  adcMillivolts: boolean;
  totalDrops: number;
  energyJ: number;
  v: ScalarSummary;
  i: ScalarSummary;
  p: ScalarSummary;
  pf: ScalarSummary;
  freq: ScalarSummary | null;
}

export type ComputedStats = WaveformStats | TrendStats | null;

function finalizeChannel(
  n: number,
  sum: number,
  sumSq: number,
  min: number,
  max: number,
): ChannelStats {
  if (n <= 0) {
    return { rms: 0, acRms: 0, mean: 0, min: 0, max: 0, pkPk: 0, crestFactor: 0 };
  }
  const mean = sum / n;
  const meanSq = sumSq / n;
  const rms = Math.sqrt(Math.max(0, meanSq));
  // Var = E[x^2] - E[x]^2 (numerically clamped >= 0; two-pass used below when small AC on large DC)
  const variance = Math.max(0, meanSq - mean * mean);
  const acRms = Math.sqrt(variance);
  const peakAbs = Math.max(Math.abs(min), Math.abs(max));
  const crestFactor = rms > 1e-12 ? peakAbs / rms : 0;
  return {
    rms,
    acRms,
    mean,
    min,
    max,
    pkPk: max - min,
    crestFactor,
  };
}

/**
 * Compute comprehensive waveform & power statistics over contiguous Float64Arrays
 * (representing either a full capture buffer or a zoomed viewport slice).
 */
export function computeWaveformStatsFromArrays(params: {
  vDisp: Float64Array;
  iDisp: Float64Array;
  vVolts: Float64Array;
  iAmps: Float64Array;
  sampleRateHz: number;
  scope: StatsScope;
  sourceLabel: string;
  totalBufferSamples: number;
  filtered: boolean;
  filterSkippedReason?: string | null;
  adcMillivolts: boolean;
  gapCount?: number;
}): WaveformStats {
  const {
    vDisp,
    iDisp,
    vVolts,
    iAmps,
    sampleRateHz,
    scope,
    sourceLabel,
    totalBufferSamples,
    filtered,
    filterSkippedReason = null,
    adcMillivolts,
    gapCount = 0,
  } = params;
  const n = Math.min(vDisp.length, iDisp.length, vVolts.length, iAmps.length);
  const fs = sampleRateHz > 0 ? sampleRateHz : 1;
  const durationSec = n / fs;

  if (n === 0) {
    const zero: ChannelStats = { rms: 0, acRms: 0, mean: 0, min: 0, max: 0, pkPk: 0, crestFactor: 0 };
    return {
      kind: 'waveform',
      scope,
      sourceLabel,
      sampleCount: 0,
      totalBufferSamples,
      sampleRateHz: fs,
      durationSec: 0,
      filtered,
      filterSkippedReason,
      adcMillivolts,
      gapCount,
      v: zero,
      i: zero,
      realPowerW: 0,
      apparentPowerVa: 0,
      reactivePowerVar: 0,
      powerFactor: 0,
      peakPosPowerW: 0,
      peakNegPowerW: 0,
      energyJ: 0,
      i2tA2s: 0,
      estFreqHz: null,
      freqCycles: 0,
    };
  }

  let sumV = 0, sumI = 0, sumV2 = 0, sumI2 = 0;
  let vMin = Infinity, vMax = -Infinity, iMin = Infinity, iMax = -Infinity;
  let sumVEng2 = 0, sumIEng2 = 0, sumP = 0;
  let pMax = -Infinity, pMin = Infinity;

  for (let k = 0; k < n; k++) {
    const vd = vDisp[k];
    const id = iDisp[k];
    sumV += vd;
    sumI += id;
    sumV2 += vd * vd;
    sumI2 += id * id;
    if (vd < vMin) vMin = vd;
    if (vd > vMax) vMax = vd;
    if (id < iMin) iMin = id;
    if (id > iMax) iMax = id;

    const ve = vVolts[k];
    const ie = iAmps[k];
    sumVEng2 += ve * ve;
    sumIEng2 += ie * ie;
    const p = ve * ie;
    sumP += p;
    if (p > pMax) pMax = p;
    if (p < pMin) pMin = p;
  }

  // Two-pass variance for numerical stability when small AC sits on large DC
  const meanV = sumV / n;
  const meanI = sumI / n;
  let varV = 0, varI = 0;
  for (let k = 0; k < n; k++) {
    const dv = vDisp[k] - meanV;
    const di = iDisp[k] - meanI;
    varV += dv * dv;
    varI += di * di;
  }

  const vCh = finalizeChannel(n, sumV, sumV2, vMin, vMax);
  vCh.acRms = Math.sqrt(varV / n);
  const iCh = finalizeChannel(n, sumI, sumI2, iMin, iMax);
  iCh.acRms = Math.sqrt(varI / n);

  const vEngRms = Math.sqrt(sumVEng2 / n);
  const iEngRms = Math.sqrt(sumIEng2 / n);
  const realPowerW = sumP / n;
  const apparentPowerVa = vEngRms * iEngRms;
  const reactivePowerVar = Math.sqrt(Math.max(0, apparentPowerVa * apparentPowerVa - realPowerW * realPowerW));
  const powerFactor = apparentPowerVa > 1e-6 ? Math.max(-1, Math.min(1, realPowerW / apparentPowerVa)) : 0;
  const energyJ = realPowerW * durationSec;
  const i2tA2s = (sumIEng2 / n) * durationSec;

  // Estimate mains frequency on up to 160k samples (~2 s @ 80 kSPS) to stay snappy
  let estFreqHz: number | null = null;
  let freqCycles = 0;
  if (n >= 16) {
    const maxFreqSamples = 160_000;
    const freqSlice = n > maxFreqSamples ? vVolts.subarray(n - maxFreqSamples) : vVolts;
    const est = estimateMainsFrequency(freqSlice, fs);
    estFreqHz = est.freqHz;
    freqCycles = est.cycles;
  }

  return {
    kind: 'waveform',
    scope,
    sourceLabel,
    sampleCount: n,
    totalBufferSamples,
    sampleRateHz: fs,
    durationSec,
    filtered,
    filterSkippedReason,
    adcMillivolts,
    gapCount,
    v: vCh,
    i: iCh,
    realPowerW,
    apparentPowerVa,
    reactivePowerVar,
    powerFactor,
    peakPosPowerW: pMax,
    peakNegPowerW: pMin,
    energyJ,
    i2tA2s,
    estFreqHz,
    freqCycles,
  };
}

/**
 * Compute waveform statistics directly from a RollWaveRing logical range [startLogical, startLogical + count).
 * Applies on-the-fly soft filtering (with 256-sample margins) when filterCfg.enabled and count <= filterCap.
 * Uses zero-copy direct ring traversal when raw or above filterCap.
 */
export function computeRollRingStats(params: {
  ring: RollWaveRing;
  startLogical: number;
  count: number;
  scope: StatsScope;
  adcMillivolts: boolean;
  filterCfg: SoftFilterConfig;
  liveRunning: boolean;
}): WaveformStats {
  const { ring, startLogical, count, scope, adcMillivolts, filterCfg, liveRunning } = params;
  const ringLen = ring.length;
  const fs = ring.sampleRateHz || 80000;
  const s = Math.max(0, Math.min(ringLen, startLogical));
  const n = Math.max(0, Math.min(ringLen - s, count));

  // Count recorded gap markers inside this logical range
  const oldestId = ring.oldestSampleId;
  const rangeStartId = oldestId + s;
  const rangeEndId = rangeStartId + n - 1;
  let gapCount = 0;
  for (const { sampleId: gId } of ring.gaps) {
    if (gId >= rangeStartId && gId <= rangeEndId) gapCount++;
  }

  const filterCap = liveRunning ? 65_536 : 250_000;
  const wantFilter = filterCfg.enabled && n > 0;
  const canFilter = wantFilter && n <= filterCap;
  const filterSkippedReason =
    wantFilter && !canFilter ? (liveRunning ? 'raw >65k live' : 'raw >250k') : null;

  if (canFilter) {
    const padL = Math.min(256, s);
    const padR = Math.min(256, ringLen - (s + n));
    const rawEng = ring.copySlice(s - padL, n + padL + padR, false);
    const filtEng = applySoftFilterArrays(rawEng.v, rawEng.i, fs, filterCfg);
    const vVolts = filtEng.v.subarray(padL, padL + n);
    const iAmps = filtEng.i.subarray(padL, padL + n);

    let vDisp = vVolts;
    let iDisp = iAmps;
    if (adcMillivolts) {
      const rawMv = ring.copySlice(s - padL, n + padL + padR, true);
      const filtMv = applySoftFilterArrays(rawMv.v, rawMv.i, fs, filterCfg);
      vDisp = filtMv.v.subarray(padL, padL + n);
      iDisp = filtMv.i.subarray(padL, padL + n);
    }

    return computeWaveformStatsFromArrays({
      vDisp,
      iDisp,
      vVolts,
      iAmps,
      sampleRateHz: fs,
      scope,
      sourceLabel: 'Rolling ring',
      totalBufferSamples: ringLen,
      filtered: true,
      filterSkippedReason: null,
      adcMillivolts,
      gapCount,
    });
  }

  if (n === 0) {
    return computeWaveformStatsFromArrays({
      vDisp: new Float64Array(0),
      iDisp: new Float64Array(0),
      vVolts: new Float64Array(0),
      iAmps: new Float64Array(0),
      sampleRateHz: fs,
      scope,
      sourceLabel: 'Rolling ring',
      totalBufferSamples: ringLen,
      filtered: false,
      filterSkippedReason,
      adcMillivolts,
      gapCount,
    });
  }

  // Zero-copy direct traversal over Uint16 slab segments (with uniform stride above 4M samples
  // so even multi-hour buffers compute in <10 ms while exact pyramid gives exact Min/Max peaks).
  const stride = n > 4_000_000 ? Math.ceil(n / 2_000_000) : 1;
  let sampledN = 0;
  let sumV = 0, sumI = 0, sumV2 = 0, sumI2 = 0;
  let vMin = Infinity, vMax = -Infinity, iMin = Infinity, iMax = -Infinity;
  let sumVEng2 = 0, sumIEng2 = 0, sumP = 0;
  let pMax = -Infinity, pMin = Infinity;

  ring.forEachSegment(s, n, (vCodes, iCodes, offset, take, sc) => {
    const end = offset + take;
    const vZ = sc.vZeroCode;
    const vS = sc.vVoltsPerCode;
    const iZ = sc.iZeroCode;
    const iS = sc.iAmpsPerCode;
    const vMv = sc.vLsbMv;
    const iMv = sc.iLsbMv;
    for (let j = offset; j < end; j += stride) {
      const vc = vCodes[j];
      const ic = iCodes[j];
      const ve = (vc - vZ) * vS;
      const ie = (ic - iZ) * iS;
      const vd = adcMillivolts ? (vc - 32768) * vMv : ve;
      const id = adcMillivolts ? (ic - 32768) * iMv : ie;

      sumV += vd;
      sumI += id;
      sumV2 += vd * vd;
      sumI2 += id * id;
      if (vd < vMin) vMin = vd;
      if (vd > vMax) vMax = vd;
      if (id < iMin) iMin = id;
      if (id > iMax) iMax = id;

      sumVEng2 += ve * ve;
      sumIEng2 += ie * ie;
      const p = ve * ie;
      sumP += p;
      if (p > pMax) pMax = p;
      if (p < pMin) pMin = p;
      sampledN++;
    }
  });

  // For strided multi-million-sample scans, ensure Min/Max are 100% exact via the pyramid
  if (stride > 1) {
    const mm = ring.getMinMaxRange(s, n, adcMillivolts);
    vMin = mm.vMin;
    vMax = mm.vMax;
    iMin = mm.iMin;
    iMax = mm.iMax;
  }

  const denom = Math.max(1, sampledN);
  const meanV = sumV / denom;
  const meanI = sumI / denom;
  let varV = 0, varI = 0;
  ring.forEachSegment(s, n, (vCodes, iCodes, offset, take, sc) => {
    const end = offset + take;
    const vZ = sc.vZeroCode;
    const vS = sc.vVoltsPerCode;
    const iZ = sc.iZeroCode;
    const iS = sc.iAmpsPerCode;
    const vMv = sc.vLsbMv;
    const iMv = sc.iLsbMv;
    for (let j = offset; j < end; j += stride) {
      const vc = vCodes[j];
      const ic = iCodes[j];
      const vd = adcMillivolts ? (vc - 32768) * vMv : (vc - vZ) * vS;
      const id = adcMillivolts ? (ic - 32768) * iMv : (ic - iZ) * iS;
      const dv = vd - meanV;
      const di = id - meanI;
      varV += dv * dv;
      varI += di * di;
    }
  });

  const durationSec = n / fs;
  const vCh = finalizeChannel(denom, sumV, sumV2, vMin, vMax);
  vCh.acRms = Math.sqrt(varV / denom);
  const iCh = finalizeChannel(denom, sumI, sumI2, iMin, iMax);
  iCh.acRms = Math.sqrt(varI / denom);

  const vEngRms = Math.sqrt(sumVEng2 / denom);
  const iEngRms = Math.sqrt(sumIEng2 / denom);
  const realPowerW = sumP / denom;
  const apparentPowerVa = vEngRms * iEngRms;
  const reactivePowerVar = Math.sqrt(Math.max(0, apparentPowerVa * apparentPowerVa - realPowerW * realPowerW));
  const powerFactor = apparentPowerVa > 1e-6 ? Math.max(-1, Math.min(1, realPowerW / apparentPowerVa)) : 0;

  let estFreqHz: number | null = null;
  let freqCycles = 0;
  if (n >= 16) {
    const freqN = Math.min(n, 80_000);
    const freqSlice = ring.copySlice(s + n - freqN, freqN, false);
    const est = estimateMainsFrequency(freqSlice.v, fs);
    estFreqHz = est.freqHz;
    freqCycles = est.cycles;
  }

  return {
    kind: 'waveform',
    scope,
    sourceLabel: 'Rolling ring',
    sampleCount: n,
    totalBufferSamples: ringLen,
    sampleRateHz: fs,
    durationSec,
    filtered: false,
    filterSkippedReason,
    adcMillivolts,
    gapCount,
    v: vCh,
    i: iCh,
    realPowerW,
    apparentPowerVa,
    reactivePowerVar,
    powerFactor,
    peakPosPowerW: pMax,
    peakNegPowerW: pMin,
    energyJ: realPowerW * durationSec,
    i2tA2s: (sumIEng2 / denom) * durationSec,
    estFreqHz,
    freqCycles,
  };
}

function summarizeScalar(values: number[]): ScalarSummary {
  const n = values.length;
  if (n === 0) return { min: 0, mean: 0, max: 0, std: 0, count: 0 };
  let sum = 0;
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = values[i];
    sum += x;
    if (x < mn) mn = x;
    if (x > mx) mx = x;
  }
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    v += d * d;
  }
  return { min: mn, mean, max: mx, std: Math.sqrt(v / n), count: n };
}

/**
 * Compute strip-chart trend statistics over a RollPoint array (either full buffer or viewport window).
 */
export function computeTrendStats(
  points: RollPoint[],
  totalBufferPoints: number,
  scope: StatsScope,
  adcMillivolts: boolean,
): TrendStats | null {
  if (points.length === 0) return null;
  const vs: number[] = [];
  const is: number[] = [];
  const ps: number[] = [];
  const pfs: number[] = [];
  const freqs: number[] = [];
  let totalDrops = 0;
  let energyJ = 0;

  for (let k = 0; k < points.length; k++) {
    const p = points[k];
    vs.push(adcMillivolts ? p.vAdcMeanMv : p.vRms);
    is.push(adcMillivolts ? p.iAdcMeanMv : p.iRms);
    ps.push(p.realPowerW);
    pfs.push(p.powerFactor);
    if (p.estFreqHz !== null && Number.isFinite(p.estFreqHz)) {
      freqs.push(p.estFreqHz);
    }
    totalDrops += p.droppedSamples || 0;
    if (k > 0) {
      const dtSec = Math.max(0, (p.tMs - points[k - 1].tMs) / 1000);
      if (dtSec < 10) {
        energyJ += 0.5 * (p.realPowerW + points[k - 1].realPowerW) * dtSec;
      }
    }
  }

  const durationSec =
    points.length >= 2
      ? Math.max(0, (points[points.length - 1].tMs - points[0].tMs) / 1000)
      : 0;

  return {
    kind: 'trend',
    scope,
    pointCount: points.length,
    totalBufferPoints,
    durationSec,
    adcMillivolts,
    totalDrops,
    energyJ,
    v: summarizeScalar(vs),
    i: summarizeScalar(is),
    p: summarizeScalar(ps),
    pf: summarizeScalar(pfs),
    freq: freqs.length > 0 ? summarizeScalar(freqs) : null,
  };
}

export function formatDurationSec(sec: number): string {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return `${m}m ${s.toFixed(1)}s`;
  }
  if (sec >= 1) return `${sec.toFixed(3)} s`;
  if (sec >= 1e-3) return `${(sec * 1e3).toFixed(2)} ms`;
  return `${(sec * 1e6).toFixed(1)} µs`;
}

export function formatEnergyJ(j: number): string {
  const abs = Math.abs(j);
  if (abs >= 3600) return `${(j / 3600).toFixed(3)} Wh`;
  if (abs >= 1) return `${j.toFixed(3)} J`;
  if (abs >= 1e-3) return `${(j * 1e3).toFixed(2)} mJ`;
  return `${(j * 1e6).toFixed(1)} µJ`;
}

export function formatI2t(val: number): string {
  if (val >= 1) return `${val.toFixed(3)} A²·s`;
  if (val >= 1e-3) return `${(val * 1e3).toFixed(2)} mA²·s`;
  return `${(val * 1e6).toFixed(1)} µA²·s`;
}
