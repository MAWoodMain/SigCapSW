import { describe, expect, it } from 'vitest';
import { generateDemoDataset } from './dsp';
import { RollWaveRing } from './rollRing';
import { rebuildTrendFromRing, TrendAggregator } from './trend';
import { CaptureDataset, DEFAULT_SOFT_FILTER } from './types';

function makeChunk(
  id: number,
  startSample: number,
  count: number,
  fsHz: number,
  fHz: number,
  vRms: number,
  iRms: number,
  phaseRad = 0,
  droppedSamples = 0,
): CaptureDataset {
  const v = new Float64Array(count);
  const i = new Float64Array(count);
  const vPk = vRms * Math.SQRT2;
  const iPk = iRms * Math.SQRT2;
  for (let k = 0; k < count; k++) {
    const t = (startSample + k) / fsHz;
    const w = 2 * Math.PI * fHz * t;
    v[k] = vPk * Math.sin(w);
    i[k] = iPk * Math.sin(w - phaseRad);
  }
  const endMs = ((startSample + count) / fsHz) * 1000;
  return {
    id,
    timestampMs: endMs,
    source: 'network',
    transferMs: 2,
    crcVerified: true,
    header: {
      magic: 0,
      headerBytes: 64,
      formatVersion: 1,
      sampleCount: count,
      requestedRateHz: fsHz,
      achievedRateHz: fsHz,
      droppedSamples,
      ivSkewNs: 0,
      iRangeReg: 0,
      vRangeReg: 0,
      captureMode: 0,
      calValid: true,
      calVersion: 1,
      iZeroCode: 32768,
      iVPerA: 0.04,
      iPolarity: 1,
      vZeroCode: 32768,
      vVPerV: 0.004,
      vPolarity: 1,
      payloadCrc32: 0,
      headerCrc32: 0,
    },
    iCodes: new Uint16Array(count),
    vCodes: new Uint16Array(count),
    vVolts: v,
    iAmps: i,
    vAdcMv: v,
    iAdcMv: i,
    metrics: {
      vRms,
      vAcRms: vRms,
      vDc: 0,
      vPeakPos: vPk,
      vPeakNeg: -vPk,
      vAdcMeanMv: 0,
      vAdcNoiseUv: 0,
      iRms,
      iAcRms: iRms,
      iDc: 0,
      iPeakPos: iPk,
      iPeakNeg: -iPk,
      iAdcMeanMv: 0,
      iAdcNoiseUv: 0,
      realPowerW: vRms * iRms * Math.cos(phaseRad),
      apparentPowerVa: vRms * iRms,
      powerFactor: Math.cos(phaseRad),
      estFreqHz: fHz,
    },
  };
}

