import { apiPostJson } from '../../../shared/ui/sidecarClient.js';

export { apiFetch } from '../../../shared/ui/sidecarClient.js';
export { observeThemeScheme, syncThemeScheme } from '../../../shared/ui/themeSync.js';

const UTF8_ENCODER = new globalThis.TextEncoder();

export function apiPost(path, payload = {}, { signal } = {}) {
  return apiPostJson(path, payload, {
    allowMalformedJson: true,
    ...(signal ? { signal } : {}),
  });
}

export function validateLocation(str) {
  if (typeof str !== 'string') return 'Invalid location value.';
  if (/[\x00-\x1F\x7F]/.test(str)) {
    return 'Location cannot contain control characters.';
  }
  if (UTF8_ENCODER.encode(str).length > 64) {
    return 'Location must be at most 64 UTF-8 bytes.';
  }
  return null;
}

export function tryParsePastedRange(text) {
  const s = String(text || '').trim();
  let m;
  if ((m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})\s*-\s*(\d{1,3})$/.exec(s))) {
    return { prefix: m[1], start: Number(m[2]), end: Number(m[3]) };
  }
  if ((m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})\s*-\s*(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})$/.exec(s))) {
    if (m[1] === m[3]) return { prefix: m[1], start: Number(m[2]), end: Number(m[4]) };
  }
  if ((m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(?:0\/24|\*)$/.exec(s))) {
    return { prefix: m[1], start: 1, end: 254 };
  }
  if ((m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})$/.exec(s))) {
    return { prefix: m[1], start: Number(m[2]), end: Number(m[2]) };
  }
  return null;
}

export function formatTimeAgoOrClock(iso, durationMs) {
  if (!iso) return 'Not scanned yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not scanned yet';
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const durStr = typeof durationMs === 'number' ? ` (${(durationMs / 1000).toFixed(1)}s)` : '';
  return `Last scan ${timeStr}${durStr}`;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function cssEscape(value) {
  if (typeof window.CSS?.escape === 'function') {
    return window.CSS.escape(String(value));
  }
  return String(value).replace(/["\\]/g, '\\$&');
}
