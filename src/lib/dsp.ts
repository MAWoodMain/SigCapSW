import {
  AMC3302_CHOPPER_HZ,
  AMC3330_CHOPPER_HZ,
  CaptureDataset,
  CaptureMetrics,
  MainsFreqSnapshot,
  SoftFilterConfig,
} from './types';

export function detectNominalGridHz(freqHz: number | null): 50 | 60 | null {
  if (freqHz === null || !Number.isFinite(freqHz)) return null;
  if (freqHz >= 45 && freqHz <= 55) return 50;
  if (freqHz > 55 && freqHz <= 65) return 60;
  return null;
}

/**
 * Ordinary least-squares period estimate from a list of monotonic zero-crossing sample indices.
 * Uses all crossings to suppress per-crossing jitter far better than (last - first) / (M - 1).
 */
function olsPeriodSamples(crossings: number[]): number | null {
  const m = crossings.length;
  if (m < 2) return null;
  if (m === 2) {
    const dt = crossings[1] - crossings[0];
    return dt > 0 ? dt : null;
  }
  const meanIdx = (m - 1) * 0.5;
  let meanT = 0;
  for (let i = 0; i < m; i++) meanT += crossings[i];
  meanT /= m;

  let num = 0;
  let den = 0;
  for (let i = 0; i < m; i++) {
    const di = i - meanIdx;
    num += di * (crossings[i] - meanT);
    den += di * di;
  }
  if (!(den > 0) || !(num > 0)) return null;
  return num / den;
}

function findCrossings(
  sig: Float64Array,
  hyst: number,
  rising: boolean,
): number[] {
  const out: number[] = [];
  let armed = false;
  if (rising) {
    for (let k = 1; k < sig.length; k++) {
      const prev = sig[k - 1];
      const cur = sig[k];
      if (prev < -hyst) armed = true;
      if (armed && prev <= 0 && cur > 0) {
        out.push(k - 1 + -prev / (cur - prev));
        armed = false;
      }
    }
  } else {
    for (let k = 1; k < sig.length; k++) {
      const prev = sig[k - 1];
      const cur = sig[k];
      if (prev > hyst) armed = true;
      if (armed && prev >= 0 && cur < 0) {
        out.push(k - 1 + prev / (prev - cur));
        armed = false;
      }
    }
  }
  return out;
}

/**
 * Precision single-block AC frequency estimator:
 * - Pre-filters mains-band signals (15..120 Hz) with a zero-phase 250 Hz Butterworth LPF
 *   to eliminate >80 dB of AMC3330 30.6 kHz chopper ripple before sub-sample interpolation.
 * - Combines rising and falling zero-crossing OLS slopes to cancel residual DC bias.
 */
export function estimateMainsFrequency(
  vVolts: Float64Array,
  sampleRateHz: number,
  vDc?: number,
  vAcRms?: number,
): { freqHz: number | null; cycles: number } {
  const n = vVolts.length;
  if (n < 8 || !(sampleRateHz > 0)) return { freqHz: null, cycles: 0 };

  let dc = vDc;
  if (dc === undefined) {
    let s = 0;
    for (let k = 0; k < n; k++) s += vVolts[k];
    dc = s / n;
  }
  let acRms = vAcRms;
  if (acRms === undefined) {
    let v2 = 0;
    for (let k = 0; k < n; k++) {
      const d = vVolts[k] - dc;
      v2 += d * d;
    }
    acRms = Math.sqrt(v2 / n);
  }
  if (acRms <= 5.0) return { freqHz: null, cycles: 0 };

  const centered = new Float64Array(n);
  for (let k = 0; k < n; k++) centered[k] = vVolts[k] - dc;

  // Quick coarse check on raw centered signal (with strong 25% hysteresis to ignore chopper)
  const roughRise = findCrossings(centered, acRms * 0.25, true);
  const roughFall = findCrossings(centered, acRms * 0.25, false);
  const roughT = olsPeriodSamples(roughRise) ?? olsPeriodSamples(roughFall);
  const roughF = roughT ? sampleRateHz / roughT : null;

  // For mains-band signals (or when coarse found <=1 crossing due to short window),
  // apply a zero-phase LPF (1 kHz at high fs -> >115 dB chopper rejection & <1 ms settling)
  let sig = centered;
  if ((roughF === null || (roughF >= 15 && roughF <= 120)) && sampleRateHz >= 1000) {
    const fc = sampleRateHz >= 4000 ? 1000 : Math.min(250, sampleRateHz * 0.35);
    const lpf = designButterworthLpfBiquad(fc, sampleRateHz);
    if (lpf) {
      sig = filtfiltBiquad(centered, lpf);
    }
  } else if (roughF !== null && roughF > 120 && sampleRateHz > roughF * 6) {
    const fc = Math.min(sampleRateHz * 0.35, roughF * 3);
    const lpf = designButterworthLpfBiquad(fc, sampleRateHz);
    if (lpf) {
      sig = filtfiltBiquad(centered, lpf);
    }
  }

  const hyst = acRms * 0.2;
  const rise = findCrossings(sig, hyst, true);
  const fall = findCrossings(sig, hyst, false);
  const tRise = olsPeriodSamples(rise);
  const tFall = olsPeriodSamples(fall);

  let periodSamples: number | null = null;
  let cycles = 0;
  if (tRise !== null && tFall !== null) {
    periodSamples = 0.5 * (tRise + tFall);
    cycles = Math.max(rise.length - 1, fall.length - 1);
  } else if (tRise !== null) {
    periodSamples = tRise;
    cycles = rise.length - 1;
  } else if (tFall !== null) {
    periodSamples = tFall;
    cycles = fall.length - 1;
  } else if (rise.length === 1 && fall.length === 1) {
    // Half-cycle fallback for very short windows (~12-19 ms)
    const halfT = Math.abs(fall[0] - rise[0]);
    if (halfT > 2) {
      periodSamples = halfT * 2;
      cycles = 0.5;
    }
  }

  if (periodSamples === null || !(periodSamples > 0)) {
    return { freqHz: null, cycles: 0 };
  }
  const freqHz = sampleRateHz / periodSamples;
  if (!Number.isFinite(freqHz) || freqHz < 5 || freqHz > sampleRateHz * 0.45) {
    return { freqHz: null, cycles: 0 };
  }
  return { freqHz, cycles };
}

