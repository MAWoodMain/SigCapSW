import React from 'react';
import {
  AdcRegsResponse,
  CaptureDataset,
  DeviceStatus,
  MainsFreqSnapshot,
  TransportKind,
} from '../lib/types';

interface TelemetryStripProps {
  transportKind: TransportKind;
  status: DeviceStatus | null;
  adcRegs: AdcRegsResponse | null;
  dataset: CaptureDataset | null;
  mainsFreq: MainsFreqSnapshot | null;
  liveRunning: boolean;
  streamGapless: boolean;
  streamTotalDrops: number;
  streamGapEvents: number;
  adcMillivolts: boolean;
  onOpenConnect: () => void;
  onOpenWifi: () => void;
}

function fmtEng(val: number, unit: string, milliUnit: string, threshold = 0.5): { num: string; u: string } {
  if (!Number.isFinite(val)) return { num: '---', u: unit };
  const abs = Math.abs(val);
  if (abs < threshold && abs > 0) {
    return { num: (val * 1000).toFixed(1), u: milliUnit };
  }
  if (abs >= 100) return { num: val.toFixed(1), u: unit };
  if (abs >= 10) return { num: val.toFixed(2), u: unit };
  return { num: val.toFixed(3), u: unit };
}

function fmtRate(hz: number): string {
  if (!hz) return '---';
  if (hz >= 1000) return `${(hz / 1000).toFixed(1)} kSPS`;
  return `${hz} SPS`;
}

