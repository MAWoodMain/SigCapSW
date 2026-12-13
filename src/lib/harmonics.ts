import {
  applySoftFilterArrays,
  computeFft,
  estimateMainsFrequency,
  FftResult,
  foldAliasFreq,
} from './dsp';
import { RollWaveRing } from './rollRing';
import { StatsScope } from './stats';
import { AMC3302_CHOPPER_HZ, AMC3330_CHOPPER_HZ, SoftFilterConfig } from './types';

export type FundamentalMode = 'auto' | 50 | 60;

export interface HarmonicRow {
  order: number;
  freqHz: number;
  vRms: number;
  vPctOfFund: number;
  vDbc: number;
  iRms: number;
  iPctOfFund: number;
  iDbc: number;
  /** Phase of Current relative to Voltage in degrees (-180..+180]; negative = I lagging V */
  phaseDeg: number | null;
  /** Real power contributed by this harmonic: V_h * I_h * cos(phase) */
  powerW: number;
}

export type PeakTagKind = 'fund' | 'harm' | 'chop' | 'sub' | 'inter';

export interface SpectralPeak {
  rank: number;
  bin: number;
  freqHz: number;
  magRms: number;
  magDb: number;
  dbc: number;
  tag: string;
  tagKind: PeakTagKind;
}

export interface SpectralAnalysis {
  scope: StatsScope;
  sampleCount: number;
  totalBufferSamples: number;
  sampleRateHz: number;
  durationSec: number;
  adcMillivolts: boolean;
  filtered: boolean;
  /** FFT parameters */
  nFft: number;
  binHz: number;
  /** Fundamental & harmonic analysis */
  fundamentalMode: FundamentalMode;
  fundamentalHz: number | null;
  fundamentalSource: 'auto-v' | 'auto-i' | 'manual' | 'none';
  harmonicCycles: number;
  harmonics: HarmonicRow[];
  /** IEC/IEEE THD relative to fundamental (THD_F, %) */
  thdVPct: number | null;
  thdIPct: number | null;
  /** Odd / Even current THD (%) — useful for half-wave / DC bias / saturation diagnostics */
  thdIOddPct: number | null;
  thdIEvenPct: number | null;
  /** Displacement power factor cos(phi_1) and Distortion factor I_1 / I_ac_rms */
  displacementPf: number | null;
  distortionFactor: number | null;
  /** Spectral peak tables (sorted by descending RMS magnitude) */
  peaksI: SpectralPeak[];
  peaksV: SpectralPeak[];
}

function wrapDeg180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Exact single-frequency complex DFT via Goertzel over `len` samples starting at `offset`.
 * Returns RMS magnitude and raw Goertzel phase (common terminal factor cancels between V and I).
 */
function goertzelComplex(
  arr: Float64Array,
  offset: number,
  len: number,
  freqHz: number,
  fsHz: number,
): { rms: number; phaseRad: number } {
  const omega = (2 * Math.PI * freqHz) / fsHz;
  const cosW = Math.cos(omega);
  const sinW = Math.sin(omega);
  const coeff = 2 * cosW;
  let sPrev = 0;
  let sPrev2 = 0;
  const end = offset + len;
  for (let k = offset; k < end; k++) {
    const s = arr[k] + coeff * sPrev - sPrev2;
    sPrev2 = sPrev;
    sPrev = s;
  }
  const re = sPrev - sPrev2 * cosW;
  const im = sPrev2 * sinW;
  const rms = (Math.hypot(re, im) * (2 / len)) / Math.SQRT2;
  const phaseRad = Math.atan2(im, re);
  return { rms, phaseRad };
}

