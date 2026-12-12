import { describe, expect, it } from 'vitest';
import { RollWaveRing } from './rollRing';
import {
  computeRollRingStats,
  computeTrendStats,
  computeWaveformStatsFromArrays,
} from './stats';
import { CaptureDataset, DEFAULT_SOFT_FILTER, RollPoint } from './types';

function makeSineArrays(n: number, fsHz: number, fHz: number, vRms: number, iRms: number, phaseRad = 0) {
  const v = new Float64Array(n);
  const i = new Float64Array(n);
  const vPk = vRms * Math.SQRT2;
  const iPk = iRms * Math.SQRT2;
  for (let k = 0; k < n; k++) {
    const w = 2 * Math.PI * fHz * (k / fsHz);
    v[k] = vPk * Math.sin(w);
    i[k] = iPk * Math.sin(w - phaseRad);
  }
  return { v, i };
}

describe('computeWaveformStatsFromArrays', () => {
  it('computes accurate RMS, peaks, crest factor, power, energy, I2t, and frequency on pure AC sine', () => {
    const fsHz = 20_000;
    const n = 4_000; // exact 10 cycles of 50 Hz = 0.2 s
    const phase = Math.PI / 3; // cos(60°) = 0.5 PF
    const { v, i } = makeSineArrays(n, fsHz, 50, 230, 2.0, phase);

    const st = computeWaveformStatsFromArrays({
      vDisp: v,
      iDisp: i,
      vVolts: v,
      iAmps: i,
      sampleRateHz: fsHz,
      scope: 'buffer',
      sourceLabel: 'Test',
      totalBufferSamples: n,
      filtered: false,
      adcMillivolts: false,
    });

    expect(st.sampleCount).toBe(n);
    expect(st.durationSec).toBeCloseTo(0.2, 6);
    expect(st.v.rms).toBeCloseTo(230, 1);
    expect(st.v.acRms).toBeCloseTo(230, 1);
    expect(st.v.mean).toBeCloseTo(0, 2);
    expect(st.v.crestFactor).toBeCloseTo(Math.SQRT2, 2);
    expect(st.i.rms).toBeCloseTo(2.0, 2);
    expect(st.apparentPowerVa).toBeCloseTo(460, 0);
    expect(st.realPowerW).toBeCloseTo(230, 0);
    expect(st.powerFactor).toBeCloseTo(0.5, 2);
    expect(st.reactivePowerVar).toBeCloseTo(460 * Math.sin(phase), 0);
    expect(st.energyJ).toBeCloseTo(230 * 0.2, 1);
    expect(st.i2tA2s).toBeCloseTo(4.0 * 0.2, 2);
    expect(st.estFreqHz).not.toBeNull();
    expect(st.estFreqHz!).toBeCloseTo(50.0, 2);
  });

  it('distinguishes zoomed viewport inrush spike from full buffer', () => {
    const fsHz = 80_000;
    const n = 8_000; // 100 ms
    const { v, i } = makeSineArrays(n, fsHz, 50, 230, 0.05);
    // Inject a 25 A inrush spike over 16 samples (200 µs)
    for (let k = 2000; k < 2016; k++) {
      i[k] = 25.0;
    }

    const full = computeWaveformStatsFromArrays({
      vDisp: v,
      iDisp: i,
      vVolts: v,
      iAmps: i,
      sampleRateHz: fsHz,
      scope: 'buffer',
      sourceLabel: 'Test',
      totalBufferSamples: n,
      filtered: false,
      adcMillivolts: false,
    });

    const viewV = v.subarray(1992, 2024);
    const viewI = i.subarray(1992, 2024);
    const view = computeWaveformStatsFromArrays({
      vDisp: viewV,
      iDisp: viewI,
      vVolts: viewV,
      iAmps: viewI,
      sampleRateHz: fsHz,
      scope: 'viewport',
      sourceLabel: 'Test',
      totalBufferSamples: n,
      filtered: false,
      adcMillivolts: false,
    });

    expect(view.sampleCount).toBe(32);
    expect(view.i.max).toBeCloseTo(25.0, 2);
    expect(view.i.rms).toBeGreaterThan(full.i.rms * 10);
    expect(full.i.crestFactor).toBeGreaterThan(15);
  });
});

