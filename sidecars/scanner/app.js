/*
 * ZW Appliances Auxiliary Side Pane Frontend Entrypoint.
 */
import { apiPostJson } from '../../shared/ui/sidecarClient.js';
import { observeThemeScheme } from '../../shared/ui/themeSync.js';
import { createToastController } from '../../shared/ui/toast.js';
import { TwoClickArmController } from '../../shared/ui/twoClickArm.js';
import {
  MAX_SORT_RULES,
  normalizeSortRules,
  parseRangeExpression,
  validateLocation,
} from './ui/deviceRules.js';
import { cssEscape, renderDevices, renderHeader, renderSortBar } from './ui/render.js';
import { SORT_OPTION_MAP, nextUnusedSortKey } from './ui/sort.js';

const ARM_TTL_MS = 1500;
const ARM_GUARD_MS = 250;
const LONG_POLL_WAIT_MS = 25000;
const CARD_ERROR_TTL_MS = 5000;
const $ = (id) => document.getElementById(id);

const ui = {
  revision: '',
  snap: null,
  sortRules: [{ key: 'ip', dir: 'asc' }],
  sortPending: false,
  sortPendingSeq: 0,
  renderedSortSig: '',
  rangeInitialized: false,
  initialRefreshDone: false,
  panelWasHidden: false,
  isIntersecting: true,
  editingIp: null,
  editingDraft: '',
  editingLocationIp: null,
  editingLocationDraft: '',
  savingLocationIp: null,
  editSeq: 0,
  scanArmed: null,
  rebootUi: null,
  cardErrors: {},
  cardErrorRafId: null,
  seenRebootErrorIds: {},
  seenScanErrorId: null,
};

observeThemeScheme();

const toast = createToastController(() => $('toast'), {
  defaultTtlMs: 4500,
  defaultIsError: true,
});

// ---------- Range Input Helpers ----------
function currentRangeValues() {
  const prefix = $('range-prefix').value.trim().replace(/\.$/, '');
  let start = Number.parseInt($('range-start').value, 10);
  let end = Number.parseInt($('range-end').value, 10);
  if (!Number.isInteger(start)) start = 1;
  if (!Number.isInteger(end)) end = 254;
  start = Math.max(1, Math.min(254, start));
  end = Math.max(1, Math.min(254, end));
  return { prefix, start, end };
}

function updateAllResetVisibility() {
  const { start, end } = currentRangeValues();
  $('range-reset').classList.toggle('hidden', start === 1 && end === 254);
}

function applyScanConfigToInputs(cfg) {
  if (!cfg) return;
  $('range-prefix').value = cfg.prefix || '192.168.1';
  $('range-start').value = String(cfg.start ?? 1);
  $('range-end').value = String(cfg.end ?? 254);
  updateAllResetVisibility();
}

for (const id of ['range-prefix', 'range-start', 'range-end']) {
  const input = $(id);
  input.addEventListener('input', updateAllResetVisibility);
  input.addEventListener('paste', (e) => {
    const pasted = e.clipboardData?.getData('text') || '';
    const parsed = parseRangeExpression(pasted, { allowBarePrefix: false, throwOnInvalid: false });
    if (parsed) {
      e.preventDefault();
      applyScanConfigToInputs(parsed);
    }
  });
}

for (const id of ['range-start', 'range-end']) {
  const input = $(id);
  input.addEventListener('wheel', (e) => {
    e.preventDefault();
    const cur = Number.parseInt(input.value, 10) || 1;
    const step = e.shiftKey ? 10 : 1;
    const next = e.deltaY < 0 ? Math.min(254, cur + step) : Math.max(1, cur - step);
    input.value = String(next);
    updateAllResetVisibility();
  }, { passive: false });
}

$('range-reset').addEventListener('click', async () => {
  $('range-start').value = '1';
  $('range-end').value = '254';
  updateAllResetVisibility();
  try {
    const { prefix } = currentRangeValues();
    await apiPostJson('/api/config', { prefix, start: 1, end: 254 });
  } catch (err) {
    toast.show(err.message);
  }
});