export const TelemetryStrip: React.FC<TelemetryStripProps> = ({
  transportKind,
  status,
  adcRegs,
  dataset,
  mainsFreq,
  liveRunning,
  streamGapless,
  streamTotalDrops,
  streamGapEvents,
  adcMillivolts,
  onOpenConnect,
  onOpenWifi,
}) => {
  const m = dataset?.metrics;
  const h = dataset?.header;

  const freqHz = mainsFreq?.freqHz ?? m?.estFreqHz ?? null;
  const nominalHz = mainsFreq?.nominalHz ?? (freqHz !== null && freqHz >= 45 && freqHz <= 55 ? 50 : freqHz !== null && freqHz > 55 && freqHz <= 65 ? 60 : null);
  const devMhz =
    mainsFreq?.deviationMhz ?? (freqHz !== null && nominalHz !== null ? (freqHz - nominalHz) * 1000 : null);
  const periodMs = mainsFreq?.periodMs ?? (freqHz !== null && freqHz > 0 ? 1000 / freqHz : null);
  const freqClass =
    devMhz !== null && Math.abs(devMhz) >= 500
      ? 'error'
      : devMhz !== null && Math.abs(devMhz) >= 200
        ? 'warn'
        : '';
  const freqDisp =
    freqHz !== null && Number.isFinite(freqHz)
      ? {
          num: freqHz >= 40 && freqHz <= 70 ? freqHz.toFixed(3) : freqHz >= 1000 ? (freqHz / 1000).toFixed(3) : freqHz.toFixed(2),
          u: freqHz >= 1000 ? 'kHz' : 'Hz',
        }
      : { num: '---', u: 'Hz' };
  const freqSub =
    freqHz !== null
      ? devMhz !== null
        ? `Δ ${devMhz >= 0 ? '+' : ''}${Math.round(devMhz)} mHz · ${periodMs?.toFixed(2) ?? '—'} ms${mainsFreq && mainsFreq.windowCycles >= 2 ? ` · ${Math.round(mainsFreq.windowCycles)} cyc` : ''}`
        : `${periodMs?.toFixed(3) ?? '—'} ms period`
      : m
        ? 'DC / No AC'
        : '50 / 60 Hz grid';
  const freqTitle =
    mainsFreq && mainsFreq.minHz !== null && mainsFreq.maxHz !== null
      ? `Session range: ${mainsFreq.minHz.toFixed(3)} .. ${mainsFreq.maxHz.toFixed(3)} Hz (${Math.round(mainsFreq.windowCycles)}-cycle OLS window)`
      : 'Mains voltage fundamental frequency (LPF + zero-crossing OLS)';

  const vDisp = m
    ? adcMillivolts
      ? { num: m.vAdcMeanMv.toFixed(2), u: 'mV' }
      : fmtEng(m.vRms, 'V', 'mV', 1.0)
    : { num: '---', u: adcMillivolts ? 'mV' : 'V' };

  const iDisp = m
    ? adcMillivolts
      ? { num: m.iAdcMeanMv.toFixed(2), u: 'mV' }
      : fmtEng(m.iRms, 'A', 'mA', 0.2)
    : { num: '---', u: adcMillivolts ? 'mV' : 'A' };

  const pDisp = m
    ? fmtEng(m.realPowerW, 'W', 'mW', 0.5)
    : { num: '---', u: 'W' };

  const avddAlarm =
    adcRegs &&
    (adcRegs.current.active_vdd_low ||
      adcRegs.current.active_vdd_high ||
      adcRegs.voltage.active_vdd_low ||
      adcRegs.voltage.active_vdd_high);

  const avddTripped =
    adcRegs &&
    (adcRegs.current.tripped_vdd_low ||
      adcRegs.voltage.tripped_vdd_low);

  const usbActive = transportKind === 'usb';
  const netActive = transportKind === 'network' || Boolean(status?.wifi?.connected && status?.wifi?.http_running);

  return (
    <section className="telemetry-strip" aria-label="Live instrument telemetry">
      <div className="brand-block">
        <svg
          width="24"
          height="24"
          viewBox="0 0 32 32"
          aria-hidden="true"
          style={{ flex: '0 0 auto' }}
        >
          <rect width="32" height="32" rx="5" fill="var(--bg-canvas)" stroke="var(--border-panel)" strokeWidth="1.5" />
          <path d="M4 16 Q10 4 16 16 T28 16" fill="none" stroke="var(--metric-voltage)" strokeWidth="2.8" strokeLinecap="round" />
          <path d="M4 19 Q11 10 17 19 T28 15" fill="none" stroke="var(--metric-current)" strokeWidth="2.2" strokeLinecap="round" opacity="0.95" />
        </svg>
        <div className="brand-logo">
          <span className="brand-name">SIGCAP</span>
          <span className="brand-sub">{status ? `${status.rev} · v${status.fw_version}` : 'REV A'}</span>
        </div>
        <div className="port-badges">
          <button
            className={`port-badge ${usbActive ? 'active' : ''}`}
            onClick={onOpenConnect}
            title="USB WebSerial connection"
          >
            <span className={`status-dot ${usbActive ? 'ok' : ''}`} />
            <span className="port-badge-label">USB</span>
          </button>
          <button
            className={`port-badge ${netActive ? 'active' : ''}`}
            onClick={transportKind === 'usb' ? onOpenWifi : onOpenConnect}
            title="Wi-Fi HTTP / Local Network Access"
          >
            <span className={`status-dot ${transportKind === 'network' ? 'info' : netActive ? 'ok' : ''}`} />
            <span className="port-badge-label">NET</span>
          </button>
        </div>
      </div>

      {/* Large DRPD-style summary readouts */}
      <div className="hero-metrics">
        <div className="hero-metric" title="True RMS line voltage (DC + AC) from isolated AMC3330 voltage frontend, with DC offset and peak amplitude below">
          <span className="hero-metric-label">{adcMillivolts ? 'Voltage ADC (U8)' : 'Line Voltage RMS'}</span>
          <div className="hero-metric-top metric-v">
            <span className="hero-metric-val">{vDisp.num}</span>
            <span className="hero-metric-unit">{vDisp.u}</span>
          </div>
          <span className="hero-metric-sub">
            {m
              ? adcMillivolts
                ? `noise ${m.vAdcNoiseUv.toFixed(0)} µVrms`
                : `DC ${m.vDc >= 0 ? '+' : ''}${m.vDc.toFixed(2)}V · Pk ${Math.max(Math.abs(m.vPeakPos), Math.abs(m.vPeakNeg)).toFixed(1)}V`
              : 'Idle / No capture'}
          </span>
        </div>

        <div className="hero-metric" title="True RMS load current (DC + AC) from isolated AMC3302 shunt amplifier, with DC offset and peak amplitude below">
          <span className="hero-metric-label">{adcMillivolts ? 'Current ADC (U7)' : 'Load Current RMS'}</span>
          <div className="hero-metric-top metric-i">
            <span className="hero-metric-val">{iDisp.num}</span>
            <span className="hero-metric-unit">{iDisp.u}</span>
          </div>
          <span className="hero-metric-sub">
            {m
              ? adcMillivolts
                ? `noise ${m.iAdcNoiseUv.toFixed(0)} µVrms`
                : `DC ${m.iDc >= 0 ? '+' : ''}${m.iDc.toFixed(3)}A · Pk ${Math.max(Math.abs(m.iPeakPos), Math.abs(m.iPeakNeg)).toFixed(2)}A`
              : 'Idle / No capture'}
          </span>
        </div>

        <div className="hero-metric" title="Active (real) power P = mean(V × I), with Apparent Power (VA = Vrms × Irms) and true Power Factor (P / VA) below">
          <span className="hero-metric-label">Real Power</span>
          <div className="hero-metric-top metric-p">
            <span className="hero-metric-val">{pDisp.num}</span>
            <span className="hero-metric-unit">{pDisp.u}</span>
          </div>
          <span className="hero-metric-sub">
            {m
              ? `${m.apparentPowerVa.toFixed(1)} VA · PF ${m.powerFactor.toFixed(2)}`
              : 'VA / Power Factor'}
          </span>
        </div>

        <div className="hero-metric" title={freqTitle}>
          <span className="hero-metric-label">
            {nominalHz ? `Mains Freq (${nominalHz} Hz)` : 'Mains Frequency'}
          </span>
          <div className={`hero-metric-top metric-f ${freqClass}`}>
            <span className="hero-metric-val">{freqDisp.num}</span>
            <span className="hero-metric-unit">{freqDisp.u}</span>
          </div>
          <span className="hero-metric-sub">{freqSub}</span>
        </div>
      </div>

      {/* Live status key-value clusters */}
      <div className="status-clusters">
        <div className="status-cluster">
          <span className="status-k">CAPTURE</span>
          <span
            className={`status-v ${liveRunning ? 'ok' : dataset ? 'info' : ''}`}
            title="Current acquisition state (STREAM = continuous Core-1 gapless stream, LIVE = burst loop, READY = static capture loaded)"
          >
            {liveRunning ? (streamGapless ? 'STREAM' : 'LIVE') : dataset ? 'READY' : 'IDLE'}
          </span>
          <span className="status-k">RATE</span>
          <span
            className="status-v"
            title="Achieved simultaneous sample rate per channel and hardware Core-1 boxcar oversampling ratio (OSR)"
          >
            {h ? `${fmtRate(h.achievedRateHz)}${dataset?.effOsr && dataset.effOsr > 1 ? ` · ${dataset.effOsr}×` : ''}` : '---'}
          </span>
          <span className="status-k">INTEGRITY</span>
          {streamTotalDrops > 0 ? (
            <span
              className="status-v error"
              title={`Gap detected! ${streamTotalDrops.toLocaleString()} dropped sample(s) across ${streamGapEvents} event(s)`}
            >
              GAP · {streamTotalDrops.toLocaleString()} DRP
            </span>
          ) : streamGapless ? (
            <span className="status-v ok" title="Continuous Core-1 IRAM stream active with 0 dropped samples">
              GAPLESS · 0 DRP
            </span>
          ) : h && h.droppedSamples > 0 ? (
            <span className="status-v error" title={`${h.droppedSamples} sample(s) dropped in this capture`}>
              GAP · {h.droppedSamples} DRP
            </span>
          ) : (
            <span className={`status-v ${dataset ? 'ok' : ''}`} title="Sample continuity integrity (0 dropped samples)">
              {dataset ? '0 DROPS' : '---'}
            </span>
          )}
        </div>

        <div className="status-cluster">
          <span className="status-k">POWER</span>
          <span
            className={`status-v ${status?.power_source === 'IRM' ? 'warn' : 'info'}`}
            title={
              status?.power_source === 'IRM'
                ? 'Powered by isolated mains AC/DC module (IRM-03-5 on VIN1)'
                : 'Powered by USB-C 5 V rail (VIN2)'
            }
          >
            {status ? (status.power_source === 'USB' ? 'USB VIN2' : 'IRM VIN1') : '---'}
          </span>
          <span className="status-k">DIE TEMP</span>
          <span className="status-v" title="ESP32-S3 internal die temperature sensor">
            {status?.temp_c !== undefined ? `${status.temp_c.toFixed(1)} °C` : '---'}
          </span>
          <span className="status-k">AVDD</span>
          <span
            className={`status-v ${avddAlarm ? 'error' : avddTripped ? 'warn' : adcRegs ? 'ok' : ''}`}
            title={
              avddAlarm
                ? 'Active ADS8681W AVDD supply alarm — check 5 V analog rail'
                : avddTripped
                  ? 'Latched AVDD droop event occurred since boot (e.g. power-up ramp) — clear in ADC Ranges'
                  : 'Both ADS8681W ADCs report healthy 5 V analog supply (no AVDD droop)'
            }
          >
            {avddAlarm ? 'ALARM' : avddTripped ? 'DROOP LATCH' : adcRegs ? 'OK' : '---'}
          </span>
        </div>

        <div className="status-cluster">
          <span className="status-k">WI-FI</span>
          <span
            className={`status-v ${status?.wifi?.connected ? 'ok' : ''}`}
            title={
              status?.wifi?.connected
                ? `Connected to ${status.wifi.ssid} (${status.wifi.rssi} dBm, ch ${status.wifi.channel}) · ${status.wifi.mdns_name}`
                : 'Wi-Fi station status'
            }
          >
            {status?.wifi?.connected ? status.wifi.ip : status?.wifi?.mode === 'off' ? 'OFF' : '---'}
          </span>
          <span className="status-k">CRC-32</span>
          <span
            className={`status-v ${dataset?.crcVerified ? 'ok' : ''}`}
            title="Binary frame header & payload CRC-32 verification status"
          >
            {dataset ? (dataset.crcVerified ? 'PASS' : 'FAIL') : '---'}
          </span>
          <span className="status-k">CAL</span>
          <span
            className={`status-v ${status?.calibration?.valid ? 'ok' : 'warn'}`}
            title={
              status?.calibration?.valid
                ? 'Using saved NVS zero-offset & gain calibration constants'
                : 'Using nominal resistor/shunt values — run Zero/Span Calibration for best accuracy'
            }
          >
            {status ? (status.calibration?.valid ? 'NVS CAL' : 'NOMINAL') : '---'}
          </span>
        </div>
      </div>
    </section>
  );
};
