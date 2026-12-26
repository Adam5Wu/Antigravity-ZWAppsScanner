const UTF8_ENCODER = new globalThis.TextEncoder();

export function apiFetch(path, options = {}) {
  if (window.sidecar?.fetch) {
    return window.sidecar.fetch(path, options);
  }
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(path, { ...options, headers });
}

export async function apiPost(path, payload = {}, { signal } = {}) {
  const res = await apiFetch(path, {
    method: 'POST',
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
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

export function syncThemeScheme() {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
  document.documentElement.appendChild(probe);
  const computed = window.getComputedStyle(probe).color;
  probe.remove();
  const nums = (computed.match(/[\d.]+/g) || []).map(Number);
  if (nums.length < 3) return;
  const scale = computed.startsWith('color(') ? 1 : 255;
  const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const theme = lum < 0.5 ? 'dark' : 'light';
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
  }
}

export function observeThemeScheme() {
  syncThemeScheme();
  new MutationObserver(syncThemeScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });
}
