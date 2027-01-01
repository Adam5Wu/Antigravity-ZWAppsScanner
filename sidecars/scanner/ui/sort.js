import { MAX_SORT_RULES } from './deviceRules.js';

export const SORT_OPTIONS = [
  { key: 'ip', short: 'IP', full: 'IP Address' },
  { key: 'name', short: 'Name', full: 'Effective Name (Nick / Host)' },
  { key: 'nickname', short: 'Nick', full: 'Nick Name' },
  { key: 'hostname', short: 'Host', full: 'Host Name' },
  { key: 'location', short: 'Location', full: 'Location' },
  { key: 'app', short: 'App', full: 'App Name (ver + build)' },
];

export const SORT_OPTION_MAP = Object.fromEntries(SORT_OPTIONS.map((o) => [o.key, o]));
const ADD_SORT_FALLBACK_ORDER = ['name', 'location', 'app', 'nickname', 'hostname', 'ip'];

export function nextUnusedSortKey(rules) {
  const used = new Set(rules.map((r) => r.key));
  return ADD_SORT_FALLBACK_ORDER.find((k) => !used.has(k)) || 'ip';
}

export function formatDirTooltip(rule) {
  if (rule.key === 'app') {
    return rule.dir === 'asc'
      ? 'App Name A → Z (version & build: newest first) — click to flip'
      : 'App Name Z → A (version & build: newest first) — click to flip';
  }
  if (rule.key === 'ip') {
    return rule.dir === 'asc'
      ? 'Low → High — click to sort High → Low'
      : 'High → Low — click to sort Low → High';
  }
  return rule.dir === 'asc'
    ? 'Ascending (A → Z) — click to sort descending'
    : 'Descending (Z → A) — click to sort ascending';
}

export function buildSortBarHtml(rules, escFn = null) {
  const escapeHtml = typeof escFn === 'function' ? escFn : (s) => String(s ?? '');
  const sortIconSvg = `<span class="sort-bar-icon" title="Sort order (up to 3 levels)" aria-hidden="true">
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
      <path d="M5 3v10M5 3L2.5 5.5M5 3l2.5 2.5M11 13V3m0 10l-2.5-2.5M11 13l2.5-2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  </span>`;

  const caretSvg = `<svg class="sort-key-caret" width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true">
    <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

  const pillsHtml = rules.map((rule, idx) => {
    const meta = SORT_OPTION_MAP[rule.key] || SORT_OPTIONS[0];
    const usedBefore = new Set(rules.slice(0, idx).map((r) => r.key));
    const optionsHtml = SORT_OPTIONS
      .filter((opt) => !usedBefore.has(opt.key))
      .map((opt) => `<option value="${opt.key}" ${opt.key === rule.key ? 'selected' : ''}>${escapeHtml(opt.full)}</option>`)
      .join('');

    const sepHtml = idx > 0 ? '<span class="sort-sep" aria-hidden="true">›</span>' : '';
    const dirArrow = rule.dir === 'asc' ? '↑' : '↓';
    const dirTitle = formatDirTooltip(rule);
    const removeHtml = idx > 0
      ? `<button type="button" class="sort-rm-btn" data-sort-action="remove" data-idx="${idx}" title="Remove sort level ${idx + 1}" aria-label="Remove sort level ${idx + 1}">×</button>`
      : '';

    return `${sepHtml}<span class="sort-pill">
      <span class="sort-key-wrap">
        <span class="sort-key-text">${escapeHtml(meta.short)}</span>
        ${caretSvg}
        <select class="sort-key-select" data-sort-action="key" data-idx="${idx}" title="Sort level ${idx + 1}: ${escapeHtml(meta.full)}" aria-label="Sort level ${idx + 1}">
          ${optionsHtml}
        </select>
      </span>
      <button type="button" class="sort-dir-btn" data-sort-action="dir" data-idx="${idx}" title="${escapeHtml(dirTitle)}" aria-label="Toggle sort direction for level ${idx + 1}">${dirArrow}</button>
      ${removeHtml}
    </span>`;
  }).join('');

  const addHtml = rules.length < MAX_SORT_RULES
    ? `<button type="button" class="sort-add-btn" data-sort-action="add" title="Add tie-breaker sort (${rules.length + 1}/${MAX_SORT_RULES})" aria-label="Add sort criterion">+</button>`
    : '';

  return `${sortIconSvg}${pillsHtml}${addHtml}`;
}
