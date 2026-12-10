import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BottomDock } from './components/BottomDock';
import { Modals } from './components/Modals';
import { TelemetryStrip } from './components/TelemetryStrip';
import { GraphViewMode, ModalId, TopMenuBar } from './components/TopMenuBar';
import { WaveformGraph } from './components/WaveformGraph';
import { datasetToCsv } from './lib/binary';
import {
  DemoTransport,
  HttpNetworkTransport,
  SigCapTransport,
  WebSerialTransport,
} from './lib/transport';
import {
  AdcRegsResponse,
  CalibrationData,
  CaptureDataset,
  CaptureOptions,
  DeviceStatus,
  LogEntry,
  TransportKind,
  WifiStatus,
} from './lib/types';

const LS_THEME = 'sigcap.theme';
const LS_CONTRAST = 'sigcap.contrast';
const LS_COLORBLIND = 'sigcap.colorblind';
const LS_HOSTS = 'sigcap.recentHosts';

function loadRecentHosts(): string[] {
  try {
    const raw = localStorage.getItem(LS_HOSTS);
    if (!raw) return ['sigcap-cd5c.local'];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((x): x is string => typeof x === 'string').slice(0, 6);
    }
  } catch {
    // ignore storage errors
  }
  return ['sigcap-cd5c.local'];
}

function nowTimeStr(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0').slice(0, 2);
}

