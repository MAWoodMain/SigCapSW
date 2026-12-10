import {
  AMC3302_CHOPPER_HZ,
  AMC3330_CHOPPER_HZ,
  CaptureDataset,
  CaptureMetrics,
  SoftFilterConfig,
} from './types';

export function computeMetrics(
  vVolts: Float64Array,
  iAmps: Float64Array,
  vAdcMv: Float64Array,
  iAdcMv: Float64Array,
  sampleRateHz: number,
): CaptureMetrics {
  const n = vVolts.length;
  if (n === 0) {
    return {
      vRms: 0, vAcRms: 0, vDc: 0, vPeakPos: 0, vPeakNeg: 0, vAdcMeanMv: 0, vAdcNoiseUv: 0,
      iRms: 0, iAcRms: 0, iDc: 0, iPeakPos: 0, iPeakNeg: 0, iAdcMeanMv: 0, iAdcNoiseUv: 0,
      realPowerW: 0, apparentPowerVa: 0, powerFactor: 0, estFreqHz: null,
    };
  }

  let sumV = 0, sumI = 0, sumV2 = 0, sumI2 = 0, sumP = 0;
  let sumVmv = 0, sumImv = 0;
  let vMax = -Infinity, vMin = Infinity, iMax = -Infinity, iMin = Infinity;

  for (let k = 0; k < n; k++) {
    const v = vVolts[k];
    const i = iAmps[k];
    sumV += v;
    sumI += i;
    sumV2 += v * v;
    sumI2 += i * i;
    sumP += v * i;
    sumVmv += vAdcMv[k];
    sumImv += iAdcMv[k];
    if (v > vMax) vMax = v;
    if (v < vMin) vMin = v;
    if (i > iMax) iMax = i;
    if (i < iMin) iMin = i;
  }

  const vDc = sumV / n;
  const iDc = sumI / n;
  const vAdcMeanMv = sumVmv / n;
  const iAdcMeanMv = sumImv / n;

  let varV = 0, varI = 0, varVmv = 0, varImv = 0;
  for (let k = 0; k < n; k++) {
    const dv = vVolts[k] - vDc;
    const di = iAmps[k] - iDc;
    const dvm = vAdcMv[k] - vAdcMeanMv;
    const dim = iAdcMv[k] - iAdcMeanMv;
    varV += dv * dv;
    varI += di * di;
    varVmv += dvm * dvm;
    varImv += dim * dim;
  }

  const vRms = Math.sqrt(sumV2 / n);
  const iRms = Math.sqrt(sumI2 / n);
  const vAcRms = Math.sqrt(varV / n);
  const iAcRms = Math.sqrt(varI / n);
  const realPowerW = sumP / n;
  const apparentPowerVa = vRms * iRms;
  const powerFactor = apparentPowerVa > 1e-6 ? Math.max(-1, Math.min(1, realPowerW / apparentPowerVa)) : 0;

  // Estimate fundamental frequency from rising zero-crossings of voltage if strong AC present (> 5 Vrms)
  let estFreqHz: number | null = null;
  if (vAcRms > 5.0 && sampleRateHz > 0) {
    const crossings: number[] = [];
    const hyst = vAcRms * 0.15;
    let armed = false;
    for (let k = 1; k < n; k++) {
      const prev = vVolts[k - 1] - vDc;
      const cur = vVolts[k] - vDc;
      if (prev < -hyst) armed = true;
      if (armed && prev <= 0 && cur > 0) {
        const frac = -prev / (cur - prev);
        crossings.push(k - 1 + frac);
        armed = false;
      }
    }
    if (crossings.length >= 2) {
      const span = crossings[crossings.length - 1] - crossings[0];
      const cycles = crossings.length - 1;
      if (span > 0) {
        estFreqHz = (cycles * sampleRateHz) / span;
      }
    }
  }

  return {
    vRms,
    vAcRms,
    vDc,
    vPeakPos: vMax,
    vPeakNeg: vMin,
    vAdcMeanMv,
    vAdcNoiseUv: Math.sqrt(varVmv / n) * 1000,
    iRms,
    iAcRms,
    iDc,
    iPeakPos: iMax,
    iPeakNeg: iMin,
    iAdcMeanMv,
    iAdcNoiseUv: Math.sqrt(varImv / n) * 1000,
    realPowerW,
    apparentPowerVa,
    powerFactor,
    estFreqHz,
  };
}

