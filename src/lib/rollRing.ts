import { CaptureDataset } from './types';

export const ROLL_WAVE_WINDOWS_MS = [100, 250, 1000, 2000, 5000] as const;
export type RollWaveWindowMs = (typeof ROLL_WAVE_WINDOWS_MS)[number];

const MAX_RING_SEC = 5.2;
const MAX_RING_CAP = 450_000; // >5.5 s @ 80 kSPS (~14 MB across 4 Float64Arrays)
const MIN_RING_CAP = 16_384;

export interface RollWaveSnapshot {
  ring: RollWaveRing;
  version: number;
  length: number;
  sampleRateHz: number;
}

/**
 * Zero-allocation circular ring buffer for continuous gapless rolling waveforms.
 * Stores up to ~5 s of high-rate dual-channel waveform without per-chunk GC churn.
 */
export class RollWaveRing {
  vVolts: Float64Array;
  iAmps: Float64Array;
  vAdcMv: Float64Array;
  iAdcMv: Float64Array;
  capacity: number;
  writeHead = 0;
  length = 0;
  totalWritten = 0;
  sampleRateHz = 0;
  gapSampleIds: number[] = [];
  version = 0;

  constructor(initialCap = MIN_RING_CAP) {
    this.capacity = initialCap;
    this.vVolts = new Float64Array(initialCap);
    this.iAmps = new Float64Array(initialCap);
    this.vAdcMv = new Float64Array(initialCap);
    this.iAdcMv = new Float64Array(initialCap);
  }

  clear(): void {
    this.writeHead = 0;
    this.length = 0;
    this.totalWritten = 0;
    this.gapSampleIds = [];
    this.version += 1;
  }

  private resizeForRate(fsHz: number): void {
    const target = Math.max(
      MIN_RING_CAP,
      Math.min(MAX_RING_CAP, Math.ceil(fsHz * MAX_RING_SEC)),
    );
    if (target !== this.capacity) {
      this.capacity = target;
      this.vVolts = new Float64Array(target);
      this.iAmps = new Float64Array(target);
      this.vAdcMv = new Float64Array(target);
      this.iAdcMv = new Float64Array(target);
    }
    this.sampleRateHz = fsHz;
    this.writeHead = 0;
    this.length = 0;
    this.totalWritten = 0;
    this.gapSampleIds = [];
  }

  append(ds: CaptureDataset): RollWaveSnapshot {
    const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 80000;
    if (
      this.sampleRateHz <= 0 ||
      Math.abs(this.sampleRateHz - fs) / Math.max(1, fs) > 0.2
    ) {
      this.resizeForRate(fs);
    } else {
      this.sampleRateHz = fs;
    }

    const n = ds.vVolts.length;
    if (n === 0) {
      return this.snapshot();
    }

    if (ds.header.droppedSamples > 0) {
      this.gapSampleIds.push(this.totalWritten);
    }

    const cap = this.capacity;
    let srcOff = 0;
    let rem = n;
    if (rem > cap) {
      srcOff = rem - cap;
      rem = cap;
    }

    while (rem > 0) {
      const space = cap - this.writeHead;
      const take = rem < space ? rem : space;
      this.vVolts.set(ds.vVolts.subarray(srcOff, srcOff + take), this.writeHead);
      this.iAmps.set(ds.iAmps.subarray(srcOff, srcOff + take), this.writeHead);
      this.vAdcMv.set(ds.vAdcMv.subarray(srcOff, srcOff + take), this.writeHead);
      this.iAdcMv.set(ds.iAdcMv.subarray(srcOff, srcOff + take), this.writeHead);
      this.writeHead += take;
      if (this.writeHead >= cap) this.writeHead = 0;
      srcOff += take;
      rem -= take;
    }

    this.totalWritten += n;
    this.length = Math.min(cap, this.length + n);

    const oldestId = this.totalWritten - this.length;
    if (this.gapSampleIds.length > 0 && this.gapSampleIds[0] < oldestId) {
      let drop = 0;
      while (drop < this.gapSampleIds.length && this.gapSampleIds[drop] < oldestId) {
        drop++;
      }
      this.gapSampleIds.splice(0, drop);
    }

    this.version += 1;
    return this.snapshot();
  }

  /**
   * Physical index of the oldest sample currently retained in the ring.
   */
  oldestPhysIndex(): number {
    return this.length < this.capacity ? 0 : this.writeHead;
  }

  /**
   * Copy an arbitrary contiguous logical slice [startLogical .. startLogical + count)
   * (where 0 is the oldest sample in the ring) into fresh Float64Arrays.
   */
  copySlice(
    startLogical: number,
    count: number,
    adcMillivolts: boolean,
  ): { v: Float64Array; i: Float64Array } {
    const s = Math.max(0, Math.min(this.length, startLogical));
    const n = Math.max(0, Math.min(this.length - s, count));
    const vOut = new Float64Array(n);
    const iOut = new Float64Array(n);
    if (n === 0) return { v: vOut, i: iOut };

    const vSrc = adcMillivolts ? this.vAdcMv : this.vVolts;
    const iSrc = adcMillivolts ? this.iAdcMv : this.iAmps;
    const cap = this.capacity;
    let phys = this.oldestPhysIndex() + s;
    if (phys >= cap) phys -= cap;

    const first = Math.min(n, cap - phys);
    vOut.set(vSrc.subarray(phys, phys + first), 0);
    iOut.set(iSrc.subarray(phys, phys + first), 0);
    if (first < n) {
      vOut.set(vSrc.subarray(0, n - first), first);
      iOut.set(iSrc.subarray(0, n - first), first);
    }
    return { v: vOut, i: iOut };
  }

  /**
   * Copy the most recent `maxCount` contiguous samples into fresh Float64Arrays for FFT.
   */
  copyTail(
    maxCount: number,
    adcMillivolts: boolean,
  ): { v: Float64Array; i: Float64Array } {
    const count = Math.min(this.length, maxCount);
    return this.copySlice(this.length - count, count, adcMillivolts);
  }

  snapshot(): RollWaveSnapshot {
    return {
      ring: this,
      version: this.version,
      length: this.length,
      sampleRateHz: this.sampleRateHz,
    };
  }
}