// ---------- Per-Card Error Banners ----------
function tickCardErrorCountdowns() {
  const ips = Object.keys(ui.cardErrors);
  if (ips.length === 0) {
    ui.cardErrorRafId = null;
    return;
  }
  const now = performance.now();
  let expiredAny = false;
  for (const ip of ips) {
    const entry = ui.cardErrors[ip];
    if (!entry) continue;
    const remaining = entry.expiresAt - now;
    if (remaining <= 0) {
      if (entry.timerId) clearTimeout(entry.timerId);
      delete ui.cardErrors[ip];
      expiredAny = true;
    } else {
      const ratio = Math.max(0, Math.min(1, remaining / entry.ttlMs));
      const bar = document.querySelector(`.device-card[data-ip="${cssEscape(ip)}"] .card-error-bar`);
      if (bar) {
        bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
    }
  }
  if (expiredAny) {
    renderDevices(ui, $);
  }
  if (Object.keys(ui.cardErrors).length > 0) {
    ui.cardErrorRafId = requestAnimationFrame(tickCardErrorCountdowns);
  } else {
    ui.cardErrorRafId = null;
  }
}

function ensureCardErrorAnimation() {
  if (!ui.cardErrorRafId && Object.keys(ui.cardErrors).length > 0) {
    ui.cardErrorRafId = requestAnimationFrame(tickCardErrorCountdowns);
  }
}

function setCardError(ip, message, ttlMs = CARD_ERROR_TTL_MS) {
  if (!ip) return;
  if (ui.cardErrors[ip]?.timerId) {
    clearTimeout(ui.cardErrors[ip].timerId);
  }
  const now = performance.now();
  const timerId = setTimeout(() => {
    if (ui.cardErrors[ip]?.timerId === timerId) {
      delete ui.cardErrors[ip];
      renderDevices(ui, $);
    }
  }, ttlMs);
  ui.cardErrors[ip] = {
    message: String(message || 'Request failed'),
    expiresAt: now + ttlMs,
    ttlMs,
    timerId,
  };
  renderDevices(ui, $);
  ensureCardErrorAnimation();
}

function clearCardError(ip) {
  if (!ip || !ui.cardErrors[ip]) return;
  if (ui.cardErrors[ip].timerId) clearTimeout(ui.cardErrors[ip].timerId);
  delete ui.cardErrors[ip];
  renderDevices(ui, $);
}

function clearAllCardErrors() {
  for (const entry of Object.values(ui.cardErrors)) {
    if (entry?.timerId) clearTimeout(entry.timerId);
  }
  ui.cardErrors = {};
  if (ui.cardErrorRafId) {
    cancelAnimationFrame(ui.cardErrorRafId);
    ui.cardErrorRafId = null;
  }
}

function refreshDeviceAfterError(ip) {
  if (!ip) return;
  apiPostJson('/api/refresh', { ip })
    .then(() => wakeLongPoll(true))
    .catch(() => {});
}

// ---------- Two-Click Arm Controllers & Scan Actions ----------
async function triggerFullScan() {
  if (ui.snap?.activeScan?.running) return;
  clearAllCardErrors();
  try {
    const { prefix, start, end } = currentRangeValues();
    const res = await apiPostJson('/api/scan', { prefix, start, end });
    if (res.scanConfig) applyScanConfigToInputs(res.scanConfig);
    wakeLongPoll(true);
  } catch (err) {
    toast.show(err.message);
  }
}

async function triggerRefreshEntries(reason = 'manual') {
  if (ui.snap?.activeScan?.running) return;
  if (reason === 'manual') {
    clearAllCardErrors();
  }
  try {
    const payload = reason === 'panel-open' ? { reason: 'panel-open' } : {};
    await apiPostJson('/api/refresh', payload);
    wakeLongPoll(true);
  } catch (err) {
    if (reason === 'manual') {
      toast.show(err.message);
    }
  }
}

const scanController = new TwoClickArmController({
  ttlMs: ARM_TTL_MS,
  guardMs: ARM_GUARD_MS,
  onArm: (_key, ctx) => {
    ui.scanArmed = {
      armedAt: ctx.armedAt,
      expiresAt: ctx.armedAt + ctx.ttlMs,
      ttlMs: ctx.ttlMs,
    };
    renderHeaderView();
  },
  onExpire: () => {
    ui.scanArmed = null;
    renderHeaderView();
    void triggerRefreshEntries('manual');
  },
  onCancel: () => {
    if (ui.scanArmed) {
      ui.scanArmed = null;
      renderHeaderView();
    }
  },
  onConfirm: () => {
    ui.scanArmed = null;
    renderHeaderView();
    void triggerFullScan();
  },
});

const rebootController = new TwoClickArmController({
  ttlMs: ARM_TTL_MS,
  guardMs: ARM_GUARD_MS,
  exclusive: true,
  prepare: async (ip) => {
    clearCardError(ip);
    const res = await apiPostJson('/api/reboot/prepare', { ip });
    return {
      ttlMs: res?.ttlMs || ARM_TTL_MS,
      payload: { bootSerial: res?.bootSerial || '' },
    };
  },
  confirm: async (ip, ctx) => {
    clearCardError(ip);
    await apiPostJson('/api/reboot/execute', {
      ip,
      bootSerial: ctx.payload?.bootSerial || '',
    });
    wakeLongPoll(true);
  },
  onPhaseChange: (ip, state) => {
    if (state.phase === 'idle') {
      if (ui.rebootUi?.ip === ip) {
        ui.rebootUi = null;
        renderDevices(ui, $);
      }
      return;
    }
    ui.rebootUi = {
      ip,
      phase: state.phase,
      bootSerial: state.payload?.bootSerial || '',
      armedAt: state.armedAt,
      expiresAt: state.expiresAt,
      ttlMs: state.ttlMs,
    };
    renderDevices(ui, $);
  },
  onError: (ip, err) => {
    if (ui.rebootUi?.ip === ip) {
      ui.rebootUi = null;
    }
    setCardError(ip, err?.message || 'Reboot failed');
    refreshDeviceAfterError(ip);
  },
});

function renderHeaderView() {
  renderHeader(ui, $, {
    applyScanConfigToInputs,
    onScanArmedCleared: () => {
      ui.scanArmed = null;
      if (scanController.isArmed('scan')) {
        scanController.cancel('scan', 'scan-start');
      }
    },
    onScanError: (msg) => toast.show(msg),
  });
}

$('scan-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (ui.snap?.activeScan?.running) return;
  if ((ui.snap?.devices?.length || 0) === 0) {
    void triggerFullScan();
    return;
  }
  scanController.trigger('scan');
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    scanController.cancel('scan', 'esc');
    if (ui.rebootUi?.phase === 'armed') {
      rebootController.cancel(ui.rebootUi.ip, 'esc');
    }
  }
});

