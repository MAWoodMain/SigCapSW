import { CaptureDataset, rangeSpanVolts } from './types';

export const ROLL_WAVE_WINDOWS_MS = [
  100, 250, 1000, 2000, 5000, 10000, 20000, 30000, 60000, 120000,
] as const;
export type RollWaveWindowMs = (typeof ROLL_WAVE_WINDOWS_MS)[number];

export const ROLL_WAVE_MAX_SEC_OPTIONS = [5, 10, 20, 30, 60, 120] as const;
export type RollWaveMaxSec = (typeof ROLL_WAVE_MAX_SEC_OPTIONS)[number];
export const DEFAULT_ROLL_WAVE_MAX_SEC: RollWaveMaxSec = 30;

export function getRollWavePresets(maxSec: RollWaveMaxSec): RollWaveWindowMs[] {
  switch (maxSec) {
    case 5:
      return [100, 250, 1000, 2000, 5000];
    case 10:
      return [100, 250, 1000, 2000, 5000, 10000];
    case 20:
      return [100, 250, 1000, 5000, 10000, 20000];
    case 30:
      return [100, 250, 1000, 5000, 10000, 30000];
    case 60:
      return [100, 250, 1000, 5000, 10000, 30000, 60000];
    case 120:
      return [100, 250, 1000, 5000, 10000, 30000, 60000, 120000];
  }
}

export function clampRollWaveWindowMs(winMs: number, maxSec: RollWaveMaxSec): RollWaveWindowMs {
  const maxMs = maxSec * 1000;
  const allowed = ROLL_WAVE_WINDOWS_MS.filter((m) => m <= maxMs);
  if ((allowed as readonly number[]).includes(winMs)) {
    return winMs as RollWaveWindowMs;
  }
  return allowed[allowed.length - 1] ?? 5000;
}

/**
 * Compute browser RAM budget (MiB) needed to retain at least `maxSec` of raw
 * 16-bit sample pairs at `sampleRateHz` (4 B/pair + 2 MiB slab-eviction headroom).
 */
export function calcRollWaveBudgetMb(maxSec: number, sampleRateHz: number): number {
  const effRate = Math.max(5000, Math.min(250000, sampleRateHz || 80000));
  const neededBytes = Math.max(1, maxSec) * effRate * 4;
  return Math.max(4, Math.min(128, Math.ceil(neededBytes / 1048576) + 2));
}

export interface RecPinnedSampleRange {
  startSampleId: number;
  endSampleId: number;
}

export function computePinnedSampleRange(
  oldestSampleId: number,
  length: number,
  zoom: { start: number; end: number },
): RecPinnedSampleRange {
  if (length < 2) {
    return { startSampleId: oldestSampleId, endSampleId: oldestSampleId + Math.max(1, length - 1) };
  }
  const denom = length - 1;
  const idx0 = Math.max(0, Math.min(denom - 1, Math.round(zoom.start * denom)));
  const idx1 = Math.max(idx0 + 1, Math.min(denom, Math.round(zoom.end * denom)));
  return {
    startSampleId: oldestSampleId + idx0,
    endSampleId: oldestSampleId + idx1,
  };
}

export function zoomFromPinnedRange(
  oldestSampleId: number,
  length: number,
  pinned: RecPinnedSampleRange,
): { start: number; end: number } {
  if (length < 2) return { start: 0, end: 1 };
  const denom = length - 1;
  const maxId = oldestSampleId + denom;
  const sId = Math.max(oldestSampleId, Math.min(maxId - 1, pinned.startSampleId));
  const eId = Math.max(sId + 1, Math.min(maxId, pinned.endSampleId));
  return {
    start: (sId - oldestSampleId) / denom,
    end: (eId - oldestSampleId) / denom,
  };
}