export const App: React.FC = () => {
  const [transport, setTransport] = useState<SigCapTransport | null>(null);
  const transportRef = useRef<SigCapTransport | null>(null);

  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [adcRegs, setAdcRegs] = useState<AdcRegsResponse | null>(null);
  const [dataset, setDataset] = useState<CaptureDataset | null>(null);

  const [captureOpts, setCaptureOpts] = useState<CaptureOptions>({
    count: 4096,
    rate_hz: 100000,
    mode: 'll',
    sclk_hz: 20000000,
  });
  const captureOptsRef = useRef(captureOpts);
  captureOptsRef.current = captureOpts;

  const [liveRunning, setLiveRunning] = useState(false);
  const [liveIntervalMs, setLiveIntervalMs] = useState(500);
  const [busyCapture, setBusyCapture] = useState(false);
  const capturingRef = useRef(false);

  const [graphView, setGraphView] = useState<GraphViewMode>('split');
  const [acCoupling, setAcCoupling] = useState(false);
  const [adcMillivolts, setAdcMillivolts] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activeModal, setActiveModal] = useState<ModalId>('none');

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem(LS_THEME) === 'light' ? 'light' : 'dark',
  );
  const [highContrast, setHighContrast] = useState<boolean>(
    () => localStorage.getItem(LS_CONTRAST) === '1',
  );
  const [colorblind, setColorblind] = useState<boolean>(
    () => localStorage.getItem(LS_COLORBLIND) === '1',
  );
  const [recentHosts, setRecentHosts] = useState<string[]>(loadRecentHosts);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const logIdRef = useRef(1);
  const [consoleLines, setConsoleLines] = useState<string[]>([]);

  const addLog = useCallback(
    (
      source: LogEntry['source'],
      level: LogEntry['level'],
      type: string,
      message: string,
    ) => {
      const entry: LogEntry = {
        id: logIdRef.current++,
        time: nowTimeStr(),
        source,
        level,
        type,
        message,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 250));
    },
    [],
  );

  // Sync theme attributes to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.contrast = highContrast ? 'high' : 'normal';
    root.dataset.colorblind = colorblind ? 'true' : 'false';
    try {
      localStorage.setItem(LS_THEME, theme);
      localStorage.setItem(LS_CONTRAST, highContrast ? '1' : '0');
      localStorage.setItem(LS_COLORBLIND, colorblind ? '1' : '0');
    } catch {
      // ignore
    }
  }, [theme, highContrast, colorblind]);

  const transportKind: TransportKind = transport?.kind ?? 'disconnected';
  const transportLabel = transport?.label ?? 'Disconnected';

  const rememberHost = useCallback((host: string) => {
    const cleaned = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    setRecentHosts((prev) => {
      const next = [cleaned, ...prev.filter((h) => h !== cleaned)].slice(0, 6);
      try {
        localStorage.setItem(LS_HOSTS, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const disconnect = useCallback(async () => {
    setLiveRunning(false);
    const cur = transportRef.current;
    transportRef.current = null;
    setTransport(null);
    if (cur) {
      try {
        await cur.disconnect();
      } catch {
        // ignore close errors
      }
      addLog('SYS', 'info', 'DISCONNECT', `Closed ${cur.label}`);
    }
    setStatus(null);
    setAdcRegs(null);
  }, [addLog]);

  const refreshDeviceState = useCallback(
    async (t: SigCapTransport) => {
      const [s, regs] = await Promise.all([t.getStatus(), t.getAdcRegs()]);
      setStatus(s);
      setAdcRegs(regs);
      return { s, regs };
    },
    [],
  );

  const triggerSingleCapture = useCallback(
    async (overrideTransport?: SigCapTransport, overrideOpts?: CaptureOptions) => {
      const t = overrideTransport ?? transportRef.current;
      if (!t || capturingRef.current) return;
      capturingRef.current = true;
      setBusyCapture(true);
      try {
        const opts = overrideOpts ?? captureOptsRef.current;
        const ds = await t.capture(opts);
        setDataset(ds);
        const src: LogEntry['source'] =
          t.kind === 'usb' ? 'USB' : t.kind === 'network' ? 'NET' : 'DEMO';
        addLog(
          src,
          ds.crcVerified ? 'ok' : 'warn',
          'CAPTURE',
          `#${ds.id} · ${ds.header.sampleCount} pts @ ${(ds.header.achievedRateHz / 1000).toFixed(1)} kSPS · ` +
            `${ds.metrics.vRms.toFixed(1)} Vrms / ${ds.metrics.iRms.toFixed(2)} Arms / ${ds.metrics.realPowerW.toFixed(1)} W (${ds.transferMs.toFixed(0)} ms)`,
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        addLog('CAP', 'error', 'CAP_ERR', msg);
        setLiveRunning(false);
      } finally {
        capturingRef.current = false;
        setBusyCapture(false);
      }
    },
    [addLog],
  );

  const connectUsb = useCallback(
    async (allPorts: boolean) => {
      await disconnect();
      const t = await WebSerialTransport.connect({
        allPorts,
        onLine: (line) => {
          setConsoleLines((prev) => [...prev.slice(-199), line]);
        },
        onDisconnect: () => {
          if (transportRef.current === t) {
            transportRef.current = null;
            setTransport(null);
            setLiveRunning(false);
            addLog('USB', 'warn', 'DETACHED', 'USB serial device disconnected');
          }
        },
      });
      transportRef.current = t;
      setTransport(t);
      const { s } = await refreshDeviceState(t);
      addLog('USB', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.power_source})`);
      // Over USB base64, default to a brisk 2048-pair capture for snappy live sweeps
      setCaptureOpts((prev) => ({ ...prev, count: Math.min(prev.count, 2048) }));
    },
    [addLog, disconnect, refreshDeviceState],
  );

  const connectNetwork = useCallback(
    async (host: string) => {
      await disconnect();
      const t = await HttpNetworkTransport.connect(host);
      transportRef.current = t;
      setTransport(t);
      rememberHost(host);
      const { s } = await refreshDeviceState(t);
      addLog('NET', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.wifi.ip || host})`);
    },
    [addLog, disconnect, refreshDeviceState, rememberHost],
  );

  const startDemo = useCallback(async () => {
    await disconnect();
    const t = new DemoTransport();
    transportRef.current = t;
    setTransport(t);
    const { s } = await refreshDeviceState(t);
    addLog('DEMO', 'ok', 'CONNECTED', `Demo bench mode active (${s.board} ${s.rev} v${s.fw_version})`);
    const demoOpts: CaptureOptions = { count: 8192, rate_hz: 200000, mode: 'll', sclk_hz: 20000000 };
    setCaptureOpts(demoOpts);
    await triggerSingleCapture(t, demoOpts);
    setLiveRunning(true);
  }, [addLog, disconnect, refreshDeviceState, triggerSingleCapture]);

  // Non-overlapping live continuous sweep loop
  useEffect(() => {
    if (!liveRunning || !transport) return;
    let cancelled = false;
    let timer: number | undefined;

    const tick = async () => {
      if (cancelled) return;
      await triggerSingleCapture();
      if (!cancelled) {
        timer = window.setTimeout(tick, Math.max(120, liveIntervalMs));
      }
    };

    timer = window.setTimeout(tick, 80);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [liveRunning, liveIntervalMs, transport, triggerSingleCapture]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveModal('connect');
        return;
      }
      if (inInput || activeModal !== 'none') return;

      if (e.code === 'Space') {
        if (transportRef.current) {
          e.preventDefault();
          setLiveRunning((r) => !r);
        }
      } else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) {
        if (transportRef.current) {
          e.preventDefault();
          void triggerSingleCapture();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal, triggerSingleCapture]);

  const handleExportCsv = useCallback(() => {
    if (!dataset) return;
    const csv = datasetToCsv(dataset);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sigcap_capture_${dataset.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    addLog('SYS', 'ok', 'EXPORT', `Exported sigcap_capture_${dataset.id}.csv (${dataset.header.sampleCount} rows)`);
  }, [addLog, dataset]);

  const handleApplyPreset = useCallback(
    (preset: Partial<CaptureOptions>) => {
      setCaptureOpts((prev) => {
        const next = { ...prev, ...preset };
        addLog('SYS', 'info', 'PRESET', `Capture preset: ${next.count} pts @ ${(next.rate_hz / 1000).toFixed(0)} kSPS (${next.mode.toUpperCase()})`);
        return next;
      });
    },
    [addLog],
  );

  const handleRefreshStatus = useCallback(() => {
    const t = transportRef.current;
    if (!t) return;
    void refreshDeviceState(t)
      .then(() => addLog('SYS', 'info', 'REFRESH', 'Refreshed device status & ADC registers'))
      .catch((e) => addLog('SYS', 'error', 'REFRESH', e instanceof Error ? e.message : String(e)));
  }, [addLog, refreshDeviceState]);

  const handleSendRawConsole = useCallback(
    async (cmd: string) => {
      const t = transportRef.current;
      if (!t?.sendRaw) return;
      setConsoleLines((prev) => [...prev.slice(-199), `> ${cmd}`]);
      try {
        const out = await t.sendRaw(cmd);
        if (out && t.kind !== 'usb') {
          setConsoleLines((prev) => [...prev.slice(-199), out]);
        }
      } catch (e) {
        setConsoleLines((prev) => [...prev.slice(-199), `ERR: ${e instanceof Error ? e.message : String(e)}`]);
      }
    },
    [],
  );

  const handleWifiUpdated = useCallback((w: WifiStatus) => {
    setStatus((prev) => (prev ? { ...prev, wifi: w } : prev));
  }, []);

  const handleCalUpdated = useCallback((c: CalibrationData) => {
    setStatus((prev) => (prev ? { ...prev, calibration: c } : prev));
  }, []);

  const themeKey = `${theme}-${highContrast ? 'hc' : 'n'}-${colorblind ? 'cb' : 'std'}`;

  return (
    <div className="app-shell">
      <TopMenuBar
        transportKind={transportKind}
        transportLabel={transportLabel}
        liveRunning={liveRunning}
        graphView={graphView}
        acCoupling={acCoupling}
        adcMillivolts={adcMillivolts}
        theme={theme}
        highContrast={highContrast}
        colorblind={colorblind}
        dockCollapsed={dockCollapsed}
        hasDataset={dataset !== null}
        onOpenModal={setActiveModal}
        onDisconnect={() => void disconnect()}
        onStartDemo={() => void startDemo()}
        onToggleLive={() => setLiveRunning((r) => !r)}
        onSingleCapture={() => void triggerSingleCapture()}
        onApplyPreset={handleApplyPreset}
        onExportCsv={handleExportCsv}
        onSetGraphView={setGraphView}
        onToggleAc={() => setAcCoupling((v) => !v)}
        onToggleAdcMv={() => setAdcMillivolts((v) => !v)}
        onSetTheme={setTheme}
        onToggleHighContrast={() => setHighContrast((v) => !v)}
        onToggleColorblind={() => setColorblind((v) => !v)}
        onToggleDock={() => setDockCollapsed((v) => !v)}
        onRefreshStatus={handleRefreshStatus}
      />

      <TelemetryStrip
        transportKind={transportKind}
        status={status}
        adcRegs={adcRegs}
        dataset={dataset}
        liveRunning={liveRunning}
        adcMillivolts={adcMillivolts}
        onOpenConnect={() => setActiveModal('connect')}
        onOpenWifi={() => setActiveModal('wifi')}
      />

      <main className="workspace">
        <WaveformGraph
          dataset={dataset}
          connected={transport !== null}
          liveRunning={liveRunning}
          busy={busyCapture}
          viewMode={graphView}
          acCoupling={acCoupling}
          adcMillivolts={adcMillivolts}
          themeKey={themeKey}
          onSetViewMode={setGraphView}
          onToggleLive={() => setLiveRunning((r) => !r)}
          onSingleCapture={() => void triggerSingleCapture()}
          onToggleAc={() => setAcCoupling((v) => !v)}
          onToggleAdcMv={() => setAdcMillivolts((v) => !v)}
          onExportCsv={handleExportCsv}
          onOpenConnect={() => setActiveModal('connect')}
          onStartDemo={() => void startDemo()}
        />

        <BottomDock
          collapsed={dockCollapsed}
          onToggleCollapse={() => setDockCollapsed((v) => !v)}
          logs={logs}
          onClearLogs={() => setLogs([])}
          captureOpts={captureOpts}
          liveIntervalMs={liveIntervalMs}
          onChangeCaptureOpts={setCaptureOpts}
          onChangeLiveInterval={setLiveIntervalMs}
          transportKind={transportKind}
          status={status}
          adcRegs={adcRegs}
          consoleLines={consoleLines}
          onSendRawConsole={transport?.sendRaw ? handleSendRawConsole : undefined}
          onRefreshStatus={handleRefreshStatus}
          onOpenWifi={() => setActiveModal('wifi')}
          onOpenAdc={() => setActiveModal('adc')}
          onOpenCal={() => setActiveModal('cal')}
        />
      </main>

      <Modals
        activeModal={activeModal}
        onClose={() => setActiveModal('none')}
        transport={transport}
        transportKind={transportKind}
        status={status}
        adcRegs={adcRegs}
        recentHosts={recentHosts}
        onConnectUsb={connectUsb}
        onConnectNetwork={connectNetwork}
        onStartDemo={startDemo}
        onDisconnect={disconnect}
        onStatusUpdated={setStatus}
        onWifiUpdated={handleWifiUpdated}
        onAdcUpdated={setAdcRegs}
        onCalUpdated={handleCalUpdated}
        onLog={addLog}
      />
    </div>
  );
};

export default App;
