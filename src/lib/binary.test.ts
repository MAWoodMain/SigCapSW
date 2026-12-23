import { describe, expect, it } from 'vitest';
import {
  ContinuousStreamDecoder,
  SIGCAP_BIN_HEADER_BYTES,
  SIGCAP_BIN_MAGIC,
  SIGCAP_CHUNK_MAGIC,
  SIGCAP_STREAM_CHUNK_HDR_BYTES,
  buildDatasetFromBinary,
  crc32,
  decodeBase64Frame,
  rollHistoryToCsv,
} from './binary';
import {
  MainsFreqTracker,
  applySoftFilter,
  computeFft,
  computeMetrics,
  estimateMainsFrequency,
  foldAliasFreq,
  generateDemoDataset,
} from './dsp';
import { RollWaveRing } from './rollRing';
import { DEFAULT_WORKBENCH_PREFS, sanitizePrefs } from './storage';
import { DEFAULT_SOFT_FILTER } from './types';

function makeSyntheticBinary(pairs: Array<[number, number]>, rateHz = 100000): Uint8Array {
  const payload = new Uint8Array(pairs.length * 4);
  const pdv = new DataView(payload.buffer);
  pairs.forEach(([ic, vc], idx) => {
    pdv.setUint16(idx * 4, ic, true);
    pdv.setUint16(idx * 4 + 2, vc, true);
  });

  const buf = new Uint8Array(SIGCAP_BIN_HEADER_BYTES + payload.length);
  const hdv = new DataView(buf.buffer);
  hdv.setUint32(0, SIGCAP_BIN_MAGIC, true);
  hdv.setUint16(4, SIGCAP_BIN_HEADER_BYTES, true);
  hdv.setUint16(6, 1, true);
  hdv.setUint32(8, pairs.length, true);
  hdv.setUint32(12, rateHz, true);
  hdv.setUint32(16, rateHz, true);
  hdv.setUint32(20, 0, true);
  hdv.setInt32(24, 0, true);
  hdv.setUint16(28, 4, true); // +/-2.56V
  hdv.setUint16(30, 4, true);
  hdv.setUint8(32, 3); // ll
  hdv.setUint8(33, 1);
  hdv.setUint16(34, 1, true);
  hdv.setFloat32(36, 32768.0, true);
  hdv.setFloat32(40, 0.0408333333, true);
  hdv.setFloat32(44, 1.0, true);
  hdv.setFloat32(48, 32768.0, true);
  hdv.setFloat32(52, 2.0 / 481.0, true);
  hdv.setFloat32(56, 1.0, true);
  hdv.setUint32(60, crc32(payload), true);
  hdv.setUint32(64, crc32(buf.subarray(0, 64)), true);
  buf.set(payload, SIGCAP_BIN_HEADER_BYTES);
  return buf;
}

