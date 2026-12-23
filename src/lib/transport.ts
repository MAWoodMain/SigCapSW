import { buildDatasetFromBinary, ContinuousStreamDecoder, decodeBase64Frame } from './binary';
import { generateDemoDataset } from './dsp';
import {
  AdcRegsResponse,
  CalibrationData,
  CaptureDataset,
  CaptureOptions,
  DeviceStatus,
  SelftestSummary,
  TelemetryConfig,
  TransportKind,
  WifiConfigPayload,
  WifiNetwork,
  WifiStatus,
} from './types';

export interface ContinuousStreamOptions {
  rate_hz: number;
  chunk: number;
  sclk_hz: number;
  osr?: number;
}

export class ContinuousStreamUnsupportedError extends Error {
  constructor() {
    super('Device firmware does not support /api/stream/continuous (requires SigCapFW v0.4.0+)');
    this.name = 'ContinuousStreamUnsupportedError';
  }
}

export interface SigCapTransport {
  readonly kind: TransportKind;
  readonly label: string;
  disconnect(): Promise<void>;
  getStatus(): Promise<DeviceStatus>;
  getTelemetry(): Promise<TelemetryConfig>;
  setTelemetry(enabled: boolean): Promise<TelemetryConfig>;
  getWifi(): Promise<WifiStatus>;
  scanWifi(): Promise<WifiNetwork[]>;
  setWifi(cfg: WifiConfigPayload): Promise<WifiStatus>;
  clearWifi(): Promise<WifiStatus>;
  startWifiAp(ssid?: string, password?: string): Promise<WifiStatus>;
  stopWifi(): Promise<WifiStatus>;
  getAdcRegs(): Promise<AdcRegsResponse>;
  setAdcConfig(opts: {
    i_range?: number;
    v_range?: number;
    reset_defaults?: boolean;
    clear_alarms?: boolean;
  }): Promise<AdcRegsResponse>;
  runAdcTestPat(): Promise<{ ok: boolean; current_ok: boolean; voltage_ok: boolean }>;
  getCal(): Promise<CalibrationData>;
  updateCal(payload: Record<string, unknown>): Promise<CalibrationData>;
  capture(opts: CaptureOptions): Promise<CaptureDataset>;
  streamContinuous?(
    opts: ContinuousStreamOptions,
    onChunk: (ds: CaptureDataset) => void,
    signal: AbortSignal,
  ): Promise<void>;
  runSelftest(): Promise<SelftestSummary>;
  reboot(): Promise<void>;
  sendRaw?(cmd: string): Promise<string>;
}

// Minimal WebSerial DOM typings so strict TS compiles without external @types/w3c-web-serial
interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }): Promise<SerialPortLike>;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * Native USB Serial/JTAG transport using Chrome/Edge WebSerial API (VID 0x303A, PID 0x1001).
 */
export class WebSerialTransport implements SigCapTransport {
  readonly kind: TransportKind = 'usb';
  readonly label: string;

  private port: SerialPortLike;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private rxBuf = '';
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private onLine?: (line: string) => void;
  private onDisconnect?: () => void;
  private waiters: Array<{ check: () => void }> = [];
  private captureSeq = 0;

  private constructor(port: SerialPortLike, label: string, onLine?: (line: string) => void, onDisconnect?: () => void) {
    this.port = port;
    this.label = label;
    this.onLine = onLine;
    this.onDisconnect = onDisconnect;
  }

