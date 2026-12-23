import { computeMetrics } from './dsp';
import {
  BinaryCaptureHeader,
  CaptureDataset,
  RollPoint,
  TransportKind,
  rangeSpanVolts,
} from './types';

export const SIGCAP_BIN_MAGIC = 0x50434753; // "SGCP" LE
export const SIGCAP_BIN_HEADER_BYTES = 68;
export const SIGCAP_CHUNK_MAGIC = 0x4b484353; // "SCHK" LE
export const SIGCAP_STREAM_CHUNK_HDR_BYTES = 16;

export interface StreamChunkHeader {
  magic: number;
  seq: number;
  sampleCount: number;
  dropped: number;
  achievedHz: number;
}

// Precomputed IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array, init = 0): number {
  let crc = (~init) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (~crc) >>> 0;
}

export function parseBinaryHeader(buf: ArrayBuffer | Uint8Array): BinaryCaptureHeader {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < SIGCAP_BIN_HEADER_BYTES) {
    throw new Error(`Binary capture truncated: ${u8.byteLength} bytes < ${SIGCAP_BIN_HEADER_BYTES}`);
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, SIGCAP_BIN_HEADER_BYTES);
  const magic = dv.getUint32(0, true);
  if (magic !== SIGCAP_BIN_MAGIC) {
    throw new Error(`Invalid SigCap magic 0x${magic.toString(16).toUpperCase()}`);
  }
  const headerBytes = dv.getUint16(4, true);
  if (headerBytes !== SIGCAP_BIN_HEADER_BYTES) {
    throw new Error(`Unsupported header size ${headerBytes}`);
  }

  const headerCrc32 = dv.getUint32(64, true);
  const calcHeaderCrc = crc32(u8.subarray(0, 64));
  if (calcHeaderCrc !== headerCrc32) {
    throw new Error(
      `Header CRC-32 mismatch (calc 0x${calcHeaderCrc.toString(16)}, rx 0x${headerCrc32.toString(16)})`,
    );
  }

  return {
    magic,
    headerBytes,
    formatVersion: dv.getUint16(6, true),
    sampleCount: dv.getUint32(8, true),
    requestedRateHz: dv.getUint32(12, true),
    achievedRateHz: dv.getUint32(16, true),
    droppedSamples: dv.getUint32(20, true),
    ivSkewNs: dv.getInt32(24, true),
    iRangeReg: dv.getUint16(28, true),
    vRangeReg: dv.getUint16(30, true),
    captureMode: dv.getUint8(32),
    calValid: (dv.getUint8(33) & 1) !== 0,
    calVersion: dv.getUint16(34, true),
    iZeroCode: dv.getFloat32(36, true),
    iVPerA: dv.getFloat32(40, true),
    iPolarity: dv.getFloat32(44, true),
    vZeroCode: dv.getFloat32(48, true),
    vVPerV: dv.getFloat32(52, true),
    vPolarity: dv.getFloat32(56, true),
    payloadCrc32: dv.getUint32(60, true),
    headerCrc32,
  };
}

function decodeSamplePairs(
  payload: Uint8Array,
  header: BinaryCaptureHeader,
  sampleCount: number,
  rateHz: number,
  meta: { id: number; source: TransportKind; transferMs: number; crcVerified: boolean },
): CaptureDataset {
  const n = sampleCount;
  const iCodes = new Uint16Array(n);
  const vCodes = new Uint16Array(n);
  const iAmps = new Float64Array(n);
  const vVolts = new Float64Array(n);
  const iAdcMv = new Float64Array(n);
  const vAdcMv = new Float64Array(n);

  const iSpan = rangeSpanVolts(header.iRangeReg);
  const vSpan = rangeSpanVolts(header.vRangeReg);
  const iLsb = iSpan / 65536;
  const vLsb = vSpan / 65536;
  const iScale = header.iVPerA !== 0 ? header.iPolarity / header.iVPerA : 0;
  const vScale = header.vVPerV !== 0 ? header.vPolarity / header.vVPerV : 0;

  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  for (let k = 0; k < n; k++) {
    const ic = dv.getUint16(k * 4, true);
    const vc = dv.getUint16(k * 4 + 2, true);
    iCodes[k] = ic;
    vCodes[k] = vc;
    const iSigV = (ic - header.iZeroCode) * iLsb;
    const vSigV = (vc - header.vZeroCode) * vLsb;
    iAdcMv[k] = (ic - 32768) * iLsb * 1000;
    vAdcMv[k] = (vc - 32768) * vLsb * 1000;
    iAmps[k] = iSigV * iScale;
    vVolts[k] = vSigV * vScale;
  }

  const metrics = computeMetrics(vVolts, iAmps, vAdcMv, iAdcMv, rateHz || 1000);

  return {
    id: meta.id,
    timestampMs: Date.now(),
    source: meta.source,
    transferMs: meta.transferMs,
    crcVerified: meta.crcVerified,
    header,
    iCodes,
    vCodes,
    iAmps,
    vVolts,
    iAdcMv,
    vAdcMv,
    metrics,
  };
}