// ---------- Local Nickname & On-Device Location Editing ----------
function beginEditNickname(ip, currentNickname) {
  ui.editSeq += 1;
  ui.editingLocationIp = null;
  ui.editingIp = ip;
  ui.editingDraft = currentNickname || '';
  renderDevices(ui, $);
  const input = document.querySelector(`.device-card[data-ip="${cssEscape(ip)}"] .nick-input`);
  if (input) {
    input.focus();
    input.select();
  }
}

async function commitNickname(ip, rawValue) {
  if (ui.editingIp !== ip) return;
  ui.editSeq += 1;
  ui.editingIp = null;
  const nickname = String(rawValue ?? '').trim();
  const current = (ui.snap?.devices || []).find((d) => d.ip === ip)?.nickname || '';
  if (nickname === current) {
    renderDevices(ui, $);
    return;
  }
  try {
    await apiPostJson('/api/nickname', { ip, nickname });
    wakeLongPoll(true);
  } catch (err) {
    toast.show(err.message);
    renderDevices(ui, $);
  }
}

function cancelEditNickname() {
  ui.editSeq += 1;
  ui.editingIp = null;
  renderDevices(ui, $);
}

function beginEditLocation(dev) {
  if (!dev || !dev.online || ui.savingLocationIp === dev.ip) return;
  ui.editSeq += 1;
  clearCardError(dev.ip);
  ui.editingIp = null;
  ui.editingLocationIp = dev.ip;
  ui.editingLocationDraft = dev.location || '';
  renderDevices(ui, $);
  const input = document.querySelector(`.device-card[data-ip="${cssEscape(dev.ip)}"] .loc-input`);
  if (input) {
    input.focus();
    input.select();
  }
}