export function zoomFromRollingSpan(
  length: number,
  spanSamples: number | null,
): { start: number; end: number } {
  if (length < 2 || spanSamples === null || spanSamples >= length - 1) {
    return { start: 0, end: 1 };
  }
  const denom = length - 1;
  const effSpan = Math.max(16, Math.min(denom, spanSamples));
  return {
    start: Math.max(0, 1 - effSpan / denom),
    end: 1,
  };
}

export const WAVE_BUDGET_MB_OPTIONS = [64, 256, 512, 1024, 2048] as const;
export type WaveBudgetMb = (typeof WAVE_BUDGET_MB_OPTIONS)[number];

export const SLAB_SAMPLES = 262_144; // 256 Ki samples -> 1.00 MiB raw (2 x Uint16Array)
export const PYRAMID_STRIDE = 1024;  // 256 buckets/slab -> 2 KiB overhead (0.19%)
const PYRAMID_BUCKETS = SLAB_SAMPLES / PYRAMID_STRIDE;

export interface SlabScale {
  vZeroCode: number;
  vVoltsPerCode: number;
  vLsbMv: number;
  iZeroCode: number;
  iAmpsPerCode: number;
  iLsbMv: number;
}

interface WaveSlab {
  startSampleId: number;
  length: number;
  capacity: number;
  scale: SlabScale;
  vCodes: Uint16Array;
  iCodes: Uint16Array;
  // Coarse min/max Uint16 pyramid (1 bucket per PYRAMID_STRIDE samples)
  vMinC: Uint16Array;
  vMaxC: Uint16Array;
  iMinC: Uint16Array;
  iMaxC: Uint16Array;
}

export interface RollWaveSnapshot {
  ring: RollWaveRing;
  version: number;
  length: number;
  sampleRateHz: number;
  bytesUsed: number;
  budgetBytes: number;
  durationSec: number;
  latestTimeMs: number;
  oldestTimeMs: number;
  atCapacity: boolean;
}

export function scaleFromHeader(ds: CaptureDataset): SlabScale {
  const h = ds.header;
  const iLsbV = rangeSpanVolts(h.iRangeReg) / 65536;
  const vLsbV = rangeSpanVolts(h.vRangeReg) / 65536;
  const iScale = h.iVPerA !== 0 ? h.iPolarity / h.iVPerA : 0;
  const vScale = h.vVPerV !== 0 ? h.vPolarity / h.vVPerV : 0;
  return {
    vZeroCode: h.vZeroCode,
    vVoltsPerCode: vLsbV * vScale,
    vLsbMv: vLsbV * 1000,
    iZeroCode: h.iZeroCode,
    iAmpsPerCode: iLsbV * iScale,
    iLsbMv: iLsbV * 1000,
  };
}

function scalesEqual(a: SlabScale, b: SlabScale): boolean {
  return (
    a.vZeroCode === b.vZeroCode &&
    a.vVoltsPerCode === b.vVoltsPerCode &&
    a.vLsbMv === b.vLsbMv &&
    a.iZeroCode === b.iZeroCode &&
    a.iAmpsPerCode === b.iAmpsPerCode &&
    a.iLsbMv === b.iLsbMv
  );
}

/**
 * Memory-efficient slab-based circular raw waveform recorder.
 * Stores raw 16-bit ADC codes (4 bytes / sample pair = 8× denser than Float64) in 1 MiB slabs
 * up to a configurable RAM budget (64 MB .. 2 GB, supporting minutes to hours of full-rate data),
 * with a 1,024-sample min/max pyramid for 60 fps full-duration envelope rendering.
 */
export class RollWaveRing {
  private slabs: WaveSlab[] = [];
  private slabCap: number;
  private maxBudgetMb: number;
  private maxSamples: number;
  private stopWhenFull: boolean;

  length = 0;
  totalWritten = 0;
  sampleRateHz = 0;
  originTimeMs = 0;
  latestTimeMs = 0;
  gapSampleIds: number[] = [];
  version = 0;
  atCapacity = false;

