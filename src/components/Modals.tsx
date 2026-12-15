import React, { useEffect, useMemo, useState } from 'react';
import { DEFAULT_MANUAL_Y, ManualYBounds, YScaleMode } from '../lib/axis';
import { describeSoftFilter, foldAliasFreq, resolveActiveFilterFreqs } from '../lib/dsp';
import {
  buildExportChunks,
  DEFAULT_TREND_FIELDS,
  DEFAULT_WAVE_FIELDS,
  ExportAbsTimeFormat,
  ExportConfig,
  ExportDataBundle,
  ExportDelimiter,
  ExportFilterMode,
  ExportLineEnding,
  ExportPrecision,
  ExportScope,
  ExportSourceId,
  ExportTimeUnit,
  fileExtensionForDelimiter,
  formatBytes,
  isTrendSource,
  MAX_FILTER_EXPORT_SAMPLES,
  resolveExportRange,
  TREND_FIELD_META,
  TrendFieldKey,
  WAVE_FIELD_META,
  WaveFieldKey,
} from '../lib/export';
import { formatDurationSec } from '../lib/stats';
import { buildDirectConnectUrl } from '../lib/directConnect';
import { isWebSerialSupported, SigCapTransport } from '../lib/transport';
import {
  AdcRegsResponse,
  ADS8681W_RANGES,
  AMC3302_CHOPPER_HZ,
  AMC3330_CHOPPER_HZ,
  CalibrationData,
  CaptureDataset,
  DEFAULT_SOFT_FILTER,
  DeviceStatus,
  FilterTarget,
  SelftestSummary,
  SoftFilterConfig,
  TransportKind,
  WifiNetwork,
  WifiStatus,
} from '../lib/types';
import { TelemetryModal } from './TelemetryModal';
import { ModalId } from './TopMenuBar';

interface ModalsProps {
  activeModal: ModalId;
  onClose: () => void;
  initialConnectHost?: string | null;
  initialConnectError?: string | null;
  transport: SigCapTransport | null;
  transportKind: TransportKind;
  status: DeviceStatus | null;
  adcRegs: AdcRegsResponse | null;
  rawDataset: CaptureDataset | null;
  filteredDataset: CaptureDataset | null;
  filterCfg: SoftFilterConfig;
  onChangeFilterCfg: (next: SoftFilterConfig) => void;
  yScaleMode: YScaleMode;
  manualY: ManualYBounds;
  adcMillivolts: boolean;
  exportData: ExportDataBundle;
  onChangeYScaleMode: (m: YScaleMode) => void;
  onChangeManualY: (next: ManualYBounds) => void;
  recentHosts: string[];
  autoReconnect: boolean;
  onChangeAutoReconnect: (v: boolean) => void;
  onConnectUsb: (allPorts: boolean) => Promise<void>;
  onConnectNetwork: (host: string) => Promise<void>;
  onStartDemo: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onStatusUpdated: React.Dispatch<React.SetStateAction<DeviceStatus | null>>;
  onWifiUpdated: (w: WifiStatus) => void;
  onAdcUpdated: (r: AdcRegsResponse) => void;
  onCalUpdated: (c: CalibrationData) => void;
  onLog: (
    source: 'USB' | 'NET' | 'SYS' | 'CAP' | 'DEMO',
    level: 'info' | 'ok' | 'warn' | 'error',
    type: string,
    message: string,
  ) => void;
}

function hex4(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '---';
  return `0x${(n & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
}

function hex8(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '---';
  return `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export const Modals: React.FC<ModalsProps> = ({
  activeModal,
  onClose,
  initialConnectHost,
  initialConnectError,
  transport,
  transportKind,
  status,
  adcRegs,
  rawDataset,
  filteredDataset,
  filterCfg,
  onChangeFilterCfg,
  yScaleMode,
  manualY,
  adcMillivolts,
  exportData,
  onChangeYScaleMode,
  onChangeManualY,
  recentHosts,
  autoReconnect,
  onChangeAutoReconnect,
  onConnectUsb,
  onConnectNetwork,
  onStartDemo,
  onDisconnect,
  onStatusUpdated,
  onWifiUpdated,
  onAdcUpdated,
  onCalUpdated,
  onLog,
}) => {
  useEffect(() => {
    if (activeModal === 'none') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal, onClose]);

  if (activeModal === 'none') return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {activeModal === 'connect' && (
        <ConnectModal
          transportKind={transportKind}
          recentHosts={recentHosts}
          initialHost={initialConnectHost}
          initialError={initialConnectError}
          autoReconnect={autoReconnect}
          onChangeAutoReconnect={onChangeAutoReconnect}
          onConnectUsb={onConnectUsb}
          onConnectNetwork={onConnectNetwork}
          onStartDemo={onStartDemo}
          onDisconnect={onDisconnect}
          onClose={onClose}
        />
      )}
      {activeModal === 'telemetry' && (
        <TelemetryModal
          key={status?.mac}
          transport={transport}
          status={status}
          onStatusUpdated={onStatusUpdated}
          onClose={onClose}
        />
      )}
      {activeModal === 'wifi' && (
        <WifiModal
          transport={transport}
          transportKind={transportKind}
          status={status}
          onWifiUpdated={onWifiUpdated}
          onConnectNetwork={onConnectNetwork}
          onLog={onLog}
          onClose={onClose}
        />
      )}
      {activeModal === 'adc' && (
        <AdcModal
          transport={transport}
          adcRegs={adcRegs}
          onAdcUpdated={onAdcUpdated}
          onLog={onLog}
          onClose={onClose}
        />
      )}
      {activeModal === 'cal' && (
        <CalModal
          transport={transport}
          status={status}
          onCalUpdated={onCalUpdated}
          onLog={onLog}
          onClose={onClose}
        />
      )}
      {activeModal === 'filter' && (
        <FilterModal
          filterCfg={filterCfg}
          onChange={onChangeFilterCfg}
          rawDataset={rawDataset}
          filteredDataset={filteredDataset}
          onClose={onClose}
        />
      )}
      {activeModal === 'axis' && (
        <AxisModal
          yScaleMode={yScaleMode}
          manualY={manualY}
          adcMillivolts={adcMillivolts}
          onChangeYScaleMode={onChangeYScaleMode}
          onChangeManualY={onChangeManualY}
          onClose={onClose}
        />
      )}
      {activeModal === 'export' && (
        <ExportModal
          exportData={exportData}
          onLog={onLog}
          onClose={onClose}
        />
      )}
      {activeModal === 'diag' && (
        <DiagModal
          transport={transport}
          status={status}
          onStatusUpdated={onStatusUpdated}
          onDisconnect={onDisconnect}
          onLog={onLog}
          onClose={onClose}
        />
      )}
      {activeModal === 'about' && <AboutModal onClose={onClose} />}
    </div>
  );
};

/* ── 1. Connect Modal ───────────────────────────────────────────────────── */