  static async connect(
    opts: { allPorts?: boolean; onLine?: (line: string) => void; onDisconnect?: () => void } = {},
  ): Promise<WebSerialTransport> {
    if (!isWebSerialSupported()) {
      throw new Error('WebSerial is not supported in this browser. Use Chrome or Edge over HTTPS / localhost.');
    }
    const navSerial = (navigator as unknown as { serial: NavigatorSerialLike }).serial;
    const port = await navSerial.requestPort(
      opts.allPorts ? {} : { filters: [{ usbVendorId: 0x303a, usbProductId: 0x1001 }] },
    );
    await port.open({ baudRate: 115200 });
    try {
      await port.setSignals?.({ dataTerminalReady: false, requestToSend: false });
    } catch {
      // Ignore if platform does not expose DTR/RTS signals
    }

    const info = port.getInfo?.();
    const label =
      info?.usbVendorId !== undefined
        ? `USB ${info.usbVendorId.toString(16).padStart(4, '0')}:${(info.usbProductId ?? 0).toString(16).padStart(4, '0')}`
        : 'USB Serial';

    const transport = new WebSerialTransport(port, label, opts.onLine, opts.onDisconnect);
    transport.startReadLoop();
    await transport.syncPrompt();
    try {
      await transport.execJson('api log quiet', 4000);
    } catch {
      // Non-fatal if older firmware lacks api log
    }
    return transport;
  }