  constructor(budgetMb = 8, opts?: { customSlabSamples?: number; stopWhenFull?: boolean }) {
    this.slabCap =
      opts?.customSlabSamples !== undefined
        ? Math.max(PYRAMID_STRIDE, Math.ceil(opts.customSlabSamples / PYRAMID_STRIDE) * PYRAMID_STRIDE)
        : SLAB_SAMPLES;
    this.maxBudgetMb = Math.max(1, budgetMb);
    this.maxSamples = Math.max(this.slabCap, Math.floor((this.maxBudgetMb * 1048576) / 4));
    this.stopWhenFull = opts?.stopWhenFull ?? false;
  }

  get budgetBytes(): number {
    return this.maxBudgetMb * 1048576;
  }

  get bytesUsed(): number {
    // 4 bytes per retained sample pair (2 × Uint16) + ~0.2% pyramid
    return this.length * 4;
  }

  get allocatedBytes(): number {
    let bytes = 0;
    for (const s of this.slabs) {
      bytes += s.capacity * 4 + s.vMinC.length * 8;
    }
    return bytes;
  }

  get durationSec(): number {
    return this.sampleRateHz > 0 ? this.length / this.sampleRateHz : 0;
  }

  get oldestSampleId(): number {
    return this.slabs.length > 0 ? this.slabs[0].startSampleId : this.totalWritten;
  }

  get oldestTimeMs(): number {
    if (this.length <= 0 || !(this.sampleRateHz > 0)) return this.latestTimeMs;
    if (this.originTimeMs > 0) {
      return this.originTimeMs + (this.oldestSampleId / this.sampleRateHz) * 1000;
    }
    return this.latestTimeMs - (this.length / this.sampleRateHz) * 1000;
  }

  setStopWhenFull(stopWhenFull: boolean): void {
    this.stopWhenFull = stopWhenFull;
    if (!stopWhenFull) {
      this.atCapacity = false;
    }
  }

  setBudgetMb(mb: number): RollWaveSnapshot {
    this.maxBudgetMb = Math.max(1, mb);
    this.maxSamples = Math.max(this.slabCap, Math.floor((this.maxBudgetMb * 1048576) / 4));
    this.evictOldestIfNeeded();
    this.atCapacity = this.stopWhenFull && this.length >= this.maxSamples;
    this.version += 1;
    return this.snapshot();
  }

  clear(): void {
    this.slabs = [];
    this.length = 0;
    this.totalWritten = 0;
    this.originTimeMs = 0;
    this.latestTimeMs = 0;
    this.gapSampleIds = [];
    this.atCapacity = false;
    this.version += 1;
  }

  private allocSlab(startSampleId: number, scale: SlabScale): WaveSlab {
    const cap = this.slabCap;
    const buckets = Math.ceil(cap / PYRAMID_STRIDE);
    const vMinC = new Uint16Array(buckets);
    const vMaxC = new Uint16Array(buckets);
    const iMinC = new Uint16Array(buckets);
    const iMaxC = new Uint16Array(buckets);
    vMinC.fill(65535);
    iMinC.fill(65535);
    return {
      startSampleId,
      length: 0,
      capacity: cap,
      scale,
      vCodes: new Uint16Array(cap),
      iCodes: new Uint16Array(cap),
      vMinC,
      vMaxC,
      iMinC,
      iMaxC,
    };
  }

  private evictOldestIfNeeded(): void {
    while (this.slabs.length > 1 && this.length > this.maxSamples) {
      const oldest = this.slabs[0];
      if (this.length - oldest.length < this.maxSamples - this.slabCap) {
        // Keep at least maxSamples - 1 slab when evicting whole slabs
        break;
      }
      this.slabs.shift();
      this.length -= oldest.length;
    }
    const minId = this.oldestSampleId;
    if (this.gapSampleIds.length > 0 && this.gapSampleIds[0] < minId) {
      let drop = 0;
      while (drop < this.gapSampleIds.length && this.gapSampleIds[drop] < minId) drop++;
      this.gapSampleIds.splice(0, drop);
    }
  }

