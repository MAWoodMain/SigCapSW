import { describe, expect, it } from 'vitest';
import { generateDemoDataset } from './dsp';
import {
  computePinnedSampleRange,
  RollWaveRing,
  zoomFromPinnedRange,
  zoomFromRollingSpan,
} from './rollRing';
import { DEFAULT_WORKBENCH_PREFS, sanitizePrefs } from './storage';

describe('Workbench prefs & REC viewport helpers', () => {
  it('sanitizes recorder preferences cleanly and migrates legacy yScaleModeWave', () => {
    const def = sanitizePrefs({});
    expect(def.recBudgetMb).toBe(256);
    expect(def.yScaleMode).toBe(DEFAULT_WORKBENCH_PREFS.yScaleMode);
    const migrated = sanitizePrefs({ yScaleModeWave: 'fit', recBudgetMb: 512, recShowFft: false });
    expect(migrated.yScaleMode).toBe('fit');
    expect(migrated.recBudgetMb).toBe(512);
    expect(migrated.recShowFft).toBe(false);
  });
});

describe('REC viewport FIXED pinning vs ROLL tracking', () => {
  it('pins exact sample IDs with zero drift while recording grows', () => {
    const pinned = computePinnedSampleRange(0, 100_001, { start: 0.2, end: 0.3 });
    expect(pinned).toEqual({ startSampleId: 20_000, endSampleId: 30_000 });

    // Recording grows to 250,001 samples
    const z1 = zoomFromPinnedRange(0, 250_001, pinned);
    expect(Math.round(z1.start * 250_000)).toBe(20_000);
    expect(Math.round(z1.end * 250_000)).toBe(30_000);

    // Recording continues to 1,000,001 samples
    const z2 = zoomFromPinnedRange(0, 1_000_001, pinned);
    expect(Math.round(z2.start * 1_000_000)).toBe(20_000);
    expect(Math.round(z2.end * 1_000_000)).toBe(30_000);
  });

  it('preserves exact pinned samples across circular RING slab eviction and clamps safely', () => {
    const pinned = { startSampleId: 20_000, endSampleId: 30_000 };

    // Oldest 10,000 samples evicted (oldestSampleId advances to 10,000)
    const z1 = zoomFromPinnedRange(10_000, 150_001, pinned);
    const log0 = Math.round(z1.start * 150_000);
    const log1 = Math.round(z1.end * 150_000);
    expect(10_000 + log0).toBe(20_000);
    expect(10_000 + log1).toBe(30_000);

    // Eviction passes startSampleId -> clamps cleanly to oldestSampleId
    const z2 = zoomFromPinnedRange(25_000, 150_001, pinned);
    expect(z2.start).toBe(0);
    expect(25_000 + Math.round(z2.end * 150_000)).toBe(30_000);
  });

  it('tracks live right edge with fixed sample span in ROLL mode', () => {
    expect(zoomFromRollingSpan(100_001, null)).toEqual({ start: 0, end: 1 });

    // Zoomed to 10,000-sample span while recording grows from 100k -> 200k
    const z1 = zoomFromRollingSpan(100_001, 10_000);
    expect(z1.end).toBe(1);
    expect(Math.round((z1.end - z1.start) * 100_000)).toBe(10_000);

    const z2 = zoomFromRollingSpan(200_001, 10_000);
    expect(z2.end).toBe(1);
    expect(Math.round((z2.end - z2.start) * 200_000)).toBe(10_000);
    expect(Math.round(z2.start * 200_000)).toBe(190_000);
  });

  it('keeps oldestTimeMs rock-solid across ±45 ms Wi-Fi chunk arrival jitter', () => {
    const ring = new RollWaveRing(4);
    const fs = 10_000;
    const chunk = 400; // 40 ms per chunk
    const t0 = 1_700_000_000_000;
    const jitters = [0, +38, -27, +44, -19, +31, -41, +12];
    let firstOldest: number | null = null;

    for (let k = 0; k < jitters.length; k++) {
      const ds = generateDemoDataset(k + 1, chunk, fs);
      ds.timestampMs = t0 + (k + 1) * 40 + jitters[k];
      const snap = ring.append(ds);
      if (firstOldest === null) {
        firstOldest = snap.oldestTimeMs;
      } else {
        // Must have literally 0 ms drift despite ±45 ms TCP arrival jitter
        expect(snap.oldestTimeMs).toBeCloseTo(firstOldest, 6);
      }
      expect(snap.latestTimeMs - snap.oldestTimeMs).toBeCloseTo((k + 1) * 40, 6);
    }
  });
});

describe('Gap marker retention', () => {
  it('evicts expired markers and preserves the exact boundary at the new oldest sample', () => {
    const ring = new RollWaveRing(1, { customSlabSamples: 1024 });
    const chunk = generateDemoDataset(1, 1024, 20_000);
    chunk.header.formatVersion = 3;
    for (let k = 0; k <= 256; k++) {
      chunk.header.droppedSamples = k < 2 ? k + 1 : 0;
      ring.append(chunk);
    }
    expect(ring.oldestSampleId).toBe(1024);
    expect(ring.gaps).toEqual([{ sampleId: 1024, dropped: 2 }]);
  });
});
