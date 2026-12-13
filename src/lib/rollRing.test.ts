import { describe, expect, it } from 'vitest';
import { generateDemoDataset } from './dsp';
import {
  calcRollWaveBudgetMb,
  clampRollWaveWindowMs,
  computePinnedSampleRange,
  DEFAULT_ROLL_WAVE_MAX_SEC,
  getRollWavePresets,
  RollWaveRing,
  zoomFromPinnedRange,
  zoomFromRollingSpan,
} from './rollRing';
import { DEFAULT_WORKBENCH_PREFS, sanitizePrefs } from './storage';

describe('Roll wave max window settings & budget', () => {
  it('defaults to 30s max with clean toolbar presets up to 30s', () => {
    expect(DEFAULT_ROLL_WAVE_MAX_SEC).toBe(30);
    expect(DEFAULT_WORKBENCH_PREFS.rollWaveMaxSec).toBe(30);
    expect(getRollWavePresets(30)).toEqual([100, 250, 1000, 5000, 10000, 30000]);
    expect(getRollWavePresets(5)).toEqual([100, 250, 1000, 2000, 5000]);
    expect(getRollWavePresets(120)).toEqual([100, 250, 1000, 5000, 10000, 30000, 60000, 120000]);
  });

  it('clamps active roll wave window when max window shrinks', () => {
    expect(clampRollWaveWindowMs(30000, 30)).toBe(30000);
    expect(clampRollWaveWindowMs(30000, 10)).toBe(10000);
    expect(clampRollWaveWindowMs(60000, 5)).toBe(5000);
    expect(clampRollWaveWindowMs(250, 5)).toBe(250);
  });

  it('auto-sizes Uint16 ring RAM budget to cover max window with slab headroom', () => {
    // 30s @ 80 kSPS = 2.4M pairs * 4 B = 9.16 MiB -> ceil(9.16) + 2 = 12 MiB
    expect(calcRollWaveBudgetMb(30, 80000)).toBe(12);
    // 30s @ 10 kSPS = 300k pairs * 4 B = 1.14 MiB -> floor at 4 MiB
    expect(calcRollWaveBudgetMb(30, 10000)).toBe(4);
    // 120s @ 80 kSPS = 9.6M pairs * 4 B = 36.6 MiB -> 39 MiB
    expect(calcRollWaveBudgetMb(120, 80000)).toBe(39);
  });

  it('sanitizes persisted rollWaveMaxSec and clamps rollWaveWindowMs', () => {
    const def = sanitizePrefs({});
    expect(def.rollWaveMaxSec).toBe(30);
    const clamped = sanitizePrefs({ rollWaveMaxSec: 10, rollWaveWindowMs: 30000 });
    expect(clamped.rollWaveMaxSec).toBe(10);
    expect(clamped.rollWaveWindowMs).toBe(10000);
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