export interface FftResult {
  nFft: number;
  fsHz: number;
  freqsHz: Float64Array;
  magRms: Float64Array;
  magDb: Float64Array;
  peakFreqHz: number;
  peakMagRms: number;
}

/**
 * Compute single-sided Hann-windowed RMS FFT using power-of-2 radix-2 Cooley-Tukey.
 */
export function computeFft(samples: Float64Array, fsHz: number, maxN = 8192): FftResult {
  let nFft = 1;
  const limit = Math.min(samples.length, maxN);
  while (nFft * 2 <= limit) nFft *= 2;
  if (nFft < 16) {
    return {
      nFft: 0, fsHz, freqsHz: new Float64Array(0), magRms: new Float64Array(0),
      magDb: new Float64Array(0), peakFreqHz: 0, peakMagRms: 0,
    };
  }

  let mean = 0;
  for (let i = 0; i < nFft; i++) mean += samples[i];
  mean /= nFft;

  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  let wSum = 0;
  for (let i = 0; i < nFft; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nFft - 1));
    wSum += w;
    re[i] = (samples[i] - mean) * w;
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < nFft; i++) {
    let bit = nFft >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  for (let len = 2; len <= nFft; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < nFft; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }

  const bins = nFft >> 1;
  const freqsHz = new Float64Array(bins);
  const magRms = new Float64Array(bins);
  const magDb = new Float64Array(bins);
  const scale = (2 / wSum) / Math.SQRT2;

  let peakFreqHz = 0;
  let peakMagRms = 0;
  for (let k = 0; k < bins; k++) {
    const f = (k * fsHz) / nFft;
    const a = k === 0 ? 0 : Math.hypot(re[k], im[k]) * scale;
    freqsHz[k] = f;
    magRms[k] = a;
    magDb[k] = 20 * Math.log10(Math.max(a, 1e-9));
    if (k > 0 && a > peakMagRms) {
      peakMagRms = a;
      peakFreqHz = f;
    }
  }

  return { nFft, fsHz, freqsHz, magRms, magDb, peakFreqHz, peakMagRms };
}

/**
 * Realistic synthetic SigCap REV A mains capture (230 Vrms 50 Hz + SMPS load current + AMC 625 kHz ripple)
 * for Demo mode / offline UI development.
 */
export function generateDemoDataset(
  id: number,
  count: number,
  rateHz: number,
  phaseOffsetRad = 0,
): CaptureDataset {
  const fs = rateHz > 0 ? rateHz : 200000;
  const iCodes = new Uint16Array(count);
  const vCodes = new Uint16Array(count);
  const iAmps = new Float64Array(count);
  const vVolts = new Float64Array(count);
  const iAdcMv = new Float64Array(count);
  const vAdcMv = new Float64Array(count);

  const iVPerA = 0.0408333333;
  const vVPerV = 2.0 / 481.0;
  const lsbV = 5.12 / 65536;

  const loadScale =
    1.0 +
    0.16 * Math.sin(phaseOffsetRad * 0.28) +
    (Math.sin(phaseOffsetRad * 0.09) > 0.65 ? 0.22 : 0);
  const vScale = 1.0 + 0.006 * Math.cos(phaseOffsetRad * 0.17);

  for (let k = 0; k < count; k++) {
    const t = k / fs;
    const w = 2 * Math.PI * 50 * t + phaseOffsetRad;
    // 230 Vrms mains with slight 3rd/5th grid distortion + AMC3330 630.6 kHz chopper ripple
    const vLine =
      vScale *
        (325.2 * Math.sin(w) +
          4.8 * Math.sin(3 * w + 0.3) -
          2.2 * Math.sin(5 * w)) +
      1.05 * Math.sin(2 * Math.PI * 630600 * t) +
      (Math.random() - 0.5) * 0.25;

    // Nonlinear SMPS/motor load with smooth rolling variation + harmonics + AMC3302 618.8 kHz ripple
    const iLoad =
      loadScale *
        (5.2 * Math.sin(w - 0.22) +
          1.65 * Math.sin(3 * (w - 0.22) + Math.PI) +
          0.72 * Math.sin(5 * (w - 0.22)) +
          0.28 * Math.sin(7 * (w - 0.22) + 0.5)) +
      0.045 * Math.sin(2 * Math.PI * 618800 * t) +
      (Math.random() - 0.5) * 0.02;

    const vSigV = vLine * vVPerV;
    const iSigV = iLoad * iVPerA;

    vVolts[k] = vLine;
    iAmps[k] = iLoad;
    vAdcMv[k] = vSigV * 1000;
    iAdcMv[k] = iSigV * 1000;
    vCodes[k] = Math.max(0, Math.min(65535, Math.round(32768 + vSigV / lsbV)));
    iCodes[k] = Math.max(0, Math.min(65535, Math.round(32768 + iSigV / lsbV)));
  }

  const metrics = computeMetrics(vVolts, iAmps, vAdcMv, iAdcMv, fs);

  return {
    id,
    timestampMs: Date.now(),
    source: 'demo',
    transferMs: 4.2,
    crcVerified: true,
    header: {
      magic: 0x50434753,
      headerBytes: 68,
      formatVersion: 1,
      sampleCount: count,
      requestedRateHz: rateHz,
      achievedRateHz: fs,
      droppedSamples: 0,
      ivSkewNs: 0,
      iRangeReg: 4,
      vRangeReg: 4,
      captureMode: 3,
      calValid: true,
      calVersion: 1,
      iZeroCode: 32768,
      iVPerA,
      iPolarity: 1,
      vZeroCode: 32768,
      vVPerV,
      vPolarity: 1,
      payloadCrc32: 0xde00cafe,
      headerCrc32: 0x00000000,
    },
    iCodes,
    vCodes,
    iAmps,
    vVolts,
    iAdcMv,
    vAdcMv,
    metrics,
  };
}