export function buildDatasetFromBinary(
  raw: ArrayBuffer | Uint8Array,
  meta: { id: number; source: TransportKind; transferMs: number },
): CaptureDataset {
  const u8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const header = parseBinaryHeader(u8);
  const expectedPayloadBytes = header.sampleCount * 4;
  const payload = u8.subarray(SIGCAP_BIN_HEADER_BYTES);
  if (payload.byteLength !== expectedPayloadBytes) {
    throw new Error(`Payload size mismatch: got ${payload.byteLength}, expected ${expectedPayloadBytes}`);
  }

  const calcPayloadCrc = crc32(payload);
  if (calcPayloadCrc !== header.payloadCrc32) {
    throw new Error(
      `Payload CRC-32 mismatch (calc 0x${calcPayloadCrc.toString(16)}, rx 0x${header.payloadCrc32.toString(16)})`,
    );
  }

  return decodeSamplePairs(
    payload,
    header,
    header.sampleCount,
    header.achievedRateHz || header.requestedRateHz || 1000,
    { ...meta, crcVerified: true },
  );
}

export function parseStreamChunkHeader(bytes: Uint8Array, version = 2): StreamChunkHeader {
  if (bytes.byteLength < SIGCAP_STREAM_CHUNK_HDR_BYTES) {
    throw new Error(`Stream chunk header too short (${bytes.byteLength} bytes)`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, SIGCAP_STREAM_CHUNK_HDR_BYTES);
  const magic = dv.getUint32(0, true);
  if (magic !== SIGCAP_CHUNK_MAGIC) {
    throw new Error(`Invalid stream chunk magic 0x${magic.toString(16)}`);
  }
  return {
    magic,
    seq: dv.getUint32(4, true),
    sampleCount: dv.getUint16(8, true),
    // v3 moves the rate exclusively to the prologue and uses the last
    // word for a full-width count immediately before this payload.
    dropped: version === 3 ? dv.getUint32(12, true) : dv.getUint16(10, true),
    achievedHz: version === 3 ? 0 : dv.getUint32(12, true),
  };
}

/**
 * Incremental frame reassembler for GET /api/stream/continuous (handles arbitrary TCP chunk splits).
 */
export class ContinuousStreamDecoder {
  private buf = new Uint8Array(0);
  private prologue: BinaryCaptureHeader | null = null;
  private lastChunkMs = performance.now();

  push(chunk: Uint8Array, source: TransportKind = 'network'): CaptureDataset[] {
    if (chunk.byteLength === 0) return [];
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;

    const out: CaptureDataset[] = [];

    if (!this.prologue) {
      if (this.buf.byteLength < SIGCAP_BIN_HEADER_BYTES) return out;
      this.prologue = parseBinaryHeader(this.buf.subarray(0, SIGCAP_BIN_HEADER_BYTES));
      if (![1, 2, 3].includes(this.prologue.formatVersion)) {
        throw new Error(`Unsupported stream version ${this.prologue.formatVersion}`);
      }
      this.buf = this.buf.subarray(SIGCAP_BIN_HEADER_BYTES);
      this.lastChunkMs = performance.now();
    }

    while (this.buf.byteLength >= SIGCAP_STREAM_CHUNK_HDR_BYTES) {
      const chdr = parseStreamChunkHeader(this.buf, this.prologue.formatVersion);
      const frameBytes = SIGCAP_STREAM_CHUNK_HDR_BYTES + chdr.sampleCount * 4;
      if (this.buf.byteLength < frameBytes) break;

      const payload = this.buf.subarray(SIGCAP_STREAM_CHUNK_HDR_BYTES, frameBytes);
      const now = performance.now();
      const dtMs = Math.max(1, now - this.lastChunkMs);
      this.lastChunkMs = now;

      const rateHz = this.prologue.achievedRateHz || chdr.achievedHz || this.prologue.requestedRateHz || 5000;
      const chunkHeader: BinaryCaptureHeader = {
        ...this.prologue,
        sampleCount: chdr.sampleCount,
        achievedRateHz: rateHz,
        droppedSamples: chdr.dropped,
        payloadCrc32: 0,
      };
      out.push(
        decodeSamplePairs(payload, chunkHeader, chdr.sampleCount, rateHz, {
          id: chdr.seq,
          source,
          transferMs: dtMs,
          crcVerified: true,
        }),
      );
      this.buf = this.buf.subarray(frameBytes);
    }

    return out;
  }
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function decodeBase64Frame(
  text: string,
  meta: { id: number; source: TransportKind; transferMs: number },
): CaptureDataset {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());
  const start = lines.indexOf('BEGIN_SIGCAP_B64');
  const end = start >= 0 ? lines.indexOf('END_SIGCAP_B64', start + 1) : -1;
  if (start < 0 || end < 0) {
    throw new Error('Missing BEGIN_SIGCAP_B64 / END_SIGCAP_B64 frame markers');
  }

  let hdrBytes: Uint8Array | null = null;
  const chunks: Uint8Array[] = [];
  let payloadLen = 0;

  for (let i = start + 1; i < end; i++) {
    const ln = lines[i];
    if (ln.startsWith('HDR:')) {
      hdrBytes = b64ToBytes(ln.slice(4));
    } else if (ln.startsWith('D:')) {
      const c = b64ToBytes(ln.slice(2));
      chunks.push(c);
      payloadLen += c.byteLength;
    }
  }

  if (!hdrBytes || hdrBytes.byteLength !== SIGCAP_BIN_HEADER_BYTES) {
    throw new Error('Missing or invalid HDR: line in base64 capture');
  }

  const combined = new Uint8Array(hdrBytes.byteLength + payloadLen);
  combined.set(hdrBytes, 0);
  let off = hdrBytes.byteLength;
  for (const c of chunks) {
    combined.set(c, off);
    off += c.byteLength;
  }

  return buildDatasetFromBinary(combined, meta);
}

export function datasetToCsv(ds: CaptureDataset): string {
  const h = ds.header;
  const lines: string[] = [
    `# SigCap REV A capture_id=${ds.id} source=${ds.source} samples=${h.sampleCount} req_hz=${h.requestedRateHz} ach_hz=${h.achievedRateHz} dropped=${h.droppedSamples} skew_ns=${h.ivSkewNs} crc32=0x${h.payloadCrc32.toString(16).toUpperCase()}`,
    'index,time_us,i_code,v_code,i_amps,v_volts,power_watts',
  ];
  const fs = h.achievedRateHz || h.requestedRateHz || 1000;
  for (let i = 0; i < h.sampleCount; i++) {
    const tUs = (i / fs) * 1e6;
    const p = ds.vVolts[i] * ds.iAmps[i];
    lines.push(
      `${i},${tUs.toFixed(2)},${ds.iCodes[i]},${ds.vCodes[i]},${ds.iAmps[i].toFixed(6)},${ds.vVolts[i].toFixed(4)},${p.toFixed(4)}`,
    );
  }
  return lines.join('\n') + '\n';
}

export function rollHistoryToCsv(points: RollPoint[]): string {
  const totalDropped = points.reduce((acc, p) => acc + (p.droppedSamples || 0), 0);
  const lines: string[] = [
    `# SigCap REV A rolling_log points=${points.length} total_dropped=${totalDropped}`,
    'timestamp_iso,rel_time_s,v_rms,i_rms,real_power_w,apparent_va,power_factor,freq_hz,v_adc_mv,i_adc_mv,v_noise_uv,i_noise_uv,rtt_ms,dropped_samples',
  ];
  const t0 = points[0]?.tMs ?? Date.now();
  for (const p of points) {
    lines.push(
      `${new Date(p.tMs).toISOString()},${((p.tMs - t0) / 1000).toFixed(3)},${p.vRms.toFixed(4)},${p.iRms.toFixed(6)},${p.realPowerW.toFixed(4)},${p.apparentPowerVa.toFixed(4)},${p.powerFactor.toFixed(4)},${p.estFreqHz !== null ? p.estFreqHz.toFixed(3) : ''},${p.vAdcMeanMv.toFixed(4)},${p.iAdcMeanMv.toFixed(4)},${p.vAdcNoiseUv.toFixed(2)},${p.iAdcNoiseUv.toFixed(2)},${p.transferMs.toFixed(1)},${p.droppedSamples ?? 0}`,
    );
  }
  return lines.join('\n') + '\n';
}