  append(ds: CaptureDataset): RollWaveSnapshot {
    const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 80000;
    if (
      this.sampleRateHz > 0 &&
      Math.abs(this.sampleRateHz - fs) / Math.max(1, fs) > 0.2
    ) {
      // Sample rate changed significantly — start a clean timeline
      this.clear();
    }
    this.sampleRateHz = fs;

    const n = ds.vCodes.length;
    if (n === 0) return this.snapshot();
    if (this.stopWhenFull && this.length >= this.maxSamples) {
      this.atCapacity = true;
      return this.snapshot();
    }

    const allowedN = this.stopWhenFull ? Math.min(n, this.maxSamples - this.length) : n;
    if (allowedN <= 0) {
      this.atCapacity = true;
      return this.snapshot();
    }

    if (ds.header.droppedSamples > 0) {
      this.gapSampleIds.push(this.totalWritten);
    }

    const scale = scaleFromHeader(ds);
    let srcOff = 0;
    let rem = allowedN;

    while (rem > 0) {
      let cur = this.slabs[this.slabs.length - 1];
      if (!cur || cur.length >= cur.capacity || !scalesEqual(cur.scale, scale)) {
        cur = this.allocSlab(this.totalWritten + srcOff, scale);
        this.slabs.push(cur);
      }
      const space = cur.capacity - cur.length;
      const take = rem < space ? rem : space;
      const dstOff = cur.length;

      cur.vCodes.set(ds.vCodes.subarray(srcOff, srcOff + take), dstOff);
      cur.iCodes.set(ds.iCodes.subarray(srcOff, srcOff + take), dstOff);

      // Update coarse 1024-sample min/max pyramid incrementally
      let k = 0;
      while (k < take) {
        const pos = dstOff + k;
        const b = pos >>> 10; // pos / 1024
        const bEnd = Math.min(take, ((b + 1) << 10) - dstOff);
        let vLo = cur.vMinC[b];
        let vHi = cur.vMaxC[b];
        let iLo = cur.iMinC[b];
        let iHi = cur.iMaxC[b];
        const vc = cur.vCodes;
        const ic = cur.iCodes;
        for (let j = dstOff + k; j < dstOff + bEnd; j++) {
          const vv = vc[j];
          const ii = ic[j];
          if (vv < vLo) vLo = vv;
          if (vv > vHi) vHi = vv;
          if (ii < iLo) iLo = ii;
          if (ii > iHi) iHi = ii;
        }
        cur.vMinC[b] = vLo;
        cur.vMaxC[b] = vHi;
        cur.iMinC[b] = iLo;
        cur.iMaxC[b] = iHi;
        k = bEnd;
      }

      cur.length += take;
      this.length += take;
      srcOff += take;
      rem -= take;
    }

    this.totalWritten += allowedN;
    const arrivalMs = ds.timestampMs || Date.now();
    if (this.originTimeMs === 0) {
      this.originTimeMs = arrivalMs - (this.totalWritten / fs) * 1000;
    } else if (ds.header.droppedSamples > 0) {
      this.originTimeMs += (ds.header.droppedSamples / fs) * 1000;
    }
    const sampleClockNowMs = this.originTimeMs + (this.totalWritten / fs) * 1000;
    // Stay strictly locked to the hardware sample clock during continuous streaming (eliminates
    // Wi-Fi TCP arrival jitter on Overview Trend & ABS T labels), while still re-anchoring if
    // the user stops and resumes recording after a >2 s pause.
    if (Math.abs(arrivalMs - sampleClockNowMs) > 2000) {
      this.originTimeMs = arrivalMs - (this.totalWritten / fs) * 1000;
      this.latestTimeMs = arrivalMs;
    } else {
      this.latestTimeMs = sampleClockNowMs;
    }
    if (this.stopWhenFull) {
      if (this.length >= this.maxSamples) this.atCapacity = true;
    } else {
      this.evictOldestIfNeeded();
    }
    this.version += 1;
    return this.snapshot();
  }