function classifyPeak(
  freqHz: number,
  fundamentalHz: number | null,
  fsHz: number,
  binHz: number,
): { tag: string; tagKind: PeakTagKind } {
  // Check harmonic alignment first (H1..H40)
  if (fundamentalHz !== null && fundamentalHz > 1) {
    if (freqHz < fundamentalHz * 0.85) {
      return { tag: 'SUB', tagKind: 'sub' };
    }
    const nearestH = Math.round(freqHz / fundamentalHz);
    if (nearestH >= 1 && nearestH <= 40) {
      const target = nearestH * fundamentalHz;
      const tol = Math.min(fundamentalHz * 0.22, Math.max(binHz * 1.6, target * 0.005));
      if (Math.abs(freqHz - target) <= tol) {
        return {
          tag: `H${nearestH}`,
          tagKind: nearestH === 1 ? 'fund' : 'harm',
        };
      }
    }
  }

  // Check AMC3302 / AMC3330 chopper tones (native ~30.6 kHz or 618.8/630.6 kHz aliased into Nyquist)
  const chop1 = foldAliasFreq(AMC3302_CHOPPER_HZ, fsHz);
  const chop2 = foldAliasFreq(AMC3330_CHOPPER_HZ, fsHz);
  const chopTol = Math.max(binHz * 3, 600);
  if (
    (chop1 > 200 && Math.abs(freqHz - chop1) <= chopTol) ||
    (chop2 > 200 && Math.abs(freqHz - chop2) <= chopTol) ||
    (fsHz > 62000 && Math.abs(freqHz - 30600) <= chopTol)
  ) {
    return { tag: 'CHOP', tagKind: 'chop' };
  }

  return { tag: 'INTER', tagKind: 'inter' };
}

/**
 * Extract top-N local spectral maxima from a Hann-windowed FFT with parabolic sub-bin interpolation
 * and main-lobe non-maximum suppression.
 */
export function findSpectralPeaks(
  fft: FftResult,
  fundamentalHz: number | null,
  topN = 15,
): SpectralPeak[] {
  const bins = fft.magRms.length;
  if (bins < 4 || fft.nFft < 16) return [];

  const binHz = fft.fsHz / fft.nFft;
  const mag = fft.magRms;
  const db = fft.magDb;

  const candidates: Array<{ bin: number; freqHz: number; magRms: number; magDb: number }> = [];
  for (let k = 1; k < bins - 1; k++) {
    const c = mag[k];
    if (!(c > 0)) continue;
    if (c >= mag[k - 1] && c >= mag[k + 1] && (c > mag[k - 1] || c > mag[k + 1])) {
      let delta = 0;
      let interpDb = db[k];
      // Bin 0 is zeroed in computeFft (-180 dB), so only parabolically interpolate for k >= 2
      if (k >= 2 && mag[k - 1] > 0 && mag[k + 1] > 0) {
        const yL = db[k - 1];
        const yC = db[k];
        const yR = db[k + 1];
        const denom = yL - 2 * yC + yR;
        if (Number.isFinite(denom) && denom < -1e-9) {
          delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
          // Hann window max scalloping loss is 1.42 dB; cap boost to +1.6 dB for robustness
          const rawBoost = -0.25 * (yL - yR) * delta;
          interpDb = yC + Math.max(0, Math.min(1.6, rawBoost));
        }
      }
      const freqHz = Math.max(0, (k + delta) * binHz);
      const magRms = Math.pow(10, interpDb / 20);
      candidates.push({ bin: k, freqHz, magRms, magDb: interpDb });
    }
  }

  candidates.sort((a, b) => b.magRms - a.magRms);

  // Hann main lobe spans ±2 bins; require >= 3 bins separation to suppress sidelobes of the same tone
  const minSepBins = 3;
  const picked: SpectralPeak[] = [];
  const refDb = candidates.length > 0 ? candidates[0].magDb : 0;

  for (const cand of candidates) {
    if (picked.length >= topN) break;
    const dbc = cand.magDb - refDb;
    if (picked.length > 0 && dbc < -85) break;
    if (picked.some((p) => Math.abs(p.bin - cand.bin) < minSepBins)) continue;

    const { tag, tagKind } = classifyPeak(cand.freqHz, fundamentalHz, fft.fsHz, binHz);
    picked.push({
      rank: picked.length + 1,
      bin: cand.bin,
      freqHz: cand.freqHz,
      magRms: cand.magRms,
      magDb: cand.magDb,
      dbc: picked.length === 0 ? 0 : dbc,
      tag,
      tagKind,
    });
  }

  return picked;
}

/**
 * Compute full Harmonic Analyzer (exact integer-cycle Goertzel DFT) + Top-N Spectral Peak Tables
 * for both Voltage and Current.
 */