/* ── Zero-Phase Biquad Software DSP Filters (Chopper Notch + Butterworth LPF) ── */

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Fold an analog tone frequency (e.g. AMC3330 630.6 kHz chopper) into [0, fs/2].
 */
export function foldAliasFreq(toneHz: number, fsHz: number): number {
  if (!(fsHz > 0) || !(toneHz > 0)) return 0;
  const folded = Math.abs(toneHz - Math.round(toneHz / fsHz) * fsHz);
  return Math.min(folded, fsHz / 2);
}

export function designNotchBiquad(f0Hz: number, fsHz: number, q: number): BiquadCoeffs | null {
  if (!(fsHz > 0) || !(f0Hz > 5) || f0Hz >= fsHz * 0.49) return null;
  const safeQ = Math.max(0.7, Math.min(80, q));
  const w0 = (2 * Math.PI * f0Hz) / fsHz;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * safeQ);
  const a0 = 1 + alpha;
  return {
    b0: 1 / a0,
    b1: (-2 * cosW) / a0,
    b2: 1 / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

export function designButterworthLpfBiquad(fcHz: number, fsHz: number): BiquadCoeffs | null {
  if (!(fsHz > 0) || !(fcHz > 5) || fcHz >= fsHz * 0.48) return null;
  const w0 = (2 * Math.PI * fcHz) / fsHz;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW) * 0.5) / a0,
    b1: (1 - cosW) / a0,
    b2: ((1 - cosW) * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquadForward(input: Float64Array, out: Float64Array, c: BiquadCoeffs): void {
  const { b0, b1, b2, a1, a2 } = c;
  const x0 = input[0];
  let z2 = x0 * (b2 - a2);
  let z1 = x0 * (b1 - a1) + z2;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
}

/**
 * Zero-phase forward-backward biquad filter (filtfilt) with odd-reflection edge padding.
 * Preserves 0 deg phase alignment between V and I (accurate Real Power & PF) and
 * doubles filter order (4th-order LPF / deep dual-pass notch).
 */
export function filtfiltBiquad(src: Float64Array, c: BiquadCoeffs): Float64Array {
  const n = src.length;
  if (n < 6) return src.slice();

  const pad = Math.min(n - 1, 64);
  const len = n + 2 * pad;
  const bufA = new Float64Array(len);
  const bufB = new Float64Array(len);

  // Odd-reflection left pad
  const xFirst = src[0];
  for (let i = 0; i < pad; i++) {
    bufA[i] = 2 * xFirst - src[pad - i];
  }
  bufA.set(src, pad);
  // Odd-reflection right pad
  const xLast = src[n - 1];
  for (let i = 0; i < pad; i++) {
    bufA[pad + n + i] = 2 * xLast - src[n - 2 - i];
  }

  // Forward pass
  runBiquadForward(bufA, bufB, c);

  // Reverse in place into bufA
  for (let i = 0; i < len; i++) {
    bufA[i] = bufB[len - 1 - i];
  }

  // Backward pass
  runBiquadForward(bufA, bufB, c);

  // Reverse back and strip padding
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = bufB[len - 1 - (pad + i)];
  }
  return out;
}

