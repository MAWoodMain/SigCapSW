import React, { useEffect, useRef, useState } from 'react';
import { CaptureOptions, TransportKind } from '../lib/types';

export type ModalId = 'none' | 'connect' | 'wifi' | 'adc' | 'cal' | 'filter' | 'axis' | 'export' | 'diag' | 'about';
export type GraphViewMode = 'time' | 'fft' | 'split' | 'roll' | 'rec';

interface TopMenuBarProps {
  transportKind: TransportKind;
  transportLabel: string;
  liveRunning: boolean;
  graphView: GraphViewMode;
  acCoupling: boolean;
  adcMillivolts: boolean;
  filterEnabled: boolean;
  filterSummary: string;
  theme: 'dark' | 'light';
  highContrast: boolean;
  colorblind: boolean;
  dockCollapsed: boolean;
  hasDataset: boolean;
  onOpenModal: (m: ModalId) => void;
  onDisconnect: () => void;
  onStartDemo: () => void;
  onToggleLive: () => void;
  onSingleCapture: () => void;
  onApplyPreset: (preset: Partial<CaptureOptions>, opts?: { liveIntervalMs?: number; viewMode?: GraphViewMode; startLive?: boolean }) => void;
  onResetCaptureDefaults: () => void;
  onExportCsv: () => void;
  onSetGraphView: (v: GraphViewMode) => void;
  onToggleAc: () => void;
  onToggleAdcMv: () => void;
  onToggleFilter: () => void;
  onSetTheme: (t: 'dark' | 'light') => void;
  onToggleHighContrast: () => void;
  onToggleColorblind: () => void;
  onToggleDock: () => void;
  onRefreshStatus: () => void;
}

