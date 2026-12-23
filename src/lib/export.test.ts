import { describe, expect, it } from 'vitest';
import { generateDemoDataset } from './dsp';
import {
  buildExportChunks,
  DEFAULT_TREND_FIELDS,
  DEFAULT_WAVE_FIELDS,
  ExportConfig,
  ExportDataBundle,
} from './export';
import { RollWaveRing } from './rollRing';
import { DEFAULT_SOFT_FILTER, RollPoint } from './types';

function makeBaseConfig(overrides: Partial<ExportConfig> = {}): ExportConfig {
  return {
    source: 'capture_wave',
    scope: 'buffer',
    filterMode: 'raw',
    delimiter: ',',
    lineEnding: '\n',
    timeUnit: 'ms',
    absTimeFormat: 'iso_utc',
    precision: 'standard',
    includeMetadata: true,
    includeHeaderRow: true,
    waveFields: { ...DEFAULT_WAVE_FIELDS },
    trendFields: { ...DEFAULT_TREND_FIELDS },
    ...overrides,
  };
}

describe('buildExportChunks', () => {
  it('exports selected waveform columns, delimiter, precision, and metadata toggle cleanly', () => {
    const ds = generateDemoDataset(42, 200, 10_000, 0);
    const bundle: ExportDataBundle = {
      rawDataset: ds,
      rollWave: null,
      rollHistory: [],
      recWave: null,
      recHistory: [],
      waveZoom: { start: 0.25, end: 0.5 },
      recZoom: { start: 0, end: 1 },
      rollWaveWindowMs: 250,
      rollWindowSec: 30,
      filterCfg: { ...DEFAULT_SOFT_FILTER, enabled: false },
    };

    const cfg = makeBaseConfig({
      source: 'capture_wave',
      scope: 'viewport',
      delimiter: ';',
      lineEnding: '\r\n',
      timeUnit: 'us',
      precision: 'compact',
      includeMetadata: false,
      waveFields: {
        index: false,
        time: true,
        abs_time: true,
        v_volts: true,
        i_amps: true,
        power_w: false,
        v_adc_mv: false,
        i_adc_mv: false,
        v_code: true,
        i_code: false,
      },
      absTimeFormat: 'iso_utc',
    });

    const { chunks, rowCount } = buildExportChunks(cfg, bundle);
    const text = chunks.join('');
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toBe('time_us;timestamp_iso;v_volts;i_amps;v_code');
    expect(lines.length).toBe(rowCount + 1);
    expect(rowCount).toBeGreaterThan(45);
    expect(rowCount).toBeLessThan(55);
    // Compact precision: time_us has 1 decimal, timestamp_iso has microsecond precision (...123456Z)
    const parts = lines[1].split(';');
    expect(parts.length).toBe(5);
    expect(parts[0]).toBe('0.0');
    expect(parts[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    // Second sample at 10 kSPS is strictly +100 µs later
    const parts2 = lines[2].split(';');
    expect(parts2[1]).not.toBe(parts[1]);
  });

  it('exports raw and filtered slices from Uint16 slab RollWaveRing', () => {
    const ring = new RollWaveRing(4);
    const ds = generateDemoDataset(7, 1000, 20_000, 0);
    const snap = ring.append(ds);
    const bundle: ExportDataBundle = {
      rawDataset: null,
      rollWave: null,
      rollHistory: [],
      recWave: snap,
      recHistory: [],
      waveZoom: { start: 0, end: 1 },
      recZoom: { start: 0.1, end: 0.2 },
      rollWaveWindowMs: 250,
      rollWindowSec: 30,
      filterCfg: { ...DEFAULT_SOFT_FILTER, enabled: true },
    };

    const cfg = makeBaseConfig({
      source: 'rec_wave',
      scope: 'viewport',
      filterMode: 'filtered',
      delimiter: '\t',
      timeUnit: 's',
    });

    const { chunks, rowCount } = buildExportChunks(cfg, bundle, 5);
    const lines = chunks.join('').trim().split('\n');
    expect(rowCount).toBe(101); // Visible samples 100 through 200 inclusive
    expect(lines[2].split('\t')[0]).toBe('100');
    expect(lines[0]).toContain('# SigCap REV A export=rec_wave');
    expect(lines[0]).toContain('signal=filtered(');
    expect(lines[1]).toBe('index\ttime_s\ttimestamp_iso\tv_volts\ti_amps\tpower_w');
    expect(lines.length).toBe(7); // metadata + header + 5 preview rows

    const after = generateDemoDataset(8, 1000, 20_000);
    after.header.formatVersion = 3;
    after.header.droppedSamples = 80_000;
    bundle.recWave = ring.append(after);
    bundle.recZoom = { start: 999 / 1999, end: 1001 / 1999 };
    for (const filterMode of ['raw', 'filtered'] as const) {
      const csv = buildExportChunks({ ...cfg, filterMode }, bundle).chunks.join('').trim().split('\n');
      expect(csv[1]).toMatch(/dropped_before$/);
      expect(csv.slice(2).map((row) => row.split('\t').at(-1))).toEqual(['0', '80000', '0']);
    }
  });

  it('exports trend points with selectable fields including cycle lock', () => {
    const pts: RollPoint[] = [
      { tMs: 1_700_000_000_000, vRms: 231.5, iRms: 0.052, realPowerW: 6.72, apparentPowerVa: 12.04, powerFactor: 0.558, vAdcMeanMv: 0, iAdcMeanMv: 0, vAdcNoiseUv: 10, iAdcNoiseUv: 20, estFreqHz: 50.012, transferMs: 4.1, droppedSamples: 0, cycles: 2, cycleLocked: true },
      { tMs: 1_700_000_000_040, vRms: 231.6, iRms: 0.053, realPowerW: 6.75, apparentPowerVa: 12.27, powerFactor: 0.550, vAdcMeanMv: 0, iAdcMeanMv: 0, vAdcNoiseUv: 10, iAdcNoiseUv: 20, estFreqHz: 50.013, transferMs: 4.2, droppedSamples: 0, cycles: 2, cycleLocked: true },
    ];
    const bundle: ExportDataBundle = {
      rawDataset: null,
      rollWave: null,
      rollHistory: pts,
      recWave: null,
      recHistory: [],
      waveZoom: { start: 0, end: 1 },
      recZoom: { start: 0, end: 1 },
      rollWaveWindowMs: 250,
      rollWindowSec: 30,
      filterCfg: { ...DEFAULT_SOFT_FILTER, enabled: false },
    };

    const cfg = makeBaseConfig({
      source: 'roll_trend',
      scope: 'buffer',
      includeMetadata: false,
      trendFields: {
        ...DEFAULT_TREND_FIELDS,
        timestamp_iso: false,
        apparent_va: false,
        power_factor: false,
        dropped_samples: false,
      },
    });

    const { chunks, rowCount } = buildExportChunks(cfg, bundle);
    const lines = chunks.join('').trim().split('\n');
    expect(rowCount).toBe(2);
    expect(lines[0]).toBe('rel_time_s,v_rms,i_rms,real_power_w,freq_hz,cycles,cycle_locked');
    expect(lines[1]).toContain('0.000,231.5000,0.052000,6.7200,50.012,2,1');
  });
});