describe('computeRollRingStats', () => {
  it('matches contiguous array stats across multi-slab boundaries', () => {
    const ring = new RollWaveRing(1, { customSlabSamples: 1024 });
    const fsHz = 10_000;
    const chunkLen = 600;
    const iVPerA = 0.04;
    const vVPerV = 0.004;
    const lsbV = 5.12 / 65536;

    // Push 4 chunks (2400 samples total across 3 slabs of 1024 samples)
    for (let c = 0; c < 4; c++) {
      const v = new Float64Array(chunkLen);
      const i = new Float64Array(chunkLen);
      const vCodes = new Uint16Array(chunkLen);
      const iCodes = new Uint16Array(chunkLen);
      for (let k = 0; k < chunkLen; k++) {
        const idx = c * chunkLen + k;
        const w = 2 * Math.PI * 50 * (idx / fsHz);
        const vv = 325 * Math.sin(w);
        const ii = 1.5 * Math.sin(w);
        vCodes[k] = Math.round(32768 + (vv * vVPerV) / lsbV);
        iCodes[k] = Math.round(32768 + (ii * iVPerA) / lsbV);
        v[k] = ((vCodes[k] - 32768) * lsbV) / vVPerV;
        i[k] = ((iCodes[k] - 32768) * lsbV) / iVPerA;
      }
      const ds: CaptureDataset = {
        id: c + 1,
        timestampMs: 1000 + c * 60,
        source: 'demo',
        transferMs: 2,
        crcVerified: true,
        header: {
          magic: 0,
          headerBytes: 64,
          formatVersion: 1,
          sampleCount: chunkLen,
          requestedRateHz: fsHz,
          achievedRateHz: fsHz,
          droppedSamples: 0,
          ivSkewNs: 0,
          iRangeReg: 4, // ±2.56 V (5.12 V span)
          vRangeReg: 4,
          captureMode: 0,
          calValid: true,
          calVersion: 1,
          iZeroCode: 32768,
          iVPerA,
          iPolarity: 1,
          vZeroCode: 32768,
          vVPerV,
          vPolarity: 1,
          payloadCrc32: 0,
          headerCrc32: 0,
        },
        iCodes,
        vCodes,
        vVolts: v,
        iAmps: i,
        vAdcMv: v,
        iAdcMv: i,
        metrics: {} as CaptureDataset['metrics'],
      };
      ring.append(ds);
    }

    const stRing = computeRollRingStats({
      ring,
      startLogical: 700,
      count: 1100,
      scope: 'viewport',
      adcMillivolts: false,
      filterCfg: { ...DEFAULT_SOFT_FILTER, enabled: false },
      liveRunning: false,
    });

    const slice = ring.copySlice(700, 1100, false);
    const stArr = computeWaveformStatsFromArrays({
      vDisp: slice.v,
      iDisp: slice.i,
      vVolts: slice.v,
      iAmps: slice.i,
      sampleRateHz: fsHz,
      scope: 'viewport',
      sourceLabel: 'Rolling ring',
      totalBufferSamples: ring.length,
      filtered: false,
      adcMillivolts: false,
    });

    expect(stRing.v.rms).toBeCloseTo(stArr.v.rms, 5);
    expect(stRing.i.rms).toBeCloseTo(stArr.i.rms, 5);
    expect(stRing.realPowerW).toBeCloseTo(stArr.realPowerW, 4);
    expect(stRing.i2tA2s).toBeCloseTo(stArr.i2tA2s, 6);
  });
});

describe('computeTrendStats', () => {
  it('summarizes min/mean/max/std, energy, and drops across RollPoints', () => {
    const pts: RollPoint[] = [
      { tMs: 0, vRms: 230, iRms: 1.0, realPowerW: 100, apparentPowerVa: 230, powerFactor: 0.43, vAdcMeanMv: 0, iAdcMeanMv: 0, vAdcNoiseUv: 0, iAdcNoiseUv: 0, estFreqHz: 50.0, transferMs: 5, droppedSamples: 0 },
      { tMs: 1000, vRms: 232, iRms: 2.0, realPowerW: 200, apparentPowerVa: 464, powerFactor: 0.43, vAdcMeanMv: 0, iAdcMeanMv: 0, vAdcNoiseUv: 0, iAdcNoiseUv: 0, estFreqHz: 50.1, transferMs: 5, droppedSamples: 3 },
      { tMs: 2000, vRms: 234, iRms: 3.0, realPowerW: 300, apparentPowerVa: 702, powerFactor: 0.43, vAdcMeanMv: 0, iAdcMeanMv: 0, vAdcNoiseUv: 0, iAdcNoiseUv: 0, estFreqHz: null, transferMs: 5, droppedSamples: 0 },
    ];
    const st = computeTrendStats(pts, 10, 'viewport', false);
    expect(st).not.toBeNull();
    expect(st!.pointCount).toBe(3);
    expect(st!.totalBufferPoints).toBe(10);
    expect(st!.durationSec).toBeCloseTo(2.0, 6);
    expect(st!.v.min).toBe(230);
    expect(st!.v.mean).toBeCloseTo(232, 6);
    expect(st!.v.max).toBe(234);
    expect(st!.totalDrops).toBe(3);
    // Trapezoidal integral: 0.5*(100+200)*1 + 0.5*(200+300)*1 = 400 J
    expect(st!.energyJ).toBeCloseTo(400, 6);
    expect(st!.freq!.count).toBe(2);
    expect(st!.freq!.mean).toBeCloseTo(50.05, 6);
  });
});