async function commitLocation(ip, rawValue, { fromBlur = false } = {}) {
  if (ui.editingLocationIp !== ip) return;
  const location = String(rawValue ?? '').trim();
  const locErr = validateLocation(location);
  if (locErr) {
    if (fromBlur) {
      ui.editSeq += 1;
      ui.editingLocationIp = null;
    }
    setCardError(ip, locErr);
    if (!fromBlur) {
      const input = document.querySelector(`.device-card[data-ip="${cssEscape(ip)}"] .loc-input`);
      if (input) {
        input.classList.add('is-invalid');
        input.focus();
      }
    }
    refreshDeviceAfterError(ip);
    return;
  }

  const current = (ui.snap?.devices || []).find((d) => d.ip === ip)?.location || '';
  ui.editSeq += 1;
  ui.editingLocationIp = null;
  if (location === current) {
    renderDevices(ui, $);
    return;
  }

  clearCardError(ip);
  ui.savingLocationIp = ip;
  renderDevices(ui, $);
  try {
    await apiPostJson('/api/location', { ip, location });
    ui.savingLocationIp = null;
    wakeLongPoll(true);
  } catch (err) {
    ui.savingLocationIp = null;
    setCardError(ip, err.message);
    refreshDeviceAfterError(ip);
  }
}

function cancelEditLocation() {
  ui.editSeq += 1;
  ui.editingLocationIp = null;
  renderDevices(ui, $);
}

async function openDevicePath(ip, subPath, fallbackUrl) {
  if (window.parent && window.parent !== window) {
    try {
      await apiPostJson('/api/open', { ip, path: subPath });
      return;
    } catch {
      // Fallback to window.open below
    }
  }
  window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
}

// ---------- Cascading Sort Bar Controls ----------
async function commitSortRules(nextRules) {
  const normalized = normalizeSortRules(nextRules);
  ui.sortRules = normalized;
  const seq = ++ui.sortPendingSeq;
  ui.sortPending = true;
  renderSortBar(ui, $);
  renderDevices(ui, $);

  try {
    const res = await apiPostJson('/api/sort', { sortRules: normalized });
    if (seq === ui.sortPendingSeq) {
      ui.sortPending = false;
      if (Array.isArray(res?.sortRules)) {
        ui.sortRules = normalizeSortRules(res.sortRules);
        renderSortBar(ui, $);
        renderDevices(ui, $);
      }
      if (res?.revision) {
        ui.revision = res.revision;
      }
    }
  } catch (err) {
    if (seq === ui.sortPendingSeq) {
      ui.sortPending = false;
    }
    toast.show(err.message);
  }
}