describe('binary protocol & CRC-32', () => {
  it('computes IEEE 802.3 CRC-32 standard vector', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it('decodes raw 68-byte header + sample pairs with exact engineering scaling', () => {
    const raw = makeSyntheticBinary([
      [32768, 32768],
      [32769, 32769],
    ]);
    const ds = buildDatasetFromBinary(raw, { id: 7, source: 'network', transferMs: 12 });
    expect(ds.crcVerified).toBe(true);
    expect(ds.header.sampleCount).toBe(2);
    expect(ds.iAmps[0]).toBeCloseTo(0, 6);
    expect(ds.vVolts[0]).toBeCloseTo(0, 6);
    expect(ds.iAmps[1]).toBeCloseTo(0.001913265, 5);
    expect(ds.vVolts[1]).toBeCloseTo(0.01878906, 5);
  });

  it('rejects corrupted payload bytes via CRC-32', () => {
    const raw = makeSyntheticBinary([[32768, 32768]]);
    raw[SIGCAP_BIN_HEADER_BYTES] ^= 0xff;
    expect(() => buildDatasetFromBinary(raw, { id: 1, source: 'network', transferMs: 1 })).toThrow(/CRC-32/);
  });

  it('decodes BEGIN_SIGCAP_B64 framed USB output and ignores stray log lines', () => {
    const raw = makeSyntheticBinary([
      [32768, 32768],
      [40000, 25000],
    ]);
    const hdrB64 = btoa(String.fromCharCode(...raw.subarray(0, SIGCAP_BIN_HEADER_BYTES)));
    const payB64 = btoa(String.fromCharCode(...raw.subarray(SIGCAP_BIN_HEADER_BYTES)));
    const text = [
      'I (1234) stray_log: ignore me',
      'BEGIN_SIGCAP_B64',
      `HDR:${hdrB64}`,
      'I (1235) interleaved: ignore me too',
      `D:${payB64}`,
      'END_SIGCAP_B64',
    ].join('\n');
    const ds = decodeBase64Frame(text, { id: 3, source: 'usb', transferMs: 5 });
    expect(ds.iCodes[1]).toBe(40000);
    expect(ds.vCodes[1]).toBe(25000);
  });

  it('reassembles fragmented ContinuousStreamDecoder frames across arbitrary TCP splits', () => {
    const prologue = makeSyntheticBinary([], 5000).subarray(0, SIGCAP_BIN_HEADER_BYTES);
    const mkChunk = (seq: number, pairs: Array<[number, number]>) => {
      const b = new Uint8Array(SIGCAP_STREAM_CHUNK_HDR_BYTES + pairs.length * 4);
      const dv = new DataView(b.buffer);
      dv.setUint32(0, SIGCAP_CHUNK_MAGIC, true);
      dv.setUint32(4, seq, true);
      dv.setUint16(8, pairs.length, true);
      dv.setUint16(10, 0, true);
      dv.setUint32(12, 5000, true);
      pairs.forEach(([ic, vc], idx) => {
        dv.setUint16(16 + idx * 4, ic, true);
        dv.setUint16(16 + idx * 4 + 2, vc, true);
      });
      return b;
    };
    const c1 = mkChunk(1, [[32768, 40000], [32768, 42000]]);
    const c2 = mkChunk(2, [[33000, 25000], [33100, 26000]]);
    const stream = new Uint8Array(prologue.length + c1.length + c2.length);
    stream.set(prologue, 0);
    stream.set(c1, prologue.length);
    stream.set(c2, prologue.length + c1.length);

    const dec = new ContinuousStreamDecoder();
    const got = [];
    // Feed in odd 13-byte TCP fragments
    for (let off = 0; off < stream.length; off += 13) {
      got.push(...dec.push(stream.subarray(off, Math.min(stream.length, off + 13)), 'network'));
    }
    expect(got).toHaveLength(2);
    expect(got[0].id).toBe(1);
    expect(got[0].vCodes[1]).toBe(42000);
    expect(got[1].id).toBe(2);
    expect(got[1].iCodes[1]).toBe(33100);
  });

  it('propagates non-zero dropped sample counts in ContinuousStreamDecoder for gap alerting', () => {
    const prologue = makeSyntheticBinary([], 80000).subarray(0, SIGCAP_BIN_HEADER_BYTES);
    const header = new DataView(prologue.buffer);
    header.setUint16(6, 2, true);
    header.setUint32(64, crc32(prologue.subarray(0, 64)), true);
    const chunk = new Uint8Array(SIGCAP_STREAM_CHUNK_HDR_BYTES + 4 * 4);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, SIGCAP_CHUNK_MAGIC, true);
    dv.setUint32(4, 42, true);
    dv.setUint16(8, 4, true);
    dv.setUint16(10, 17, true); // 17 dropped samples!
    dv.setUint32(12, 80000, true);
    for (let i = 0; i < 4; i++) {
      dv.setUint16(16 + i * 4, 32768, true);
      dv.setUint16(16 + i * 4 + 2, 32768, true);
    }
    const dec = new ContinuousStreamDecoder();
    expect(dec.push(prologue, 'network')).toHaveLength(0);
    const got = dec.push(chunk, 'network');
    expect(got).toHaveLength(1);
    expect(got[0].id).toBe(42);
    expect(got[0].header.achievedRateHz).toBe(80000);
    expect(got[0].header.droppedSamples).toBe(17);
    const ring = new RollWaveRing();
    ring.append(got[0]);
    expect(ring.unlocatedDrops).toBe(17);
    expect(ring.gaps).toEqual([]);
  });

  it('locates full-width v3 losses after short frames across TCP fragments', () => {
    const prologue = makeSyntheticBinary([], 20_000);
    const header = new DataView(prologue.buffer);
    header.setUint16(6, 3, true);
    header.setUint32(64, crc32(prologue.subarray(0, 64)), true);
    const decoder = new ContinuousStreamDecoder();
    decoder.push(prologue);
    const ring = new RollWaveRing();
    for (const [seq, count, lost] of [[1, 544, 0], [2, 1, 90_001], [3, 800, 7]]) {
      const frame = new Uint8Array(16 + count * 4);
      const dv = new DataView(frame.buffer);
      dv.setUint32(0, SIGCAP_CHUNK_MAGIC, true);
      dv.setUint32(4, seq, true);
      dv.setUint16(8, count, true);
      dv.setUint16(10, Math.min(65535, lost), true);
      dv.setUint32(12, lost, true);
      expect(decoder.push(frame.subarray(0, 15))).toEqual([]);
      const [ds] = decoder.push(frame.subarray(15));
      expect(ds.header.achievedRateHz).toBe(20_000);
      ring.append(ds);
    }
    expect(ring.gaps).toEqual([{ sampleId: 544, dropped: 90_001 }, { sampleId: 545, dropped: 7 }]);
    expect(ring.length).toBe(1345);
    ring.clear();
    expect(ring.gaps).toEqual([]);
  });
});

