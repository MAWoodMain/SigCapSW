import { applySoftFilterArrays, BiquadCoeffs, designButterworthLpfBiquad, MainsFreqTracker } from './dsp';
import { RollWaveRing } from './rollRing';
import { CaptureDataset, RollPoint, SoftFilterConfig } from './types';

export const TREND_INTERVALS_MS = [20, 40, 100, 200, 500, 1000] as const;
export type TrendIntervalMs = (typeof TREND_INTERVALS_MS)[number];

interface AccState {
  wSum: number;
  sumV2: number;
  sumI2: number;
  sumP: number;
  sumVmv: number;
  sumVmv2: number;
  sumImv: number;
  sumImv2: number;
  cycles: number;
  dropped: number;
}

function emptyAcc(): AccState {
  return {
    wSum: 0,
    sumV2: 0,
    sumI2: 0,
    sumP: 0,
    sumVmv: 0,
    sumVmv2: 0,
    sumImv: 0,
    sumImv2: 0,
    cycles: 0,
    dropped: 0,
  };
}

function addTrap(
  acc: AccState,
  dt: number,
  v0: number,
  v1: number,
  i0: number,
  i1: number,
  vmv0: number,
  vmv1: number,
  imv0: number,
  imv1: number,
): void {
  if (!(dt > 0)) return;
  const h = 0.5 * dt;
  acc.wSum += dt;
  acc.sumV2 += h * (v0 * v0 + v1 * v1);
  acc.sumI2 += h * (i0 * i0 + i1 * i1);
  acc.sumP += h * (v0 * i0 + v1 * i1);
  acc.sumVmv += h * (vmv0 + vmv1);
  acc.sumVmv2 += h * (vmv0 * vmv0 + vmv1 * vmv1);
  acc.sumImv += h * (imv0 + imv1);
  acc.sumImv2 += h * (imv0 * imv0 + imv1 * imv1);
}

/**
 * Continuous gapless trend aggregator supporting both:
 * 1. Cycle-locked mode: phase-locks integration boundaries to exact fractional-sample
 *    rising zero-crossings of the mains voltage (using a causal 4th-order 200 Hz LPF
 *    for chopper immunity) so Vrms, Irms, and Real Power have near-zero partial-cycle ripple.
 *    Automatically falls back to fixed-time windows when no AC crossings are present (DC / idle).
 * 2. Fixed-time mode: accumulates exact sample counts matching `intervalMs` across chunk boundaries.
 */
export class TrendAggregator {
  private fsHz = 0;
  private intervalMs: TrendIntervalMs = 40;
  private cycleLock = true;

  // Causal 4th-order 200 Hz Butterworth LPF + DC blocker for rising zero-crossing detection
  private c1: BiquadCoeffs | null = null;
  private dcEst = 0;
  private dcAlpha = 0;
  private dcInit = false;
  private z1a = 0;
  private z2a = 0;
  private z1b = 0;
  private z2b = 0;
  private prevFilt = 0;
  private hasPrev = false;
  private armedRise = false;

  // Previous raw/filtered sample values for exact trapezoidal splitting at crossings
  private prevV = 0;
  private prevI = 0;
  private prevVmv = 0;
  private prevImv = 0;

  // Cycle-lock tracking
  private locked = false;
  private samplesSinceCrossing = 0;
  private lastCycleSamples = 0;
  private pendingDrops = 0;
  private acc: AccState = emptyAcc();

  configure(intervalMs: TrendIntervalMs, cycleLock: boolean): void {
    if (this.intervalMs !== intervalMs || this.cycleLock !== cycleLock) {
      this.intervalMs = intervalMs;
      this.cycleLock = cycleLock;
      this.acc = emptyAcc();
      if (!cycleLock) {
        this.locked = false;
      }
    }
  }

  reset(): void {
    this.dcInit = false;
    this.z1a = 0;
    this.z2a = 0;
    this.z1b = 0;
    this.z2b = 0;
    this.prevFilt = 0;
    this.hasPrev = false;
    this.armedRise = false;
    this.locked = false;
    this.samplesSinceCrossing = 0;
    this.lastCycleSamples = 0;
    this.pendingDrops = 0;
    this.acc = emptyAcc();
  }