const sortBarEl = $('sort-bar');
if (sortBarEl) {
  sortBarEl.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-sort-action="key"]');
    if (!sel) return;
    const idx = Number(sel.dataset.idx);
    const newKey = sel.value;
    if (!ui.sortRules[idx] || !SORT_OPTION_MAP[newKey]) return;

    const next = ui.sortRules.map((r) => ({ ...r }));
    const prevKey = next[idx].key;
    if (prevKey === newKey) return;

    const dupIdx = next.findIndex((r, i) => i > idx && r.key === newKey);
    next[idx].key = newKey;
    if (dupIdx !== -1) {
      next[dupIdx].key = prevKey;
    }
    void commitSortRules(next);
  });

  sortBarEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-sort-action]');
    if (!btn) return;
    const action = btn.dataset.sortAction;
    const idx = Number(btn.dataset.idx);

    if (action === 'dir' && ui.sortRules[idx]) {
      const next = ui.sortRules.map((r, i) => (
        i === idx ? { ...r, dir: r.dir === 'asc' ? 'desc' : 'asc' } : { ...r }
      ));
      void commitSortRules(next);
    } else if (action === 'add' && ui.sortRules.length < MAX_SORT_RULES) {
      const next = [...ui.sortRules.map((r) => ({ ...r })), { key: nextUnusedSortKey(ui.sortRules), dir: 'asc' }];
      void commitSortRules(next);
    } else if (action === 'remove' && idx > 0 && ui.sortRules[idx]) {
      const next = ui.sortRules.filter((_, i) => i !== idx).map((r) => ({ ...r }));
      void commitSortRules(next);
    }
  });
}

// ---------- Device List Delegation ----------
const listEl = $('device-list');

listEl.addEventListener('click', (e) => {
  const card = e.target.closest('.device-card');
  if (!card) return;
  const ip = card.dataset.ip;

  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;

  if (action === 'edit-nick') {
    const dev = (ui.snap?.devices || []).find((d) => d.ip === ip);
    beginEditNickname(ip, dev?.nickname || '');
  } else if (action === 'edit-loc') {
    const dev = (ui.snap?.devices || []).find((d) => d.ip === ip);
    beginEditLocation(dev);
  } else if (action === 'open-root') {
    e.preventDefault();
    void openDevicePath(ip, '/', actionEl.getAttribute('href') || `http://${ip}/`);
  } else if (action === 'open-config') {
    void openDevicePath(ip, '/config/', `http://${ip}/config/`);
  } else if (action === 'reboot') {
    void rebootController.trigger(ip);
  } else if (action === 'dismiss-card-error') {
    clearCardError(ip);
  }
});

listEl.addEventListener('input', (e) => {
  if (e.target.classList.contains('nick-input')) {
    ui.editingDraft = e.target.value;
  } else if (e.target.classList.contains('loc-input')) {
    ui.editingLocationDraft = e.target.value;
    const locErr = validateLocation(e.target.value.trim());
    e.target.classList.toggle('is-invalid', Boolean(locErr));
  }
});

listEl.addEventListener('keydown', (e) => {
  const card = e.target.closest('.device-card');
  if (!card) return;

  if (e.target.classList.contains('nick-input')) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitNickname(card.dataset.ip, e.target.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditNickname();
    }
    return;
  }

  if (e.target.classList.contains('loc-input')) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitLocation(card.dataset.ip, e.target.value, { fromBlur: false });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditLocation();
    }
  }
});

listEl.addEventListener('focusout', (e) => {
  const targetEl = e.target;
  const isNick = targetEl.classList.contains('nick-input');
  const isLoc = targetEl.classList.contains('loc-input');
  if (!isNick && !isLoc) return;
  if (!targetEl.isConnected) return;
  const card = targetEl.closest('.device-card');
  if (!card) return;
  const ip = card.dataset.ip;
  const val = targetEl.value;
  const seq = ui.editSeq;
  setTimeout(() => {
    if (ui.editSeq !== seq || !targetEl.isConnected) return;
    if (isNick && ui.editingIp === ip) {
      void commitNickname(ip, val);
    } else if (isLoc && ui.editingLocationIp === ip) {
      void commitLocation(ip, val, { fromBlur: true });
    }
  }, 80);
});