const ConnectModal: React.FC<{
  transportKind: TransportKind;
  recentHosts: string[];
  initialHost?: string | null;
  initialError?: string | null;
  autoReconnect: boolean;
  onChangeAutoReconnect: (v: boolean) => void;
  onConnectUsb: (allPorts: boolean) => Promise<void>;
  onConnectNetwork: (host: string) => Promise<void>;
  onStartDemo: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onClose: () => void;
}> = ({
  transportKind,
  recentHosts,
  initialHost,
  initialError,
  autoReconnect,
  onChangeAutoReconnect,
  onConnectUsb,
  onConnectNetwork,
  onStartDemo,
  onDisconnect,
  onClose,
}) => {
  const [host, setHost] = useState(initialHost || recentHosts[0] || 'sigcap-cd5c.local');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError || null);
  const [copiedLink, setCopiedLink] = useState(false);
  const webSerialOk = isWebSerialSupported();

  useEffect(() => {
    if (initialHost) setHost(initialHost);
  }, [initialHost]);

  useEffect(() => {
    if (initialError) setError(initialError);
  }, [initialError]);

  const copyDirectLink = async () => {
    if (!host.trim()) return;
    try {
      const link = buildDirectConnectUrl(window.location.href, host.trim());
      await navigator.clipboard.writeText(link);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const run = async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>CONNECT TO SIGCAP DEVICE</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body">
        {error && <div className="alert-banner error">{error}</div>}

        <div className="card-split">
          {/* USB WebSerial */}
          <div className="sub-card">
            <h3>
              <span className={`status-dot ${transportKind === 'usb' ? 'ok' : ''}`} />
              USB WebSerial (Direct)
            </h3>
            <p className="hint">
              Connects to ESP32-S3 native USB Serial/JTAG (<code>303A:1001</code>) with zero UART adapter.
              Ideal for initial Wi-Fi provisioning, bench capture, and diagnostics.
            </p>
            {!webSerialOk && (
              <div className="alert-banner">
                WebSerial requires Chromium (Chrome / Edge / Brave) over HTTPS or <code>localhost</code>.
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
              <button
                className="btn btn-primary btn-lg"
                disabled={!webSerialOk || busy !== null}
                onClick={() => run('usb', () => onConnectUsb(false))}
              >
                {busy === 'usb' ? 'CONNECTING…' : 'CONNECT SIGCAP USB'}
              </button>
              <button
                className="btn btn-lg"
                disabled={!webSerialOk || busy !== null}
                onClick={() => run('usb-all', () => onConnectUsb(true))}
                title="Show all serial ports without VID/PID filter"
              >
                ALL PORTS…
              </button>
              <a
                className="btn btn-lg"
                href="https://mawoodmain.github.io/SigCapFW/"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
                title="Open SigCapFW GitHub Pages Web Flasher to flash the latest ESP32-S3 firmware over USB-C"
              >
                ⚡ FLASH FW ↗
              </a>
            </div>
          </div>

          {/* Network HTTP */}
          <div className="sub-card">
            <h3>
              <span className={`status-dot ${transportKind === 'network' ? 'info' : ''}`} />
              Network (Wi-Fi / HTTP)
            </h3>
            <p className="hint">
              Connects over local Wi-Fi via mDNS or IP using SigCapFW&apos;s raw binary HTTP API
              (CORS + Chrome Local Network Access enabled).
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (host.trim()) void run('net', () => onConnectNetwork(host.trim()));
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 'auto' }}
            >
              <div className="field">
                <label htmlFor="sigcap-host-input">Device Hostname or IP</label>
                <input
                  id="sigcap-host-input"
                  className="input"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="sigcap-cd5c.local or 192.168.1.50"
                />
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {Array.from(new Set([...recentHosts, 'sigcap-cd5c.local', '192.168.4.1'])).slice(0, 4).map((h) => (
                  <button
                    key={h}
                    type="button"
                    className="btn"
                    onClick={() => setHost(h)}
                    style={{ fontSize: 10.5 }}
                  >
                    {h}
                  </button>
                ))}
              </div>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => onChangeAutoReconnect(e.target.checked)}
                />
                Auto-reconnect to last Network device on page load
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn btn-primary btn-lg"
                  style={{ flex: '1 1 auto' }}
                  disabled={!host.trim() || busy !== null}
                >
                  {busy === 'net' ? 'CONNECTING…' : 'CONNECT NETWORK'}
                </button>
                <button
                  type="button"
                  className="btn btn-lg"
                  disabled={!host.trim() || busy !== null}
                  onClick={() => void copyDirectLink()}
                  title="Copy a direct-connect URL (?host=...) for QR labels or bookmarks"
                >
                  {copiedLink ? '✓ COPIED LINK' : '🔗 DIRECT LINK'}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Demo Mode strip */}
        <div className="sub-card" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ maxWidth: 460 }}>
            <h3>Simulated Bench Mode (No Hardware)</h3>
            <p className="hint">
              Synthesizes realistic 230 Vrms 50 Hz mains + non-linear SMPS current harmonics and AMC chopper spurs
              at 200 kSPS so you can test graphs, FFT, and settings immediately.
            </p>
          </div>
          <button
            className="btn btn-run btn-lg"
            disabled={busy !== null}
            onClick={() => run('demo', onStartDemo)}
          >
            {busy === 'demo' ? 'STARTING…' : 'LAUNCH DEMO'}
          </button>
        </div>
      </div>

      <div className="modal-footer">
        {transportKind !== 'disconnected' && (
          <button
            className="btn btn-stop"
            style={{ marginRight: 'auto' }}
            onClick={() => run('disc', onDisconnect)}
          >
            DISCONNECT CURRENT
          </button>
        )}
        <button className="btn" onClick={onClose}>CLOSE</button>
      </div>
    </div>
  );
};

/* ── 2. Wi-Fi & Network Provisioning Modal ──────────────────────────────── */