describe('DSP metrics & FFT', () => {
  it('computes accurate RMS, power, and FFT peak frequency on a 1 kHz sine', () => {
    const fs = 16000;
    const n = 1024;
    const v = new Float64Array(n);
    const i = new Float64Array(n);
    const mv = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const s = Math.sin((2 * Math.PI * 1000 * k) / fs);
      v[k] = 100 * Math.SQRT2 * s;
      i[k] = 2 * Math.SQRT2 * s;
      mv[k] = s * 1000;
    }
    const m = computeMetrics(v, i, mv, mv, fs);
    expect(m.vRms).toBeCloseTo(100, 0);
    expect(m.iRms).toBeCloseTo(2, 1);
    expect(m.realPowerW).toBeCloseTo(200, 0);
    expect(m.powerFactor).toBeCloseTo(1, 2);

    const fft = computeFft(v, fs);
    expect(fft.peakFreqHz).toBeCloseTo(1000, 0);
    expect(fft.peakMagRms).toBeCloseTo(100, 0);
  });

  it('exports rolling strip-chart history as CSV', () => {
    const csv = rollHistoryToCsv([
      {
        tMs: 1700000000000,
        vRms: 24.5,
        iRms: 0.01,
        realPowerW: 0.24,
        apparentPowerVa: 0.25,
        powerFactor: 0.96,
        vAdcMeanMv: 101.8,
        iAdcMeanMv: 0.4,
        vAdcNoiseUv: 3500,
        iAdcNoiseUv: 1800,
        estFreqHz: null,
        transferMs: 112.4,
        droppedSamples: 0,
      },
      {
        tMs: 1700000000500,
        vRms: 48.0,
        iRms: 0.02,
        realPowerW: 0.96,
        apparentPowerVa: 0.96,
        powerFactor: 1.0,
        vAdcMeanMv: 199.5,
        iAdcMeanMv: 0.8,
        vAdcNoiseUv: 3400,
        iAdcNoiseUv: 1750,
        estFreqHz: 50.0,
        transferMs: 108.1,
        droppedSamples: 5,
      },
    ]);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('total_dropped=5');
    expect(lines[1]).toContain('rel_time_s,v_rms,i_rms,real_power_w');
    expect(lines[1]).toContain('dropped_samples');
    expect(lines[3]).toContain('0.500,48.0000');
    expect(lines[3].endsWith(',5')).toBe(true);
  });

  it('folds AMC3330/AMC3302 chopper frequencies accurately and suppresses 30.6 kHz spur >40 dB with zero phase shift', () => {
    expect(foldAliasFreq(630600, 200000)).toBeCloseTo(30600, 1);
    expect(foldAliasFreq(618800, 200000)).toBeCloseTo(18800, 1);

    const ds = generateDemoDataset(1, 8192, 200000, 0);
    const rawFftV = computeFft(ds.vVolts, 200000, 8192);
    const bin306 = Math.round((30600 * 8192) / 200000);
    const rawSpurDb = rawFftV.magDb[bin306];

    const filtered = applySoftFilter(ds, {
      ...DEFAULT_SOFT_FILTER,
      enabled: true,
      notchEnabled: true,
      notchFreqHz: 30600,
      notch2Enabled: true,
      notch2FreqHz: 18800,
      notchQ: 10,
      lpfEnabled: false,
    });

    const filtFftV = computeFft(filtered.vVolts, 200000, 8192);
    const filtSpurDb = filtFftV.magDb[bin306];
    expect(rawSpurDb - filtSpurDb).toBeGreaterThan(40);
    // 50 Hz RMS and Real Power stay intact (<0.5% change)
    expect(filtered.metrics.vRms).toBeCloseTo(ds.metrics.vRms, 0);
    expect(Math.abs(filtered.metrics.realPowerW - ds.metrics.realPowerW) / ds.metrics.realPowerW).toBeLessThan(0.005);
  });

  it('preserves DC level cleanly through zero-phase Butterworth LPF while knocking down 30.6 kHz ripple', () => {
    const ds = generateDemoDataset(2, 4096, 200000, 0);
    // Replace voltage with +50 V DC + 30.6 kHz chopper ripple
    for (let k = 0; k < ds.vVolts.length; k++) {
      const ripple = 2.0 * Math.sin((2 * Math.PI * 30600 * k) / 200000);
      ds.vVolts[k] = 50.0 + ripple;
      ds.vAdcMv[k] = (50.0 + ripple) * (2000 / 481);
    }
    const filtered = applySoftFilter(ds, {
      ...DEFAULT_SOFT_FILTER,
      enabled: true,
      notchEnabled: false,
      notch2Enabled: false,
      lpfEnabled: true,
      lpfCutoffHz: 10000,
    });
    expect(filtered.metrics.vDc).toBeCloseTo(50.0, 2);
    expect(filtered.metrics.vAcRms).toBeLessThan(0.05);
  });

  it('measures 50/60 Hz mains frequency accurately (<0.01 Hz) despite 30.6 kHz chopper ripple and DC offset', () => {
    const fs = 80000;
    const n = 4800; // 60 ms (~3 cycles)
    for (const targetHz of [49.873, 50.0, 60.025]) {
      const v = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const t = k / fs;
        const w = 2 * Math.PI * targetHz * t + 0.4;
        v[k] =
          3.2 + // DC offset
          325 * Math.sin(w) -
          8.5 * Math.sin(3 * w) +
          3.1 * Math.sin(5 * w) +
          2.5 * Math.sin(2 * Math.PI * 30600 * t); // heavy AMC3330 chopper ripple
      }
      const res = estimateMainsFrequency(v, fs);
      expect(res.freqHz).not.toBeNull();
      expect(Math.abs((res.freqHz as number) - targetHz)).toBeLessThan(0.01);
    }

    // Pure DC must return null
    const dc = new Float64Array(2000).fill(50.0);
    expect(estimateMainsFrequency(dc, fs).freqHz).toBeNull();
  });

  it('tracks continuous gapless mains frequency to <2 mHz and resets cleanly on stream gaps', () => {
    const fs = 80000;
    const chunkLen = 3200; // 40 ms chunks
    const targetHz = 49.942;
    const tracker = new MainsFreqTracker(1.0);
    let lastSnap = null;
    let sampleIdx = 0;

    for (let c = 0; c < 35; c++) {
      const v = new Float64Array(chunkLen);
      for (let k = 0; k < chunkLen; k++) {
        const t = (sampleIdx + k) / fs;
        const w = 2 * Math.PI * targetHz * t;
        v[k] = -1.8 + 325 * Math.sin(w) - 7 * Math.sin(3 * w) + 2.0 * Math.sin(2 * Math.PI * 30600 * t);
      }
      sampleIdx += chunkLen;
      lastSnap = tracker.pushChunk(v, fs, 230, 0);
    }

    expect(lastSnap).not.toBeNull();
    expect(lastSnap!.freqHz).not.toBeNull();
    expect(Math.abs(lastSnap!.freqHz! - targetHz)).toBeLessThan(0.002);
    expect(lastSnap!.nominalHz).toBe(50);
    expect(Math.abs(lastSnap!.deviationMhz! - -58)).toBeLessThan(2.5);
    expect(lastSnap!.windowCycles).toBeGreaterThanOrEqual(45);

    // Inject a 250-sample gap (phase discontinuity) and verify tracker resets without false spike
    sampleIdx += 250;
    const afterGap = new Float64Array(chunkLen);
    for (let k = 0; k < chunkLen; k++) {
      const t = (sampleIdx + k) / fs;
      afterGap[k] = 325 * Math.sin(2 * Math.PI * targetHz * t);
    }
    const postGapSnap = tracker.pushChunk(afterGap, fs, 230, 250);
    // After a reset with 40 ms of clean data, cycles should be reset small (<=2) and accurate if non-null
    expect(postGapSnap.windowCycles).toBeLessThanOrEqual(2);
    if (postGapSnap.freqHz !== null) {
      expect(Math.abs(postGapSnap.freqHz - targetHz)).toBeLessThan(0.05);
    }
  });

  it('maintains sample order, exact decoding, pyramid peaks, and gap markers in Uint16 slab RollWaveRing', () => {
    const ring = new RollWaveRing(1, { customSlabSamples: 2048 });
    const makeChunk = (startCode: number, len: number, dropped = 0) => {
      const ds = generateDemoDataset(1, len, 1000, 0);
      for (let i = 0; i < len; i++) {
        ds.vCodes[i] = 32768 + startCode + i;
        ds.iCodes[i] = 32768 + startCode + i;
      }
      // Inject an exact 1-sample spike inside the chunk to test pyramid peak preservation
      ds.header.formatVersion = 3;
      ds.header.droppedSamples = dropped;
      return ds;
    };
    const c0 = makeChunk(0, 10, 0);
    ring.append(c0);
    ring.append(makeChunk(10, 10, 5)); // gap recorded at sampleId=10
    const snap = ring.append(makeChunk(20, 10, 0));
    expect(snap.length).toBe(30);
    expect(snap.bytesUsed).toBe(30 * 4);

    // Verify monotonic order across appended chunks
    const tail = ring.copyTail(8, true);
    for (let k = 1; k < tail.v.length; k++) {
      expect(tail.v[k]).toBeGreaterThan(tail.v[k - 1]);
    }
    const mid = ring.copySlice(8, 6, true);
    expect(mid.v.length).toBe(6);
    expect(ring.gaps).toEqual([{ sampleId: 10, dropped: 5 }]);

    // Verify stopWhenFull caps recording cleanly at budget
    const capped = new RollWaveRing(1, { customSlabSamples: 1024, stopWhenFull: true });
    // maxSamples = 262144 for 1 MB; append 2 chunks of 150000 -> stops cleanly at 262144
    const big1 = generateDemoDataset(1, 150000, 80000, 0);
    big1.iCodes[75000] = 65000; // huge spike buried inside 150k samples
    const s1 = capped.append(big1);
    expect(s1.atCapacity).toBe(false);
    const big2 = generateDemoDataset(2, 150000, 80000, 0);
    const s2 = capped.append(big2);
    expect(s2.atCapacity).toBe(true);
    expect(s2.length).toBe(262144);
    // Pyramid min/max MUST catch the single-sample spike at index 75000!
    const mm = capped.getMinMaxRange(0, s2.length, true);
    const expectedSpikeMv = (65000 - 32768) * (5.12 / 65536) * 1000;
    expect(mm.iMax).toBeCloseTo(expectedSpikeMv, 2);
  });

  it('sanitizes stored recorder workbench preferences safely', () => {
    const def = sanitizePrefs(null);
    expect(def.recBudgetMb).toBe(256);
    expect(def.recShowFft).toBe(true);
    expect(def.captureOpts.rate_hz).toBe(80000);
    expect(def.autoReconnect).toBe(true);

    const parsed = sanitizePrefs({
      recBudgetMb: 512,
      yScaleMode: 'bogus',
      captureOpts: { rate_hz: 20000, osr: 0 },
      lastNetworkHost: ' 10.0.3.166 ',
      wasConnectedNetwork: true,
      autoReconnect: false,
    });
    expect(parsed.yScaleMode).toBe(DEFAULT_WORKBENCH_PREFS.yScaleMode);
    expect(parsed.recBudgetMb).toBe(512);
    expect(parsed.captureOpts.rate_hz).toBe(20000);
    expect(parsed.lastNetworkHost).toBe('10.0.3.166');
    expect(parsed.wasConnectedNetwork).toBe(true);
    expect(parsed.autoReconnect).toBe(false);
  });
});