// ---------- POST /api/state Long-Poll Loop & Panel Visibility ----------
let pollAbortController = null;
let pollLoopSeq = 0;

function applyStateSnapshot(data) {
  ui.revision = data.revision || '';
  ui.snap = data;
  if (!ui.sortPending && Array.isArray(data.sortRules)) {
    ui.sortRules = normalizeSortRules(data.sortRules);
  }
  let hasNewBackendError = false;
  for (const dev of data.devices || []) {
    if (dev.rebootError?.id && ui.seenRebootErrorIds[dev.ip] !== dev.rebootError.id) {
      ui.seenRebootErrorIds[dev.ip] = dev.rebootError.id;
      setCardError(dev.ip, dev.rebootError.message);
      refreshDeviceAfterError(dev.ip);
      hasNewBackendError = true;
    }
  }
  renderHeaderView();
  if (!hasNewBackendError) {
    renderDevices(ui, $);
  }
  if (!ui.initialRefreshDone) {
    ui.initialRefreshDone = true;
    if ((data.devices || []).length > 0 && !data.activeScan?.running) {
      void triggerRefreshEntries('panel-open');
    }
  }
}

async function runLongPollLoop(forceFirst = false) {
  if (pollAbortController) {
    pollAbortController.abort();
  }
  const mySeq = ++pollLoopSeq;
  let forceNext = forceFirst;

  while (mySeq === pollLoopSeq) {
    if (!isPanelCurrentlyVisible() && ui.initialRefreshDone) {
      return;
    }
    const controller = new AbortController();
    pollAbortController = controller;
    try {
      const payload = forceNext || !ui.revision
        ? {}
        : { revision: ui.revision, waitMs: LONG_POLL_WAIT_MS };
      forceNext = false;
      const data = await apiPostJson('/api/state', payload, { signal: controller.signal });
      if (mySeq !== pollLoopSeq) return;
      if (data && !data.unchanged) {
        applyStateSnapshot(data);
      } else if (data?.revision) {
        ui.revision = data.revision;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || mySeq !== pollLoopSeq) {
        return;
      }
      console.warn('[zw_scanner] state long-poll error:', err.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function wakeLongPoll(force = false) {
  void runLongPollLoop(force);
}

function isPanelCurrentlyVisible() {
  return (
    document.visibilityState !== 'hidden' &&
    window.innerWidth > 0 &&
    window.innerHeight > 0 &&
    ui.isIntersecting !== false
  );
}

function handlePanelVisibilityUpdate() {
  if (!isPanelCurrentlyVisible()) {
    ui.panelWasHidden = true;
    if (pollAbortController) {
      pollAbortController.abort();
      pollAbortController = null;
    }
    return;
  }
  if (ui.panelWasHidden) {
    ui.panelWasHidden = false;
    if ((ui.snap?.devices || []).length > 0 && !ui.snap?.activeScan?.running) {
      void triggerRefreshEntries('panel-open');
    } else {
      wakeLongPoll(true);
    }
  }
}

document.addEventListener('visibilitychange', handlePanelVisibilityUpdate);
window.addEventListener('resize', handlePanelVisibilityUpdate);
if (typeof window.ResizeObserver === 'function') {
  new window.ResizeObserver(handlePanelVisibilityUpdate).observe(document.documentElement);
}
if (typeof window.IntersectionObserver === 'function') {
  new window.IntersectionObserver((entries) => {
    if (entries.length > 0) {
      ui.isIntersecting = entries[entries.length - 1].isIntersecting;
      handlePanelVisibilityUpdate();
    }
  }).observe(document.documentElement);
}

window.addEventListener('beforeunload', () => {
  scanController.destroy();
  rebootController.destroy();
  toast.destroy();
  if (pollAbortController) {
    pollAbortController.abort();
    pollAbortController = null;
  }
});

if (!isPanelCurrentlyVisible()) {
  ui.panelWasHidden = true;
}

wakeLongPoll(true);