  private startReadLoop(): void {
    if (!this.port.readable || !this.port.writable) {
      throw new Error('Serial port streams unavailable');
    }
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();

    const decoder = new TextDecoder();
    let lineCarry = '';

    (async () => {
      try {
        while (!this.closed && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length > 0) {
            const chunk = decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            this.rxBuf += chunk;
            if (this.onLine) {
              lineCarry += chunk;
              const parts = lineCarry.split('\n');
              lineCarry = parts.pop() ?? '';
              for (const p of parts) {
                if (p.trim()) this.onLine(p);
              }
            }
            for (const w of [...this.waiters]) w.check();
          }
        }
      } catch {
        // Port unplugged or closed
      } finally {
        if (!this.closed) {
          this.closed = true;
          this.onDisconnect?.();
        }
      }
    })();
  }

  private async writeLine(cmd: string): Promise<void> {
    if (this.closed || !this.writer) throw new Error('USB serial disconnected');
    // Single LF (\n) avoids double-prompting esp_console in dumb mode
    const bytes = new TextEncoder().encode(cmd.trim() + '\n');
    await this.writer.write(bytes);
  }

  private waitFor(predicate: (buf: string) => boolean, timeoutMs: number, label: string): Promise<string> {
    return new Promise((resolve, reject) => {
      if (predicate(this.rxBuf)) {
        resolve(this.rxBuf);
        return;
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`USB timeout waiting for ${label}`));
      }, timeoutMs);

      const waiter = {
        check: () => {
          if (predicate(this.rxBuf)) {
            clearTimeout(timer);
            this.waiters = this.waiters.filter((w) => w !== waiter);
            resolve(this.rxBuf);
          }
        },
      };
      this.waiters.push(waiter);
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async syncPrompt(): Promise<void> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      this.rxBuf = '';
      await this.writeLine('');
      try {
        await this.waitFor((b) => b.includes('sigcap>'), 650, 'sigcap> prompt');
        await new Promise((r) => setTimeout(r, 80));
        this.rxBuf = '';
        return;
      } catch {
        // Retry until boot finishes
      }
    }
    throw new Error('No response from SigCap USB console (expected "sigcap>" prompt)');
  }

  private execJson<T>(cmd: string, timeoutMs = 15000): Promise<T> {
    return this.enqueue(async () => {
      this.rxBuf = '';
      await this.writeLine(cmd);
      const text = await this.waitFor(
        (b) => b.includes('BEGIN_JSON\n') && b.includes('\nEND_JSON'),
        timeoutMs,
        cmd,
      );
      const start = text.indexOf('BEGIN_JSON\n');
      const end = text.indexOf('\nEND_JSON', start);
      const payload = text.slice(start + 'BEGIN_JSON\n'.length, end).trim();
      this.rxBuf = '';
      const parsed = JSON.parse(payload) as T & { ok?: boolean; error?: string; message?: string };
      if (parsed && parsed.ok === false) {
        throw new Error(parsed.message || parsed.error || `Command failed: ${cmd}`);
      }
      return parsed;
    });
  }

  async sendRaw(cmd: string): Promise<string> {
    return this.enqueue(async () => {
      this.rxBuf = '';
      await this.writeLine(cmd);
      const text = await this.waitFor((b) => b.trimEnd().endsWith('sigcap>'), 15000, cmd);
      this.rxBuf = '';
      return text;
    });
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    try {
      await this.reader?.cancel();
    } catch { /* ignore */ }
    try {
      this.reader?.releaseLock();
    } catch { /* ignore */ }
    try {
      this.writer?.releaseLock();
    } catch { /* ignore */ }
    try {
      await this.port.close();
    } catch { /* ignore */ }
    this.reader = null;
    this.writer = null;
  }

  getStatus(): Promise<DeviceStatus> {
    return this.execJson<DeviceStatus>('api status', 6000);
  }

  getTelemetry(): Promise<TelemetryConfig> {
    return this.execJson<TelemetryConfig>('api telemetry get', 6000);
  }

  setTelemetry(enabled: boolean): Promise<TelemetryConfig> {
    return this.execJson<TelemetryConfig>(enabled ? 'api telemetry on' : 'api telemetry off', 6000);
  }

  getWifi(): Promise<WifiStatus> {
    return this.execJson<WifiStatus>('api wifi get', 6000);
  }

  async scanWifi(): Promise<WifiNetwork[]> {
    const r = await this.execJson<{ ok: boolean; networks: WifiNetwork[] }>('api wifi scan', 20000);
    return r.networks ?? [];
  }

  setWifi(cfg: WifiConfigPayload): Promise<WifiStatus> {
    const b64 = utf8ToBase64(JSON.stringify(cfg));
    return this.execJson<WifiStatus>(`api wifi b64 ${b64}`, 22000);
  }

  clearWifi(): Promise<WifiStatus> {
    return this.execJson<WifiStatus>('api wifi clear', 8000);
  }

  startWifiAp(ssid?: string, password?: string): Promise<WifiStatus> {
    const parts = ['api wifi ap'];
    if (ssid) parts.push(ssid);
    if (password) parts.push(password);
    return this.execJson<WifiStatus>(parts.join(' '), 12000);
  }

  stopWifi(): Promise<WifiStatus> {
    return this.execJson<WifiStatus>('api wifi off', 8000);
  }

  getAdcRegs(): Promise<AdcRegsResponse> {
    return this.execJson<AdcRegsResponse>('api adc regs', 8000);
  }

  async setAdcConfig(opts: {
    i_range?: number;
    v_range?: number;
    reset_defaults?: boolean;
    clear_alarms?: boolean;
  }): Promise<AdcRegsResponse> {
    if (opts.reset_defaults) {
      await this.sendRaw('adc init');
      return this.getAdcRegs();
    }
    if (opts.clear_alarms && opts.i_range === undefined && opts.v_range === undefined) {
      return this.execJson<AdcRegsResponse>('api adc clear_alarms', 8000);
    }
    const ir = opts.i_range ?? 4;
    const vr = opts.v_range ?? 4;
    const res = await this.execJson<AdcRegsResponse>(`api adc config ${ir} ${vr}`, 8000);
    if (opts.clear_alarms) {
      return this.execJson<AdcRegsResponse>('api adc clear_alarms', 8000);
    }
    return res;
  }

  runAdcTestPat(): Promise<{ ok: boolean; current_ok: boolean; voltage_ok: boolean }> {
    return this.execJson('api adc testpat', 15000);
  }

  getCal(): Promise<CalibrationData> {
    return this.execJson<CalibrationData>('api cal get', 6000);
  }

  updateCal(payload: Record<string, unknown>): Promise<CalibrationData> {
    const action = String(payload.action ?? 'get');
    if (action === 'zero') {
      const ch = String(payload.channel ?? 'both');
      return this.execJson<CalibrationData>(`api cal zero ${ch}`, 12000);
    }
    if (action === 'reset') {
      return this.execJson<CalibrationData>('api cal reset', 8000);
    }
    if (action === 'scale') {
      const ch = String(payload.channel ?? 'i');
      const ref = Number(payload.ref_rms ?? 1);
      return this.sendRaw(`cal scale ${ch} ${ref}`).then(() => this.getCal());
    }
    return this.getCal();
  }

  capture(opts: CaptureOptions): Promise<CaptureDataset> {
    return this.enqueue(async () => {
      const t0 = performance.now();
      const sclkMhz = (opts.sclk_hz / 1e6).toFixed(2);
      const cmd = `api capture -n ${opts.count} -r ${opts.rate_hz} -m ${opts.mode} -s ${sclkMhz} -f b64`;
      this.rxBuf = '';
      await this.writeLine(cmd);
      const text = await this.waitFor(
        (b) => b.includes('BEGIN_SIGCAP_B64\n') && b.includes('\nEND_SIGCAP_B64'),
        Math.max(25000, opts.count * 2),
        'binary capture frame',
      );
      this.rxBuf = '';
      this.captureSeq += 1;
      return decodeBase64Frame(text, {
        id: this.captureSeq,
        source: 'usb',
        transferMs: performance.now() - t0,
      });
    });
  }

  runSelftest(): Promise<SelftestSummary> {
    return this.execJson<SelftestSummary>('api selftest', 45000);
  }

  async reboot(): Promise<void> {
    await this.writeLine('reboot');
    await this.disconnect();
  }
}