export function resolveActiveFilterFreqs(
  cfg: SoftFilterConfig,
  fsHz: number,
): { notch1Hz: number | null; notch2Hz: number | null; lpfHz: number | null } {
  let notch1Hz: number | null = null;
  let notch2Hz: number | null = null;
  let lpfHz: number | null = null;

  if (cfg.notchEnabled) {
    const f1 = cfg.autoAliasChopper ? foldAliasFreq(AMC3330_CHOPPER_HZ, fsHz) : cfg.notchFreqHz;
    if (f1 > 5 && f1 < fsHz * 0.49) notch1Hz = f1;
  }
  if (cfg.notch2Enabled) {
    const f2 = cfg.autoAliasChopper ? foldAliasFreq(AMC3302_CHOPPER_HZ, fsHz) : cfg.notch2FreqHz;
    if (f2 > 5 && f2 < fsHz * 0.49) notch2Hz = f2;
  }
  if (cfg.lpfEnabled && cfg.lpfCutoffHz > 5 && cfg.lpfCutoffHz < fsHz * 0.48) {
    lpfHz = cfg.lpfCutoffHz;
  }
  return { notch1Hz, notch2Hz, lpfHz };
}

function applyStages(arr: Float64Array, stages: BiquadCoeffs[]): Float64Array {
  let cur = arr;
  for (const c of stages) {
    cur = filtfiltBiquad(cur, c);
  }
  return cur;
}

/**
 * Apply configured zero-phase software DSP filters to a CaptureDataset and recompute
 * all RMS / power / ADC noise metrics without mutating the raw capture.
 */
export function applySoftFilter(ds: CaptureDataset, cfg: SoftFilterConfig): CaptureDataset {
  if (!cfg.enabled) return ds;
  const fsHz = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
  const { notch1Hz, notch2Hz, lpfHz } = resolveActiveFilterFreqs(cfg, fsHz);

  const stages: BiquadCoeffs[] = [];
  if (notch1Hz !== null) {
    const c = designNotchBiquad(notch1Hz, fsHz, cfg.notchQ);
    if (c) stages.push(c);
  }
  if (notch2Hz !== null) {
    const c = designNotchBiquad(notch2Hz, fsHz, cfg.notchQ);
    if (c) stages.push(c);
  }
  if (lpfHz !== null) {
    const c = designButterworthLpfBiquad(lpfHz, fsHz);
    if (c) stages.push(c);
  }

  if (stages.length === 0) return ds;

  const filtV = cfg.target === 'both' || cfg.target === 'v';
  const filtI = cfg.target === 'both' || cfg.target === 'i';

  const vVolts = filtV ? applyStages(ds.vVolts, stages) : ds.vVolts;
  const vAdcMv = filtV ? applyStages(ds.vAdcMv, stages) : ds.vAdcMv;
  const iAmps = filtI ? applyStages(ds.iAmps, stages) : ds.iAmps;
  const iAdcMv = filtI ? applyStages(ds.iAdcMv, stages) : ds.iAdcMv;

  const metrics = computeMetrics(vVolts, iAmps, vAdcMv, iAdcMv, fsHz);
  return {
    ...ds,
    vVolts,
    vAdcMv,
    iAmps,
    iAdcMv,
    metrics,
  };
}

export function describeSoftFilter(cfg: SoftFilterConfig, fsHz: number): string {
  if (!cfg.enabled) return 'Off';
  const { notch1Hz, notch2Hz, lpfHz } = resolveActiveFilterFreqs(cfg, fsHz);
  const parts: string[] = [];
  if (notch1Hz !== null) parts.push(`N1 ${(notch1Hz / 1000).toFixed(1)}k`);
  if (notch2Hz !== null) parts.push(`N2 ${(notch2Hz / 1000).toFixed(1)}k`);
  if (lpfHz !== null) parts.push(`LPF ${(lpfHz / 1000).toFixed(1)}k`);
  if (parts.length === 0) return 'No active stage (<Nyquist)';
  return parts.join(' + ');
}