/**
 * Continuous gapless sliding-window mains frequency tracker (1.0 s window = ~50-60 cycles).
 * Runs a causal 2-stage 200 Hz Butterworth LPF + smooth DC blocker across chunk boundaries
 * for ~1 mHz precision, and automatically resets on any stream gap (droppedSamples > 0).
 */
export class MainsFreqTracker {
  private fsHz = 0;
  private sampleIndex = 0;
  private dcEst = 0;
  private dcAlpha = 0;
  private dcInit = false;
  private c1: BiquadCoeffs | null = null;
  private z1a = 0;
  private z2a = 0;
  private z1b = 0;
  private z2b = 0;
  private prevFilt = 0;
  private hasPrev = false;
  private armedRise = false;
  private armedFall = false;
  private riseCrossings: number[] = [];
  private fallCrossings: number[] = [];
  private minHz: number | null = null;
  private maxHz: number | null = null;
  private readonly windowSec: number;

  constructor(windowSec = 1.0) {
    this.windowSec = windowSec;
  }

  reset(clearSessionMinMax = false): void {
    this.sampleIndex = 0;
    this.dcInit = false;
    this.z1a = 0;
    this.z2a = 0;
    this.z1b = 0;
    this.z2b = 0;
    this.prevFilt = 0;
    this.hasPrev = false;
    this.armedRise = false;
    this.armedFall = false;
    this.riseCrossings = [];
    this.fallCrossings = [];
    if (clearSessionMinMax) {
      this.minHz = null;
      this.maxHz = null;
    }
  }