/**
 * Local Network Access HTTP REST + raw binary transport (`http://<ip>` or `http://sigcap-xxxx.local`).
 */
export class HttpNetworkTransport implements SigCapTransport {
  readonly kind: TransportKind = 'network';
  readonly label: string;
  readonly baseUrl: string;
  private streamSupported = true;
  private continuousSupported = true;
  private localSeq = 0;

  constructor(hostOrUrl: string) {
    let cleaned = hostOrUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) {
      cleaned = `http://${cleaned}`;
    }
    this.baseUrl = cleaned;
    this.label = cleaned.replace(/^https?:\/\//i, '');
  }

  static async connect(hostOrUrl: string): Promise<HttpNetworkTransport> {
    const t = new HttpNetworkTransport(hostOrUrl);
    await t.getStatus();
    return t;
  }

  private targetAddressSpace(): 'loopback' | 'local' | undefined {
    if (!this.baseUrl.startsWith('http://')) return undefined;
    try {
      const host = new URL(this.baseUrl).hostname.toLowerCase();
      if (host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.')) {
        return 'loopback';
      }
      return 'local';
    } catch {
      return 'local';
    }
  }

  private lnaFetch(path: string, init?: RequestInit): Promise<Response> {
    const space = this.targetAddressSpace();
    const reqInit: RequestInit & { targetAddressSpace?: 'loopback' | 'local' } = {
      ...init,
      mode: 'cors',
      cache: 'no-store',
      ...(space ? { targetAddressSpace: space } : {}),
    };
    return fetch(this.baseUrl + path, reqInit);
  }

