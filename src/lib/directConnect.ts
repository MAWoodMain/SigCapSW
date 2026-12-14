/**
 * Direct-connect URL query parsing and synchronization for QR codes & bookmarks.
 *
 * Supported query parameters (in priority order):
 *   ?host=sigcap-cd5c.local   (primary format encoded on SigCap unit labels)
 *   ?host=10.0.3.166          (IPv4 or host:port)
 *   ?connect=sigcap-cd5c.local
 *   ?device=sigcap-cd5c.local
 *   ?unit=cd5c                (4-hex unit suffix -> expands to sigcap-cd5c.local)
 *
 * Optional modifier:
 *   &live=1  (or &autostart=1) — start continuous sweep automatically after connecting
 */

export interface DirectConnectTarget {
  host: string;
  paramName: 'host' | 'connect' | 'device' | 'unit';
  autoLive: boolean;
}

const HOST_PARAM_KEYS: Array<'host' | 'connect' | 'device' | 'unit'> = [
  'host',
  'connect',
  'device',
  'unit',
];

const SAFE_HOST_RE = /^[a-zA-Z0-9._:\-[\]]+$/;
const SHORT_UNIT_HEX_RE = /^[0-9a-fA-F]{4}$/;
const BARE_SIGCAP_HOST_RE = /^sigcap-[a-zA-Z0-9-]+$/;

/**
 * Normalize and validate a host string extracted from a direct-connect query argument.
 * Returns null if empty or unsafe/malformed.
 */
export function normalizeDirectConnectHost(raw: string | null | undefined, isUnitParam = false): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  // Strip optional http(s):// scheme and trailing slashes
  cleaned = cleaned.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!cleaned) return null;

  // Expand 4-hex unit IDs (e.g. ?unit=cd5c or ?host=8bc0) to sigcap-<id>.local
  if (SHORT_UNIT_HEX_RE.test(cleaned)) {
    cleaned = `sigcap-${cleaned.toLowerCase()}.local`;
  } else if (isUnitParam && /^[a-zA-Z0-9]{2,12}$/.test(cleaned) && !cleaned.includes('.')) {
    cleaned = `sigcap-${cleaned.toLowerCase()}.local`;
  } else if (BARE_SIGCAP_HOST_RE.test(cleaned)) {
    cleaned = `${cleaned.toLowerCase()}.local`;
  }

  // Reject path segments, credentials, whitespace, or unexpected URI syntax
  if (!SAFE_HOST_RE.test(cleaned) || cleaned.startsWith('.') || cleaned.startsWith('-')) {
    return null;
  }
  return cleaned;
}

function parseTruthyFlag(raw: string | null): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/**
 * Parse window.location.search for a SigCap direct-connect target.
 */
export function parseDirectConnectParams(search: string): DirectConnectTarget | null {
  const params = new URLSearchParams(search);
  const autoLive = parseTruthyFlag(params.get('live')) || parseTruthyFlag(params.get('autostart'));

  for (const key of HOST_PARAM_KEYS) {
    const raw = params.get(key);
    if (raw === null) continue;
    const host = normalizeDirectConnectHost(raw, key === 'unit');
    if (host) {
      return { host, paramName: key, autoLive };
    }
  }
  return null;
}

/**
 * Build a shareable direct-connect URL for a given host (matching printed QR labels).
 */
export function buildDirectConnectUrl(baseHref: string, host: string): string {
  const normalized = normalizeDirectConnectHost(host);
  const url = new URL(baseHref);
  for (const key of HOST_PARAM_KEYS) url.searchParams.delete(key);
  url.searchParams.delete('live');
  url.searchParams.delete('autostart');
  if (normalized) {
    url.searchParams.set('host', normalized);
  }
  return url.toString();
}

/**
 * Keep the browser URL's ?host= parameter in sync if a direct-connect query param
 * is currently present (so refreshing reconnects to the active device rather than a stale one).
 */
export function syncDirectConnectUrl(activeHost: string | null): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    const hadParam = HOST_PARAM_KEYS.some((k) => url.searchParams.has(k));
    if (!hadParam) return;

    for (const key of HOST_PARAM_KEYS) url.searchParams.delete(key);
    const normalized = activeHost ? normalizeDirectConnectHost(activeHost) : null;
    if (normalized) {
      url.searchParams.set('host', normalized);
    } else {
      url.searchParams.delete('live');
      url.searchParams.delete('autostart');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history restrictions in non-standard contexts
  }
}
