import { afterEach, expect, it, vi } from 'vitest';
import { DemoTransport, HttpNetworkTransport, WebSerialTransport } from './transport';

const defaults = { enabled: true, port: 49321, interval_ms: 1000 };

afterEach(() => vi.unstubAllGlobals());

it('reads and saves the UDP preference separately from Wi-Fi credentials', async () => {
  const reply = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true, ...defaults }))
    .mockResolvedValueOnce(Response.json({ ok: true, ...defaults, enabled: false }))
    .mockResolvedValueOnce(Response.json({ ok: false, message: 'ADC busy' }, { status: 409 }));
  vi.stubGlobal('fetch', reply);
  const t = new HttpNetworkTransport('sigcap-test.local');
  const url = 'http://sigcap-test.local/api/telemetry';
  expect(await t.getTelemetry()).toMatchObject(defaults);
  expect(reply).toHaveBeenCalledWith(url, expect.objectContaining({ cache: 'no-store' }));
  expect((await t.setTelemetry(false)).enabled).toBe(false);
  expect(reply).toHaveBeenLastCalledWith(url, expect.objectContaining({
    method: 'POST', body: '{"enabled":false}',
  }));
  await expect(t.setTelemetry(true)).rejects.toThrow('ADC busy');
});

it('sends the firmware telemetry commands over framed WebSerial', async () => {
  const commands: string[] = [];
  let input: ReadableStreamDefaultController<Uint8Array>;
  const port = {
    open: async () => {},
    close: async () => {},
    readable: new ReadableStream<Uint8Array>({ start(controller) { input = controller; } }),
    writable: new WritableStream<Uint8Array>({
      write(bytes) {
        const cmd = new TextDecoder().decode(bytes).trim();
        commands.push(cmd);
        const result = { ...defaults, enabled: cmd !== 'api telemetry off', ok: true };
        const text = cmd ? `BEGIN_JSON\n${JSON.stringify(result)}\nEND_JSON\n` : 'sigcap>';
        input.enqueue(new TextEncoder().encode(text));
      },
    }),
  };
  vi.stubGlobal('navigator', { serial: { requestPort: async () => port } });
  const t = await WebSerialTransport.connect();
  try {
    expect(await t.getTelemetry()).toMatchObject(defaults);
    expect((await t.setTelemetry(false)).enabled).toBe(false);
    expect((await t.setTelemetry(true)).enabled).toBe(true);
    expect(commands.slice(-3)).toEqual(['api telemetry get', 'api telemetry off', 'api telemetry on']);
  } finally {
    await t.disconnect();
  }
});

it('keeps demo changes local to the simulated device', async () => {
  const t = new DemoTransport();
  const original = await t.getStatus();
  await t.setTelemetry(false);
  expect(original.telemetry).toEqual(defaults);
  expect((await t.getStatus()).telemetry?.enabled).toBe(false);
  expect(await new DemoTransport().getTelemetry()).toEqual(defaults);
});
