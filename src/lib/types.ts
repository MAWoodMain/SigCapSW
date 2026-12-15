export type TransportKind = 'disconnected' | 'usb' | 'network' | 'demo';

export type CaptureMode = 'bb' | 'spi1' | 'dio' | 'll';

export interface WifiStatus {
  active: boolean;
  mode: 'off' | 'sta' | 'ap' | string;
  connected: boolean;
  connecting: boolean;
  ssid: string;
  has_password: boolean;
  autoconnect: boolean;
  hostname: string;
  mdns_name: string;
  ip: string;
  netmask: string;
  gateway: string;
  rssi: number;
  channel: number;
  tx_power_dbm: number;
  last_disconnect_reason: number;
  http_running: boolean;
  http_port: number;
  http_url?: string;
  mdns_url?: string;
}

export interface WifiNetwork {
  ssid: string;
  channel: number;
  rssi: number;
  auth: string;
}

export interface WifiConfigPayload {
  ssid: string;
  password?: string;
  hostname?: string;
  autoconnect?: boolean;
  tx_power_dbm?: number;
  connect?: boolean;
}

export interface CalibrationData {
  version: number;
  valid: boolean;
  i_zero_code: number;
  i_v_per_a: number;
  i_polarity: number;
  v_zero_code: number;
  v_v_per_v: number;
  v_polarity: number;
}

export interface AdcRegDump {
  device_id_lo: number;
  device_id_hi: number;
  device_addr: number;
  rst_pwrctl: number;
  sdi_ctl: number;
  sdo_ctl: number;
  dataout_ctl: number;
  range_sel: number;
  range_name: string;
  alarm: number;
  active_vdd_low: boolean;
  active_vdd_high: boolean;
  tripped_vdd_low: boolean;
  tripped_vdd_high: boolean;
}

export interface AdcRegsResponse {
  ok: boolean;
  current: AdcRegDump;
  voltage: AdcRegDump;
}

export interface StreamStats {
  eff_rate_hz: number;
  eff_osr?: number;
  samples_produced: number;
  drop_late: number;
  drop_rvs: number;
  drop_sram: number;
  drop_psram: number;
  max_isr_ns: number;
  max_dt_ns: number;
  sram_peak: number;
  psram_peak: number;
}

export interface TelemetryConfig {
  enabled: boolean;
  port: number;
  interval_ms: number;
}

export interface DeviceStatus {
  ok: boolean;
  board: string;
  rev: string;
  module: string;
  fw_version: string;
  idf_version: string;
  chip_rev: string;
  mac: string;
  cpu_mhz: number;
  reset_reason: string;
  flash_bytes: number;
  psram_bytes: number;
  free_internal_bytes: number;
  free_psram_bytes: number;
  max_capture_pairs: number;
  power_source: 'USB' | 'IRM' | string;
  boot_pressed: boolean;
  temp_c?: number;
  wifi: WifiStatus;
  telemetry?: TelemetryConfig;
  adc?: {
    i_range_reg: number;
    i_range_name: string;
    v_range_reg: number;
    v_range_name: string;
  };
  calibration?: CalibrationData;
  last_capture_id: number;
  last_capture_count?: number;
  stream_stats?: StreamStats;
}

export interface CaptureOptions {
  count: number;
  rate_hz: number;
  mode: CaptureMode;
  sclk_hz: number;
  osr?: number; // 0 = auto max safe OSR, 1 = raw/off
}

export interface BinaryCaptureHeader {
  magic: number;
  headerBytes: number;
  formatVersion: number;
  sampleCount: number;
  requestedRateHz: number;
  achievedRateHz: number;
  droppedSamples: number;
  ivSkewNs: number;
  iRangeReg: number;
  vRangeReg: number;
  captureMode: number;
  calValid: boolean;
  calVersion: number;
  iZeroCode: number;
  iVPerA: number;
  iPolarity: number;
  vZeroCode: number;
  vVPerV: number;
  vPolarity: number;
  payloadCrc32: number;
  headerCrc32: number;
}

export interface MainsFreqSnapshot {
  freqHz: number | null;
  nominalHz: 50 | 60 | null;
  deviationMhz: number | null;
  periodMs: number | null;
  windowCycles: number;
  minHz: number | null;
  maxHz: number | null;
}

export interface CaptureMetrics {
  vRms: number;
  vAcRms: number;
  vDc: number;
  vPeakPos: number;
  vPeakNeg: number;
  vAdcMeanMv: number;
  vAdcNoiseUv: number;
  iRms: number;
  iAcRms: number;
  iDc: number;
  iPeakPos: number;
  iPeakNeg: number;
  iAdcMeanMv: number;
  iAdcNoiseUv: number;
  realPowerW: number;
  apparentPowerVa: number;
  powerFactor: number;
  estFreqHz: number | null;
}