export const TopMenuBar: React.FC<TopMenuBarProps> = ({
  transportKind,
  transportLabel,
  liveRunning,
  graphView,
  acCoupling,
  adcMillivolts,
  filterEnabled,
  filterSummary,
  theme,
  highContrast,
  colorblind,
  dockCollapsed,
  hasDataset,
  onOpenModal,
  onDisconnect,
  onStartDemo,
  onToggleLive,
  onSingleCapture,
  onApplyPreset,
  onResetCaptureDefaults,
  onExportCsv,
  onSetGraphView,
  onToggleAc,
  onToggleAdcMv,
  onToggleFilter,
  onSetTheme,
  onToggleHighContrast,
  onToggleColorblind,
  onToggleDock,
  onRefreshStatus,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const act = (fn: () => void) => () => {
    setOpenMenu(null);
    fn();
  };

  const connected = transportKind !== 'disconnected';
  const dotClass =
    transportKind === 'usb'
      ? 'ok'
      : transportKind === 'network'
        ? 'info'
        : transportKind === 'demo'
          ? 'warn'
          : '';

  return (
    <header className="menubar" ref={barRef}>
      <div className="menubar-left">
        {/* Device Menu */}
        <div className="menu-trigger">
          <button
            className={`menu-btn ${openMenu === 'device' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'device' ? null : 'device')}
            onMouseEnter={() => openMenu && setOpenMenu('device')}
          >
            Device
          </button>
          {openMenu === 'device' && (
            <div className="menu-dropdown">
              <button className="menu-item" onClick={act(() => onOpenModal('connect'))}>
                <span>Connect USB / Network…</span>
                <span className="menu-item-shortcut">Ctrl+K</span>
              </button>
              <button className="menu-item" onClick={act(onStartDemo)}>
                <span>Start Demo Simulation</span>
              </button>
              <button className="menu-item" disabled={!connected} onClick={act(onRefreshStatus)}>
                <span>Refresh Device Status</span>
              </button>
              <div className="menu-sep" />
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('wifi'))}>
                <span>Wi-Fi &amp; mDNS Provisioning…</span>
              </button>
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('diag'))}>
                <span>Diagnostics &amp; Self-Test…</span>
              </button>
              <a
                className="menu-item"
                href="https://mawoodmain.github.io/SigCapFW/"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>Flash Latest Firmware (USB-C) ↗</span>
              </a>
              <div className="menu-sep" />
              <button className="menu-item" disabled={!connected} onClick={act(onDisconnect)}>
                <span>Disconnect</span>
              </button>
            </div>
          )}
        </div>

        {/* Capture Menu */}
        <div className="menu-trigger">
          <button
            className={`menu-btn ${openMenu === 'capture' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'capture' ? null : 'capture')}
            onMouseEnter={() => openMenu && setOpenMenu('capture')}
          >
            Capture
          </button>
          {openMenu === 'capture' && (
            <div className="menu-dropdown">
              <button className="menu-item" disabled={!connected} onClick={act(onToggleLive)}>
                <span>{liveRunning ? 'Stop Live Sweep' : 'Start Live Sweep'}</span>
                <span className="menu-item-shortcut">Space</span>
              </button>
              <button className="menu-item" disabled={!connected} onClick={act(onSingleCapture)}>
                <span>Single Capture</span>
                <span className="menu-item-shortcut">S</span>
              </button>
              <div className="menu-sep" />
              <div className="menu-section-label">Presets</div>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset(
                    { count: 3200, rate_hz: 80000, mode: 'll', sclk_hz: 26666667 },
                    { liveIntervalMs: 0, viewMode: 'roll', startLive: true },
                  ),
                )}
              >
                <span>Gapless NILM Stream (80 kSPS · 0-drop max)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset(
                    { count: 4000, rate_hz: 100000, mode: 'll', sclk_hz: 26666667 },
                    { liveIntervalMs: 0, viewMode: 'roll', startLive: true },
                  ),
                )}
              >
                <span>High-Rate Stream (100 kSPS · 391 KiB/s)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset(
                    { count: 400, rate_hz: 10000, mode: 'll', sclk_hz: 26666667 },
                    { liveIntervalMs: 0, viewMode: 'roll', startLive: true },
                  ),
                )}
              >
                <span>Low-BW Rolling (10 kSPS · 40 KiB/s)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() => onApplyPreset({ count: 8192, rate_hz: 250000, mode: 'll', sclk_hz: 26666667 }))}
              >
                <span>High-BW Burst FFT (250 kSPS)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() => onApplyPreset({ count: 16384, rate_hz: 0, mode: 'll', sclk_hz: 26666667 }))}
              >
                <span>Max Burst (~428 kSPS)</span>
              </button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(onResetCaptureDefaults)}>
                <span>Reset to Default Capture Settings</span>
              </button>
              <button className="menu-item" disabled={!hasDataset} onClick={act(onExportCsv)}>
                <span>Export Data (CSV / TSV)…</span>
              </button>
            </div>
          )}
        </div>

        {/* Settings Menu */}
        <div className="menu-trigger">
          <button
            className={`menu-btn ${openMenu === 'settings' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'settings' ? null : 'settings')}
            onMouseEnter={() => openMenu && setOpenMenu('settings')}
          >
            Settings
          </button>
          {openMenu === 'settings' && (
            <div className="menu-dropdown">
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('wifi'))}>
                <span>Wi-Fi Credentials &amp; TX Power…</span>
              </button>
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('adc'))}>
                <span>ADC Ranges &amp; Registers…</span>
              </button>
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('cal'))}>
                <span>Channel Calibration (NVS)…</span>
              </button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(() => onOpenModal('filter'))}>
                <span>DSP Soft Filter (Chopper / LPF)…</span>
                <span className="menu-item-shortcut">{filterEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          )}
        </div>

        {/* Display Menu */}
        <div className="menu-trigger">
          <button
            className={`menu-btn ${openMenu === 'display' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'display' ? null : 'display')}
            onMouseEnter={() => openMenu && setOpenMenu('display')}
          >
            Display
          </button>
          {openMenu === 'display' && (
            <div className="menu-dropdown">
              <div className="menu-section-label">Graph Layout</div>
              {(['time', 'fft', 'split', 'roll', 'rec'] as GraphViewMode[]).map((m) => (
                <button key={m} className="menu-item" onClick={act(() => onSetGraphView(m))}>
                  <span>
                    <span className="menu-item-check">{graphView === m ? '✓' : ''}</span>
                    {m === 'time'
                      ? 'Time-Domain Waveform'
                      : m === 'fft'
                        ? 'FFT Spectrum'
                        : m === 'split'
                          ? 'Split (Time + FFT)'
                          : m === 'roll'
                            ? 'Rolling Scope (Real-Time)'
                            : 'Long-Duration Recorder (REC)'}
                  </span>
                </button>
              ))}
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(onToggleAc)}>
                <span>
                  <span className="menu-item-check">{acCoupling ? '✓' : ''}</span>
                  AC Coupling (Remove DC)
                </span>
              </button>
              <button className="menu-item" onClick={act(onToggleAdcMv)}>
                <span>
                  <span className="menu-item-check">{adcMillivolts ? '✓' : ''}</span>
                  Show Raw ADC Input (mV)
                </span>
              </button>
              <button className="menu-item" onClick={act(onToggleFilter)}>
                <span>
                  <span className="menu-item-check">{filterEnabled ? '✓' : ''}</span>
                  Soft Filter ({filterEnabled ? filterSummary : 'Chopper / LPF'})
                </span>
              </button>
              <button className="menu-item" onClick={act(() => onOpenModal('axis'))}>
                <span>Axis &amp; Scale Settings…</span>
              </button>
              <button className="menu-item" onClick={act(onToggleDock)}>
                <span>
                  <span className="menu-item-check">{!dockCollapsed ? '✓' : ''}</span>
                  Show Bottom Utility Dock
                </span>
              </button>
              <div className="menu-sep" />
              <div className="menu-section-label">Theme</div>
              <button className="menu-item" onClick={act(() => onSetTheme('dark'))}>
                <span>
                  <span className="menu-item-check">{theme === 'dark' ? '✓' : ''}</span>
                  Dark Instrument
                </span>
              </button>
              <button className="menu-item" onClick={act(() => onSetTheme('light'))}>
                <span>
                  <span className="menu-item-check">{theme === 'light' ? '✓' : ''}</span>
                  Light Bench
                </span>
              </button>
              <button className="menu-item" onClick={act(onToggleHighContrast)}>
                <span>
                  <span className="menu-item-check">{highContrast ? '✓' : ''}</span>
                  High Contrast
                </span>
              </button>
              <button className="menu-item" onClick={act(onToggleColorblind)}>
                <span>
                  <span className="menu-item-check">{colorblind ? '✓' : ''}</span>
                  Colorblind Palette
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Help Menu */}
        <div className="menu-trigger">
          <button
            className={`menu-btn ${openMenu === 'help' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'help' ? null : 'help')}
            onMouseEnter={() => openMenu && setOpenMenu('help')}
          >
            Help
          </button>
          {openMenu === 'help' && (
            <div className="menu-dropdown">
              <button className="menu-item" onClick={act(() => onOpenModal('about'))}>
                <span>About SigCap &amp; Links…</span>
              </button>
              <div className="menu-sep" />
              <a
                className="menu-item"
                href="https://mawoodmain.github.io/SigCapFW/"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>Web Firmware Flasher (USB-C) ↗</span>
              </a>
              <a
                className="menu-item"
                href="https://github.com/MAWoodMain/SigCapFW/releases"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>Firmware Releases (SigCapFW) ↗</span>
              </a>
              <a
                className="menu-item"
                href="https://github.com/MAWoodMain/SigCapHW"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>Hardware Design (SigCapHW) ↗</span>
              </a>
            </div>
          )}
        </div>
      </div>

      <div className="menubar-right">
        <button className="conn-pill" onClick={() => onOpenModal('connect')} title="Manage USB & Network connections">
          <span className={`status-dot ${dotClass}`} />
          <span>{connected ? transportLabel : 'Not Connected — Click to Connect'}</span>
        </button>
      </div>
    </header>
  );
};