  private async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await this.lnaFetch(path, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      const isHttpsMixed =
        typeof window !== 'undefined' &&
        window.location.protocol === 'https:' &&
        this.baseUrl.startsWith('http://');
      const hint = isHttpsMixed
        ? 'Allow Chrome Local Network Access when prompted (Chrome 142+), or allow Insecure Content for this site in Site Settings.'
        : 'Check device IP/mDNS and ensure your PC is on the same network.';
      throw new Error(
        `Network request to ${this.baseUrl}${path} failed. ${hint} (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    const data = (await res.json()) as T & { ok?: boolean; error?: string; message?: string };
    if (!res.ok || data.ok === false) {
      throw new Error(data.message || data.error || `HTTP ${res.status} on ${path}`);
    }
    return data;
  }

  async disconnect(): Promise<void> {
    // Stateless HTTP
  }

  getStatus(): Promise<DeviceStatus> {
    return this.fetchJson<DeviceStatus>('/api/status');
  }

  getTelemetry(): Promise<TelemetryConfig> {
    return this.fetchJson<TelemetryConfig>('/api/telemetry');
  }

  setTelemetry(enabled: boolean): Promise<TelemetryConfig> {
    return this.fetchJson<TelemetryConfig>('/api/telemetry', {
      method: 'POST', body: JSON.stringify({ enabled }),
    });
  }

  getWifi(): Promise<WifiStatus> {
    return this.fetchJson<WifiStatus>('/api/wifi');
  }

  async scanWifi(): Promise<WifiNetwork[]> {
    const r = await this.fetchJson<{ ok: boolean; networks: WifiNetwork[] }>('/api/wifi/scan');
    return r.networks ?? [];
  }

  setWifi(cfg: WifiConfigPayload): Promise<WifiStatus> {
    return this.fetchJson<WifiStatus>('/api/wifi', { method: 'POST', body: JSON.stringify(cfg) });
  }

  clearWifi(): Promise<WifiStatus> {
    return this.fetchJson<WifiStatus>('/api/wifi', { method: 'DELETE' });
  }

  startWifiAp(): Promise<WifiStatus> {
    return Promise.reject(new Error('Switch to SoftAP is only supported over USB'));
  }

  stopWifi(): Promise<WifiStatus> {
    return Promise.reject(new Error('Disabling Wi-Fi is only supported over USB'));
  }

  getAdcRegs(): Promise<AdcRegsResponse> {
    return this.fetchJson<AdcRegsResponse>('/api/adc/regs');
  }

  setAdcConfig(opts: {
    i_range?: number;
    v_range?: number;
    reset_defaults?: boolean;
    clear_alarms?: boolean;
  }): Promise<AdcRegsResponse> {
    return this.fetchJson<AdcRegsResponse>('/api/adc/config', {
      method: 'POST',
      body: JSON.stringify(opts),
    });
  }

  runAdcTestPat(): Promise<{ ok: boolean; current_ok: boolean; voltage_ok: boolean }> {
    return this.fetchJson('/api/adc/testpat', { method: 'POST', body: '{}' });
  }

  getCal(): Promise<CalibrationData> {
    return this.fetchJson<CalibrationData>('/api/cal');
  }

  updateCal(payload: Record<string, unknown>): Promise<CalibrationData> {
    return this.fetchJson<CalibrationData>('/api/cal', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async capture(opts: CaptureOptions): Promise<CaptureDataset> {
    const t0 = performance.now();

    // Fast single-round-trip binary stream endpoint (SigCapFW v0.3.0+)
    if (this.streamSupported) {
      const qs = new URLSearchParams({
        count: String(opts.count),
        rate_hz: String(opts.rate_hz),
        mode: opts.mode,
        sclk_hz: String(opts.sclk_hz),
        osr: String(opts.osr ?? 0),
      });
      const res = await this.lnaFetch(`/api/capture/stream?${qs.toString()}`);
      if (res.ok) {
        const capIdHdr = Number(res.headers.get('X-SigCap-Capture-Id'));
        const osrHdr = Number(res.headers.get('X-SigCap-OSR'));
        const id = Number.isFinite(capIdHdr) && capIdHdr > 0 ? capIdHdr : ++this.localSeq;
        const buf = await res.arrayBuffer();
        const ds = buildDatasetFromBinary(buf, {
          id,
          source: 'network',
          transferMs: performance.now() - t0,
        });
        if (Number.isFinite(osrHdr) && osrHdr >= 1) ds.effOsr = osrHdr;
        return ds;
      }
      if (res.status === 404) {
        this.streamSupported = false;
      } else {
        throw new Error(`Stream capture failed: HTTP ${res.status}`);
      }
    }

    // Legacy v0.2.0 two-request fallback (POST /api/capture + GET /api/capture/binary)
    const summary = await this.fetchJson<{ ok: boolean; capture_id: number }>('/api/capture', {
      method: 'POST',
      body: JSON.stringify(opts),
    });
    const res = await this.lnaFetch('/api/capture/binary');
    if (!res.ok) {
      throw new Error(`Binary download failed: HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return buildDatasetFromBinary(buf, {
      id: summary.capture_id,
      source: 'network',
      transferMs: performance.now() - t0,
    });
  }

  async streamContinuous(
    opts: ContinuousStreamOptions,
    onChunk: (ds: CaptureDataset) => void,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.continuousSupported) {
      throw new ContinuousStreamUnsupportedError();
    }
    const qs = new URLSearchParams({
      rate_hz: String(Math.max(500, Math.min(320000, Math.round(opts.rate_hz)))),
      gap_format: '3',
      chunk: String(Math.max(64, Math.min(8192, Math.round(opts.chunk)))),
      sclk_hz: String(opts.sclk_hz || 26666667),
      osr: String(opts.osr ?? 0),
    });
    const res = await this.lnaFetch(`/api/stream/continuous?${qs.toString()}`, { signal });
    if (res.status === 404) {
      this.continuousSupported = false;
      throw new ContinuousStreamUnsupportedError();
    }
    if (!res.ok) {
      throw new Error(`Continuous stream failed: HTTP ${res.status}`);
    }
    if (!res.body) {
      throw new Error('Browser Response.body streaming not available');
    }
    const osrHdr = Number(res.headers.get('X-SigCap-OSR'));
    const effOsr = Number.isFinite(osrHdr) && osrHdr >= 1 ? osrHdr : undefined;

    const reader = res.body.getReader();
    const decoder = new ContinuousStreamDecoder();
    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const chunks = decoder.push(value, 'network');
          for (const ds of chunks) {
            if (signal.aborted) break;
            if (effOsr !== undefined) ds.effOsr = effOsr;
            onChunk(ds);
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      try {
        await reader.cancel();
      } catch {
        // ignore cancel errors on abort
      }
    }
  }

