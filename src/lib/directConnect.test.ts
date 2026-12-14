import { describe, expect, it } from 'vitest';
import {
  buildDirectConnectUrl,
  normalizeDirectConnectHost,
  parseDirectConnectParams,
} from './directConnect';

describe('directConnect URL parsing', () => {
  it('parses printed QR ?host=sigcap-cd5c.local links', () => {
    const res = parseDirectConnectParams('?host=sigcap-cd5c.local');
    expect(res).toEqual({
      host: 'sigcap-cd5c.local',
      paramName: 'host',
      autoLive: false,
    });
  });

  it('supports ?connect=, ?device=, and ?unit= aliases', () => {
    expect(parseDirectConnectParams('?connect=10.0.3.166')).toEqual({
      host: '10.0.3.166',
      paramName: 'connect',
      autoLive: false,
    });
    expect(parseDirectConnectParams('?device=http://192.168.1.50:8080/')).toEqual({
      host: '192.168.1.50:8080',
      paramName: 'device',
      autoLive: false,
    });
    expect(parseDirectConnectParams('?unit=8BC0')).toEqual({
      host: 'sigcap-8bc0.local',
      paramName: 'unit',
      autoLive: false,
    });
  });

  it('expands bare sigcap-<id> hostnames and 4-hex unit IDs', () => {
    expect(normalizeDirectConnectHost('sigcap-8bc0')).toBe('sigcap-8bc0.local');
    expect(normalizeDirectConnectHost('CD5C')).toBe('sigcap-cd5c.local');
    expect(normalizeDirectConnectHost('https://sigcap-cd5c.local/')).toBe('sigcap-cd5c.local');
  });

  it('parses optional live/autostart modifiers', () => {
    expect(parseDirectConnectParams('?host=sigcap-cd5c.local&live=1')).toEqual({
      host: 'sigcap-cd5c.local',
      paramName: 'host',
      autoLive: true,
    });
    expect(parseDirectConnectParams('?host=sigcap-cd5c.local&autostart=true')?.autoLive).toBe(true);
  });

  it('prioritizes ?host= over fallback aliases', () => {
    const res = parseDirectConnectParams('?unit=1111&host=sigcap-cd5c.local');
    expect(res?.host).toBe('sigcap-cd5c.local');
    expect(res?.paramName).toBe('host');
  });

  it('rejects empty, malformed, or unsafe host values', () => {
    expect(parseDirectConnectParams('')).toBeNull();
    expect(parseDirectConnectParams('?host=')).toBeNull();
    expect(normalizeDirectConnectHost('javascript:alert(1)')).toBeNull();
    expect(normalizeDirectConnectHost('evil.local/path?x=1')).toBeNull();
    expect(normalizeDirectConnectHost('user@sigcap-cd5c.local')).toBeNull();
    expect(normalizeDirectConnectHost('sigcap cd5c.local')).toBeNull();
  });

  it('builds canonical direct-connect QR URLs', () => {
    expect(
      buildDirectConnectUrl('https://mawoodmain.github.io/SigCapSW/?unit=old&live=1', 'sigcap-8bc0.local'),
    ).toBe('https://mawoodmain.github.io/SigCapSW/?host=sigcap-8bc0.local');
  });
});