const WifiModal: React.FC<{
  transport: SigCapTransport | null;
  transportKind: TransportKind;
  status: DeviceStatus | null;
  onWifiUpdated: (w: WifiStatus) => void;
  onConnectNetwork: (host: string) => Promise<void>;
  onLog: ModalsProps['onLog'];
  onClose: () => void;
}> = ({ transport, transportKind, status, onWifiUpdated, onConnectNetwork, onLog, onClose }) => {
  const [wifi, setWifi] = useState<WifiStatus | null>(status?.wifi ?? null);
  const [ssid, setSsid] = useState(status?.wifi?.ssid ?? '');
  const [password, setPassword] = useState('');
  const [hostname, setHostname] = useState(status?.wifi?.hostname ?? '');
  const [txPower, setTxPower] = useState(status?.wifi?.tx_power_dbm ?? 13);
  const [autoconnect, setAutoconnect] = useState(
    status?.wifi?.ssid ? status.wifi.autoconnect : true,
  );
  const [aps, setAps] = useState<WifiNetwork[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  const src = transportKind === 'usb' ? 'USB' : transportKind === 'network' ? 'NET' : 'DEMO';

  const refresh = async () => {
    if (!transport) return;
    setBusy('refresh');
    setNotice(null);
    try {
      const w = await transport.getWifi();
      setWifi(w);
      setSsid((prev) => prev || w.ssid);
      setHostname((prev) => prev || w.hostname);
      setTxPower(w.tx_power_dbm || 13);
      // On a freshly flashed / unprovisioned board (empty SSID), default Auto-connect ON
      setAutoconnect(w.ssid ? w.autoconnect : true);
      onWifiUpdated(w);
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleScan = async () => {
    if (!transport) return;
    setBusy('scan');
    setNotice(null);
    try {
      const list = await transport.scanWifi();
      setAps(list);
      onLog(src, 'info', 'WIFI_SCAN', `Found ${list.length} 2.4 GHz networks`);
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transport) return;
    if (!ssid.trim()) {
      setNotice({ kind: 'warn', text: 'Enter an SSID before saving.' });
      return;
    }
    setBusy('save');
    setNotice(null);
    try {
      const w = await transport.setWifi({
        ssid: ssid.trim(),
        password: password || undefined,
        hostname: hostname.trim() || undefined,
        tx_power_dbm: txPower,
        autoconnect,
        connect: true,
      });
      setWifi(w);
      setPassword('');
      onWifiUpdated(w);
      onLog(
        src,
        w.connected ? 'ok' : 'info',
        'WIFI_CFG',
        w.connected ? `Connected to ${w.ssid} (${w.ip})` : `Saved Wi-Fi "${ssid.trim()}" (${w.mode})`,
      );
      setNotice({
        kind: w.connected ? 'ok' : 'warn',
        text: w.connected
          ? `Connected to ${w.ssid} — IP ${w.ip} (${w.mdns_name || `${w.hostname}.local`})`
          : 'Credentials saved and connection initiated. Click Refresh in a few seconds if IP is pending.',
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const handleAction = async (tag: string, label: string, fn: () => Promise<WifiStatus>) => {
    setBusy(tag);
    setNotice(null);
    try {
      const w = await fn();
      setWifi(w);
      onWifiUpdated(w);
      onLog(src, 'info', label, `Wi-Fi mode=${w.mode}${w.ip ? ` ip=${w.ip}` : ''}`);
      setNotice({ kind: 'ok', text: `${label}: mode=${w.mode}${w.ip ? ` (${w.ip})` : ''}` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const switchToNetwork = async (target: string) => {
    setBusy('switch');
    setNotice(null);
    try {
      await onConnectNetwork(target);
      onClose();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>WI-FI &amp; NETWORK CONFIGURATION</span>
        </div>
        <div className="instrument-controls">
          <button className="btn" disabled={busy !== null} onClick={refresh}>
            {busy === 'refresh' ? '…' : 'REFRESH'}
          </button>
          <button className="btn" onClick={onClose}>✕</button>
        </div>
      </div>

      <div className="modal-body">
        {!transport && (
          <div className="alert-banner">Connect to a device over USB or Network first.</div>
        )}
        {notice && (
          <div className={`alert-banner ${notice.kind === 'error' ? 'error' : notice.kind === 'ok' ? 'ok' : ''}`}>
            {notice.text}
          </div>
        )}

        {/* Current Wi-Fi live status */}
        {wifi && (
          <div className="sub-card">
            <h3>
              <span className={`status-dot ${wifi.connected ? 'ok' : wifi.active ? 'warn' : ''}`} />
              Live Radio Status
            </h3>
            <table className="kv-table">
              <tbody>
                <tr><td>Mode / State</td><td>{wifi.mode.toUpperCase()} · {wifi.connected ? 'CONNECTED' : wifi.connecting ? 'CONNECTING…' : 'IDLE'}</td></tr>
                <tr><td>SSID / Channel</td><td>{wifi.ssid || '—'} {wifi.channel ? `(Ch ${wifi.channel}, ${wifi.rssi} dBm)` : ''}</td></tr>
                <tr><td>IP / mDNS</td><td>{wifi.ip || '—'} {wifi.mdns_name ? `· ${wifi.mdns_name}` : ''}</td></tr>
                <tr><td>HTTP API / TX Power</td><td>{wifi.http_running ? `RUNNING :${wifi.http_port}` : 'STOPPED'} · {wifi.tx_power_dbm} dBm</td></tr>
              </tbody>
            </table>

            {transportKind === 'usb' && wifi.ip && wifi.http_running && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-primary btn-lg"
                  disabled={busy !== null}
                  onClick={() => switchToNetwork(wifi.ip)}
                >
                  {busy === 'switch' ? 'SWITCHING…' : `SWITCH TO NETWORK (${wifi.ip})`}
                </button>
                {wifi.mdns_name && (
                  <button
                    className="btn btn-lg"
                    disabled={busy !== null}
                    onClick={() => switchToNetwork(wifi.mdns_name)}
                  >
                    USE {wifi.mdns_name}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Station credentials form */}
        <form className="sub-card" onSubmit={handleSave}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3>Station Credentials (Saved to NVS)</h3>
            <button
              type="button"
              className="btn"
              disabled={!transport || busy !== null}
              onClick={handleScan}
            >
              {busy === 'scan' ? 'SCANNING…' : 'SCAN 2.4 GHZ'}
            </button>
          </div>

          {aps.length > 0 && (
            <div className="ap-list">
              {aps.map((ap, idx) => (
                <button
                  key={`${ap.ssid}-${ap.channel}-${idx}`}
                  type="button"
                  className="ap-row"
                  onClick={() => setSsid(ap.ssid)}
                >
                  <span>{ap.ssid || '<hidden>'}</span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    Ch {ap.channel} · {ap.rssi} dBm · {ap.auth}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="form-grid">
            <div className="field">
              <label htmlFor="wifi-ssid">SSID (2.4 GHz)</label>
              <input
                id="wifi-ssid"
                className="input"
                value={ssid}
                onChange={(e) => setSsid(e.target.value)}
                placeholder="MyLabWiFi"
                disabled={!transport}
              />
            </div>
            <div className="field">
              <label htmlFor="wifi-pass">Password</label>
              <input
                id="wifi-pass"
                type="password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={wifi?.has_password ? '(stored in NVS — leave blank to keep)' : 'WPA2 passphrase'}
                disabled={!transport}
              />
            </div>
            <div className="field">
              <label htmlFor="wifi-host">mDNS Hostname</label>
              <input
                id="wifi-host"
                className="input"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="sigcap-cd5c"
                disabled={!transport}
              />
            </div>
            <div className="field">
              <label htmlFor="wifi-tx">TX Power: {txPower} dBm {txPower <= 13 ? '(USB-safe)' : '(higher 5V load)'}</label>
              <input
                id="wifi-tx"
                type="range"
                min={8}
                max={20}
                step={1}
                value={txPower}
                onChange={(e) => setTxPower(Number(e.target.value))}
                disabled={!transport}
              />
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
            <input
              type="checkbox"
              checked={autoconnect}
              onChange={(e) => setAutoconnect(e.target.checked)}
              disabled={!transport}
            />
            Auto-connect on boot (TX ≤ 13 dBm recommended when powered via USB to prevent AVDD droop)
          </label>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary btn-lg" disabled={!transport || busy !== null}>
              {busy === 'save' ? 'SAVING & CONNECTING…' : 'SAVE & CONNECT WI-FI'}
            </button>
            <button
              type="button"
              className="btn btn-lg"
              disabled={!transport || busy !== null}
              onClick={() => handleAction('ap', 'WIFI_AP', () => transport!.startWifiAp())}
            >
              START SOFTAP (192.168.4.1)
            </button>
            <button
              type="button"
              className="btn btn-lg"
              disabled={!transport || busy !== null}
              onClick={() => handleAction('off', 'WIFI_OFF', () => transport!.stopWifi())}
            >
              RADIO OFF
            </button>
            <button
              type="button"
              className="btn btn-stop btn-lg"
              disabled={!transport || busy !== null}
              onClick={() => handleAction('clear', 'WIFI_CLEAR', () => transport!.clearWifi())}
            >
              CLEAR NVS CREDS
            </button>
          </div>
        </form>
      </div>

      <div className="modal-footer">
        <button className="btn" onClick={onClose}>CLOSE</button>
      </div>
    </div>
  );
};

/* ── 3. ADC Ranges & Registers Modal ────────────────────────────────────── */

const AdcModal: React.FC<{
  transport: SigCapTransport | null;
  adcRegs: AdcRegsResponse | null;
  onAdcUpdated: (r: AdcRegsResponse) => void;
  onLog: ModalsProps['onLog'];
  onClose: () => void;
}> = ({ transport, adcRegs, onAdcUpdated, onLog, onClose }) => {
  const [regs, setRegs] = useState<AdcRegsResponse | null>(adcRegs);
  const [iRange, setIRange] = useState<number>(adcRegs ? adcRegs.current.range_sel & 0x0f : 4);
  const [vRange, setVRange] = useState<number>(adcRegs ? adcRegs.voltage.range_sel & 0x0f : 4);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const refresh = async () => {
    if (!transport) return;
    setBusy('refresh');
    setNotice(null);
    try {
      const r = await transport.getAdcRegs();
      setRegs(r);
      setIRange(r.current.range_sel & 0x0f);
      setVRange(r.voltage.range_sel & 0x0f);
      onAdcUpdated(r);
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyRanges = async (resetDefaults = false) => {
    if (!transport) return;
    setBusy(resetDefaults ? 'reset' : 'apply');
    setNotice(null);
    try {
      const r = await transport.setAdcConfig(
        resetDefaults ? { reset_defaults: true } : { i_range: iRange, v_range: vRange },
      );
      setRegs(r);
      setIRange(r.current.range_sel & 0x0f);
      setVRange(r.voltage.range_sel & 0x0f);
      onAdcUpdated(r);
      onLog('SYS', 'ok', 'ADC_CFG', `I=${r.current.range_name}, V=${r.voltage.range_name}`);
      setNotice({ kind: 'ok', text: `Applied ADC ranges: I=${r.current.range_name}, V=${r.voltage.range_name}` });
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const clearAlarms = async () => {
    if (!transport) return;
    setBusy('clear');
    setNotice(null);
    try {
      const r = await transport.setAdcConfig({ clear_alarms: true });
      setRegs(r);
      onAdcUpdated(r);
      const ok = r.current.alarm === 0 && r.voltage.alarm === 0;
      onLog(
        'SYS',
        ok ? 'ok' : 'warn',
        'ADC_ALARM',
        `Cleared alarms: U7=${hex4(r.current.alarm)}, U8=${hex4(r.voltage.alarm)}`,
      );
      setNotice({
        kind: ok ? 'ok' : 'error',
        text: ok
          ? 'Cleared ADS8681W alarm latches — both U7 and U8 read 0x0000 OK.'
          : `Alarms still present after clear: U7=${hex4(r.current.alarm)}, U8=${hex4(r.voltage.alarm)}`,
      });
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  const runTestPat = async () => {
    if (!transport) return;
    setBusy('pat');
    setNotice(null);
    try {
      const res = await transport.runAdcTestPat();
      onLog(
        'SYS',
        res.ok ? 'ok' : 'error',
        'ADC_PAT',
        `Pattern check: I=${res.current_ok ? 'PASS' : 'FAIL'}, V=${res.voltage_ok ? 'PASS' : 'FAIL'}`,
      );
      setNotice({
        kind: res.ok ? 'ok' : 'error',
        text: `ADS8681W Test Patterns — U7 Current: ${res.current_ok ? 'PASS' : 'FAIL'}, U8 Voltage: ${res.voltage_ok ? 'PASS' : 'FAIL'}`,
      });
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>ADS8681W ADC CONFIGURATION &amp; REGISTERS</span>
        </div>
        <div className="instrument-controls">
          <button className="btn" disabled={busy !== null} onClick={refresh}>REFRESH</button>
          <button className="btn" onClick={onClose}>✕</button>
        </div>
      </div>

      <div className="modal-body">
        {notice && (
          <div className={`alert-banner ${notice.kind === 'error' ? 'error' : 'ok'}`}>
            {notice.text}
          </div>
        )}

        <div className="sub-card">
          <h3>Input Span Selection (Internal 4.096 V Reference)</h3>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="adc-irange">U7 Current Channel (AMC3302)</label>
              <select
                id="adc-irange"
                className="select"
                value={iRange}
                onChange={(e) => setIRange(Number(e.target.value))}
                disabled={!transport}
              >
                {ADS8681W_RANGES.map((r) => (
                  <option key={r.reg} value={r.reg}>{r.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="adc-vrange">U8 Voltage Channel (AMC3330)</label>
              <select
                id="adc-vrange"
                className="select"
                value={vRange}
                onChange={(e) => setVRange(Number(e.target.value))}
                disabled={!transport}
              >
                {ADS8681W_RANGES.map((r) => (
                  <option key={r.reg} value={r.reg}>{r.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary btn-lg"
              disabled={!transport || busy !== null}
              onClick={() => applyRanges(false)}
            >
              {busy === 'apply' ? 'APPLYING…' : 'APPLY RANGES'}
            </button>
            <button
              className="btn btn-lg"
              disabled={!transport || busy !== null}
              onClick={() => applyRanges(true)}
            >
              RESET REV A DEFAULTS (±2.56 V)
            </button>
            <button
              className="btn btn-lg"
              disabled={!transport || busy !== null}
              onClick={clearAlarms}
              title="Clear latched ADS8681W ALARM_REG (0x20) tripped flags"
            >
              {busy === 'clear' ? 'CLEARING…' : 'CLEAR ALARM LATCH'}
            </button>
            <button
              className="btn btn-lg"
              disabled={!transport || busy !== null}
              onClick={runTestPat}
            >
              {busy === 'pat' ? 'TESTING…' : 'RUN TEST PATTERNS'}
            </button>
          </div>
        </div>

        {regs && (
          <div className="sub-card">
            <h3>Live Register Dump &amp; AVDD Alarm Health</h3>
            <table className="kv-table">
              <thead>
                <tr>
                  <td style={{ fontWeight: 600 }}>REGISTER</td>
                  <td style={{ fontWeight: 600, color: 'var(--metric-current)' }}>U7 CURRENT</td>
                  <td style={{ fontWeight: 600, color: 'var(--metric-voltage)' }}>U8 VOLTAGE</td>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>RANGE_SEL</td>
                  <td>{hex4(regs.current.range_sel)} ({regs.current.range_name})</td>
                  <td>{hex4(regs.voltage.range_sel)} ({regs.voltage.range_name})</td>
                </tr>
                <tr>
                  <td>ALARM_REG</td>
                  <td>
                    {hex4(regs.current.alarm)}{' '}
                    {regs.current.active_vdd_low || regs.current.active_vdd_high
                      ? '⚠ ACTIVE'
                      : regs.current.tripped_vdd_low
                        ? '⚠ TRIPPED'
                        : 'OK'}
                  </td>
                  <td>
                    {hex4(regs.voltage.alarm)}{' '}
                    {regs.voltage.active_vdd_low || regs.voltage.active_vdd_high
                      ? '⚠ ACTIVE'
                      : regs.voltage.tripped_vdd_low
                        ? '⚠ TRIPPED'
                        : 'OK'}
                  </td>
                </tr>
                <tr>
                  <td>DEVICE_ID</td>
                  <td>{hex8((regs.current.device_id_hi << 16) | regs.current.device_id_lo)}</td>
                  <td>{hex8((regs.voltage.device_id_hi << 16) | regs.voltage.device_id_lo)}</td>
                </tr>
                <tr>
                  <td>RST_PWRCTL</td>
                  <td>{hex4(regs.current.rst_pwrctl)}</td>
                  <td>{hex4(regs.voltage.rst_pwrctl)}</td>
                </tr>
                <tr>
                  <td>SDI / SDO / DATAOUT</td>
                  <td>{hex4(regs.current.sdi_ctl)} / {hex4(regs.current.sdo_ctl)} / {hex4(regs.current.dataout_ctl)}</td>
                  <td>{hex4(regs.voltage.sdi_ctl)} / {hex4(regs.voltage.sdo_ctl)} / {hex4(regs.voltage.dataout_ctl)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="modal-footer">
        <button className="btn" onClick={onClose}>CLOSE</button>
      </div>
    </div>
  );
};

/* ── 4. Calibration Modal ───────────────────────────────────────────────── */

const CalModal: React.FC<{
  transport: SigCapTransport | null;
  status: DeviceStatus | null;
  onCalUpdated: (c: CalibrationData) => void;
  onLog: ModalsProps['onLog'];
  onClose: () => void;
}> = ({ transport, status, onCalUpdated, onLog, onClose }) => {
  const [cal, setCal] = useState<CalibrationData | null>(status?.calibration ?? null);
  const [spanChan, setSpanChan] = useState<'i' | 'v'>('v');
  const [refRms, setRefRms] = useState('230.0');
  const [iZero, setIZero] = useState('');
  const [iGain, setIGain] = useState('');
  const [iPol, setIPol] = useState('1');
  const [vZero, setVZero] = useState('');
  const [vGain, setVGain] = useState('');
  const [vPol, setVPol] = useState('1');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const syncFields = (c: CalibrationData) => {
    setCal(c);
    setIZero(c.i_zero_code.toFixed(2));
    setIGain(c.i_v_per_a.toFixed(6));
    setIPol(String(c.i_polarity));
    setVZero(c.v_zero_code.toFixed(2));
    setVGain(c.v_v_per_v.toFixed(7));
    setVPol(String(c.v_polarity));
  };

  useEffect(() => {
    if (!transport) return;
    void (async () => {
      try {
        const c = await transport.getCal();
        syncFields(c);
        onCalUpdated(c);
      } catch (e) {
        setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runCal = async (tag: string, payload: Record<string, unknown>, label: string) => {
    if (!transport) return;
    setBusy(tag);
    setNotice(null);
    try {
      const c = await transport.updateCal(payload);
      syncFields(c);
      onCalUpdated(c);
      onLog('SYS', 'ok', 'CAL', label);
      setNotice({ kind: 'ok', text: `${label} saved to NVS.` });
    } catch (e) {
      setNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>CHANNEL CALIBRATION (NVS)</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body">
        {notice && (
          <div className={`alert-banner ${notice.kind === 'error' ? 'error' : 'ok'}`}>
            {notice.text}
          </div>
        )}

        {cal && (
          <div className="alert-banner ok">
            Status: <strong>{cal.valid ? `NVS CALIBRATED (v${cal.version})` : 'NOMINAL REV A DEFAULTS'}</strong>
            {' · '}I zero={cal.i_zero_code.toFixed(1)} ({(cal.i_v_per_a * 1000).toFixed(3)} mV/A)
            {' · '}V zero={cal.v_zero_code.toFixed(1)} ({(cal.v_v_per_v * 1000).toFixed(4)} mV/V)
          </div>
        )}

        <div className="card-split">
          <div className="sub-card">
            <h3>1. Zero-Offset Calibration</h3>
            <p className="hint">
              Ensure the target input is disconnected or shorted to 0 V / 0 A. Samples 2048 pairs on-device and stores the exact mid-scale code.
            </p>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
              <button
                className="btn btn-primary"
                disabled={!transport || busy !== null}
                onClick={() => runCal('z-both', { action: 'zero', channel: 'both', samples: 2048 }, 'Zero-calibrated Both channels')}
              >
                {busy === 'z-both' ? 'MEASURING…' : 'ZERO BOTH'}
              </button>
              <button
                className="btn"
                disabled={!transport || busy !== null}
                onClick={() => runCal('z-i', { action: 'zero', channel: 'i', samples: 2048 }, 'Zero-calibrated Current')}
              >
                ZERO CURRENT
              </button>
              <button
                className="btn"
                disabled={!transport || busy !== null}
                onClick={() => runCal('z-v', { action: 'zero', channel: 'v', samples: 2048 }, 'Zero-calibrated Voltage')}
              >
                ZERO VOLTAGE
              </button>
            </div>
          </div>

          <div className="sub-card">
            <h3>2. AC RMS Span Calibration</h3>
            <p className="hint">
              Apply a known AC reference signal measured with a calibrated DMM and store the computed gain constant.
            </p>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="cal-span-ch">Channel</label>
                <select
                  id="cal-span-ch"
                  className="select"
                  value={spanChan}
                  onChange={(e) => setSpanChan(e.target.value as 'i' | 'v')}
                >
                  <option value="v">Voltage (Vrms)</option>
                  <option value="i">Current (Arms)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="cal-ref-rms">Reference RMS ({spanChan === 'v' ? 'V' : 'A'})</label>
                <input
                  id="cal-ref-rms"
                  className="input"
                  value={refRms}
                  onChange={(e) => setRefRms(e.target.value)}
                />
              </div>
            </div>
            <button
              className="btn btn-primary"
              disabled={!transport || busy !== null || !(Number(refRms) > 0)}
              onClick={() =>
                runCal(
                  'span',
                  { action: 'span', channel: spanChan, ref_rms: Number(refRms), samples: 4096 },
                  `Span-calibrated ${spanChan.toUpperCase()} against ${refRms} ${spanChan === 'v' ? 'Vrms' : 'Arms'}`,
                )
              }
            >
              {busy === 'span' ? 'MEASURING…' : 'CALIBRATE SPAN'}
            </button>
          </div>
        </div>

        <div className="sub-card">
          <h3>3. Manual Calibration Constants</h3>
          <div className="form-grid">
            <div className="field">
              <label>I Zero Code (counts)</label>
              <input className="input" value={iZero} onChange={(e) => setIZero(e.target.value)} />
            </div>
            <div className="field">
              <label>V Zero Code (counts)</label>
              <input className="input" value={vZero} onChange={(e) => setVZero(e.target.value)} />
            </div>
            <div className="field">
              <label>I Gain (V/A at ADC)</label>
              <input className="input" value={iGain} onChange={(e) => setIGain(e.target.value)} />
            </div>
            <div className="field">
              <label>V Gain (V/V at ADC)</label>
              <input className="input" value={vGain} onChange={(e) => setVGain(e.target.value)} />
            </div>
            <div className="field">
              <label>I Polarity</label>
              <select className="select" value={iPol} onChange={(e) => setIPol(e.target.value)}>
                <option value="1">+1 (Normal)</option>
                <option value="-1">-1 (Inverted)</option>
              </select>
            </div>
            <div className="field">
              <label>V Polarity</label>
              <select className="select" value={vPol} onChange={(e) => setVPol(e.target.value)}>
                <option value="1">+1 (Normal)</option>
                <option value="-1">-1 (Inverted)</option>
              </select>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              disabled={!transport || busy !== null}
              onClick={() =>
                runCal(
                  'manual',
                  {
                    action: 'set',
                    i_zero_code: Number(iZero),
                    i_v_per_a: Number(iGain),
                    i_polarity: Number(iPol),
                    v_zero_code: Number(vZero),
                    v_v_per_v: Number(vGain),
                    v_polarity: Number(vPol),
                  },
                  'Saved manual calibration constants',
                )
              }
            >
              {busy === 'manual' ? 'SAVING…' : 'SAVE MANUAL CONSTANTS'}
            </button>
            <button
              className="btn btn-stop"
              disabled={!transport || busy !== null}
              onClick={() => runCal('reset', { action: 'reset' }, 'Reset calibration to nominal REV A defaults')}
            >
              RESET NOMINAL DEFAULTS
            </button>
          </div>
        </div>
      </div>

      <div className="modal-footer">
        <button className="btn" onClick={onClose}>CLOSE</button>
      </div>
    </div>
  );
};

/* ── 5. Diagnostics & Hardware Self-Test Modal ──────────────────────────── */

const DiagModal: React.FC<{
  transport: SigCapTransport | null;
  status: DeviceStatus | null;
  onStatusUpdated: (s: DeviceStatus) => void;
  onDisconnect: () => Promise<void>;
  onLog: ModalsProps['onLog'];
  onClose: () => void;
}> = ({ transport, status, onStatusUpdated, onDisconnect, onLog, onClose }) => {
  const [result, setResult] = useState<SelftestSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSelfTest = async () => {
    if (!transport) return;
    setBusy('test');
    setError(null);
    try {
      const r = await transport.runSelftest();
      setResult(r);
      onLog(
        'SYS',
        r.failed === 0 ? 'ok' : 'error',
        'SELFTEST',
        `${r.passed}/${r.total} PASS, ${r.warned} WARN, ${r.failed} FAIL`,
      );
      const s = await transport.getStatus();
      onStatusUpdated(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleReboot = async () => {
    if (!transport) return;
    setBusy('reboot');
    setError(null);
    try {
      await transport.reboot();
      onLog('SYS', 'warn', 'REBOOT', 'Reboot command accepted by ESP32-S3');
      await onDisconnect();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>HARDWARE SELF-TEST &amp; DIAGNOSTICS</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body">
        {error && <div className="alert-banner error">{error}</div>}

        <div className="sub-card">
          <h3>Full Hardware Self-Test Suite (T1–T11)</h3>
          <p className="hint">
            Verifies Flash, PSRAM memory integrity, USB/IRM power mux, BOOT pin, both ADS8681W RVS/scratch registers,
            SDO-1 GPO continuity, 1SDO/Parity/2SDO/DIO-20MHz patterns, and simultaneous capture.
          </p>
          {result && (
            <div className={`alert-banner ${result.failed === 0 ? 'ok' : 'error'}`}>
              Result: <strong>{result.passed}/{result.total} PASSED</strong> · {result.warned} warned · {result.failed} failed
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary btn-lg"
              disabled={!transport || busy !== null}
              onClick={runSelfTest}
            >
              {busy === 'test' ? 'RUNNING SELF-TEST (~4S)…' : 'RUN HARDWARE SELF-TEST'}
            </button>
            <button
              className="btn btn-stop btn-lg"
              disabled={!transport || busy !== null}
              onClick={handleReboot}
            >
              {busy === 'reboot' ? 'REBOOTING…' : 'REBOOT ESP32-S3'}
            </button>
          </div>
        </div>

        {status && (
          <div className="sub-card">
            <h3>Board Snapshot</h3>
            <table className="kv-table">
              <tbody>
                <tr><td>Board / Module</td><td>{status.board} {status.rev} · {status.module}</td></tr>
                <tr><td>Firmware / IDF</td><td>v{status.fw_version} · {status.idf_version}</td></tr>
                <tr><td>MAC / Chip</td><td>{status.mac} · rev {status.chip_rev} @ {status.cpu_mhz} MHz</td></tr>
                <tr><td>Power Source / Die Temp</td><td>{status.power_source} · {status.temp_c !== undefined ? `${status.temp_c.toFixed(1)} °C` : '—'}</td></tr>
                <tr><td>Heap / PSRAM Free</td><td>{(status.free_internal_bytes / 1024).toFixed(0)} KB / {(status.free_psram_bytes / 1024).toFixed(0)} KB</td></tr>
                <tr><td>Last Reset Reason</td><td>{status.reset_reason}</td></tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="modal-footer">
        <button className="btn" onClick={onClose}>CLOSE</button>
      </div>
    </div>
  );
};

/* ── 6. About Modal ─────────────────────────────────────────────────────── */

const AboutModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="modal-card">
    <div className="instrument-header">
      <div className="instrument-title">
        <span>ABOUT SIGCAP WEB WORKBENCH</span>
      </div>
      <button className="btn" onClick={onClose}>✕</button>
    </div>

    <div className="modal-body">
      <div className="sub-card">
        <h3>SigCap — Isolated Dual-Channel Power &amp; Signal Capture</h3>
        <p className="hint">
          Browser-native bench instrument for the SigCap REV A hardware (ESP32-S3-MINI-1-N4R2 + dual ADS8681W
          16-bit SAR ADCs + AMC3302/AMC3330 reinforced isolated front-ends). Connects directly over USB WebSerial
          for provisioning and bench testing, or over Wi-Fi HTTP with Local Network Access for high-speed binary
          waveform streaming up to 428 kSPS/ch.
        </p>
        <table className="kv-table">
          <tbody>
            <tr><td>Web App Repo</td><td><a href="https://github.com/MAWoodMain/SigCapSW" target="_blank" rel="noreferrer" style={{ color: 'var(--metric-voltage)' }}>MAWoodMain/SigCapSW</a></td></tr>
            <tr><td>Web Firmware Flasher</td><td><a href="https://mawoodmain.github.io/SigCapFW/" target="_blank" rel="noreferrer" style={{ color: 'var(--metric-voltage)' }}>mawoodmain.github.io/SigCapFW ↗</a></td></tr>
            <tr><td>Firmware Repo</td><td><a href="https://github.com/MAWoodMain/SigCapFW" target="_blank" rel="noreferrer" style={{ color: 'var(--metric-voltage)' }}>MAWoodMain/SigCapFW (v0.5.1+)</a></td></tr>
            <tr><td>Hardware Repo</td><td><a href="https://github.com/MAWoodMain/SigCapHW" target="_blank" rel="noreferrer" style={{ color: 'var(--metric-voltage)' }}>MAWoodMain/SigCapHW (REV A)</a></td></tr>
            <tr><td>Aesthetic Inspiration</td><td><a href="https://github.com/T76-org/drpd" target="_blank" rel="noreferrer" style={{ color: 'var(--metric-voltage)' }}>T76-org/drpd</a></td></tr>
          </tbody>
        </table>
      </div>

      <div className="sub-card">
        <h3>Keyboard Shortcuts</h3>
        <table className="kv-table">
          <tbody>
            <tr><td>Ctrl+K / Cmd+K</td><td>Open Connect USB / Network dialog</td></tr>
            <tr><td>Space</td><td>Start / Stop Recording</td></tr>
            <tr><td>Wheel / Drag / Shift+Drag</td><td>Zoom X / Select X Range / Pan X</td></tr>
            <tr><td>Double-Click</td><td>Reset X Zoom to 100% (Roll Mode)</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div className="modal-footer">
      <button className="btn btn-primary" onClick={onClose}>CLOSE</button>
    </div>
  </div>
);

/* ── 7. DSP Soft Filter Modal (Chopper Notch + Butterworth LPF) ─────────── */

const FilterModal: React.FC<{
  filterCfg: SoftFilterConfig;
  onChange: (next: SoftFilterConfig) => void;
  rawDataset: CaptureDataset | null;
  filteredDataset: CaptureDataset | null;
  onClose: () => void;
}> = ({ filterCfg, onChange, rawDataset, filteredDataset, onClose }) => {
  const fsHz = rawDataset
    ? rawDataset.header.achievedRateHz || rawDataset.header.requestedRateHz || 200000
    : 200000;
  const resolved = resolveActiveFilterFreqs(filterCfg, fsHz);
  const foldedV = foldAliasFreq(AMC3330_CHOPPER_HZ, fsHz);
  const foldedI = foldAliasFreq(AMC3302_CHOPPER_HZ, fsHz);

  const patch = (p: Partial<SoftFilterConfig>) => onChange({ ...filterCfg, ...p });

  const vRawUv = rawDataset?.metrics.vAdcNoiseUv ?? 0;
  const vFltUv = filteredDataset?.metrics.vAdcNoiseUv ?? 0;
  const iRawUv = rawDataset?.metrics.iAdcNoiseUv ?? 0;
  const iFltUv = filteredDataset?.metrics.iAdcNoiseUv ?? 0;
  const vDbDrop = vRawUv > 0 && vFltUv > 0 ? 20 * Math.log10(vFltUv / vRawUv) : 0;
  const iDbDrop = iRawUv > 0 && iFltUv > 0 ? 20 * Math.log10(iFltUv / iRawUv) : 0;

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>DSP SOFT FILTER — CHOPPER NOTCH &amp; ZERO-PHASE LPF</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body">
        <div className="sub-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={filterCfg.enabled}
                onChange={(e) => patch({ enabled: e.target.checked })}
              />
              Enable Zero-Phase Soft Filter ({describeSoftFilter(filterCfg, fsHz)})
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>APPLY TO</span>
              <select
                className="select"
                style={{ height: 24, fontSize: 11.5 }}
                value={filterCfg.target}
                onChange={(e) => patch({ target: e.target.value as FilterTarget })}
              >
                <option value="both">Both V &amp; I</option>
                <option value="v">Voltage (U8) Only</option>
                <option value="i">Current (U7) Only</option>
              </select>
            </div>
          </div>

          <p className="hint">
            Uses forward-backward zero-phase (<code>filtfilt</code>) biquads so Voltage and Current maintain exact
            0° relative phase shift (preserving Real Power &amp; Power Factor) and 0 V DC offset error. Changes preview live.
          </p>

          {rawDataset && filteredDataset && (
            <div className={`alert-banner ${filterCfg.enabled ? 'ok' : ''}`}>
              <strong>Live Noise Preview (@ {(fsHz / 1000).toFixed(1)} kSPS):</strong>{' '}
              U8 Voltage: <code>{vRawUv.toFixed(0)} µVrms</code> →{' '}
              <code>{vFltUv.toFixed(0)} µVrms</code> ({vDbDrop.toFixed(1)} dB) ·{' '}
              U7 Current: <code>{iRawUv.toFixed(0)} µVrms</code> →{' '}
              <code>{iFltUv.toFixed(0)} µVrms</code> ({iDbDrop.toFixed(1)} dB)
            </div>
          )}

          {/* Quick presets */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onChange({
                  ...filterCfg,
                  enabled: true,
                  target: 'both',
                  notchEnabled: true,
                  notchFreqHz: 30600,
                  notch2Enabled: false,
                  notchQ: 10,
                  autoAliasChopper: false,
                  lpfEnabled: false,
                })
              }
            >
              Notch 30.6 kHz Only
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onChange({
                  ...filterCfg,
                  enabled: true,
                  target: 'both',
                  notchEnabled: true,
                  notchFreqHz: 30600,
                  notch2Enabled: true,
                  notch2FreqHz: 18800,
                  notchQ: 10,
                  autoAliasChopper: false,
                  lpfEnabled: false,
                })
              }
            >
              Dual Chopper Notch (30.6 + 18.8 kHz)
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onChange({
                  ...filterCfg,
                  enabled: true,
                  target: 'both',
                  notchEnabled: true,
                  notchFreqHz: 30600,
                  notch2Enabled: true,
                  notch2FreqHz: 18800,
                  notchQ: 10,
                  autoAliasChopper: false,
                  lpfEnabled: true,
                  lpfCutoffHz: 10000,
                })
              }
            >
              Mains Clean (10 kHz LPF + Dual Notch)
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onChange({
                  ...filterCfg,
                  enabled: true,
                  target: 'both',
                  notchEnabled: false,
                  notch2Enabled: false,
                  lpfEnabled: true,
                  lpfCutoffHz: 2500,
                })
              }
            >
              Low-Noise Mains / DC (2.5 kHz LPF)
            </button>
          </div>
        </div>

        <div className="card-split">
          {/* Chopper Notch Section */}
          <div className="sub-card">
            <h3>Chopper Notch Biquads (Zero-Phase)</h3>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={filterCfg.notchEnabled}
                onChange={(e) => patch({ notchEnabled: e.target.checked })}
              />
              Primary Notch (U8 AMC3330 ~30.6 kHz)
            </label>
            <div className="field">
              <label htmlFor="flt-n1">Primary Notch Frequency (Hz)</label>
              <input
                id="flt-n1"
                type="number"
                className="input"
                min={50}
                max={200000}
                step={100}
                disabled={!filterCfg.notchEnabled || filterCfg.autoAliasChopper}
                value={filterCfg.autoAliasChopper ? Math.round(foldedV) : filterCfg.notchFreqHz}
                onChange={(e) => patch({ notchFreqHz: Math.max(50, Number(e.target.value) || 30600) })}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={filterCfg.notch2Enabled}
                onChange={(e) => patch({ notch2Enabled: e.target.checked })}
              />
              Secondary Notch (U7 AMC3302 ~18.8 kHz)
            </label>
            <div className="field">
              <label htmlFor="flt-n2">Secondary Notch Frequency (Hz)</label>
              <input
                id="flt-n2"
                type="number"
                className="input"
                min={50}
                max={200000}
                step={100}
                disabled={!filterCfg.notch2Enabled || filterCfg.autoAliasChopper}
                value={filterCfg.autoAliasChopper ? Math.round(foldedI) : filterCfg.notch2FreqHz}
                onChange={(e) => patch({ notch2FreqHz: Math.max(50, Number(e.target.value) || 18800) })}
              />
            </div>

            <div className="field">
              <label htmlFor="flt-q">
                Notch Q Factor: {filterCfg.notchQ.toFixed(1)}{' '}
                (BW ≈ {((resolved.notch1Hz ?? filterCfg.notchFreqHz) / filterCfg.notchQ / 1000).toFixed(2)} kHz)
              </label>
              <input
                id="flt-q"
                type="range"
                min={2}
                max={30}
                step={0.5}
                value={filterCfg.notchQ}
                onChange={(e) => patch({ notchQ: Number(e.target.value) })}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={filterCfg.autoAliasChopper}
                onChange={(e) => patch({ autoAliasChopper: e.target.checked })}
              />
              Auto-fold AMC3330/3302 aliases ({(foldedV / 1000).toFixed(2)} / {(foldedI / 1000).toFixed(2)} kHz @ {(fsHz / 1000).toFixed(0)} kSPS)
            </label>
          </div>

          {/* Low-Pass Section */}
          <div className="sub-card">
            <h3>4th-Order Zero-Phase Butterworth LPF</h3>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={filterCfg.lpfEnabled}
                onChange={(e) => patch({ lpfEnabled: e.target.checked })}
              />
              Enable Low-Pass Filter (−24 dB/oct)
            </label>

            <div className="field">
              <label htmlFor="flt-lpf">Cutoff Frequency (−3 dB, Hz)</label>
              <input
                id="flt-lpf"
                type="number"
                className="input"
                min={50}
                max={200000}
                step={250}
                disabled={!filterCfg.lpfEnabled}
                value={filterCfg.lpfCutoffHz}
                onChange={(e) => patch({ lpfCutoffHz: Math.max(50, Number(e.target.value) || 10000) })}
              />
            </div>

            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {[1000, 2500, 5000, 10000, 15000, 20000].map((hz) => (
                <button
                  key={hz}
                  type="button"
                  className={`btn ${filterCfg.lpfEnabled && filterCfg.lpfCutoffHz === hz ? 'btn-active' : ''}`}
                  onClick={() => patch({ lpfEnabled: true, lpfCutoffHz: hz })}
                >
                  {hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}
                </button>
              ))}
            </div>

            <p className="hint" style={{ marginTop: 'auto' }}>
              A 10 kHz LPF preserves harmonics up to the 200th (50 Hz mains) while crushing both 18.8 kHz and 30.6 kHz
              chopper spurs and broadband ADC noise. Stages above Nyquist (<code>{(fsHz / 2000).toFixed(1)} kHz</code>) are automatically bypassed.
            </p>
          </div>
        </div>
      </div>

      <div className="modal-footer">
        <button
          className="btn"
          style={{ marginRight: 'auto' }}
          onClick={() => onChange({ ...DEFAULT_SOFT_FILTER })}
        >
          RESET DEFAULTS
        </button>
        <button className="btn btn-primary" onClick={onClose}>DONE</button>
      </div>
    </div>
  );
};

/* ── 8. Axis & Scale Settings Modal ─────────────────────────────────────── */

const AxisModal: React.FC<{
  yScaleMode: YScaleMode;
  manualY: ManualYBounds;
  adcMillivolts: boolean;
  onChangeYScaleMode: (m: YScaleMode) => void;
  onChangeManualY: (next: ManualYBounds) => void;
  onClose: () => void;
}> = ({ yScaleMode, manualY, adcMillivolts, onChangeYScaleMode, onChangeManualY, onClose }) => {
  const vUnit = adcMillivolts ? 'mV' : 'V';
  const iUnit = adcMillivolts ? 'mV' : 'A';
  const patchY = (p: Partial<ManualYBounds>) => onChangeManualY({ ...manualY, ...p });

  const applyManualPreset = (vMin: number, vMax: number, iMin: number, iMax: number) => {
    onChangeYScaleMode('lock');
    onChangeManualY({ ...manualY, vMin, vMax, iMin, iMax });
  };

  return (
    <div className="modal-card">
      <div className="instrument-header">
        <div className="instrument-title">
          <span>AXIS SCALING &amp; AUTO-RANGE (1-2-5 RULES)</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body">
        <div className="sub-card">
          <h3>Y-Axis Auto-Ranging Mode</h3>
          <p className="hint">
            All auto-ranging modes snap grid divisions strictly to <code>1-2-5 × 10ⁿ</code> oscilloscope steps and align
            Voltage (left) and Current (right) ticks to the exact same horizontal gridlines.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 8 }}>
            {(
              [
                { id: 'sym', name: '±0 Symmetric', desc: 'Centers 0 on the middle gridline (ideal for AC waveforms)' },
                { id: 'zero', name: '0+ Include Zero', desc: 'Auto-ranges with 0 anchored on a gridline (ideal for DC & trends)' },
                { id: 'fit', name: 'FIT Tight Auto', desc: 'Zooms tightly to [min, max]; 0 can be off-screen for small ripple' },
                { id: 'lock', name: 'LOCK Manual', desc: 'Holds fixed min/max bounds below; use Y− / Y+ for 1-2-5 detents' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`sub-card ${yScaleMode === opt.id ? 'btn-active' : ''}`}
                style={{
                  textAlign: 'left',
                  cursor: 'pointer',
                  padding: 10,
                  gap: 4,
                  borderColor: yScaleMode === opt.id ? 'var(--status-info)' : undefined,
                }}
                onClick={() => onChangeYScaleMode(opt.id)}
              >
                <span style={{ fontWeight: 600, fontSize: 12 }}>{opt.name}</span>
                <span className="hint" style={{ fontSize: 11 }}>{opt.desc}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="card-split">
          <div className="sub-card">
            <h3>Manual / Locked Y-Bounds</h3>
            <div className="form-grid">
              <div className="field">
                <label>Voltage Min ({vUnit})</label>
                <input
                  type="number"
                  className="input"
                  value={manualY.vMin}
                  onChange={(e) => {
                    onChangeYScaleMode('lock');
                    patchY({ vMin: Number(e.target.value) });
                  }}
                />
              </div>
              <div className="field">
                <label>Voltage Max ({vUnit})</label>
                <input
                  type="number"
                  className="input"
                  value={manualY.vMax}
                  onChange={(e) => {
                    onChangeYScaleMode('lock');
                    patchY({ vMax: Number(e.target.value) });
                  }}
                />
              </div>
              <div className="field">
                <label>Current Min ({iUnit})</label>
                <input
                  type="number"
                  className="input"
                  value={manualY.iMin}
                  onChange={(e) => {
                    onChangeYScaleMode('lock');
                    patchY({ iMin: Number(e.target.value) });
                  }}
                />
              </div>
              <div className="field">
                <label>Current Max ({iUnit})</label>
                <input
                  type="number"
                  className="input"
                  value={manualY.iMax}
                  onChange={(e) => {
                    onChangeYScaleMode('lock');
                    patchY({ iMax: Number(e.target.value) });
                  }}
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => applyManualPreset(-400, 400, -10, 10)}>
                Mains ±400V / ±10A
              </button>
              <button type="button" className="btn" onClick={() => applyManualPreset(0, 60, 0, 2)}>
                DC 0..60V / 0..2A
              </button>
              <button type="button" className="btn" onClick={() => applyManualPreset(-10, 10, -10, 10)}>
                ±10 mV / ±10 mV
              </button>
            </div>
          </div>

          <div className="sub-card">
            <h3>FFT Magnitude Axis (dB)</h3>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={manualY.useManualFftDb}
                onChange={(e) => patchY({ useManualFftDb: e.target.checked })}
              />
              Lock FFT dB Floor / Ceiling (otherwise auto 20 dB/div)
            </label>
            <div className="form-grid">
              <div className="field">
                <label>FFT Floor (dB)</label>
                <input
                  type="number"
                  className="input"
                  step={10}
                  disabled={!manualY.useManualFftDb}
                  value={manualY.fftDbMin}
                  onChange={(e) => patchY({ fftDbMin: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label>FFT Ceiling (dB)</label>
                <input
                  type="number"
                  className="input"
                  step={10}
                  disabled={!manualY.useManualFftDb}
                  value={manualY.fftDbMax}
                  onChange={(e) => patchY({ fftDbMax: Number(e.target.value) })}
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => patchY({ useManualFftDb: true, fftDbMin: -100, fftDbMax: 20 })}>
                −100..+20 dB
              </button>
              <button type="button" className="btn" onClick={() => patchY({ useManualFftDb: true, fftDbMin: -120, fftDbMax: 0 })}>
                −120..0 dB
              </button>
              <button type="button" className="btn" onClick={() => patchY({ useManualFftDb: false })}>
                Auto dB
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="modal-footer">
        <button
          className="btn"
          style={{ marginRight: 'auto' }}
          onClick={() => {
            onChangeYScaleMode('sym');
            onChangeManualY({ ...DEFAULT_MANUAL_Y });
          }}
        >
          RESET DEFAULTS
        </button>
        <button className="btn btn-primary" onClick={onClose}>DONE</button>
      </div>
    </div>
  );
};

/* ── 9. Export Data Modal ──────────────────────────────────────────────── */

function pickDefaultExportSource(data: ExportDataBundle): ExportSourceId {
  if ((data.recWave?.length ?? 0) > 0) return 'rec_wave';
  if (data.recHistory.length > 0) return 'rec_trend';
  return 'rec_wave';
}

function makeDefaultFilename(src: ExportSourceId, scope: ExportScope, filt: ExportFilterMode, delim: ExportDelimiter): string {
  const d = new Date();
  const stamp =
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_` +
    `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  const ext = fileExtensionForDelimiter(delim);
  const filtTag = !isTrendSource(src) && filt === 'filtered' ? '_flt' : '';
  const scopeTag = scope === 'viewport' ? '_view' : '';
  return `sigcap_${src}${scopeTag}${filtTag}_${stamp}.${ext}`;
}

const ExportModal: React.FC<{
  exportData: ExportDataBundle;
  onLog: ModalsProps['onLog'];
  onClose: () => void;
}> = ({ exportData, onLog, onClose }) => {
  const initialSrc = useMemo(
    () => pickDefaultExportSource(exportData),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [cfg, setCfg] = useState<ExportConfig>(() => ({
    source: initialSrc,
    scope: 'viewport',
    filterMode: exportData.filterCfg.enabled ? 'filtered' : 'raw',
    delimiter: ',',
    lineEnding: '\n',
    timeUnit: 'ms',
    absTimeFormat: 'iso_utc',
    precision: 'standard',
    includeMetadata: true,
    includeHeaderRow: true,
    waveFields: { ...DEFAULT_WAVE_FIELDS },
    trendFields: { ...DEFAULT_TREND_FIELDS },
  }));

  const [customFilename, setCustomFilename] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  const patch = (p: Partial<ExportConfig>) => setCfg((prev) => ({ ...prev, ...p }));
  const trendMode = isTrendSource(cfg.source);
  const range = useMemo(() => resolveExportRange(cfg, exportData), [cfg, exportData]);

  const activeFieldCount = trendMode
    ? TREND_FIELD_META.filter((f) => cfg.trendFields[f.key]).length
    : WAVE_FIELD_META.filter((f) => cfg.waveFields[f.key]).length;

  const effectiveCfg: ExportConfig =
    !trendMode && cfg.filterMode === 'filtered' && !range.canFilter
      ? { ...cfg, filterMode: 'raw' }
      : cfg;

  const previewText = useMemo(() => {
    if (range.rowCount === 0 || activeFieldCount === 0) return '(No rows or columns selected)';
    const { chunks } = buildExportChunks(effectiveCfg, exportData, 4);
    return chunks.join('').replace(/\r\n/g, '\n').trimEnd();
  }, [effectiveCfg, exportData, range.rowCount, activeFieldCount]);

  const defaultName = useMemo(
    () => makeDefaultFilename(cfg.source, cfg.scope, effectiveCfg.filterMode, cfg.delimiter),
    [cfg.source, cfg.scope, effectiveCfg.filterMode, cfg.delimiter],
  );
  const filename = customFilename !== null ? customFilename : defaultName;

  const setWavePreset = (preset: 'all' | 'basic' | 'minimal') => {
    const next = { ...cfg.waveFields };
    for (const k of Object.keys(next) as WaveFieldKey[]) next[k] = preset === 'all';
    if (preset === 'basic') {
      next.index = true;
      next.time = true;
      next.abs_time = true;
      next.v_volts = true;
      next.i_amps = true;
      next.power_w = true;
    } else if (preset === 'minimal') {
      next.time = true;
      next.v_volts = true;
      next.i_amps = true;
    }
    patch({ waveFields: next });
  };

  const setTrendPreset = (preset: 'all' | 'basic' | 'minimal') => {
    const next = { ...cfg.trendFields };
    for (const k of Object.keys(next) as TrendFieldKey[]) next[k] = preset === 'all';
    if (preset === 'basic') {
      next.timestamp_iso = true;
      next.rel_time_s = true;
      next.v_rms = true;
      next.i_rms = true;
      next.real_power_w = true;
      next.apparent_va = true;
      next.power_factor = true;
      next.freq_hz = true;
      next.cycles = true;
      next.dropped_samples = true;
    } else if (preset === 'minimal') {
      next.rel_time_s = true;
      next.v_rms = true;
      next.i_rms = true;
      next.real_power_w = true;
      next.freq_hz = true;
    }
    patch({ trendFields: next });
  };

  const handleDownload = () => {
    if (range.rowCount === 0 || activeFieldCount === 0) return;
    const { chunks, rowCount } = buildExportChunks(effectiveCfg, exportData);
    const mime = cfg.delimiter === '\t' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8';
    const blob = new Blob(chunks, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.trim() || defaultName;
    a.click();
    URL.revokeObjectURL(url);
    onLog(
      'SYS',
      'ok',
      'EXPORT',
      `Exported ${a.download} (${rowCount.toLocaleString()} rows, ${formatBytes(blob.size)})`,
    );
    onClose();
  };

  const handleCopy = async () => {
    if (range.rowCount === 0 || activeFieldCount === 0 || range.rowCount > 50_000) return;
    try {
      const { chunks } = buildExportChunks(effectiveCfg, exportData);
      await navigator.clipboard.writeText(chunks.join(''));
      setCopiedMsg(`Copied ${range.rowCount.toLocaleString()} rows`);
      window.setTimeout(() => setCopiedMsg(null), 2000);
    } catch {
      setCopiedMsg('Clipboard denied');
      window.setTimeout(() => setCopiedMsg(null), 2000);
    }
  };

  const sources: Array<{ id: ExportSourceId; label: string; count: number }> = [
    { id: 'rec_wave', label: 'Recorded Raw Waveform', count: exportData.recWave?.length ?? 0 },
    { id: 'rec_trend', label: 'Recorded Overview Trend', count: exportData.recHistory.length },
  ];

  return (
    <div className="modal-card" style={{ maxWidth: 680 }}>
      <div className="instrument-header">
        <div className="instrument-title">
          <span>EXPORT DATA (CSV / TSV)</span>
        </div>
        <button className="btn" onClick={onClose}>✕</button>
      </div>

      <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {/* Source & Range */}
        <div className="sub-card">
          <h3>Data Source &amp; Range</h3>
          <div className="form-grid">
            <div className="field">
              <label>Buffer / Dataset</label>
              <select
                className="select"
                value={cfg.source}
                onChange={(e) => {
                  setCustomFilename(null);
                  patch({ source: e.target.value as ExportSourceId });
                }}
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id} disabled={s.count === 0}>
                    {s.label} ({s.count.toLocaleString()} {isTrendSource(s.id) ? 'pts' : 'samples'})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>Range Scope</label>
              <div className="seg-group" style={{ height: 28 }}>
                <button
                  type="button"
                  className={`seg-btn ${cfg.scope === 'viewport' ? 'active' : ''}`}
                  style={{ flex: 1, height: '100%' }}
                  onClick={() => patch({ scope: 'viewport' })}
                >
                  VIEWPORT
                </button>
                <button
                  type="button"
                  className={`seg-btn ${cfg.scope === 'buffer' ? 'active' : ''}`}
                  style={{ flex: 1, height: '100%' }}
                  onClick={() => patch({ scope: 'buffer' })}
                >
                  WHOLE BUFFER
                </button>
              </div>
            </div>

            {!trendMode && (
              <div className="field">
                <label>Waveform Signal</label>
                <div className="seg-group" style={{ height: 28 }}>
                  <button
                    type="button"
                    className={`seg-btn ${effectiveCfg.filterMode === 'raw' ? 'active' : ''}`}
                    style={{ flex: 1, height: '100%' }}
                    onClick={() => patch({ filterMode: 'raw' })}
                  >
                    RAW (UNFILTERED)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${effectiveCfg.filterMode === 'filtered' ? 'active' : ''}`}
                    style={{ flex: 1, height: '100%' }}
                    disabled={!range.canFilter}
                    title={
                      range.canFilter
                        ? `Apply soft filter (${describeSoftFilter({ ...exportData.filterCfg, enabled: true }, range.sampleRateHz || 80000)})`
                        : `Filtering capped at ${MAX_FILTER_EXPORT_SAMPLES.toLocaleString()} samples — zoom Viewport or export Raw`
                    }
                    onClick={() => patch({ filterMode: 'filtered' })}
                  >
                    SOFT-FILTERED
                  </button>
                </div>
              </div>
            )}

            <div className="field">
              <label>Filename</label>
              <input
                className="input"
                value={filename}
                onChange={(e) => setCustomFilename(e.target.value)}
              />
            </div>
          </div>

          <div className="stats-meta" style={{ marginTop: 2 }}>
            <span className="stats-pill accent">{range.rowCount.toLocaleString()} ROWS</span>
            {range.durationSec > 0 && <span>Span {formatDurationSec(range.durationSec)}</span>}
            {range.sampleRateHz > 0 && <span>· {(range.sampleRateHz / 1000).toFixed(1)} kSPS</span>}
            <span>· Est. {formatBytes(range.estimatedBytes)}</span>
            {!trendMode && cfg.filterMode === 'filtered' && !range.canFilter && (
              <span className="stats-pill warn">RAW ONLY (&gt;250k pts)</span>
            )}
            {range.rowCount > 2_000_000 && (
              <span className="stats-pill warn">LARGE CSV — CONSIDER VIEWPORT SCOPE</span>
            )}
          </div>
        </div>

        {/* Fields / Columns */}
        <div className="sub-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <h3 style={{ margin: 0 }}>Fields / Columns ({activeFieldCount} selected)</h3>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className="btn"
                onClick={() => (trendMode ? setTrendPreset('all') : setWavePreset('all'))}
              >
                All
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => (trendMode ? setTrendPreset('basic') : setWavePreset('basic'))}
              >
                Standard
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => (trendMode ? setTrendPreset('minimal') : setWavePreset('minimal'))}
              >
                Minimal
              </button>
            </div>
          </div>

          <div className="export-check-grid">
            {trendMode
              ? TREND_FIELD_META.map((f) => (
                  <label key={f.key} className="export-check">
                    <input
                      type="checkbox"
                      checked={cfg.trendFields[f.key]}
                      onChange={(e) =>
                        patch({
                          trendFields: { ...cfg.trendFields, [f.key]: e.target.checked },
                        })
                      }
                    />
                    <span>{f.label}</span>
                  </label>
                ))
              : WAVE_FIELD_META.map((f) => (
                  <label key={f.key} className="export-check">
                    <input
                      type="checkbox"
                      checked={cfg.waveFields[f.key]}
                      onChange={(e) =>
                        patch({
                          waveFields: { ...cfg.waveFields, [f.key]: e.target.checked },
                        })
                      }
                    />
                    <span>{f.label}</span>
                  </label>
                ))}
          </div>
        </div>

        {/* Formatting Options */}
        <div className="sub-card">
          <h3>Formatting Options</h3>
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
            <div className="field">
              <label>Delimiter</label>
              <select
                className="select"
                value={cfg.delimiter}
                onChange={(e) => patch({ delimiter: e.target.value as ExportDelimiter })}
              >
                <option value=",">Comma , (.csv)</option>
                <option value=";">Semicolon ; (.csv)</option>
                <option value={'\t'}>Tab \t (.tsv)</option>
              </select>
            </div>

            {!trendMode ? (
              <div className="field">
                <label>Rel. Time Unit</label>
                <select
                  className="select"
                  value={cfg.timeUnit}
                  disabled={!cfg.waveFields.time}
                  onChange={(e) => patch({ timeUnit: e.target.value as ExportTimeUnit })}
                >
                  <option value="s">Seconds (s)</option>
                  <option value="ms">Milliseconds (ms)</option>
                  <option value="us">Microseconds (µs)</option>
                </select>
              </div>
            ) : (
              <div className="field">
                <label>Line Endings</label>
                <select
                  className="select"
                  value={cfg.lineEnding}
                  onChange={(e) => patch({ lineEnding: e.target.value as ExportLineEnding })}
                >
                  <option value={'\n'}>LF (\n)</option>
                  <option value={'\r\n'}>CRLF (\r\n)</option>
                </select>
              </div>
            )}

            <div className="field">
              <label>Absolute Time</label>
              <select
                className="select"
                value={cfg.absTimeFormat}
                disabled={trendMode ? !cfg.trendFields.timestamp_iso : !cfg.waveFields.abs_time}
                onChange={(e) => patch({ absTimeFormat: e.target.value as ExportAbsTimeFormat })}
              >
                <option value="iso_utc">ISO 8601 UTC</option>
                <option value="iso_local">Local ISO</option>
                <option value="epoch_s">Unix Epoch (s)</option>
                <option value="epoch_ms">Unix Epoch (ms)</option>
              </select>
            </div>

            <div className="field">
              <label>Precision</label>
              <select
                className="select"
                value={cfg.precision}
                onChange={(e) => patch({ precision: e.target.value as ExportPrecision })}
              >
                <option value="compact">Compact (2–4)</option>
                <option value="standard">Standard (4–6)</option>
                <option value="high">High (6–8)</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 18px', marginTop: 4, alignItems: 'center' }}>
            <label className="export-check">
              <input
                type="checkbox"
                checked={cfg.includeMetadata}
                onChange={(e) => patch({ includeMetadata: e.target.checked })}
              />
              <span>Include <code># SigCap</code> metadata comment line</span>
            </label>
            <label className="export-check">
              <input
                type="checkbox"
                checked={cfg.includeHeaderRow}
                onChange={(e) => patch({ includeHeaderRow: e.target.checked })}
              />
              <span>Include column header row</span>
            </label>
            {!trendMode && (
              <label className="export-check">
                <input
                  type="checkbox"
                  checked={cfg.lineEnding === '\r\n'}
                  onChange={(e) => patch({ lineEnding: e.target.checked ? '\r\n' : '\n' })}
                />
                <span>CRLF (Windows/Excel)</span>
              </label>
            )}
          </div>
        </div>

        {/* Live Output Preview */}
        <div className="sub-card">
          <h3>Preview (First Rows)</h3>
          <pre className="export-preview">{previewText}</pre>
        </div>
      </div>

      <div className="modal-footer">
        <button
          type="button"
          className="btn"
          style={{ marginRight: 'auto' }}
          disabled={range.rowCount === 0 || activeFieldCount === 0 || range.rowCount > 50_000}
          title={
            range.rowCount > 50_000
              ? 'Clipboard copy limited to ≤50,000 rows — use Download instead'
              : 'Copy formatted output to clipboard'
          }
          onClick={() => void handleCopy()}
        >
          {copiedMsg ?? 'Copy to Clipboard'}
        </button>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button
          className="btn btn-primary"
          disabled={range.rowCount === 0 || activeFieldCount === 0}
          onClick={handleDownload}
        >
          Download {fileExtensionForDelimiter(cfg.delimiter).toUpperCase()} ({range.rowCount.toLocaleString()} rows)
        </button>
      </div>
    </div>
  );
};