  runSelftest(): Promise<SelftestSummary> {
    return this.fetchJson<SelftestSummary>('/api/selftest', { method: 'POST', body: '{}' });
  }

  async reboot(): Promise<void> {
    await this.fetchJson('/api/reboot', { method: 'POST', body: '{}' });
  }
}

/**
 * Offline realistic simulator so the UI can be explored & tested without hardware plugged in.
 */
export class DemoTransport implements SigCapTransport {
  readonly kind: TransportKind = 'demo';
  readonly label = 'Simulated REV A';

  private seq = 0;
  private phase = 0;
  private iRange = 4;
  private vRange = 4;
  private cal: CalibrationData = {
    version: 1,
    valid: true,
    i_zero_code: 32768,
    i_v_per_a: 0.0408333333,
    i_polarity: 1,
    v_zero_code: 32768,
    v_v_per_v: 2 / 481,
    v_polarity: 1,
  };
  private telemetry: TelemetryConfig = { enabled: true, port: 49321, interval_ms: 1000 };
  private wifi: WifiStatus = {
    active: true,
    mode: 'sta',
    connected: true,
    connecting: false,
    ssid: 'BenchLab-2G',
    has_password: true,
    autoconnect: true,
    hostname: 'sigcap-demo',
    mdns_name: 'sigcap-demo.local',
    ip: '192.168.1.42',
    netmask: '255.255.255.0',
    gateway: '192.168.1.1',
    rssi: -58,
    channel: 6,
    tx_power_dbm: 13,
    last_disconnect_reason: 0,
    http_running: true,
    http_port: 80,
    http_url: 'http://192.168.1.42',
    mdns_url: 'http://sigcap-demo.local',
  };