export interface CaptureDataset {
  id: number;
  timestampMs: number;
  source: TransportKind;
  transferMs: number;
  crcVerified: boolean;
  effOsr?: number;
  header: BinaryCaptureHeader;
  iCodes: Uint16Array;
  vCodes: Uint16Array;
  iAmps: Float64Array;
  vVolts: Float64Array;
  iAdcMv: Float64Array;
  vAdcMv: Float64Array;
  metrics: CaptureMetrics;
}

export interface RollPoint {
  tMs: number;
  vRms: number;
  iRms: number;
  realPowerW: number;
  apparentPowerVa: number;
  powerFactor: number;
  vAdcMeanMv: number;
  iAdcMeanMv: number;
  vAdcNoiseUv: number;
  iAdcNoiseUv: number;
  estFreqHz: number | null;
  transferMs: number;
  droppedSamples: number;
  cycles?: number;
  cycleLocked?: boolean;
}

export interface RollWaveBuffer {
  vVolts: Float64Array;
  iAmps: Float64Array;
  vAdcMv: Float64Array;
  iAdcMv: Float64Array;
  length: number;
  sampleRateHz: number;
  gapOffsets: number[];
}

export type FilterTarget = 'both' | 'v' | 'i';

export interface SoftFilterConfig {
  enabled: boolean;
  target: FilterTarget;
  notchEnabled: boolean;
  notchFreqHz: number;
  notch2Enabled: boolean;
  notch2FreqHz: number;
  notchQ: number;
  autoAliasChopper: boolean;
  lpfEnabled: boolean;
  lpfCutoffHz: number;
}

export const AMC3330_CHOPPER_HZ = 630600;
export const AMC3302_CHOPPER_HZ = 618800;

export const DEFAULT_SOFT_FILTER: SoftFilterConfig = {
  enabled: false,
  target: 'both',
  notchEnabled: true,
  notchFreqHz: 30600,
  notch2Enabled: true,
  notch2FreqHz: 18800,
  notchQ: 10,
  autoAliasChopper: false,
  lpfEnabled: false,
  lpfCutoffHz: 10000,
};

export interface SelftestSummary {
  ok: boolean;
  total: number;
  passed: number;
  warned: number;
  failed: number;
}

export interface LogEntry {
  id: number;
  time: string;
  source: 'USB' | 'NET' | 'SYS' | 'CAP' | 'DEMO';
  level: 'info' | 'ok' | 'warn' | 'error';
  type: string;
  message: string;
}

export interface AdcRangeOption {
  reg: number;
  label: string;
  spanV: number;
  bipolar: boolean;
}

export const ADS8681W_RANGES: AdcRangeOption[] = [
  { reg: 4, label: '±2.560 V (REV A default)', spanV: 5.12, bipolar: true },
  { reg: 3, label: '±5.120 V (1.25×VREF)', spanV: 10.24, bipolar: true },
  { reg: 2, label: '±6.144 V (1.5×VREF)', spanV: 12.288, bipolar: true },
  { reg: 1, label: '±10.240 V (2.5×VREF)', spanV: 20.48, bipolar: true },
  { reg: 0, label: '±12.288 V (3×VREF)', spanV: 24.576, bipolar: true },
  { reg: 11, label: '0..5.120 V (Unipolar)', spanV: 5.12, bipolar: false },
  { reg: 10, label: '0..6.144 V (Unipolar)', spanV: 6.144, bipolar: false },
  { reg: 9, label: '0..10.240 V (Unipolar)', spanV: 10.24, bipolar: false },
  { reg: 8, label: '0..12.288 V (Unipolar)', spanV: 12.288, bipolar: false },
];

export const CAPTURE_MODE_NAMES: Record<number, string> = {
  0: 'BB-1SDO',
  1: 'SPI-1SDO',
  2: 'DIO-2SDO',
  3: 'LL-2SDO',
};

export function rangeSpanVolts(rangeReg: number, vref = 4.096): number {
  const sel = rangeReg & 0x0f;
  const mult: Record<number, number> = {
    0: 6.0,
    1: 5.0,
    2: 3.0,
    3: 2.5,
    4: 1.25,
    8: 3.0,
    9: 2.5,
    10: 1.5,
    11: 1.25,
  };
  return (mult[sel] ?? 1.25) * vref;
}