describe('TrendAggregator', () => {
  it('eliminates partial-cycle ripple on 60 Hz mains when cycle lock is enabled (40 ms chunks)', () => {
    const fsHz = 20_000;
    const chunkLen = 800; // 40 ms chunks = 2.40 cycles of 60 Hz (worst-case partial cycle!)
    const fHz = 60.07; // non-integer samples/cycle
    const vRms = 120;
    const iRms = 1.5;
    const phase = Math.PI / 3; // PF = 0.5 -> P = 90 W

    const aggLocked = new TrendAggregator();
    aggLocked.configure(40, true); // 40 ms @ 60 Hz -> 2 full cycles = 33.3 ms

    const aggFixed = new TrendAggregator();
    aggFixed.configure(40, false);

    const lockedPts = [];
    const fixedPts = [];

    for (let c = 0; c < 15; c++) {
      const ds = makeChunk(c + 1, c * chunkLen, chunkLen, fsHz, fHz, vRms, iRms, phase);
      lockedPts.push(...aggLocked.pushChunk(ds, ds.vVolts, vRms, fHz));
      fixedPts.push(...aggFixed.pushChunk(ds, ds.vVolts, vRms, fHz));
    }

    // Discard first 2 startup points while causal LPF settles
    const settledLocked = lockedPts.slice(2);
    const settledFixed = fixedPts.slice(2);
    expect(settledLocked.length).toBeGreaterThanOrEqual(8);
    expect(settledLocked.every((p) => p.cycleLocked && p.cycles === 2)).toBe(true);

    const spread = (vals: number[]) => Math.max(...vals) - Math.min(...vals);
    const lockedPowerSpread = spread(settledLocked.map((p) => p.realPowerW));
    const fixedPowerSpread = spread(settledFixed.map((p) => p.realPowerW));

    // Fixed 40 ms at 60 Hz has huge partial-cycle ripple (~13 W), while cycle-locked is <0.05 W!
    expect(fixedPowerSpread).toBeGreaterThan(10);
    expect(lockedPowerSpread).toBeLessThan(0.05);
    for (const p of settledLocked) {
      expect(p.vRms).toBeCloseTo(vRms, 1);
      expect(p.iRms).toBeCloseTo(iRms, 2);
      expect(p.realPowerW).toBeCloseTo(90.0, 1);
      expect(p.powerFactor).toBeCloseTo(0.5, 3);
    }
  });

  it('aggregates IEC 200 ms (10 cycles @ 50 Hz) and preserves dropped sample markers across gaps', () => {
    const fsHz = 10_000;
    const chunkLen = 400; // 40 ms chunks
    const agg = new TrendAggregator();
    agg.configure(200, true);

    const pts = [];
    for (let c = 0; c < 20; c++) {
      const drops = c === 10 ? 7 : 0;
      const ds = makeChunk(c + 1, c * chunkLen, chunkLen, fsHz, 50.0, 230, 1.0, 0, drops);
      pts.push(...agg.pushChunk(ds, ds.vVolts, 230, 50.0));
    }

    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts[0].cycles).toBe(10);
    expect(pts.some((p) => p.droppedSamples === 7)).toBe(true);
  });

  it('falls back cleanly to fixed-time intervals on DC signals when cycle lock is enabled', () => {
    const fsHz = 10_000;
    const chunkLen = 400; // 40 ms
    const agg = new TrendAggregator();
    agg.configure(100, true);

    const pts = [];
    for (let c = 0; c < 10; c++) {
      const ds = makeChunk(c + 1, c * chunkLen, chunkLen, fsHz, 50, 0, 0);
      ds.vVolts.fill(24.0);
      ds.iAmps.fill(0.5);
      pts.push(...agg.pushChunk(ds, ds.vVolts, 0, null));
    }

    expect(pts.length).toBeGreaterThanOrEqual(3);
    for (const p of pts) {
      expect(p.cycleLocked).toBe(false);
      expect(p.vRms).toBeCloseTo(24.0, 2);
      expect(p.iRms).toBeCloseTo(0.5, 3);
      expect(p.realPowerW).toBeCloseTo(12.0, 2);
    }
  });

  it('rebuilds trend points retroactively from RollWaveRing when interval or cycle-lock changes', () => {
    const ring = new RollWaveRing(4);
    const fsHz = 10_000;
    // Append 1.0 second of continuous 50 Hz demo waveform
    const ds = generateDemoDataset(1, 10_000, fsHz, 0);
    ring.append(ds);

    const pts40Locked = rebuildTrendFromRing(ring, 40, true, { ...DEFAULT_SOFT_FILTER, enabled: false });
    const pts200Locked = rebuildTrendFromRing(ring, 200, true, { ...DEFAULT_SOFT_FILTER, enabled: false });
    const pts200Fixed = rebuildTrendFromRing(ring, 200, false, { ...DEFAULT_SOFT_FILTER, enabled: false });

    // 1.0 s @ 40 ms -> ~24-25 points; @ 200 ms -> ~4-5 points
    expect(pts40Locked.length).toBeGreaterThanOrEqual(20);
    expect(pts200Locked.length).toBeGreaterThanOrEqual(4);
    expect(pts200Locked.length).toBeLessThanOrEqual(6);
    expect(pts200Locked.every((p) => p.cycleLocked && p.cycles === 10)).toBe(true);
    expect(pts200Fixed.every((p) => p.cycleLocked === false)).toBe(true);
    expect(pts200Locked[1].vRms).toBeCloseTo(ds.metrics.vRms, 0);
  });
});

describe('Recorder sample timeline', () => {
  it('keeps a load step at the same sample after drops, a long stall and a trend rebuild', () => {
    const ring = new RollWaveRing();
    const agg = new TrendAggregator();
    agg.configure(40, false);
    const start = 1_700_000_000_000;
    const live = [];
    for (let k = 0; k < 20; k++) {
      const ds = generateDemoDataset(k + 1, 800, 20_000);
      ds.timestampMs = start + (k + 1) * 40 + (k >= 10 ? 100 : 0) + (k >= 14 ? 17_000 : 0);
      ds.header.formatVersion = 3;
      ds.header.droppedSamples = k === 10 ? 2000 : 0;
      ds.iAmps.fill(k < 5 ? 0.05 : 0.44);
      ds.iCodes.fill(k < 5 ? 32794 : 32998);
      const snap = ring.append(ds);
      live.push(...agg.pushChunk(ds, ds.vVolts, 230, 50, snap.latestTimeMs));
    }

    const rebuilt = rebuildTrendFromRing(ring, 40, false, { ...DEFAULT_SOFT_FILTER, enabled: false });
    for (const points of [live, rebuilt]) {
      const step = points.find((p) => p.iRms > 0.25)!;
      expect(step.tMs - ring.oldestTimeMs).toBeCloseTo(240, 3);
    }
    expect(rebuilt.reduce((sum, p) => sum + p.droppedSamples, 0)).toBe(2000);
    expect(rebuilt.find((p) => p.droppedSamples)?.tMs).toBe(start + 440);
    expect(ring.oldestTimeMs).toBe(start);
    expect(ring.latestTimeMs).toBe(start + 800);
    expect(ring.gaps).toEqual([{ sampleId: 8000, dropped: 2000 }]);
    expect(live.reduce((sum, p) => sum + p.droppedSamples, 0)).toBe(2000);

    ring.clear();
    const next = generateDemoDataset(21, 800, 20_000);
    next.timestampMs = start + 60_040;
    expect(ring.append(next).oldestTimeMs).toBe(start + 60_000);
  });
});