  async disconnect(): Promise<void> { /* noop */ }

  async getStatus(): Promise<DeviceStatus> {
    return {
      ok: true,
      board: 'SigCap',
      rev: 'REV_A',
      module: 'ESP32-S3-MINI-1-N4R2',
      fw_version: '0.7.0',
      idf_version: 'v5.5.6',
      chip_rev: 'v0.2',
      mac: '1C:29:04:C3:CD:5C',
      cpu_mhz: 240,
      reset_reason: 'POWERON',
      flash_bytes: 4194304,
      psram_bytes: 2097152,
      free_internal_bytes: 298400,
      free_psram_bytes: 1045548,
      max_capture_pairs: 262144,
      power_source: 'USB',
      boot_pressed: false,
      temp_c: 27.4,
      wifi: this.wifi,
      telemetry: { ...this.telemetry },
      adc: {
        i_range_reg: this.iRange,
        i_range_name: '+/-2.560V (0.625*VREF)',
        v_range_reg: this.vRange,
        v_range_name: '+/-2.560V (0.625*VREF)',
      },
      calibration: this.cal,
      last_capture_id: this.seq,
    };
  }

  async getTelemetry(): Promise<TelemetryConfig> {
    return { ...this.telemetry };
  }

  async setTelemetry(enabled: boolean): Promise<TelemetryConfig> {
    this.telemetry.enabled = enabled;
    return this.getTelemetry();
  }

  async getWifi(): Promise<WifiStatus> {
    return { ...this.wifi };
  }

  async scanWifi(): Promise<WifiNetwork[]> {
    return [
      { ssid: 'BenchLab-2G', channel: 6, rssi: -58, auth: 'WPA2' },
      { ssid: 'Workshop-IoT', channel: 1, rssi: -71, auth: 'WPA2/WPA3' },
      { ssid: 'GuestNet', channel: 11, rssi: -84, auth: 'OPEN' },
    ];
  }

  async setWifi(cfg: WifiConfigPayload): Promise<WifiStatus> {
    this.wifi = {
      ...this.wifi,
      ssid: cfg.ssid,
      hostname: cfg.hostname || this.wifi.hostname,
      mdns_name: `${cfg.hostname || this.wifi.hostname}.local`,
      autoconnect: cfg.autoconnect ?? this.wifi.autoconnect,
      tx_power_dbm: cfg.tx_power_dbm ?? this.wifi.tx_power_dbm,
      has_password: Boolean(cfg.password),
    };
    return { ...this.wifi };
  }

  async clearWifi(): Promise<WifiStatus> {
    this.wifi = { ...this.wifi, active: false, mode: 'off', connected: false, ssid: '', has_password: false, ip: '0.0.0.0' };
    return { ...this.wifi };
  }

  async startWifiAp(ssid?: string): Promise<WifiStatus> {
    this.wifi = { ...this.wifi, active: true, mode: 'ap', connected: true, ssid: ssid || this.wifi.hostname, ip: '192.168.4.1' };
    return { ...this.wifi };
  }

  async stopWifi(): Promise<WifiStatus> {
    this.wifi = { ...this.wifi, active: false, mode: 'off', connected: false, ip: '0.0.0.0' };
    return { ...this.wifi };
  }

  async getAdcRegs(): Promise<AdcRegsResponse> {
    const mk = (range: number) => ({
      device_id_lo: 0x0010,
      device_id_hi: 0x0001,
      device_addr: 1,
      rst_pwrctl: 0,
      sdi_ctl: 0,
      sdo_ctl: 0,
      dataout_ctl: 0,
      range_sel: range,
      range_name: '+/-2.560V (0.625*VREF)',
      alarm: 0,
      active_vdd_low: false,
      active_vdd_high: false,
      tripped_vdd_low: false,
      tripped_vdd_high: false,
    });
    return { ok: true, current: mk(this.iRange), voltage: mk(this.vRange) };
  }