  pushChunk(
    vVolts: Float64Array,
    sampleRateHz: number,
    vAcRms: number,
    droppedSamples: number,
  ): MainsFreqSnapshot {
    if (droppedSamples > 0) {
      // Gap breaks phase continuity: reset sliding window without losing session min/max
      this.reset(false);
    }
    if (!(sampleRateHz >= 400) || vVolts.length === 0 || vAcRms <= 5.0) {
      if (vAcRms <= 5.0) this.reset(false);
      return {
        freqHz: null,
        nominalHz: null,
        deviationMhz: null,
        periodMs: null,
        windowCycles: 0,
        minHz: this.minHz,
        maxHz: this.maxHz,
      };
    }

    if (Math.abs(this.fsHz - sampleRateHz) / Math.max(1, sampleRateHz) > 0.005) {
      this.fsHz = sampleRateHz;
      this.c1 = designButterworthLpfBiquad(Math.min(200, sampleRateHz * 0.35), sampleRateHz);
      // 0.5 s DC tracking time constant
      this.dcAlpha = 1 - Math.exp(-1 / (sampleRateHz * 0.5));
      this.reset(true);
    }

    if (!this.dcInit) {
      let s = 0;
      for (let i = 0; i < vVolts.length; i++) s += vVolts[i];
      this.dcEst = s / vVolts.length;
      this.dcInit = true;
    }

    const hyst = vAcRms * 0.2;
    const c = this.c1;
    const alpha = this.dcAlpha;
    const minPeriod = sampleRateHz / 120; // <= 120 Hz mains band
    const maxPeriod = sampleRateHz / 15;  // >= 15 Hz mains band

    for (let i = 0; i < vVolts.length; i++) {
      const raw = vVolts[i];
      this.dcEst += alpha * (raw - this.dcEst);
      let y = raw - this.dcEst;

      if (c) {
        // Cascaded 4th-order causal Butterworth LPF (~200 Hz, >80 dB chopper rejection)
        const y1 = c.b0 * y + this.z1a;
        this.z1a = c.b1 * y - c.a1 * y1 + this.z2a;
        this.z2a = c.b2 * y - c.a2 * y1;

        const y2 = c.b0 * y1 + this.z1b;
        this.z1b = c.b1 * y1 - c.a1 * y2 + this.z2b;
        this.z2b = c.b2 * y1 - c.a2 * y2;
        y = y2;
      }

      if (this.hasPrev) {
        const prev = this.prevFilt;
        if (prev < -hyst) this.armedRise = true;
        if (this.armedRise && prev <= 0 && y > 0) {
          const cross = this.sampleIndex - 1 + -prev / (y - prev);
          const last = this.riseCrossings[this.riseCrossings.length - 1];
          if (last === undefined || (cross - last >= minPeriod && cross - last <= maxPeriod)) {
            this.riseCrossings.push(cross);
          } else if (cross - last > maxPeriod) {
            this.riseCrossings = [cross];
          }
          this.armedRise = false;
        }

        if (prev > hyst) this.armedFall = true;
        if (this.armedFall && prev >= 0 && y < 0) {
          const cross = this.sampleIndex - 1 + prev / (prev - y);
          const last = this.fallCrossings[this.fallCrossings.length - 1];
          if (last === undefined || (cross - last >= minPeriod && cross - last <= maxPeriod)) {
            this.fallCrossings.push(cross);
          } else if (cross - last > maxPeriod) {
            this.fallCrossings = [cross];
          }
          this.armedFall = false;
        }
      }

      this.prevFilt = y;
      this.hasPrev = true;
      this.sampleIndex += 1;
    }

    // Trim crossings older than sliding window (always retain at least 2 when available)
    const minKeepIdx = this.sampleIndex - this.windowSec * sampleRateHz;
    while (this.riseCrossings.length > 2 && this.riseCrossings[0] < minKeepIdx) {
      this.riseCrossings.shift();
    }
    while (this.fallCrossings.length > 2 && this.fallCrossings[0] < minKeepIdx) {
      this.fallCrossings.shift();
    }

    const tRise = olsPeriodSamples(this.riseCrossings);
    const tFall = olsPeriodSamples(this.fallCrossings);
    let periodSamples: number | null = null;
    let windowCycles = 0;

    if (tRise !== null && tFall !== null) {
      periodSamples = 0.5 * (tRise + tFall);
      windowCycles = Math.max(this.riseCrossings.length - 1, this.fallCrossings.length - 1);
    } else if (tRise !== null) {
      periodSamples = tRise;
      windowCycles = this.riseCrossings.length - 1;
    } else if (tFall !== null) {
      periodSamples = tFall;
      windowCycles = this.fallCrossings.length - 1;
    }

    if (periodSamples === null || !(periodSamples > 0)) {
      return {
        freqHz: null,
        nominalHz: null,
        deviationMhz: null,
        periodMs: null,
        windowCycles: 0,
        minHz: this.minHz,
        maxHz: this.maxHz,
      };
    }

    const freqHz = sampleRateHz / periodSamples;
    const nominalHz = detectNominalGridHz(freqHz);
    const deviationMhz = nominalHz !== null ? (freqHz - nominalHz) * 1000 : null;
    const periodMs = 1000 / freqHz;

    // Only update session min/max once we have >=5 cycles settled
    if (windowCycles >= 5) {
      if (this.minHz === null || freqHz < this.minHz) this.minHz = freqHz;
      if (this.maxHz === null || freqHz > this.maxHz) this.maxHz = freqHz;
    }

    return {
      freqHz,
      nominalHz,
      deviationMhz,
      periodMs,
      windowCycles,
      minHz: this.minHz,
      maxHz: this.maxHz,
    };
  }
}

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

  // Precision mains / AC fundamental frequency estimation (zero-phase LPF + rising/falling OLS)
  const { freqHz: estFreqHz } = estimateMainsFrequency(vVolts, sampleRateHz, vDc, vAcRms);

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

  const pad = Math.min(n - 1, 256);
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

function buildFilterStages(cfg: SoftFilterConfig, fsHz: number): BiquadCoeffs[] {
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
  return stages;
}

/**
 * Apply configured zero-phase software DSP filters directly to (V, I) sample arrays
 * (used for non-destructive on-the-fly filtering of raw rolling waveform slices & live FFT).
 */
export function applySoftFilterArrays(
  vSrc: Float64Array,
  iSrc: Float64Array,
  fsHz: number,
  cfg: SoftFilterConfig,
): { v: Float64Array; i: Float64Array } {
  if (!cfg.enabled) return { v: vSrc, i: iSrc };
  const stages = buildFilterStages(cfg, fsHz);
  if (stages.length === 0) return { v: vSrc, i: iSrc };

  const filtV = cfg.target === 'both' || cfg.target === 'v';
  const filtI = cfg.target === 'both' || cfg.target === 'i';
  return {
    v: filtV ? applyStages(vSrc, stages) : vSrc,
    i: filtI ? applyStages(iSrc, stages) : iSrc,
  };
}

/**
 * Apply configured zero-phase software DSP filters to a CaptureDataset and recompute
 * all RMS / power / ADC noise metrics without mutating the raw capture.
 */
export function applySoftFilter(ds: CaptureDataset, cfg: SoftFilterConfig): CaptureDataset {
  if (!cfg.enabled) return ds;
  const fsHz = ds.header.achievedRateHz || ds.header.requestedRateHz || 1000;
  const stages = buildFilterStages(cfg, fsHz);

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