  private emitPoint(
    tMs: number,
    estFreqHz: number | null,
    transferMs: number,
    cycleLocked: boolean,
  ): RollPoint {
    const w = Math.max(1e-9, this.acc.wSum);
    const vRms = Math.sqrt(Math.max(0, this.acc.sumV2 / w));
    const iRms = Math.sqrt(Math.max(0, this.acc.sumI2 / w));
    const realPowerW = this.acc.sumP / w;
    const apparentPowerVa = vRms * iRms;
    const powerFactor =
      apparentPowerVa > 1e-6 ? Math.max(-1, Math.min(1, realPowerW / apparentPowerVa)) : 0;
    const vAdcMeanMv = this.acc.sumVmv / w;
    const iAdcMeanMv = this.acc.sumImv / w;
    const vAdcNoiseUv = Math.sqrt(Math.max(0, this.acc.sumVmv2 / w - vAdcMeanMv * vAdcMeanMv)) * 1000;
    const iAdcNoiseUv = Math.sqrt(Math.max(0, this.acc.sumImv2 / w - iAdcMeanMv * iAdcMeanMv)) * 1000;

    const pt: RollPoint = {
      tMs,
      vRms,
      iRms,
      realPowerW,
      apparentPowerVa,
      powerFactor,
      vAdcMeanMv,
      iAdcMeanMv,
      vAdcNoiseUv,
      iAdcNoiseUv,
      estFreqHz,
      transferMs,
      droppedSamples: this.acc.dropped + this.pendingDrops,
      cycles: cycleLocked ? this.acc.cycles : undefined,
      cycleLocked,
    };
    this.pendingDrops = 0;
    this.acc = emptyAcc();
    return pt;
  }

  /**
   * Push one continuous stream chunk (filtered dataset for metrics, raw voltage for phase lock).
   * Returns 0, 1, or multiple completed RollPoints with accurate timestamps.
   */
  pushChunk(
    filteredDs: CaptureDataset,
    rawVVolts: Float64Array,
    rawVAcRms: number,
    estFreqHz: number | null,
    chunkEndMsOverride?: number,
  ): RollPoint[] {
    return this.pushArrays({
      vArr: filteredDs.vVolts,
      iArr: filteredDs.iAmps,
      vmvArr: filteredDs.vAdcMv,
      imvArr: filteredDs.iAdcMv,
      rawVVolts,
      rawVAcRms,
      fs: filteredDs.header.achievedRateHz || filteredDs.header.requestedRateHz || 80000,
      chunkEndMs: chunkEndMsOverride ?? (filteredDs.timestampMs || Date.now()),
      dropped: filteredDs.header.droppedSamples || 0,
      estFreqHz,
      transferMs: filteredDs.transferMs,
    });
  }

