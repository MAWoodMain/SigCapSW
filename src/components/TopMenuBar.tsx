import React, { useEffect, useRef, useState } from 'react';
import { CaptureOptions, TransportKind } from '../lib/types';

export type ModalId = 'none' | 'connect' | 'wifi' | 'telemetry' | 'adc' | 'cal' | 'filter' | 'axis' | 'export' | 'diag' | 'about';

interface TopMenuBarProps {
  transportKind: TransportKind;
  transportLabel: string;
  liveRunning: boolean;
  recShowFft: boolean;
  recSyncOverview: boolean;
  acCoupling: boolean;
  adcMillivolts: boolean;
  filterEnabled: boolean;
  filterSummary: string;
  theme: 'dark' | 'light';
  highContrast: boolean;
  colorblind: boolean;
  dockCollapsed: boolean;
  hasData: boolean;
  onOpenModal: (m: ModalId) => void;
  onDisconnect: () => void;
  onStartDemo: () => void;
  onToggleLive: () => void;
  onClearRec: () => void;
  onApplyPreset: (preset: Partial<CaptureOptions>, opts?: { startLive?: boolean }) => void;
  onResetCaptureDefaults: () => void;
  onExportCsv: () => void;
  onToggleShowFft: () => void;
  onToggleSyncOverview: () => void;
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
  recShowFft,
  recSyncOverview,
  acCoupling,
  adcMillivolts,
  filterEnabled,
  filterSummary,
  theme,
  highContrast,
  colorblind,
  dockCollapsed,
  hasData,
  onOpenModal,
  onDisconnect,
  onStartDemo,
  onToggleLive,
  onClearRec,
  onApplyPreset,
  onResetCaptureDefaults,
  onExportCsv,
  onToggleShowFft,
  onToggleSyncOverview,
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
                <span>Flash Latest Firmware (USB-C)</span>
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
                <span>{liveRunning ? 'Stop Recording' : 'Start Recording'}</span>
                <span className="menu-item-shortcut">Space</span>
              </button>
              <button className="menu-item" disabled={!hasData} onClick={act(onClearRec)}>
                <span>Clear Recording Buffer</span>
              </button>
              <div className="menu-sep" />
              <div className="menu-section-label">Sample Rate Presets</div>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 5000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>5 kSPS · 64× OSR (Lowest noise ~7 mA)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 10000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>10 kSPS · 34× OSR (Low noise ~9 mA)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 20000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>20 kSPS · 18× OSR (~13 mA raw)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 40000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>40 kSPS · 9× OSR (~18 mA raw / 11 mA flt)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 80000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>80 kSPS · 4× OSR (~14 mA flt · NILM)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 250000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>250 kSPS · 1× (0–120 kHz clean · 12 mA flt)</span>
              </button>
              <button
                className="menu-item"
                onClick={act(() =>
                  onApplyPreset({ rate_hz: 320000, mode: 'll', sclk_hz: 26666667, osr: 0 }, { startLive: true }),
                )}
              >
                <span>320 kSPS · 1× (Max gapless · 160 kHz BW)</span>
              </button>
              <div className="menu-sep" />
              <button className="menu-item" onClick={act(onResetCaptureDefaults)}>
                <span>Reset Default Settings</span>
              </button>
              <button className="menu-item" disabled={!hasData} onClick={act(onExportCsv)}>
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
              <button className="menu-item" disabled={!connected} onClick={act(() => onOpenModal('telemetry'))}>
                <span>UDP Telemetry…</span>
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
              <button className="menu-item" onClick={act(onToggleShowFft)}>
                <span>
                  <span className="menu-item-check">{recShowFft ? '✓' : ''}</span>
                  Show FFT Spectrum Pane
                </span>
              </button>
              <button className="menu-item" onClick={act(onToggleSyncOverview)}>
                <span>
                  <span className="menu-item-check">{recSyncOverview ? '✓' : ''}</span>
                  Sync Overview X to Raw Zoom
                </span>
              </button>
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
                <span>About SigCap &amp; Shortcuts</span>
              </button>
              <a
                className="menu-item"
                href="https://mawoodmain.github.io/SigCapFW/"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>Web Firmware Flasher</span>
              </a>
              <a
                className="menu-item"
                href="https://github.com/MAWoodMain/SigCapSW"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>SigCapSW Repository</span>
              </a>
              <a
                className="menu-item"
                href="https://github.com/MAWoodMain/SigCapFW"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>SigCapFW Repository</span>
              </a>
              <a
                className="menu-item"
                href="https://github.com/MAWoodMain/SigCapHW"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
                onClick={() => setOpenMenu(null)}
              >
                <span>SigCapHW Schematic</span>
              </a>
            </div>
          )}
        </div>
      </div>

      <div className="menubar-right">
        <button
          className="conn-pill"
          onClick={() => onOpenModal('connect')}
          title="Connection settings (Ctrl+K)"
        >
          <span className={`status-dot ${dotClass}`} />
          <span>{transportLabel}</span>
        </button>
      </div>
    </header>
  );
};