  /**
   * Locate the slab index & local offset for a logical index in [0 .. this.length - 1].
   * Uses binary search over monotonic slab startSampleIds (O(log slabs)).
   */
  private locateLogical(logicalIdx: number): { slabIdx: number; offset: number } {
    const targetId = this.oldestSampleId + logicalIdx;
    let lo = 0;
    let hi = this.slabs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.slabs[mid].startSampleId <= targetId) lo = mid;
      else hi = mid - 1;
    }
    const s = this.slabs[lo];
    const off = Math.max(0, Math.min(s.length - 1, targetId - s.startSampleId));
    return { slabIdx: lo, offset: off };
  }

  /**
   * Convert a wall-clock timestamp (ms) into a clamped logical sample index [0 .. length - 1].
   */
  logicalIndexForTimeMs(tMs: number): number {
    if (this.length <= 1 || !(this.sampleRateHz > 0)) return 0;
    const dtSec = (this.latestTimeMs - tMs) / 1000;
    const agoSamples = Math.round(dtSec * this.sampleRateHz);
    return Math.max(0, Math.min(this.length - 1, this.length - 1 - agoSamples));
  }

  /**
   * Read a single decoded sample at logical index [0 .. length - 1].
   */
  getSampleAt(logicalIdx: number, adcMillivolts: boolean): { v: number; i: number; vVolts: number; iAmps: number } {
    if (this.slabs.length === 0 || this.length === 0) {
      return { v: 0, i: 0, vVolts: 0, iAmps: 0 };
    }
    const clamped = Math.max(0, Math.min(this.length - 1, logicalIdx));
    const { slabIdx, offset } = this.locateLogical(clamped);
    const s = this.slabs[slabIdx];
    const vc = s.vCodes[offset];
    const ic = s.iCodes[offset];
    const sc = s.scale;
    const vVolts = (vc - sc.vZeroCode) * sc.vVoltsPerCode;
    const iAmps = (ic - sc.iZeroCode) * sc.iAmpsPerCode;
    if (adcMillivolts) {
      return {
        v: (vc - 32768) * sc.vLsbMv,
        i: (ic - 32768) * sc.iLsbMv,
        vVolts,
        iAmps,
      };
    }
    return { v: vVolts, i: iAmps, vVolts, iAmps };
  }

  /**
   * Copy an arbitrary contiguous logical slice [startLogical .. startLogical + count)
   * decoded into fresh Float64Arrays.
   */
  copySlice(
    startLogical: number,
    count: number,
    adcMillivolts: boolean,
  ): { v: Float64Array; i: Float64Array } {
    const s0 = Math.max(0, Math.min(this.length, startLogical));
    const n = Math.max(0, Math.min(this.length - s0, count));
    const vOut = new Float64Array(n);
    const iOut = new Float64Array(n);
    if (n === 0 || this.slabs.length === 0) return { v: vOut, i: iOut };

    let { slabIdx, offset } = this.locateLogical(s0);
    let outIdx = 0;
    let rem = n;

    while (rem > 0 && slabIdx < this.slabs.length) {
      const slab = this.slabs[slabIdx];
      const take = Math.min(rem, slab.length - offset);
      const vc = slab.vCodes;
      const ic = slab.iCodes;
      const sc = slab.scale;

      if (adcMillivolts) {
        const vMv = sc.vLsbMv;
        const iMv = sc.iLsbMv;
        for (let k = 0; k < take; k++) {
          vOut[outIdx + k] = (vc[offset + k] - 32768) * vMv;
          iOut[outIdx + k] = (ic[offset + k] - 32768) * iMv;
        }
      } else {
        const vZ = sc.vZeroCode;
        const vS = sc.vVoltsPerCode;
        const iZ = sc.iZeroCode;
        const iS = sc.iAmpsPerCode;
        for (let k = 0; k < take; k++) {
          vOut[outIdx + k] = (vc[offset + k] - vZ) * vS;
          iOut[outIdx + k] = (ic[offset + k] - iZ) * iS;
        }
      }

      outIdx += take;
      rem -= take;
      slabIdx++;
      offset = 0;
    }

    return { v: vOut, i: iOut };
  }

  /**
   * Copy the most recent `maxCount` contiguous samples into fresh Float64Arrays (for FFT).
   */
  copyTail(
    maxCount: number,
    adcMillivolts: boolean,
  ): { v: Float64Array; i: Float64Array } {
    const count = Math.min(this.length, maxCount);
    return this.copySlice(this.length - count, count, adcMillivolts);
  }

  /**
   * Fast min/max scan over [startLogical .. startLogical + count) using the 1024-sample pyramid
   * for large ranges (>8192 samples) and exact raw Uint16 iteration for small ranges.
   */
  getMinMaxRange(
    startLogical: number,
    count: number,
    adcMillivolts: boolean,
  ): { vMin: number; vMax: number; iMin: number; iMax: number } {
    const s0 = Math.max(0, Math.min(this.length, startLogical));
    const n = Math.max(0, Math.min(this.length - s0, count));
    if (n === 0 || this.slabs.length === 0) {
      return { vMin: -1, vMax: 1, iMin: -1, iMax: 1 };
    }

    let vMin = Infinity, vMax = -Infinity;
    let iMin = Infinity, iMax = -Infinity;
    let { slabIdx, offset } = this.locateLogical(s0);
    let rem = n;

    while (rem > 0 && slabIdx < this.slabs.length) {
      const slab = this.slabs[slabIdx];
      const take = Math.min(rem, slab.length - offset);
      const end = offset + take;
      const sc = slab.scale;

      let vcMin = 65535, vcMax = 0, icMin = 65535, icMax = 0;
      const bStart = (offset + PYRAMID_STRIDE - 1) >>> 10;
      const bEnd = end >>> 10;

      if (bEnd > bStart) {
        // Head partial bucket
        const headEnd = bStart << 10;
        for (let j = offset; j < headEnd; j++) {
          const vv = slab.vCodes[j];
          const ii = slab.iCodes[j];
          if (vv < vcMin) vcMin = vv;
          if (vv > vcMax) vcMax = vv;
          if (ii < icMin) icMin = ii;
          if (ii > icMax) icMax = ii;
        }
        // Full pyramid buckets
        for (let b = bStart; b < bEnd; b++) {
          if (slab.vMinC[b] < vcMin) vcMin = slab.vMinC[b];
          if (slab.vMaxC[b] > vcMax) vcMax = slab.vMaxC[b];
          if (slab.iMinC[b] < icMin) icMin = slab.iMinC[b];
          if (slab.iMaxC[b] > icMax) icMax = slab.iMaxC[b];
        }
        // Tail partial bucket
        for (let j = bEnd << 10; j < end; j++) {
          const vv = slab.vCodes[j];
          const ii = slab.iCodes[j];
          if (vv < vcMin) vcMin = vv;
          if (vv > vcMax) vcMax = vv;
          if (ii < icMin) icMin = ii;
          if (ii > icMax) icMax = ii;
        }
      } else {
        for (let j = offset; j < end; j++) {
          const vv = slab.vCodes[j];
          const ii = slab.iCodes[j];
          if (vv < vcMin) vcMin = vv;
          if (vv > vcMax) vcMax = vv;
          if (ii < icMin) icMin = ii;
          if (ii > icMax) icMax = ii;
        }
      }

      if (adcMillivolts) {
        const a = (vcMin - 32768) * sc.vLsbMv;
        const b = (vcMax - 32768) * sc.vLsbMv;
        const c = (icMin - 32768) * sc.iLsbMv;
        const d = (icMax - 32768) * sc.iLsbMv;
        if (Math.min(a, b) < vMin) vMin = Math.min(a, b);
        if (Math.max(a, b) > vMax) vMax = Math.max(a, b);
        if (Math.min(c, d) < iMin) iMin = Math.min(c, d);
        if (Math.max(c, d) > iMax) iMax = Math.max(c, d);
      } else {
        const a = (vcMin - sc.vZeroCode) * sc.vVoltsPerCode;
        const b = (vcMax - sc.vZeroCode) * sc.vVoltsPerCode;
        const c = (icMin - sc.iZeroCode) * sc.iAmpsPerCode;
        const d = (icMax - sc.iZeroCode) * sc.iAmpsPerCode;
        if (Math.min(a, b) < vMin) vMin = Math.min(a, b);
        if (Math.max(a, b) > vMax) vMax = Math.max(a, b);
        if (Math.min(c, d) < iMin) iMin = Math.min(c, d);
        if (Math.max(c, d) > iMax) iMax = Math.max(c, d);
      }

      rem -= take;
      slabIdx++;
      offset = 0;
    }

    if (!Number.isFinite(vMin)) { vMin = -1; vMax = 1; }
    if (!Number.isFinite(iMin)) { iMin = -1; iMax = 1; }
    return { vMin, vMax, iMin, iMax };
  }

  /**
   * Compute per-pixel [min, max] envelopes for 60 fps canvas rendering across any span
   * (from 200 samples up to hundreds of millions of samples over hours!).
   */
  getPixelBuckets(
    startLogical: number,
    count: number,
    numPixels: number,
    adcMillivolts: boolean,
  ): { vLo: Float32Array; vHi: Float32Array; iLo: Float32Array; iHi: Float32Array } {
    const pxN = Math.max(1, Math.floor(numPixels));
    const vLo = new Float32Array(pxN);
    const vHi = new Float32Array(pxN);
    const iLo = new Float32Array(pxN);
    const iHi = new Float32Array(pxN);

    for (let px = 0; px < pxN; px++) {
      const a = startLogical + Math.floor((px / pxN) * count);
      const b = startLogical + Math.min(count - 1, Math.floor(((px + 1) / pxN) * count));
      const mm = this.getMinMaxRange(a, Math.max(1, b - a + 1), adcMillivolts);
      vLo[px] = mm.vMin;
      vHi[px] = mm.vMax;
      iLo[px] = mm.iMin;
      iHi[px] = mm.iMax;
    }
    return { vLo, vHi, iLo, iHi };
  }

  /**
   * Visit contiguous slab segments covering [startLogical .. startLogical + count)
   * without allocating Float64Arrays (ideal for fast statistics computation).
   */
  forEachSegment(
    startLogical: number,
    count: number,
    cb: (vCodes: Uint16Array, iCodes: Uint16Array, offset: number, take: number, scale: SlabScale) => void,
  ): void {
    const s0 = Math.max(0, Math.min(this.length, startLogical));
    let rem = Math.max(0, Math.min(this.length - s0, count));
    if (rem === 0 || this.slabs.length === 0) return;
    let { slabIdx, offset } = this.locateLogical(s0);
    while (rem > 0 && slabIdx < this.slabs.length) {
      const slab = this.slabs[slabIdx];
      const take = Math.min(rem, slab.length - offset);
      cb(slab.vCodes, slab.iCodes, offset, take, slab.scale);
      rem -= take;
      slabIdx++;
      offset = 0;
    }
  }

  snapshot(): RollWaveSnapshot {
    return {
      ring: this,
      version: this.version,
      length: this.length,
      sampleRateHz: this.sampleRateHz,
      bytesUsed: this.bytesUsed,
      budgetBytes: this.budgetBytes,
      durationSec: this.durationSec,
      latestTimeMs: this.latestTimeMs,
      oldestTimeMs: this.oldestTimeMs,
      atCapacity: this.atCapacity,
    };
  }
}

export { PYRAMID_BUCKETS };