  pushArrays(params: {
    vArr: Float64Array;
    iArr: Float64Array;
    vmvArr: Float64Array;
    imvArr: Float64Array;
    rawVVolts: Float64Array;
    rawVAcRms: number;
    fs: number;
    chunkEndMs: number;
    dropped: number;
    estFreqHz: number | null;
    transferMs: number;
  }): RollPoint[] {
    const {
      vArr,
      iArr,
      vmvArr,
      imvArr,
      rawVVolts,
      rawVAcRms,
      fs,
      chunkEndMs,
      dropped,
      estFreqHz,
      transferMs,
    } = params;
    const n = vArr.length;
    const out: RollPoint[] = [];

    if (n === 0 || !(fs > 0)) return out;

    if (Math.abs(this.fsHz - fs) / Math.max(1, fs) > 0.005) {
      this.fsHz = fs;
      this.c1 = fs >= 400 ? designButterworthLpfBiquad(Math.min(200, fs * 0.35), fs) : null;
      this.dcAlpha = 1 - Math.exp(-1 / (fs * 0.5));
      this.reset();
    }

    if (dropped > 0) {
      // Gap breaks phase continuity: reset partial window but preserve dropped count
      const carry = this.pendingDrops + this.acc.dropped + dropped;
      this.reset();
      this.pendingDrops = carry;
    }

    const targetSamples = Math.max(1, (fs * this.intervalMs) / 1000);
    const chunkStartMs = chunkEndMs - (n / fs) * 1000;

    if (!this.cycleLock || !(fs >= 400)) {
      // Pure fixed-time integration across chunk boundaries
      for (let k = 0; k < n; k++) {
        const v = vArr[k];
        const i = iArr[k];
        const vmv = vmvArr[k];
        const imv = imvArr[k];

        if (!this.hasPrev) {
          this.prevV = v;
          this.prevI = i;
          this.prevVmv = vmv;
          this.prevImv = imv;
          this.hasPrev = true;
          continue;
        }

        const rem = targetSamples - this.acc.wSum;
        if (rem <= 1) {
          const frac = Math.max(0, Math.min(1, rem));
          const vx = this.prevV + frac * (v - this.prevV);
          const ix = this.prevI + frac * (i - this.prevI);
          const vmvx = this.prevVmv + frac * (vmv - this.prevVmv);
          const imvx = this.prevImv + frac * (imv - this.prevImv);
          addTrap(this.acc, frac, this.prevV, vx, this.prevI, ix, this.prevVmv, vmvx, this.prevImv, imvx);
          const tPoint = chunkStartMs + ((k - 1 + frac) / fs) * 1000;
          out.push(this.emitPoint(tPoint, estFreqHz, transferMs, false));
          addTrap(this.acc, 1 - frac, vx, v, ix, i, vmvx, vmv, imvx, imv);
        } else {
          addTrap(this.acc, 1, this.prevV, v, this.prevI, i, this.prevVmv, vmv, this.prevImv, imv);
        }

        this.prevV = v;
        this.prevI = i;
        this.prevVmv = vmv;
        this.prevImv = imv;
      }
      return out;
    }

    // Cycle-locked mode: track rising zero crossings on LPF-filtered raw voltage
    if (!this.dcInit) {
      let mn = Infinity;
      let mx = -Infinity;
      for (let k = 0; k < rawVVolts.length; k++) {
        const x = rawVVolts[k];
        if (x < mn) mn = x;
        if (x > mx) mx = x;
      }
      this.dcEst = Number.isFinite(mn) && Number.isFinite(mx) ? 0.5 * (mn + mx) : 0;
      this.dcInit = true;
    }

    const acPresent = rawVAcRms > 5.0;
    const hyst = Math.max(1.5, rawVAcRms * 0.2);
    const minPeriod = fs / 120; // <= 120 Hz
    const maxPeriod = fs / 15;  // >= 15 Hz
    const fallbackTimeoutSamples = Math.max(targetSamples, fs * 0.16);
    const c = this.c1;
    const alpha = this.dcAlpha;

    for (let k = 0; k < n; k++) {
      const rawV = rawVVolts[k];
      this.dcEst += alpha * (rawV - this.dcEst);
      let y = rawV - this.dcEst;
      if (c) {
        const y1 = c.b0 * y + this.z1a;
        this.z1a = c.b1 * y - c.a1 * y1 + this.z2a;
        this.z2a = c.b2 * y - c.a2 * y1;

        const y2 = c.b0 * y1 + this.z1b;
        this.z1b = c.b1 * y1 - c.a1 * y2 + this.z2b;
        this.z2b = c.b2 * y1 - c.a2 * y2;
        y = y2;
      }

      const v = vArr[k];
      const i = iArr[k];
      const vmv = vmvArr[k];
      const imv = imvArr[k];

      if (!this.hasPrev) {
        this.prevFilt = y;
        this.prevV = v;
        this.prevI = i;
        this.prevVmv = vmv;
        this.prevImv = imv;
        this.hasPrev = true;
        continue;
      }

      const prevF = this.prevFilt;
      if (acPresent && prevF < -hyst) {
        this.armedRise = true;
      }

      const crossed = acPresent && this.armedRise && prevF <= 0 && y > 0;
      if (crossed) {
        this.armedRise = false;
        const frac = Math.max(0, Math.min(1, -prevF / (y - prevF)));
        const cycPeriod = this.samplesSinceCrossing + frac;
        const validCycle = !this.locked || (cycPeriod >= minPeriod && cycPeriod <= maxPeriod);

        if (validCycle) {
          const vx = this.prevV + frac * (v - this.prevV);
          const ix = this.prevI + frac * (i - this.prevI);
          const vmvx = this.prevVmv + frac * (vmv - this.prevVmv);
          const imvx = this.prevImv + frac * (imv - this.prevImv);

          if (!this.locked) {
            // Anchor cleanly to this first rising zero-crossing (discard pre-lock partial lead-in)
            this.locked = true;
            const carryDrops = this.pendingDrops + this.acc.dropped;
            this.acc = emptyAcc();
            this.pendingDrops = carryDrops;
            addTrap(this.acc, 1 - frac, vx, v, ix, i, vmvx, vmv, imvx, imv);
          } else {
            // Complete the cycle ending exactly at fractional offset `frac`
            addTrap(this.acc, frac, this.prevV, vx, this.prevI, ix, this.prevVmv, vmvx, this.prevImv, imvx);
            this.acc.cycles += 1;
            this.lastCycleSamples = cycPeriod;

            const estCycMs = (cycPeriod / fs) * 1000;
            const targetCycles = Math.max(1, Math.round(this.intervalMs / Math.max(5, estCycMs)));
            if (this.acc.cycles >= targetCycles) {
              const tPoint = chunkStartMs + ((k - 1 + frac) / fs) * 1000;
              out.push(this.emitPoint(tPoint, estFreqHz, transferMs, true));
            }
            // Start next cycle with the remaining (1 - frac) segment
            addTrap(this.acc, 1 - frac, vx, v, ix, i, vmvx, vmv, imvx, imv);
          }
          this.samplesSinceCrossing = 1 - frac;
        } else {
          // Out-of-band spurious crossing: keep integrating and wait for next valid crossing
          addTrap(this.acc, 1, this.prevV, v, this.prevI, i, this.prevVmv, vmv, this.prevImv, imv);
          this.samplesSinceCrossing += 1;
          if (cycPeriod > maxPeriod) {
            this.locked = false;
          }
        }
      } else {
        addTrap(this.acc, 1, this.prevV, v, this.prevI, i, this.prevVmv, vmv, this.prevImv, imv);
        this.samplesSinceCrossing += 1;

        // Graceful fallback for DC / unplugged signals where no AC zero-crossings occur
        if ((!acPresent || this.samplesSinceCrossing > fallbackTimeoutSamples) && this.acc.wSum >= targetSamples) {
          this.locked = false;
          const tPoint = chunkStartMs + (k / fs) * 1000;
          out.push(this.emitPoint(tPoint, estFreqHz, transferMs, false));
        }
      }

      this.prevFilt = y;
      this.prevV = v;
      this.prevI = i;
      this.prevVmv = vmv;
      this.prevImv = imv;
    }

    return out;
  }

