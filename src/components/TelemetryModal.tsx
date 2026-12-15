import { useEffect, useState } from 'react';
import type { SigCapTransport } from '../lib/transport';
import type { DeviceStatus, TelemetryConfig } from '../lib/types';

interface Props {
  transport: SigCapTransport | null;
  status: DeviceStatus | null;
  onStatusUpdated: React.Dispatch<React.SetStateAction<DeviceStatus | null>>;
  onClose: () => void;
}

export function TelemetryModal({ transport, status, onStatusUpdated, onClose }: Props) {
  const mac = status?.mac;
  const supported = !!status?.telemetry;
  const [config, setConfig] = useState<TelemetryConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!transport || !supported) return;
    let cancelled = false;
    setBusy(true);
    setError('');
    setSaved(false);
    setConfig(null);
    transport.getTelemetry().then((current) => {
      if (cancelled) return;
      setConfig(current);
      onStatusUpdated((s) => s && s.mac === mac ? { ...s, telemetry: current } : s);
      setEnabled(current.enabled);
    }).catch((err) => {
      if (!cancelled) setError(String(err));
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [transport, supported, refresh, mac, onStatusUpdated]);

  async function save() {
    if (!transport || !status || !config || busy) return;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const result = await transport.setTelemetry(enabled);
      if (result.enabled !== enabled) throw new Error('Device did not confirm the change.');
      setConfig(result);
      onStatusUpdated((s) => s && s.mac === mac ? { ...s, telemetry: result } : s);
      setSaved(true);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const demo = transport?.kind === 'demo';
  return (
    <div className="modal-card" style={{ width: 'min(480px, 96vw)' }}>
      <div className="instrument-header">
        <div className="instrument-title">UDP TELEMETRY</div>
        <div className="instrument-controls">
          <button className="btn" aria-label="Close telemetry settings" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="modal-body">
        {!transport || !status ? (
          <div className="alert-banner">Connect to a device to configure telemetry.</div>
        ) : !supported ? (
          <div className="alert-banner">This device requires SigCapFW 0.7.0 or later for UDP telemetry.</div>
        ) : (
          <>
            <div className="sub-card">
              <h3>
                <span className={`status-dot ${config?.enabled ? 'ok' : ''}`} />
                {demo ? 'Demo' : status.wifi.hostname || status.mac}
                {config && (config.enabled ? ' · Enabled' : ' · Disabled')}
              </h3>
              {config ? (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" checked={enabled} disabled={busy}
                      onChange={(e) => { setEnabled(e.target.checked); setSaved(false); setError(''); }} />
                    Broadcast power and energy over Wi-Fi
                  </label>
                  <p className="hint">
                    UDP port {config.port} · Every {config.interval_ms / 1000} s · Power and energy summary
                  </p>
                </>
              ) : busy && <p className="hint">Reading device settings…</p>}
            </div>
            <p className="hint">
              {demo ? 'Demo changes last for this session. No packets are sent.' :
                'Anyone on the local network can receive these unencrypted readings. The device remembers this setting after restart and when joining another network.'}
            </p>
            {saved && <div role="status" className="alert-banner ok">
              {demo ? 'Demo updated.' : 'Saved on device.'} Telemetry is {config?.enabled ? 'on' : 'off'}.
            </div>}
            {error && <div role="alert" className="alert-banner error">{error}</div>}
          </>
        )}
      </div>
      <div className="modal-footer">
        {supported && transport && (
          <button className="btn" disabled={busy} onClick={() => setRefresh((n) => n + 1)}>REFRESH</button>
        )}
        <button className="btn" onClick={onClose}>CLOSE</button>
        {supported && transport && (
          <button className="btn btn-primary" disabled={busy || !config || enabled === config.enabled}
            onClick={save}>{busy && config ? 'SAVING…' : demo ? 'APPLY' : 'SAVE TO DEVICE'}</button>
        )}
      </div>
    </div>
  );
}