export function computeSpectralAnalysisFromArrays(params: {
  vDisp: Float64Array;
  iDisp: Float64Array;
  vVolts: Float64Array;
  iAmps: Float64Array;
  sampleRateHz: number;
  scope: StatsScope;
  totalBufferSamples: number;
  adcMillivolts: boolean;
  filtered: boolean;
  fundamentalMode?: FundamentalMode;
  maxHarmonic?: number;
  topPeaks?: number;
  maxFftN?: number;
}): SpectralAnalysis {
  const {
    vDisp,
    iDisp,
    vVolts,
    iAmps,
    sampleRateHz,
    scope,
    totalBufferSamples,
    adcMillivolts,
    filtered,
    fundamentalMode = 'auto',
    maxHarmonic = 25,
    topPeaks = 15,
    maxFftN = 16384,
  } = params;

  const n = Math.min(vDisp.length, iDisp.length, vVolts.length, iAmps.length);
  const fs = sampleRateHz > 0 ? sampleRateHz : 1;
  const durationSec = n / fs;

  if (n < 16) {
    return {
      scope,
      sampleCount: n,
      totalBufferSamples,
      sampleRateHz: fs,
      durationSec,
      adcMillivolts,
      filtered,
      nFft: 0,
      binHz: 0,
      fundamentalMode,
      fundamentalHz: null,
      fundamentalSource: 'none',
      harmonicCycles: 0,
      harmonics: [],
      thdVPct: null,
      thdIPct: null,
      thdIOddPct: null,
      thdIEvenPct: null,
      displacementPf: null,
      distortionFactor: null,
      peaksI: [],
      peaksV: [],
    };
  }

  // Center power-of-2 FFT window inside the slice
  let nFft = 1;
  const capFft = Math.min(n, maxFftN);
  while (nFft * 2 <= capFft) nFft *= 2;
  const fftOff = Math.floor((n - nFft) / 2);

  const fftV = computeFft(vDisp.subarray(fftOff, fftOff + nFft), fs, nFft);
  const fftI = computeFft(iDisp.subarray(fftOff, fftOff + nFft), fs, nFft);
  const binHz = fftV.nFft > 0 ? fs / fftV.nFft : 0;

  // Determine fundamental frequency f1
  let fundamentalHz: number | null = null;
  let fundamentalSource: SpectralAnalysis['fundamentalSource'] = 'none';

  if (fundamentalMode === 50 || fundamentalMode === 60) {
    fundamentalHz = fundamentalMode;
    fundamentalSource = 'manual';
  } else {
    const est = estimateMainsFrequency(vVolts, fs);
    if (est.freqHz !== null && est.freqHz >= 10) {
      fundamentalHz = est.freqHz;
      fundamentalSource = 'auto-v';
    } else if (fftV.peakFreqHz >= 10 && fftV.peakMagRms > (adcMillivolts ? 0.5 : 1.0)) {
      fundamentalHz = fftV.peakFreqHz;
      fundamentalSource = 'auto-v';
    } else if (fftI.peakFreqHz >= 10 && fftI.peakMagRms > (adcMillivolts ? 0.2 : 0.005)) {
      fundamentalHz = fftI.peakFreqHz;
      fundamentalSource = 'auto-i';
    }
  }

  // Peak tables (both I and V)
  const peaksI = findSpectralPeaks(fftI, fundamentalHz, topPeaks);
  const peaksV = findSpectralPeaks(fftV, fundamentalHz, topPeaks);

  // Harmonic table via exact integer-cycle Goertzel DFT (zero inter-harmonic leakage)
  const harmonics: HarmonicRow[] = [];
  let harmonicCycles = 0;
  let thdVPct: number | null = null;
  let thdIPct: number | null = null;
  let thdIOddPct: number | null = null;
  let thdIEvenPct: number | null = null;
  let displacementPf: number | null = null;
  let distortionFactor: number | null = null;

  if (fundamentalHz !== null && fundamentalHz > 1 && fundamentalHz < fs * 0.45) {
    const cyclesAvail = Math.floor((n * fundamentalHz) / fs);
    if (cyclesAvail >= 1) {
      harmonicCycles = cyclesAvail;
      const mExact = Math.min(n, Math.max(8, Math.round((cyclesAvail * fs) / fundamentalHz)));
      const off = Math.floor((n - mExact) / 2);

      // Remove DC mean over the exact integer-cycle window
      let meanVd = 0, meanId = 0, meanVe = 0, meanIe = 0;
      for (let k = off; k < off + mExact; k++) {
        meanVd += vDisp[k];
        meanId += iDisp[k];
        meanVe += vVolts[k];
        meanIe += iAmps[k];
      }
      meanVd /= mExact;
      meanId /= mExact;
      meanVe /= mExact;
      meanIe /= mExact;

      const vCentered = new Float64Array(mExact);
      const iCentered = new Float64Array(mExact);
      let sumI2 = 0;
      for (let k = 0; k < mExact; k++) {
        vCentered[k] = vDisp[off + k] - meanVd;
        const ic = iDisp[off + k] - meanId;
        iCentered[k] = ic;
        sumI2 += ic * ic;
      }
      const iAcRms = Math.sqrt(sumI2 / mExact);

      const useSeparateEng = adcMillivolts;
      const vEngC = useSeparateEng ? new Float64Array(mExact) : vCentered;
      const iEngC = useSeparateEng ? new Float64Array(mExact) : iCentered;
      if (useSeparateEng) {
        for (let k = 0; k < mExact; k++) {
          vEngC[k] = vVolts[off + k] - meanVe;
          iEngC[k] = iAmps[off + k] - meanIe;
        }
      }

      const nyqLimit = fs * 0.48;
      const maxH = Math.min(maxHarmonic, Math.floor(nyqLimit / fundamentalHz));

      let v1 = 0;
      let i1 = 0;
      let vHarmSq = 0;
      let iHarmSq = 0;
      let iOddSq = 0;
      let iEvenSq = 0;

      for (let h = 1; h <= maxH; h++) {
        const fh = h * fundamentalHz;
        const gv = goertzelComplex(vCentered, 0, mExact, fh, fs);
        const gi = goertzelComplex(iCentered, 0, mExact, fh, fs);

        let powerW: number;
        let phaseDeg: number | null = null;
        if (gv.rms > 1e-9 && gi.rms > 1e-9) {
          phaseDeg = wrapDeg180(((gi.phaseRad - gv.phaseRad) * 180) / Math.PI);
        }

        if (useSeparateEng) {
          const gve = goertzelComplex(vEngC, 0, mExact, fh, fs);
          const gie = goertzelComplex(iEngC, 0, mExact, fh, fs);
          powerW = gve.rms * gie.rms * Math.cos(gie.phaseRad - gve.phaseRad);
        } else {
          powerW = gv.rms * gi.rms * Math.cos(gi.phaseRad - gv.phaseRad);
        }

        if (h === 1) {
          v1 = gv.rms;
          i1 = gi.rms;
          if (phaseDeg !== null) {
            displacementPf = Math.cos((phaseDeg * Math.PI) / 180);
          }
          if (iAcRms > 1e-9 && i1 > 0) {
            distortionFactor = Math.min(1, i1 / iAcRms);
          }
        } else {
          vHarmSq += gv.rms * gv.rms;
          iHarmSq += gi.rms * gi.rms;
          if (h % 2 === 1) iOddSq += gi.rms * gi.rms;
          else iEvenSq += gi.rms * gi.rms;
        }

        const vPct = v1 > 1e-12 ? (gv.rms / v1) * 100 : 0;
        const iPct = i1 > 1e-12 ? (gi.rms / i1) * 100 : 0;
        const vDbc = h === 1 ? 0 : v1 > 1e-12 ? 20 * Math.log10(Math.max(gv.rms / v1, 1e-7)) : -140;
        const iDbc = h === 1 ? 0 : i1 > 1e-12 ? 20 * Math.log10(Math.max(gi.rms / i1, 1e-7)) : -140;

        harmonics.push({
          order: h,
          freqHz: fh,
          vRms: gv.rms,
          vPctOfFund: vPct,
          vDbc,
          iRms: gi.rms,
          iPctOfFund: iPct,
          iDbc,
          phaseDeg,
          powerW,
        });
      }

      if (v1 > (adcMillivolts ? 0.5 : 1.0)) {
        thdVPct = (Math.sqrt(vHarmSq) / v1) * 100;
      }
      if (i1 > (adcMillivolts ? 0.1 : 0.002)) {
        thdIPct = (Math.sqrt(iHarmSq) / i1) * 100;
        thdIOddPct = (Math.sqrt(iOddSq) / i1) * 100;
        thdIEvenPct = (Math.sqrt(iEvenSq) / i1) * 100;
      }
    }
  }

  return {
    scope,
    sampleCount: n,
    totalBufferSamples,
    sampleRateHz: fs,
    durationSec,
    adcMillivolts,
    filtered,
    nFft: fftV.nFft,
    binHz,
    fundamentalMode,
    fundamentalHz,
    fundamentalSource,
    harmonicCycles,
    harmonics,
    thdVPct,
    thdIPct,
    thdIOddPct,
    thdIEvenPct,
    displacementPf,
    distortionFactor,
    peaksI,
    peaksV,
  };
}