  getLastCycleHz(): number | null {
    return this.locked && this.lastCycleSamples > 0 && this.fsHz > 0
      ? this.fsHz / this.lastCycleSamples
      : null;
  }
}

/**
 * Retroactively rebuild the trend history from a raw Uint16 slab RollWaveRing whenever
 * the user changes the trend interval (20ms..1s) or cycle-lock toggle (CYC LOCK / FIXED).
 */
export function rebuildTrendFromRing(
  ring: RollWaveRing,
  intervalMs: TrendIntervalMs,
  cycleLock: boolean,
  filterCfg: SoftFilterConfig,
  maxPoints = 180_000,
): RollPoint[] {
  const ringLen = ring.length;
  const fs = ring.sampleRateHz;
  if (ringLen < 2 || !(fs > 0)) return [];

  const agg = new TrendAggregator();
  agg.configure(intervalMs, cycleLock);
  const freqTracker = new MainsFreqTracker(1.0);
  const applyFilt = filterCfg.enabled && ringLen <= 2_000_000;
  const oldestMs = ring.oldestTimeMs;
  const oldestId = ring.oldestSampleId;
  const gaps = ring.gaps;
  let gapCursor = 0;

  const out: RollPoint[] = [];
  const chunkLen = 32_768;

  // Keep rebuilds on the same boundaries as the live stream, including
  // multiple gaps inside a single processing block.
  let runStart = 0;
  for (let pos = 0; pos < ringLen;) {
    let dropped = 0;
    if (gaps[gapCursor]?.sampleId === oldestId + pos) {
      dropped = gaps[gapCursor++].dropped;
      runStart = pos;
    }
    const runEnd = gapCursor < gaps.length ? gaps[gapCursor].sampleId - oldestId : ringLen;
    const take = Math.min(chunkLen, runEnd - pos);

    const rawEng = ring.copySlice(pos, take, false);
    const rawMv = ring.copySlice(pos, take, true);

    // Quick AC RMS for zero-crossing hysteresis & DC fallback detection
    let sumV = 0;
    for (let k = 0; k < take; k++) sumV += rawEng.v[k];
    const meanV = sumV / take;
    let varV = 0;
    for (let k = 0; k < take; k++) {
      const d = rawEng.v[k] - meanV;
      varV += d * d;
    }
    const rawVAcRms = Math.sqrt(varV / take);

    const freqSnap = freqTracker.pushChunk(rawEng.v, fs, rawVAcRms, dropped);

    let vArr = rawEng.v;
    let iArr = rawEng.i;
    let vmvArr = rawMv.v;
    let imvArr = rawMv.i;
    if (applyFilt) {
      const padL = Math.min(256, pos - runStart);
      const padR = Math.min(256, runEnd - (pos + take));
      const padEng = ring.copySlice(pos - padL, take + padL + padR, false);
      const filtEng = applySoftFilterArrays(padEng.v, padEng.i, fs, filterCfg);
      vArr = filtEng.v.subarray(padL, padL + take);
      iArr = filtEng.i.subarray(padL, padL + take);

      const padMv = ring.copySlice(pos - padL, take + padL + padR, true);
      const filtMv = applySoftFilterArrays(padMv.v, padMv.i, fs, filterCfg);
      vmvArr = filtMv.v.subarray(padL, padL + take);
      imvArr = filtMv.i.subarray(padL, padL + take);
    }

    const chunkEndMs = oldestMs + ((pos + take) / fs) * 1000;
    const pts = agg.pushArrays({
      vArr,
      iArr,
      vmvArr,
      imvArr,
      rawVVolts: rawEng.v,
      rawVAcRms,
      fs,
      chunkEndMs,
      dropped,
      estFreqHz: freqSnap.freqHz,
      transferMs: 0,
    });
    for (let j = 0; j < pts.length; j++) out.push(pts[j]);
    pos += take;
  }

  return out.length > maxPoints ? out.slice(out.length - maxPoints) : out;
}
