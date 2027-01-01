import { getArmStyleVars } from '../../../shared/ui/twoClickArm.js';
import { sortDevices, validateLocation } from './deviceRules.js';
import { buildSortBarHtml } from './sort.js';

export function formatTimeAgoOrClock(iso, durationMs) {
  if (!iso) return 'Not scanned yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not scanned yet';
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const durStr = typeof durationMs === 'number' ? ` (${(durationMs / 1000).toFixed(1)}s)` : '';
  return `Last scan ${timeStr}${durStr}`;
}

// SYNC-INVARIANT [SYNC-HTML-ESC]: Mirror of PluginCommon/js/sidecarBootstrap.mjs:escapeHtml. Keep both implementations in sync.
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}
// END SYNC-INVARIANT [SYNC-HTML-ESC]

export function cssEscape(value) {
  if (typeof window.CSS?.escape === 'function') {
    return window.CSS.escape(String(value));
  }
  return String(value).replace(/["\\]/g, '\\$&');
}

export function buildCardHtml(dev, ui) {
  const isEditingNick = ui.editingIp === dev.ip;
  const isEditingLoc = dev.supportsDiscover && ui.editingLocationIp === dev.ip;
  const isSavingLoc = dev.supportsDiscover && ui.savingLocationIp === dev.ip;

  const hasLatency = dev.status === 'online' && typeof dev.latencyMs === 'number';
  const statusClass =
    dev.status === 'online'
      ? 'status-online'
      : dev.status === 'rebooting'
      ? 'status-rebooting'
      : 'status-offline';
  const statusLabel =
    dev.status === 'online'
      ? (hasLatency ? `${dev.latencyMs}ms` : 'Online')
      : dev.status === 'rebooting'
      ? 'Rebooting…'
      : 'Offline';
  const statusTitle =
    dev.status === 'online'
      ? `Online${hasLatency ? ` (${dev.latencyMs}ms)` : ''} — Click to open ${dev.url}`
      : `Status: ${statusLabel} — Click to open ${dev.url}`;

  const nickEditIconSvg = `<svg class="nick-edit-icon" width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
  </svg>`;
  const locEditIconSvg = `<svg class="loc-edit-icon" width="10.5" height="10.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
  </svg>`;
  const mapPinSvg = `<svg class="loc-pin-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 14.2s4.5-4.15 4.5-7.7a4.5 4.5 0 1 0-9 0c0 3.55 4.5 7.7 4.5 7.7z" fill="color-mix(in srgb, currentColor 18%, transparent)" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/>
    <circle cx="8" cy="6.5" r="1.5" fill="currentColor"/>
  </svg>`;

  let locHtml = '';
  if (dev.supportsDiscover) {
    if (isEditingLoc) {
      const locErr = validateLocation(String(ui.editingLocationDraft ?? '').trim());
      locHtml = `<span class="loc-editor">
        ${mapPinSvg}
        <input type="text" class="loc-input ${locErr ? 'is-invalid' : ''}" value="${esc(ui.editingLocationDraft)}" placeholder="(location)" maxlength="64" aria-label="Device location">
      </span>`;
    } else if (isSavingLoc) {
      locHtml = `<button type="button" class="loc-btn" disabled>
        ${mapPinSvg}
        <span class="loc-text">Saving…</span>
      </button>`;
    } else if (dev.location) {
      const locTitle = dev.online
        ? 'Click to update location'
        : 'Bring device online to update location';
      locHtml = `<button type="button" class="loc-btn" data-action="edit-loc" ${dev.online ? '' : 'disabled'} title="${esc(locTitle)}">
        ${mapPinSvg}
        <span class="loc-text">${esc(dev.location)}</span>
        ${dev.online ? locEditIconSvg : ''}
      </button>`;
    } else {
      const offlineTitleAttr = dev.online ? '' : ' title="Bring device online to set location"';
      locHtml = `<button type="button" class="loc-btn is-empty" data-action="edit-loc" ${dev.online ? '' : 'disabled'}${offlineTitleAttr}>
        ${mapPinSvg}
        <span class="loc-text">Set location…</span>
        ${dev.online ? locEditIconSvg : ''}
      </button>`;
    }
  }

  let topTitleHtml = '';
  if (isEditingNick) {
    topTitleHtml = `<input type="text" class="nick-input" value="${esc(ui.editingDraft)}" placeholder="(local nick name)" maxlength="64" aria-label="Local nick name">${locHtml}`;
  } else if (dev.supportsDiscover) {
    const hostLabel = dev.hostname || 'ZWAppliance';
    const innerLabelHtml = dev.nickname
      ? `<span class="nick-primary">${esc(dev.nickname)}</span>`
      : `<span class="nick-host-prefix">Host name:</span><span class="nick-primary is-host">${esc(hostLabel)}</span>`;
    const nickTitle = dev.nickname
      ? 'Click to update nick name'
      : 'Click to set local nick name';
    topTitleHtml = `<button type="button" class="nick-display" data-action="edit-nick" title="${nickTitle}">
      ${innerLabelHtml}
      ${nickEditIconSvg}
    </button>${locHtml}`;
  } else {
    const legacyTitleAttr = dev.nickname ? ' title="Click to update nick name"' : '';
    topTitleHtml = `<button type="button" class="nick-display ${dev.nickname ? '' : 'is-empty'}" data-action="edit-nick"${legacyTitleAttr}>
      <span class="nick-primary">${dev.nickname ? esc(dev.nickname) : 'Set nickname…'}</span>
      ${nickEditIconSvg}
    </button>`;
  }

  const projBadge = dev.project
    ? `<span class="proj-badge">${esc(dev.project)}</span>`
    : '<span class="proj-badge is-unknown">Unknown</span>';

  const verHtml = dev.version ? `<span class="ver-text">v${esc(dev.version)}</span>` : '';
  const buildHtml = dev.buildTime ? `<span class="build-text">(${esc(dev.buildTime)})</span>` : '';

  const cfgDisabled = dev.status !== 'online';
  const armedForThis = ui.rebootUi?.ip === dev.ip ? ui.rebootUi : null;
  let rebLabel = 'Reboot';
  let rebDisabled = dev.status !== 'online';
  let rebExtraClass = '';
  let rebStyleAttr = '';

  if (dev.status === 'rebooting' || armedForThis?.phase === 'submitting') {
    rebLabel = 'Rebooting…';
    rebDisabled = true;
  } else if (armedForThis?.phase === 'arming') {
    rebLabel = 'Checking…';
    rebDisabled = true;
  } else if (armedForThis?.phase === 'armed') {
    rebLabel = 'Confirm';
    rebDisabled = false;
    rebExtraClass = 'armed';
    const armVars = getArmStyleVars(armedForThis);
    if (armVars['--agy-arm-ms']) {
      rebStyleAttr = ` style="--agy-arm-ms: ${armVars['--agy-arm-ms']}; --agy-arm-delay: ${armVars['--agy-arm-delay']};"`;
    }
  }

  const cardErr = ui.cardErrors[dev.ip] || null;
  let cardErrorHtml = '';
  if (cardErr) {
    const errScale = Math.max(0, Math.min(1, (cardErr.expiresAt - performance.now()) / cardErr.ttlMs));
    cardErrorHtml = `<div class="card-error" role="alert">
        <span class="card-error-text">${esc(cardErr.message)}</span>
        <button type="button" class="card-error-close" data-action="dismiss-card-error" aria-label="Dismiss error">×</button>
        <span class="card-error-bar" style="transform: scaleX(${errScale.toFixed(4)})"></span>
      </div>`;
  }

  const cardClasses = [
    'device-card',
    dev.status === 'offline' ? 'is-offline' : '',
  ].filter(Boolean).join(' ');

  return `
    <div class="${cardClasses}" data-ip="${esc(dev.ip)}" role="listitem">
      <div class="device-card-top">
        <div class="nick-wrap">${topTitleHtml}</div>
        <a
          href="${esc(dev.url)}"
          target="_blank"
          rel="noopener noreferrer"
          class="status-link ${statusClass}"
          data-action="open-root"
          title="${esc(statusTitle)}"
        >
          <span class="status-dot" aria-hidden="true"></span>
          <span class="status-state ${hasLatency ? 'is-latency' : ''}">${esc(statusLabel)}</span>
          <span class="status-ip">${esc(dev.ip)}</span>
          <span class="status-ext" aria-hidden="true">↗</span>
        </a>
      </div>
      <div class="device-card-bottom">
        <div class="fw-meta">
          ${projBadge}
          ${verHtml}
          ${buildHtml}
        </div>
        <div class="card-actions">
          <button
            type="button"
            class="config-btn"
            data-action="open-config"
            ${cfgDisabled ? 'disabled' : ''}
          >Configure</button>
          <button
            type="button"
            class="reboot-btn agy-confirm-btn${rebExtraClass ? ` ${rebExtraClass}` : ''}"
            data-action="reboot"
            data-arm-tone="warning"
            ${rebDisabled ? 'disabled' : ''}${rebStyleAttr}
            title="${armedForThis?.phase === 'armed' ? 'Click again before timeout to confirm reboot' : `Reboot ${esc(dev.ip)} (click twice to confirm)`}"
          >
            <span class="reboot-btn-sizer" aria-hidden="true">Rebooting…</span>
            <span class="reboot-btn-label">${rebLabel}</span>
            <span class="agy-confirm-progress"></span>
          </button>
        </div>
      </div>
      ${cardErrorHtml}
    </div>
  `;
}

export function renderSortBar(ui, byId) {
  const sortBar = byId('sort-bar');
  if (!sortBar) return;
  const hasDevices = (ui.snap?.devices?.length || 0) > 0;
  sortBar.classList.toggle('hidden', !hasDevices);
  if (!hasDevices) return;

  const sig = JSON.stringify(ui.sortRules);
  if (ui.renderedSortSig !== sig) {
    ui.renderedSortSig = sig;
    sortBar.innerHTML = buildSortBarHtml(ui.sortRules, esc);
  }
}

export function renderHeader(ui, byId, { applyScanConfigToInputs, onScanArmedCleared, onScanError }) {
  if (!ui.snap) return;
  const { scanConfig, activeScan, lastScanAt, lastScanDurationMs, devices = [] } = ui.snap;

  if (!activeScan?.error) {
    ui.seenScanErrorId = null;
  }

  if (!ui.rangeInitialized && scanConfig) {
    ui.rangeInitialized = true;
    applyScanConfigToInputs(scanConfig);
  }

  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const rebootingCount = devices.filter((d) => d.status === 'rebooting').length;

  const badge = byId('summary-badge');
  if (activeScan?.running) {
    const verb = activeScan.mode === 'refresh' ? 'Refreshing' : 'Scanning';
    badge.textContent = `${verb} ${activeScan.scanned}/${activeScan.total}`;
  } else if (devices.length === 0 && !lastScanAt) {
    badge.textContent = 'Ready';
  } else {
    const parts = [`${onlineCount} online`];
    if (rebootingCount > 0) parts.push(`${rebootingCount} rebooting`);
    if (devices.length > onlineCount + rebootingCount) {
      parts.push(`${devices.length - onlineCount - rebootingCount} offline`);
    }
    badge.textContent = parts.join(' · ');
  }

  byId('last-scan').textContent = activeScan?.running && activeScan.mode !== 'refresh'
    ? `Found ${activeScan.foundCount} so far…`
    : formatTimeAgoOrClock(lastScanAt, lastScanDurationMs);

  const scanBtn = byId('scan-btn');
  const scanLabel = byId('scan-btn-label');
  const progWrap = byId('scan-progress-wrap');
  const progBar = byId('scan-progress-bar');

  if (activeScan?.running) {
    onScanArmedCleared();
    scanBtn.disabled = true;
    scanBtn.classList.add('scanning');
    scanBtn.classList.remove('armed');
    if (scanBtn.dataset) delete scanBtn.dataset.armedAt;
    scanBtn.style?.removeProperty?.('--agy-arm-ms');
    scanBtn.style?.removeProperty?.('--agy-arm-delay');
    const pct = activeScan.total > 0 ? Math.round((activeScan.scanned / activeScan.total) * 100) : 0;
    scanLabel.textContent = `${pct}%`;
    progWrap.classList.add('is-active');
    progBar.style.width = `${pct}%`;
  } else if (ui.scanArmed && devices.length > 0) {
    const armedAtKey = String(ui.scanArmed.armedAt || '');
    const wasArmed = Boolean(scanBtn.classList?.contains?.('armed'));
    const prevArmedAt = scanBtn.dataset?.armedAt ?? '';
    scanBtn.disabled = false;
    scanBtn.classList.remove('scanning');
    scanBtn.classList.add('armed');
    scanLabel.textContent = 'Re-scan';
    if (!wasArmed || prevArmedAt !== armedAtKey) {
      if (scanBtn.dataset) scanBtn.dataset.armedAt = armedAtKey;
      const vars = getArmStyleVars({ phase: 'armed', ...ui.scanArmed });
      for (const [prop, val] of Object.entries(vars)) {
        if (val === null) {
          scanBtn.style?.removeProperty?.(prop);
        } else {
          scanBtn.style?.setProperty?.(prop, val);
        }
      }
    }
    progWrap.classList.remove('is-active');
    progBar.style.width = '0%';
  } else {
    if (ui.scanArmed) {
      onScanArmedCleared();
    }
    scanBtn.disabled = false;
    scanBtn.classList.remove('scanning', 'armed');
    if (scanBtn.dataset) delete scanBtn.dataset.armedAt;
    scanBtn.style?.removeProperty?.('--agy-arm-ms');
    scanBtn.style?.removeProperty?.('--agy-arm-delay');
    scanLabel.textContent = devices.length > 0 ? 'Refresh' : 'Scan';
    progWrap.classList.remove('is-active');
    progBar.style.width = '0%';
    if (activeScan?.error) {
      const scanErrKey = activeScan.id ?? activeScan.error;
      if (ui.seenScanErrorId !== scanErrKey) {
        ui.seenScanErrorId = scanErrKey;
        onScanError(activeScan.error);
      }
    }
  }

  renderSortBar(ui, byId);
}

function captureInputSelection(listEl, ip, selector) {
  if (!ip) return null;
  const input = listEl.querySelector(`.device-card[data-ip="${cssEscape(ip)}"] ${selector}`);
  if (!input) return null;
  return {
    value: input.value,
    selStart: input.selectionStart,
    selEnd: input.selectionEnd,
  };
}

function restoreInputFocus(listEl, ip, selector, captured) {
  if (!ip) return;
  const restored = listEl.querySelector(`.device-card[data-ip="${cssEscape(ip)}"] ${selector}`);
  if (!restored) return;
  restored.focus();
  if (captured && captured.selStart !== null && captured.selEnd !== null) {
    restored.setSelectionRange(captured.selStart, captured.selEnd);
  }
}

export function renderDevices(ui, byId) {
  if (!ui.snap) return;
  const rawDevices = ui.snap.devices || [];
  const emptyEl = byId('empty-state');
  const listEl = byId('device-list');

  if (rawDevices.length === 0) {
    emptyEl.classList.remove('hidden');
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  const devices = sortDevices(rawDevices, ui.sortRules);

  emptyEl.classList.add('hidden');
  listEl.classList.remove('hidden');

  const nickCaptured = captureInputSelection(listEl, ui.editingIp, '.nick-input');
  if (nickCaptured) {
    ui.editingDraft = nickCaptured.value;
  }

  const locCaptured = captureInputSelection(listEl, ui.editingLocationIp, '.loc-input');
  if (locCaptured) {
    ui.editingLocationDraft = locCaptured.value;
  }

  listEl.innerHTML = devices.map((dev) => buildCardHtml(dev, ui)).join('');

  if (ui.editingIp) {
    restoreInputFocus(listEl, ui.editingIp, '.nick-input', nickCaptured);
  } else if (ui.editingLocationIp) {
    restoreInputFocus(listEl, ui.editingLocationIp, '.loc-input', locCaptured);
  }
}