/**
 * Extract a bounded slice from a RollWaveRing (tail when live/buffer, centered when viewport)
 * and compute Harmonic Analyzer + Spectral Peak Tables with optional on-the-fly soft filtering.
 */
export function computeSpectralAnalysisFromRing(params: {
  ring: RollWaveRing;
  startLogical: number;
  count: number;
  scope: StatsScope;
  adcMillivolts: boolean;
  filterCfg: SoftFilterConfig;
  liveRunning: boolean;
  fundamentalMode: FundamentalMode;
  maxHarmonic?: number;
}): SpectralAnalysis | null {
  const {
    ring,
    startLogical,
    count,
    scope,
    adcMillivolts,
    filterCfg,
    liveRunning,
    fundamentalMode,
    maxHarmonic = 25,
  } = params;

  const fs = ring.sampleRateHz;
  const totalLen = ring.length;
  if (totalLen < 16 || count < 16 || !(fs > 0)) return null;

  const s0 = Math.max(0, Math.min(totalLen - 1, startLogical));
  const avail = Math.min(count, totalLen - s0);
  const maxSamples = liveRunning ? 16_384 : 65_536;
  const take = Math.min(avail, maxSamples);

  // Use tail when live/buffer so live view tracks latest data; center when inspecting a static viewport
  const subStart =
    liveRunning || scope === 'buffer'
      ? s0 + (avail - take)
      : s0 + Math.floor((avail - take) / 2);

  const padL = filterCfg.enabled ? Math.min(256, subStart) : 0;
  const padR = filterCfg.enabled ? Math.min(256, totalLen - (subStart + take)) : 0;

  const engRaw = ring.copySlice(subStart - padL, take + padL + padR, false);
  let vEng = engRaw.v;
  let iEng = engRaw.i;
  if (filterCfg.enabled) {
    const fEng = applySoftFilterArrays(vEng, iEng, fs, filterCfg);
    vEng = fEng.v.subarray(padL, padL + take);
    iEng = fEng.i.subarray(padL, padL + take);
  } else if (padL > 0 || padR > 0) {
    vEng = vEng.subarray(padL, padL + take);
    iEng = iEng.subarray(padL, padL + take);
  }

  let vDisp = vEng;
  let iDisp = iEng;
  if (adcMillivolts) {
    const mvRaw = ring.copySlice(subStart - padL, take + padL + padR, true);
    if (filterCfg.enabled) {
      const fMv = applySoftFilterArrays(mvRaw.v, mvRaw.i, fs, filterCfg);
      vDisp = fMv.v.subarray(padL, padL + take);
      iDisp = fMv.i.subarray(padL, padL + take);
    } else {
      vDisp = mvRaw.v.subarray(padL, padL + take);
      iDisp = mvRaw.i.subarray(padL, padL + take);
    }
  }

  return computeSpectralAnalysisFromArrays({
    vDisp,
    iDisp,
    vVolts: vEng,
    iAmps: iEng,
    sampleRateHz: fs,
    scope,
    totalBufferSamples: totalLen,
    adcMillivolts,
    filtered: filterCfg.enabled,
    fundamentalMode,
    maxHarmonic,
    maxFftN: maxSamples,
  });
}
