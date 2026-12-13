import { describe, expect, it } from 'vitest';
import { computeMetrics } from './dsp';
import { computeSpectralAnalysisFromArrays, computeSpectralAnalysisFromRing } from './harmonics';
import { RollWaveRing } from './rollRing';
import { DEFAULT_SOFT_FILTER } from './types';

describe('Harmonic analyzer & spectral peak table', () => {
  it('measures exact harmonic RMS, THD (total/odd/even), V-I phase, DPF, and per-harmonic power', () => {
    const fs = 10_000;
    const n = 20_000; // 2.0 s = 100 cycles @ 50 Hz
    const f1 = 50.0;
    const v = new Float64Array(n);
    const i = new Float64Array(n);
    const phi1 = (-30 * Math.PI) / 180; // I1 lags V1 by 30 deg
    const phi3 = (45 * Math.PI) / 180;  // I3 leads V3 by 45 deg

    for (let k = 0; k < n; k++) {
      const t = k / fs;
      const w1 = 2 * Math.PI * f1 * t;
      v[k] = 230 * Math.SQRT2 * Math.cos(w1) + 4.6 * Math.SQRT2 * Math.cos(3 * w1);
      i[k] =
        1.0 * Math.SQRT2 * Math.cos(w1 + phi1) +
        0.2 * Math.SQRT2 * Math.cos(2 * w1) +
        0.6 * Math.SQRT2 * Math.cos(3 * w1 + phi3);
    }

    const res = computeSpectralAnalysisFromArrays({
      vDisp: v,
      iDisp: i,
      vVolts: v,
      iAmps: i,
      sampleRateHz: fs,
      scope: 'buffer',
      totalBufferSamples: n,
      adcMillivolts: false,
      filtered: false,
      fundamentalMode: 'auto',
      maxHarmonic: 15,
    });

    expect(res.fundamentalHz).not.toBeNull();
    expect(res.fundamentalHz!).toBeCloseTo(50.0, 2);
    expect(res.harmonicCycles).toBe(100);
    expect(res.harmonics.length).toBe(15);

    const h1 = res.harmonics[0];
    const h2 = res.harmonics[1];
    const h3 = res.harmonics[2];

    expect(h1.vRms).toBeCloseTo(230.0, 1);
    expect(h1.iRms).toBeCloseTo(1.0, 3);
    expect(h1.phaseDeg!).toBeCloseTo(-30.0, 1);
    expect(h1.powerW).toBeCloseTo(230 * 1.0 * Math.cos(phi1), 0);

    expect(h2.iRms).toBeCloseTo(0.2, 3);
    expect(h2.iPctOfFund).toBeCloseTo(20.0, 1);

    expect(h3.vRms).toBeCloseTo(4.6, 2);
    expect(h3.iRms).toBeCloseTo(0.6, 3);
    expect(h3.phaseDeg!).toBeCloseTo(45.0, 1);
    expect(h3.powerW).toBeCloseTo(4.6 * 0.6 * Math.cos(phi3), 1);

    expect(res.thdVPct!).toBeCloseTo(2.0, 1);
    expect(res.thdIPct!).toBeCloseTo(Math.hypot(0.2, 0.6) * 100, 1);
    expect(res.thdIOddPct!).toBeCloseTo(60.0, 1);
    expect(res.thdIEvenPct!).toBeCloseTo(20.0, 1);
    expect(res.displacementPf!).toBeCloseTo(Math.cos(phi1), 3);
    expect(res.distortionFactor!).toBeCloseTo(1.0 / Math.hypot(1.0, 0.2, 0.6), 3);
  });

  it('detects and tags H1, harmonics, sub-harmonics, interharmonics, and AMC chopper tones', () => {
    const fs = 80_000;
    const n = 16_384;
    const v = new Float64Array(n);
    const i = new Float64Array(n);

    for (let k = 0; k < n; k++) {
      const t = k / fs;
      v[k] = 230 * Math.SQRT2 * Math.sin(2 * Math.PI * 50 * t);
      i[k] =
        0.5 * Math.SQRT2 * Math.sin(2 * Math.PI * 50 * t) +     // H1
        0.3 * Math.SQRT2 * Math.sin(2 * Math.PI * 150 * t) +    // H3
        0.15 * Math.SQRT2 * Math.sin(2 * Math.PI * 1234.5 * t) +// INTER (off-bin)
        0.08 * Math.SQRT2 * Math.sin(2 * Math.PI * 30520 * t) + // CHOP
        0.05 * Math.SQRT2 * Math.sin(2 * Math.PI * 18 * t);     // SUB
    }

    const res = computeSpectralAnalysisFromArrays({
      vDisp: v,
      iDisp: i,
      vVolts: v,
      iAmps: i,
      sampleRateHz: fs,
      scope: 'viewport',
      totalBufferSamples: n,
      adcMillivolts: false,
      filtered: false,
      fundamentalMode: 50,
    });

    expect(res.peaksI.length).toBeGreaterThanOrEqual(5);
    expect(res.peaksI[0].tag).toBe('H1');
    expect(res.peaksI[1].tag).toBe('H3');

    const inter = res.peaksI.find((p) => p.tag === 'INTER');
    expect(inter).toBeDefined();
    expect(Math.abs(inter!.freqHz - 1234.5)).toBeLessThan(1.5);

    const chop = res.peaksI.find((p) => p.tag === 'CHOP');
    expect(chop).toBeDefined();
    expect(Math.abs(chop!.freqHz - 30520)).toBeLessThan(10);

    const sub = res.peaksI.find((p) => p.tag === 'SUB');
    expect(sub).toBeDefined();
    expect(Math.abs(sub!.freqHz - 18)).toBeLessThan(2);
  });

  it('analyzes RollWaveRing slices cleanly without errors', () => {
    const ring = new RollWaveRing(4);
    const fs = 10_000;
    const count = 4000; // 0.4s = 20 cycles @ 50Hz
    const vCodes = new Uint16Array(count);
    const iCodes = new Uint16Array(count);
    const vVolts = new Float64Array(count);
    const iAmps = new Float64Array(count);
    const vAdcMv = new Float64Array(count);
    const iAdcMv = new Float64Array(count);

    const vVPerV = 2.0 / 481.0;
    const iVPerA = 0.0408333333;
    const lsbV = 5.12 / 65536;

    for (let k = 0; k < count; k++) {
      const t = k / fs;
      const vv = 230 * Math.SQRT2 * Math.sin(2 * Math.PI * 50 * t);
      const ii = 0.5 * Math.SQRT2 * Math.sin(2 * Math.PI * 50 * t) + 0.25 * Math.SQRT2 * Math.sin(2 * Math.PI * 150 * t);
      const vc = Math.round(32768 + (vv * vVPerV) / lsbV);
      const ic = Math.round(32768 + (ii * iVPerA) / lsbV);
      vCodes[k] = vc;
      iCodes[k] = ic;
      vVolts[k] = vv;
      iAmps[k] = ii;
      vAdcMv[k] = (vc - 32768) * lsbV * 1000;
      iAdcMv[k] = (ic - 32768) * lsbV * 1000;
    }

    ring.append({
      id: 1,
      timestampMs: Date.now(),
      source: 'network',
      transferMs: 10,
      crcVerified: true,
      header: {
        magic: 0x50434753,
        headerBytes: 68,
        formatVersion: 2,
        sampleCount: count,
        requestedRateHz: fs,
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
        payloadCrc32: 0,
        headerCrc32: 0,
      },
      iCodes,
      vCodes,
      iAmps,
      vVolts,
      iAdcMv,
      vAdcMv,
      metrics: computeMetrics(vVolts, iAmps, vAdcMv, iAdcMv, fs),
    });

    const res = computeSpectralAnalysisFromRing({
      ring,
      startLogical: 0,
      count,
      scope: 'viewport',
      adcMillivolts: false,
      filterCfg: { ...DEFAULT_SOFT_FILTER, enabled: false },
      liveRunning: false,
      fundamentalMode: 'auto',
    });

    expect(res).not.toBeNull();
    expect(res!.fundamentalHz!).toBeCloseTo(50.0, 1);
    expect(res!.thdIPct!).toBeCloseTo(50.0, 1);
    expect(res!.peaksI[0].tag).toBe('H1');
    expect(res!.peaksI[1].tag).toBe('H3');
  });
});