  async setAdcConfig(opts: {
    i_range?: number;
    v_range?: number;
    reset_defaults?: boolean;
    clear_alarms?: boolean;
  }): Promise<AdcRegsResponse> {
    if (opts.reset_defaults) {
      this.iRange = 4;
      this.vRange = 4;
    } else {
      if (opts.i_range !== undefined) this.iRange = opts.i_range;
      if (opts.v_range !== undefined) this.vRange = opts.v_range;
    }
    return this.getAdcRegs();
  }

  async runAdcTestPat() {
    return { ok: true, current_ok: true, voltage_ok: true };
  }

  async getCal(): Promise<CalibrationData> {
    return { ...this.cal };
  }

  async updateCal(payload: Record<string, unknown>): Promise<CalibrationData> {
    if (payload.action === 'reset') {
      this.cal = { ...this.cal, valid: false, i_zero_code: 32768, v_zero_code: 32768, i_v_per_a: 0.0408333333, v_v_per_v: 2 / 481, i_polarity: 1, v_polarity: 1 };
    } else if (payload.action === 'zero') {
      this.cal = { ...this.cal, valid: true, i_zero_code: 32762.4, v_zero_code: 32761.8 };
    } else {
      this.cal = {
        ...this.cal,
        valid: true,
        i_zero_code: Number(payload.i_zero_code ?? this.cal.i_zero_code),
        i_v_per_a: Number(payload.i_v_per_a ?? this.cal.i_v_per_a),
        i_polarity: Number(payload.i_polarity ?? this.cal.i_polarity),
        v_zero_code: Number(payload.v_zero_code ?? this.cal.v_zero_code),
        v_v_per_v: Number(payload.v_v_per_v ?? this.cal.v_v_per_v),
        v_polarity: Number(payload.v_polarity ?? this.cal.v_polarity),
      };
    }
    return { ...this.cal };
  }

  async capture(opts: CaptureOptions): Promise<CaptureDataset> {
    const t0 = performance.now();
    // Simulate realistic small-packet acquisition/transport pacing (~45 ms)
    const simDelayMs = Math.max(35, Math.min(120, Math.round(28 + opts.count / 128)));
    await new Promise((r) => setTimeout(r, simDelayMs));
    this.seq += 1;
    this.phase += 0.35;
    const ds = generateDemoDataset(this.seq, opts.count, opts.rate_hz || 200000, this.phase);
    ds.transferMs = performance.now() - t0;
    return ds;
  }

  async streamContinuous(
    opts: ContinuousStreamOptions,
    onChunk: (ds: CaptureDataset) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const rate = Math.max(500, Math.min(25000, Math.round(opts.rate_hz || 5000)));
    const chunk = Math.max(64, Math.min(1024, Math.round(opts.chunk || 200)));
    const intervalMs = Math.max(20, Math.round((chunk / rate) * 1000));
    while (!signal.aborted) {
      const t0 = performance.now();
      await new Promise<void>((resolve) => {
        const tm = setTimeout(resolve, intervalMs);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(tm);
            resolve();
          },
          { once: true },
        );
      });
      if (signal.aborted) break;
      this.seq += 1;
      const ds = generateDemoDataset(this.seq, chunk, rate, this.phase);
      // Advance phase by EXACT chunk duration so every chunk joins with 0.000 deg phase seam!
      this.phase += (2 * Math.PI * 50 * chunk) / rate;
      ds.transferMs = performance.now() - t0;
      onChunk(ds);
    }
  }

  async runSelftest(): Promise<SelftestSummary> {
    return { ok: true, total: 20, passed: 20, warned: 0, failed: 0 };
  }

  async reboot(): Promise<void> { /* noop */ }
}
