import React, { useState } from 'react';
import {
  AdcRegsResponse,
  CaptureOptions,
  DeviceStatus,
  LogEntry,
  TransportKind,
} from '../lib/types';

interface BottomDockProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  logs: LogEntry[];
  onClearLogs: () => void;
  captureOpts: CaptureOptions;
  liveIntervalMs: number;
  onChangeCaptureOpts: (next: CaptureOptions) => void;
  onChangeLiveInterval: (ms: number) => void;
  onResetCaptureDefaults: () => void;
  transportKind: TransportKind;
  status: DeviceStatus | null;
  adcRegs: AdcRegsResponse | null;
  consoleLines: string[];
  onSendRawConsole?: (cmd: string) => Promise<void>;
  onRefreshStatus: () => void;
  onOpenWifi: () => void;
  onOpenAdc: () => void;
  onOpenCal: () => void;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  collapsed,
  onToggleCollapse,
  logs,
  onClearLogs,
  captureOpts,
  liveIntervalMs,
  onChangeCaptureOpts,
  onChangeLiveInterval,
  onResetCaptureDefaults,
  transportKind,
  status,
  adcRegs,
  consoleLines,
  onSendRawConsole,
  onRefreshStatus,
  onOpenWifi,
  onOpenAdc,
  onOpenCal,
}) => {
  const [tab, setTab] = useState<'capture' | 'device' | 'console'>('capture');
  const [cmdText, setCmdText] = useState('');

  if (collapsed) {
    return (
      <section className="bottom-dock collapsed">
        <div className="instrument-panel">
          <div className="instrument-header">
            <div className="instrument-title">
              <span>EVENT LOG &amp; INSTRUMENT INSPECTOR ({logs.length} events)</span>
            </div>
            <div className="instrument-controls">
              <button className="btn" onClick={onToggleCollapse}>▲ EXPAND DOCK</button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  const submitConsole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmdText.trim() || !onSendRawConsole) return;
    const c = cmdText.trim();
    setCmdText('');
    await onSendRawConsole(c);
  };

  return (
    <section className="bottom-dock" aria-label="Event log and instrument inspector">
      {/* Left panel: DRPD-style Event Log */}
      <div className="instrument-panel">
        <div className="instrument-header">
          <div className="instrument-title">
            <span>EVENT &amp; CAPTURE LOG</span>
            <span style={{ opacity: 0.65, fontFamily: 'var(--font-mono)', fontWeight: 400 }}>
              {logs.length}
            </span>
          </div>
          <div className="instrument-controls">
            <button className="btn" onClick={onClearLogs}>CLEAR</button>
            <button className="btn" onClick={onToggleCollapse} title="Collapse dock for taller graph">▼ HIDE</button>
          </div>
        </div>
        <div className="log-table-wrap">
          <table className="log-table">
            <thead>
              <tr>
                <th style={{ width: 84 }}>TIME</th>
                <th style={{ width: 52 }}>SRC</th>
                <th style={{ width: 96 }}>EVENT</th>
                <th>DETAILS</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ color: 'var(--text-muted)', padding: '12px 8px' }}>
                    Waiting for device activity…
                  </td>
                </tr>
              ) : (
                logs.map((entry) => (
                  <tr
                    key={entry.id}
                    className={
                      entry.level === 'error'
                        ? 'log-row-error'
                        : entry.level === 'warn'
                          ? 'log-row-warn'
                          : entry.level === 'ok'
                            ? 'log-row-ok'
                            : ''
                    }
                  >
                    <td style={{ color: 'var(--text-muted)' }}>{entry.time}</td>
                    <td style={{ fontWeight: 600 }}>{entry.source}</td>
                    <td>{entry.type}</td>
                    <td title={entry.message}>{entry.message}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Right panel: Quick Capture / Device Info / USB Console Inspector */}
      <div className="instrument-panel">
        <div className="instrument-header">
          <div className="seg-group" role="tablist">
            <button className={`seg-btn ${tab === 'capture' ? 'active' : ''}`} onClick={() => setTab('capture')}>
              CAPTURE
            </button>
            <button className={`seg-btn ${tab === 'device' ? 'active' : ''}`} onClick={() => setTab('device')}>
              DEVICE INFO
            </button>
            <button className={`seg-btn ${tab === 'console' ? 'active' : ''}`} onClick={() => setTab('console')}>
              USB CONSOLE
            </button>
          </div>
          <div className="instrument-controls">
            {tab === 'device' && (
              <button className="btn" disabled={transportKind === 'disconnected'} onClick={onRefreshStatus}>
                ↻ REFRESH
              </button>
            )}
          </div>
        </div>

        <div className="inspector-body">
          {tab === 'capture' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="form-grid">
                <div className="field">
                  <label>Sample Rate / Ch</label>
                  <select
                    className="select"
                    value={captureOpts.rate_hz}
                    onChange={(e) =>
                      onChangeCaptureOpts({
                        ...captureOpts,
                        rate_hz: Number(e.target.value),
                        mode: 'll',
                        sclk_hz: 26666667,
                      })
                    }
                  >
                    <option value={5000}>5 kSPS (64× OSR · ~7 mA floor)</option>
                    <option value={10000}>10 kSPS (34× OSR · ~9 mA floor)</option>
                    <option value={20000}>20 kSPS (17× OSR · ~13 mA floor)</option>
                    <option value={40000}>40 kSPS (7× OSR · ~20 mA floor)</option>
                    <option value={50000}>50 kSPS (5× OSR · ~23 mA floor)</option>
                    <option value={80000}>80 kSPS (2× OSR · gapless max)</option>
                    <option value={100000}>100 kSPS (1× · near ceiling)</option>
                    <option value={125000}>125 kSPS (stress test · may drop)</option>
                    <option value={150000}>150 kSPS (stress test · will drop)</option>
                    <option value={250000}>250 kSPS (burst FFT only)</option>
                    <option value={0}>MAX (~428 kSPS burst only)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Burst Sample Pairs</label>
                  <select
                    className="select"
                    value={captureOpts.count}
                    onChange={(e) => onChangeCaptureOpts({ ...captureOpts, count: Number(e.target.value) })}
                  >
                    {[200, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144].map((n) => (
                      <option key={n} value={n}>{n.toLocaleString()} pairs ({((n * 4) / 1024).toFixed(n < 256 ? 1 : 0)} KiB)</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label>Burst Poll Interval</label>
                  <select
                    className="select"
                    value={liveIntervalMs}
                    onChange={(e) => onChangeLiveInterval(Number(e.target.value))}
                  >
                    <option value={0}>Max (0 ms)</option>
                    <option value={50}>50 ms</option>
                    <option value={100}>100 ms</option>
                    <option value={250}>250 ms</option>
                    <option value={500}>500 ms</option>
                    <option value={1000}>1.0 s</option>
                  </select>
                </div>

                <div className="field">
                  <label>Hardware Oversampling (OSR)</label>
                  <select
                    className="select"
                    value={captureOpts.osr ?? 0}
                    onChange={(e) =>
                      onChangeCaptureOpts({ ...captureOpts, osr: Number(e.target.value) })
                    }
                    title="Core-1 IRAM LL-2SDO boxcar oversampling reduces AMC3302 aliased noise before decimation"
                  >
                    <option value={0}>Auto (max 0-drop: 2×@80k .. 64×@5k)</option>
                    <option value={1}>Off — 1× Raw (unaveraged)</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn"
                  onClick={onResetCaptureDefaults}
                  title="Restore default capture & rolling view settings (80 kSPS, 2× Auto OSR, ROLL WAVE + FFT)"
                >
                  ↺ Capture Defaults
                </button>
                <button className="btn" disabled={transportKind === 'disconnected'} onClick={onOpenWifi}>
                  Wi-Fi Setup…
                </button>
                <button className="btn" disabled={transportKind === 'disconnected'} onClick={onOpenAdc}>
                  ADC Ranges…
                </button>
                <button className="btn" disabled={transportKind === 'disconnected'} onClick={onOpenCal}>
                  Calibration…
                </button>
              </div>
            </div>
          )}

          {tab === 'device' && (
            status ? (
              <table className="kv-table">
                <tbody>
                  <tr><td>Board / FW</td><td>{status.board} {status.rev} · v{status.fw_version} ({status.idf_version})</td></tr>
                  <tr><td>MCU / MAC</td><td>ESP32-S3 {status.chip_rev} @ {status.cpu_mhz} MHz · {status.mac}</td></tr>
                  <tr><td>Memory</td><td>Flash {(status.flash_bytes / 1048576).toFixed(0)} MB · PSRAM {(status.psram_bytes / 1048576).toFixed(0)} MB ({(status.free_psram_bytes / 1024).toFixed(0)} KiB free)</td></tr>
                  <tr><td>Power / Temp</td><td>{status.power_source} · Die {status.temp_c?.toFixed(1) ?? 'N/A'} °C · Reset {status.reset_reason}</td></tr>
                  <tr><td>Wi-Fi / mDNS</td><td>{status.wifi.mode.toUpperCase()} · {status.wifi.ssid || '—'} · {status.wifi.ip} · {status.wifi.mdns_name}{status.wifi.connected ? ` (${status.wifi.rssi} dBm, TX ${status.wifi.tx_power_dbm} dBm)` : ` (TX ${status.wifi.tx_power_dbm} dBm)`}</td></tr>
                  <tr><td>ADC Ranges</td><td>I: {status.adc?.i_range_name ?? '—'} · V: {status.adc?.v_range_name ?? '—'}</td></tr>
                  {adcRegs && (
                    <tr><td>ADC Alarms</td><td>U7=0x{adcRegs.current.alarm.toString(16).padStart(4, '0')} · U8=0x{adcRegs.voltage.alarm.toString(16).padStart(4, '0')}</td></tr>
                  )}
                  {status.stream_stats && (
                    <tr>
                      <td>Last Stream</td>
                      <td>
                        {(status.stream_stats.eff_rate_hz / 1000).toFixed(1)} kSPS
                        {status.stream_stats.eff_osr && status.stream_stats.eff_osr > 1 ? ` (${status.stream_stats.eff_osr}× OSR)` : ''} ·
                        drops(late:{status.stream_stats.drop_late} rvs:{status.stream_stats.drop_rvs} sram:{status.stream_stats.drop_sram} psram:{status.stream_stats.drop_psram}) ·
                        ISR {(status.stream_stats.max_isr_ns / 1000).toFixed(1)} µs ·
                        dt {(status.stream_stats.max_dt_ns / 1000).toFixed(1)} µs
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <p className="hint">Connect a device over USB or Network to inspect live hardware telemetry.</p>
            )
          )}

          {tab === 'console' && (
            <div className="console-box">
              <div className="console-log">
                {consoleLines.length === 0
                  ? (transportKind === 'usb' ? 'Connected to USB Serial/JTAG. Enter any firmware command below.' : 'Raw console is available when connected via USB WebSerial.')
                  : consoleLines.slice(-80).join('\n')}
              </div>
              <form className="console-input-row" onSubmit={submitConsole}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  disabled={transportKind !== 'usb'}
                  placeholder={transportKind === 'usb' ? 'Send CLI command (e.g. info, adc regs, selftest)…' : 'Connect USB to use console'}
                  value={cmdText}
                  onChange={(e) => setCmdText(e.target.value)}
                />
                <button className="btn btn-lg" type="submit" disabled={transportKind !== 'usb'}>Send</button>
              </form>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
