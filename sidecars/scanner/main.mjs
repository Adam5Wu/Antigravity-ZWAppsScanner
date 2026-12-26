/**
 * Antigravity Sidecar Backend for ZW Appliances (`esp-zw-app-scanner/scanner`).
 *
 * Hosts the Auxiliary Side Pane UI (GET static assets only) and exposes
 * token-authenticated POST loopback endpoints for:
 *   - POST /api/state           (Revision-gated snapshot & bounded long-poll)
 *   - POST /api/config          (Update persisted scan range { prefix, start, end })
 *   - POST /api/sort            (Update persisted cascading sort rules { sortRules })
 *   - POST /api/scan            (Trigger on-demand async subnet/range scan)
 *   - POST /api/refresh         (Re-probe all currently known/listed device entries)
 *   - POST /api/nickname        (Save/clear local nickname; MAC-indexed on v1.1.11+ devices)
 *   - POST /api/location        (Update on-device location via /!sys/config?section=identity)
 *   - POST /api/reboot/prepare  (Fetch fresh /!sys/boot_serial to arm confirmation)
 *   - POST /api/reboot/execute  (Trigger /!sys/reboot?bs=... and track reboot completion)
 *   - POST /api/open            (Open http://<ip>/ or /config/ in the default system browser)
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { resolveOwnSidecarDataDir } from '../../shared/js/dataDir.mjs';
import { createSidecarApp, isEntrypoint, jsonError } from '../../shared/js/sidecarBootstrap.mjs';
import {
  buildTargetIps,
  compareIps,
  detectDefaultScanConfig,
  isValidIpv4,
  isValidMac,
  isValidPrefix,
  normalizeScanConfig,
  normalizeSortRules,
  parseRangeExpression,
  prepareReboot,
  probeAppliance,
  scanIps,
  sortDevices,
  triggerReboot,
  updateApplianceLocation,
  validateLocation,
  waitForRebootCompletion,
} from './scanner.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHARED_DIR = resolve(__dirname, '..', '..', 'shared');

const STATIC_ASSETS = {
  '/styles.css': [join(__dirname, 'styles.css'), 'text/css; charset=utf-8'],
  '/app.js': [join(__dirname, 'app.js'), 'application/javascript; charset=utf-8'],
  '/ui/api.js': [join(__dirname, 'ui', 'api.js'), 'application/javascript; charset=utf-8'],
  '/ui/sort.js': [join(__dirname, 'ui', 'sort.js'), 'application/javascript; charset=utf-8'],
  '/ui/render.js': [join(__dirname, 'ui', 'render.js'), 'application/javascript; charset=utf-8'],
  '/ui/armControls.js': [join(__dirname, 'ui', 'armControls.js'), 'application/javascript; charset=utf-8'],
  '/shared/ui/twoClickArm.js': [join(SHARED_DIR, 'ui', 'twoClickArm.js'), 'application/javascript; charset=utf-8'],
};

const ARM_TTL_MS = 1500;
const ARM_SERVER_GRACE_MS = 1000;
const MAX_STATE_WAIT_MS = 25000;

const STANDARD_AUTO_REFRESH_MS = 5 * 60 * 1000; // 5 minutes
const OFFLINE_INITIAL_INTERVAL_MS = 7 * 1000;   // 7 seconds
const OFFLINE_STEP_WINDOW_MS = 60 * 1000;       // double every 1 minute
const OFFLINE_MAX_INTERVAL_MS = STANDARD_AUTO_REFRESH_MS / 2; // 150 seconds

const SAFE_OPEN_PATH_RE = /^\/[A-Za-z0-9_./-]*$/;

export function resolveScannerDataDir({ dataDir = null, env = process.env } = {}) {
  if (typeof dataDir === 'string' && dataDir.trim()) {
    return resolve(dataDir.trim());
  }
  if (typeof env?.ZWAPPS_SCANNER_DATA_DIR === 'string' && env.ZWAPPS_SCANNER_DATA_DIR.trim()) {
    return resolve(env.ZWAPPS_SCANNER_DATA_DIR.trim());
  }
  return resolveOwnSidecarDataDir({
    pluginId: 'esp-zw-app-scanner',
    sidecarName: 'scanner',
    env,
  });
}

function parseStrictOctet(raw) {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > 254) {
      return null;
    }
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d{1,3}$/.test(trimmed)) {
      return null;
    }
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n < 1 || n > 254) {
      return null;
    }
    return n;
  }
  return null;
}

export function validateScanConfigInput(data, fallbackConfig, { requireInput = false } = {}) {
  if (data !== undefined && (data === null || typeof data !== 'object' || Array.isArray(data))) {
    return { ok: false, status: 400, code: 'INVALID_PAYLOAD', error: 'Request body must be a JSON object.' };
  }
  const input = data || {};
  const hasRange = input.range !== undefined;
  const hasFields = input.prefix !== undefined || input.start !== undefined || input.end !== undefined;

  if (requireInput && !hasRange && !hasFields) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_SCAN_CONFIG',
      error: 'Missing scan configuration fields (range, prefix, start, or end).',
    };
  }

  if (hasRange) {
    if (typeof input.range !== 'string' || !input.range.trim()) {
      return { ok: false, status: 400, code: 'INVALID_RANGE', error: 'Range must be a non-empty string.' };
    }
    try {
      return { ok: true, scanConfig: parseRangeExpression(input.range) };
    } catch (err) {
      return { ok: false, status: 400, code: 'INVALID_RANGE', error: err.message || 'Invalid range expression.' };
    }
  }

  if (!hasFields) {
    return { ok: true, scanConfig: normalizeScanConfig(fallbackConfig) };
  }

  let prefix = fallbackConfig.prefix;
  if (input.prefix !== undefined) {
    if (typeof input.prefix !== 'string') {
      return { ok: false, status: 400, code: 'INVALID_SCAN_CONFIG', error: 'Subnet prefix must be a string.' };
    }
    const cleanPrefix = input.prefix.trim().replace(/\.$/, '');
    if (!isValidPrefix(cleanPrefix)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SCAN_CONFIG',
        error: `Invalid IPv4 /24 prefix: "${cleanPrefix}" (expected e.g. 192.168.1).`,
      };
    }
    prefix = cleanPrefix;
  }

  let start = fallbackConfig.start;
  if (input.start !== undefined) {
    const parsedStart = parseStrictOctet(input.start);
    if (parsedStart === null) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SCAN_CONFIG',
        error: 'Start octet must be an integer between 1 and 254.',
      };
    }
    start = parsedStart;
  }

  let end = fallbackConfig.end;
  if (input.end !== undefined) {
    const parsedEnd = parseStrictOctet(input.end);
    if (parsedEnd === null) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SCAN_CONFIG',
        error: 'End octet must be an integer between 1 and 254.',
      };
    }
    end = parsedEnd;
  }

  return { ok: true, scanConfig: normalizeScanConfig({ prefix, start, end }) };
}

export function validateOpenPath(rawPath) {
  if (rawPath === undefined || rawPath === null) {
    return { ok: true, path: '/' };
  }
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Target path must be a string.' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: true, path: '/' };
  }
  if (
    trimmed.length > 256 ||
    !SAFE_OPEN_PATH_RE.test(trimmed) ||
    trimmed.includes('..') ||
    trimmed.includes('//')
  ) {
    return { ok: false, error: 'Target path must be a safe relative HTTP path starting with "/".' };
  }
  return { ok: true, path: trimmed };
}

function defaultOpenExternalHttpUrl(ip, subPath = '/') {
  const url = `http://${ip}${subPath}`;
  const onLaunchError = (err) => {
    if (err) console.error('[zw_scanner] Failed to launch browser:', err.message);
  };
  if (process.platform === 'win32') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, onLaunchError);
  } else if (process.platform === 'darwin') {
    execFile('open', [url], onLaunchError);
  } else {
    execFile('xdg-open', [url], onLaunchError);
  }
  return { ok: true, url };
}

function loadPersistedState(stateFile, detectConfigFn) {
  const initialScanConfig = detectConfigFn();
  const fallback = {
    version: 2,
    scanConfig: { ...initialScanConfig },
    sortRules: normalizeSortRules(),
    lastScanAt: null,
    lastScanDurationMs: null,
    nicknames: {},
    macNicknames: {},
    knownDevices: {},
    lastScanIps: [],
  };
  try {
    if (!existsSync(stateFile)) return fallback;
    const raw = JSON.parse(readFileSync(stateFile, 'utf-8'));
    const scanConfig = normalizeScanConfig(raw?.scanConfig || initialScanConfig);
    const sortRules = normalizeSortRules(raw?.sortRules);
    const nicknames = {};
    if (raw?.nicknames && typeof raw.nicknames === 'object') {
      for (const [ip, name] of Object.entries(raw.nicknames)) {
        if (isValidIpv4(ip) && typeof name === 'string' && name.trim()) {
          nicknames[ip] = name.trim().slice(0, 64);
        }
      }
    }
    const macNicknames = {};
    if (raw?.macNicknames && typeof raw.macNicknames === 'object') {
      for (const [mac, name] of Object.entries(raw.macNicknames)) {
        const normMac = String(mac || '').trim().toUpperCase();
        if (isValidMac(normMac) && typeof name === 'string' && name.trim()) {
          macNicknames[normMac] = name.trim().slice(0, 64);
        }
      }
    }
    const knownDevices = {};
    if (raw?.knownDevices && typeof raw.knownDevices === 'object') {
      for (const [ip, dev] of Object.entries(raw.knownDevices)) {
        if (isValidIpv4(ip) && dev && typeof dev === 'object') {
          const restDev = { ...dev };
          delete restDev.nextBootPending;
          delete restDev.nextProject;
          delete restDev.nextVersion;
          knownDevices[ip] = {
            ...restDev,
            ip,
            mac: isValidMac(dev.mac) ? String(dev.mac).trim().toUpperCase() : '',
            supportsDiscover: Boolean(dev.supportsDiscover),
            hostname: typeof dev.hostname === 'string' ? dev.hostname : '',
            location: typeof dev.location === 'string' ? dev.location : '',
          };
        }
      }
    }
    const lastScanIps = Array.isArray(raw?.lastScanIps)
      ? raw.lastScanIps.filter((ip) => isValidIpv4(ip))
      : Object.keys(knownDevices).filter((ip) => knownDevices[ip]?.online);

    return {
      version: 2,
      scanConfig,
      sortRules,
      lastScanAt: typeof raw?.lastScanAt === 'string' ? raw.lastScanAt : null,
      lastScanDurationMs: typeof raw?.lastScanDurationMs === 'number' ? raw.lastScanDurationMs : null,
      nicknames,
      macNicknames,
      knownDevices,
      lastScanIps,
    };
  } catch (err) {
    console.error('[zw_scanner] Failed to load state.json, starting fresh:', err.message);
    return fallback;
  }
}

export async function startSidecar(options = {}) {
  const {
    dataDir = null,
    env = process.env,
    autoRun = true,
    enableAutoRefresh = true,
    SidecarApp: SidecarAppOverride = null,
    Response: ResponseOverride = null,
    deps = {},
  } = options;

  let SidecarAppCtor = SidecarAppOverride;
  let ResponseCtor = ResponseOverride;
  if (!SidecarAppCtor || !ResponseCtor) {
    const sdk = await import('sidecar_sdk');
    SidecarAppCtor = SidecarAppCtor || sdk.SidecarApp;
    ResponseCtor = ResponseCtor || sdk.Response;
  }

  const scanIpsFn = deps.scanIps || scanIps;
  const probeApplianceFn = deps.probeAppliance || probeAppliance;
  const updateApplianceLocationFn = deps.updateApplianceLocation || updateApplianceLocation;
  const prepareRebootFn = deps.prepareReboot || prepareReboot;
  const triggerRebootFn = deps.triggerReboot || triggerReboot;
  const waitForRebootCompletionFn = deps.waitForRebootCompletion || waitForRebootCompletion;
  const openExternalUrlFn = deps.openExternalHttpUrl || defaultOpenExternalHttpUrl;
  const detectDefaultScanConfigFn = deps.detectDefaultScanConfig || detectDefaultScanConfig;

  const DATA_DIR = resolveScannerDataDir({ dataDir, env });
  const STATE_FILE = join(DATA_DIR, 'state.json');
  const BOOT_ASSET_VERSION = Date.now().toString(36);

  const persisted = loadPersistedState(STATE_FILE, detectDefaultScanConfigFn);
  let stateRevision = 1;
  let stopped = false;

  // Pending long-poll waiters: Set<() => void>
  const stateWaiters = new Set();

  function notifyStateWaiters() {
    if (stateWaiters.size === 0) return;
    const waiters = [...stateWaiters];
    stateWaiters.clear();
    for (const wake of waiters) {
      try {
        wake();
      } catch {}
    }
  }

  function bumpRevision() {
    stateRevision++;
    notifyStateWaiters();
  }

  function savePersistedState() {
    try {
      mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STATE_FILE}.tmp.${process.pid}`;
      writeFileSync(tmp, JSON.stringify(persisted, null, 2), 'utf-8');
      renameSync(tmp, STATE_FILE);
    } catch (err) {
      console.error('[zw_scanner] Failed to persist state.json:', err.message);
    }
  }

  function shouldRetainOfflineDevice(ip, dev) {
    if (persisted.nicknames[ip]) return true;
    if (dev?.mac && persisted.macNicknames[dev.mac]) return true;
    if (dev?.location) return true;
    return false;
  }

  // Runtime transient states
  let activeScan = {
    running: false,
    mode: 'scan',
    id: 0,
    scanned: 0,
    total: 0,
    foundCount: 0,
    startedAt: null,
    error: null,
  };
  let activeScanCancelled = false;
  let activeScanPromise = null;

  // ip -> { bootSerial, expiresAt }
  const armedReboots = new Map();

  // ip -> { status: 'rebooting', previousBootSerial, startedAt }
  const activeReboots = new Map();

  // ip -> { id, message }
  const rebootErrors = new Map();
  let rebootErrorSeq = 0;

  // ip -> Promise
  const perIpRefreshInFlight = new Map();

  // ip -> { offlineSince, timerId }
  const offlineWatchers = new Map();

  let standardRefreshTimer = null;
  let lastRefreshCompletedAt = 0;
  let liveScanFoundIps = new Set();

  function stopOfflineWatcher(ip) {
    const watcher = offlineWatchers.get(ip);
    if (!watcher) return;
    if (watcher.timerId) clearTimeout(watcher.timerId);
    offlineWatchers.delete(ip);
  }

  function stopAllOfflineWatchers() {
    for (const ip of [...offlineWatchers.keys()]) {
      stopOfflineWatcher(ip);
    }
  }

  function scheduleNextOfflineTick(ip) {
    if (stopped) return;
    const watcher = offlineWatchers.get(ip);
    if (!watcher) return;

    const known = persisted.knownDevices[ip];
    const isStillListed = Boolean(
      persisted.lastScanIps.includes(ip) ||
        persisted.nicknames[ip] ||
        (known && shouldRetainOfflineDevice(ip, known))
    );
    if (!known || known.online || !isStillListed) {
      stopOfflineWatcher(ip);
      return;
    }

    const elapsedMs = Math.max(0, Date.now() - watcher.offlineSince);
    const minuteSteps = Math.floor(elapsedMs / OFFLINE_STEP_WINDOW_MS);
    const intervalMs = OFFLINE_INITIAL_INTERVAL_MS * (2 ** minuteSteps);

    if (intervalMs > OFFLINE_MAX_INTERVAL_MS) {
      stopOfflineWatcher(ip);
      return;
    }

    watcher.timerId = setTimeout(async () => {
      watcher.timerId = null;
      if (stopped || !offlineWatchers.has(ip)) return;
      await refreshSingleDevice(ip);
      if (!stopped && offlineWatchers.has(ip)) {
        scheduleNextOfflineTick(ip);
      }
    }, intervalMs);
    if (typeof watcher.timerId?.unref === 'function') {
      watcher.timerId.unref();
    }
  }

  function startOfflineWatcher(ip) {
    if (stopped) return;
    stopOfflineWatcher(ip);
    offlineWatchers.set(ip, {
      offlineSince: Date.now(),
      timerId: null,
    });
    scheduleNextOfflineTick(ip);
  }

  function markDeviceOffline(ip) {
    const existing = persisted.knownDevices[ip];
    if (!existing) return;
    const wasOnline = Boolean(existing.online);
    persisted.knownDevices[ip] = {
      ...existing,
      online: false,
    };
    if (wasOnline) {
      startOfflineWatcher(ip);
    }
  }

  function upsertKnownDevice(dev) {
    let prevEntry = persisted.knownDevices[dev.ip] || null;

    if (dev.mac) {
      for (const [existingIp, existingDev] of Object.entries(persisted.knownDevices)) {
        if (existingDev?.mac === dev.mac) {
          if (!prevEntry) prevEntry = existingDev;
          if (existingIp !== dev.ip) {
            stopOfflineWatcher(existingIp);
            delete persisted.knownDevices[existingIp];
            persisted.lastScanIps = persisted.lastScanIps.filter((x) => x !== existingIp);
            if (persisted.nicknames[existingIp] && !persisted.nicknames[dev.ip]) {
              persisted.nicknames[dev.ip] = persisted.nicknames[existingIp];
            }
            delete persisted.nicknames[existingIp];
          }
        }
      }
      if (persisted.macNicknames[dev.mac] && !persisted.nicknames[dev.ip]) {
        persisted.nicknames[dev.ip] = persisted.macNicknames[dev.mac];
      } else if (persisted.nicknames[dev.ip] && !persisted.macNicknames[dev.mac]) {
        persisted.macNicknames[dev.mac] = persisted.nicknames[dev.ip];
      }
    }

    if (dev.online) {
      stopOfflineWatcher(dev.ip);
    }
    rebootErrors.delete(dev.ip);
    persisted.knownDevices[dev.ip] = {
      ...(prevEntry || {}),
      ...dev,
    };
  }

  function clearStandardRefreshTimer() {
    if (standardRefreshTimer) {
      clearTimeout(standardRefreshTimer);
      standardRefreshTimer = null;
    }
  }

  function scheduleStandardAutoRefresh() {
    clearStandardRefreshTimer();
    if (stopped || !enableAutoRefresh) return;
    standardRefreshTimer = setTimeout(() => {
      standardRefreshTimer = null;
      if (stopped) return;
      if (!activeScan.running && buildDeviceList().length > 0) {
        startBackgroundRefresh();
      } else {
        scheduleStandardAutoRefresh();
      }
    }, STANDARD_AUTO_REFRESH_MS);
    if (typeof standardRefreshTimer?.unref === 'function') {
      standardRefreshTimer.unref();
    }
  }

  function buildDeviceList() {
    const ips = new Set();

    for (const ip of persisted.lastScanIps) {
      ips.add(ip);
    }
    for (const ip of liveScanFoundIps) {
      ips.add(ip);
    }
    for (const ip of Object.keys(persisted.nicknames)) {
      ips.add(ip);
    }
    for (const [ip, dev] of Object.entries(persisted.knownDevices)) {
      if (dev?.online || shouldRetainOfflineDevice(ip, dev)) {
        ips.add(ip);
      }
    }
    for (const ip of activeReboots.keys()) {
      ips.add(ip);
    }

    const entries = [...ips].map((ip) => {
      const known = persisted.knownDevices[ip] || {};
      const nickname = persisted.nicknames[ip] || (known.mac ? persisted.macNicknames[known.mac] || '' : '');
      const reb = activeReboots.get(ip);

      let status = known.online ? 'online' : 'offline';
      if (reb?.status === 'rebooting') {
        status = 'rebooting';
      }

      return {
        ip,
        nickname,
        supportsDiscover: Boolean(known.supportsDiscover),
        mac: known.mac || '',
        hostname: known.hostname || '',
        location: known.location || '',
        status,
        online: Boolean(known.online) && status !== 'rebooting',
        project: known.project || '',
        version: known.version || '',
        buildTime: known.buildTime || '',
        runningSlot: typeof known.runningSlot === 'number' ? known.runningSlot : null,
        bootSerial: known.bootSerial || '',
        latencyMs: typeof known.latencyMs === 'number' ? known.latencyMs : null,
        lastSeenAt: known.lastSeenAt || null,
        rebootError: rebootErrors.get(ip) || null,
        url: `http://${ip}/`,
      };
    });

    return sortDevices(entries, persisted.sortRules);
  }

  function getRevision() {
    return `v${stateRevision}:${activeScan.running ? `${activeScan.scanned}/${activeScan.total}` : 'idle'}`;
  }

  function buildStateSnapshot() {
    return {
      unchanged: false,
      revision: getRevision(),
      scanConfig: persisted.scanConfig,
      sortRules: persisted.sortRules,
      activeScan: { ...activeScan },
      lastScanAt: persisted.lastScanAt,
      lastScanDurationMs: persisted.lastScanDurationMs,
      devices: buildDeviceList(),
    };
  }

  async function waitForStateChange(clientRevision, waitMs) {
    const clampedWait = Math.max(0, Math.min(MAX_STATE_WAIT_MS, Math.trunc(waitMs)));
    if (stopped || !clientRevision || getRevision() !== clientRevision || clampedWait === 0) {
      return;
    }

    await new Promise((resolveWait) => {
      let done = false;
      let timer = null;
      const finish = () => {
        if (done) return;
        done = true;
        stateWaiters.delete(finish);
        if (timer) clearTimeout(timer);
        resolveWait();
      };
      stateWaiters.add(finish);
      timer = setTimeout(finish, clampedWait);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });
  }

  /**
   * Unified background scan/refresh runner wired with cooperative cancellation.
   */
  function startScanOrRefresh({
    mode,
    targetIps,
    scanConfig = persisted.scanConfig,
    concurrency = 32,
    pruneOffline = false,
    updateLastScanMeta = false,
  }) {
    if (activeScan.running) {
      return { ok: false, started: false, alreadyRunning: true, scanConfig: persisted.scanConfig };
    }

    const scanId = activeScan.id + 1;
    clearStandardRefreshTimer();
    rebootErrors.clear();
    liveScanFoundIps = new Set();
    activeScanCancelled = false;
    activeScan = {
      running: true,
      mode,
      id: scanId,
      scanned: 0,
      total: targetIps.length,
      foundCount: 0,
      startedAt: new Date().toISOString(),
      error: null,
    };
    bumpRevision();

    const t0 = performance.now();
    const scannedSet = new Set(targetIps);

    activeScanPromise = (async () => {
      try {
        const shouldCancel = () => stopped || activeScanCancelled || activeScan.id !== scanId;
        const foundDevices = await scanIpsFn(targetIps, {
          concurrency,
          timeoutMs: 750,
          retries: 1,
          shouldCancel,
          onDevice: (dev) => {
            if (shouldCancel()) return;
            upsertKnownDevice(dev);
            liveScanFoundIps.add(dev.ip);
            bumpRevision();
          },
          onProgress: ({ scanned, total, foundCount }) => {
            if (shouldCancel()) return;
            activeScan.scanned = scanned;
            activeScan.total = total;
            activeScan.foundCount = foundCount;
            bumpRevision();
          },
        });

        if (shouldCancel()) {
          liveScanFoundIps = new Set();
          activeScan.running = false;
          bumpRevision();
          return;
        }

        const foundIpSet = new Set(foundDevices.map((d) => d.ip));
        for (const ip of scannedSet) {
          if (!foundIpSet.has(ip) && persisted.knownDevices[ip]) {
            markDeviceOffline(ip);
          }
        }

        if (pruneOffline) {
          persisted.lastScanIps = foundDevices.map((d) => d.ip);
          for (const [ip, dev] of Object.entries(persisted.knownDevices)) {
            if (!dev?.online && !shouldRetainOfflineDevice(ip, dev)) {
              stopOfflineWatcher(ip);
              delete persisted.knownDevices[ip];
            }
          }
        } else {
          const mergedLastIps = new Set(persisted.lastScanIps);
          for (const d of foundDevices) {
            mergedLastIps.add(d.ip);
          }
          persisted.lastScanIps = [...mergedLastIps].sort(compareIps);
        }

        if (updateLastScanMeta) {
          persisted.lastScanAt = new Date().toISOString();
          persisted.lastScanDurationMs = Math.round(performance.now() - t0);
        }
        lastRefreshCompletedAt = Date.now();
        liveScanFoundIps = new Set();
        activeScan.running = false;
        bumpRevision();
        savePersistedState();
      } catch (err) {
        console.error(`[zw_scanner] ${mode} error:`, err);
        liveScanFoundIps = new Set();
        activeScan.running = false;
        activeScan.error = err.message || `${mode} failed`;
        bumpRevision();
      } finally {
        activeScanPromise = null;
        if (!stopped) {
          scheduleStandardAutoRefresh();
        }
      }
    })();

    return { ok: true, started: true, mode, scanConfig, total: targetIps.length, revision: getRevision() };
  }

  function startBackgroundScan(cfg) {
    persisted.scanConfig = cfg;
    savePersistedState();

    const extraIps = new Set([
      ...Object.keys(persisted.nicknames),
      ...Object.keys(persisted.knownDevices),
    ]);
    const targetIps = buildTargetIps(cfg, [...extraIps]);
    return startScanOrRefresh({
      mode: 'scan',
      targetIps,
      scanConfig: cfg,
      concurrency: 32,
      pruneOffline: true,
      updateLastScanMeta: true,
    });
  }

  function startBackgroundRefresh() {
    if (activeScan.running) {
      return { ok: false, started: false, alreadyRunning: true, scanConfig: persisted.scanConfig };
    }
    const targetIps = buildDeviceList().map((d) => d.ip);
    if (targetIps.length === 0) {
      return startBackgroundScan(persisted.scanConfig);
    }
    return startScanOrRefresh({
      mode: 'refresh',
      targetIps,
      scanConfig: persisted.scanConfig,
      concurrency: 16,
      pruneOffline: false,
      updateLastScanMeta: false,
    });
  }

  function refreshSingleDevice(ip) {
    if (!isValidIpv4(ip)) {
      return Promise.resolve({ ok: false, error: 'Invalid IPv4 address' });
    }
    if (stopped || activeScan.running || activeReboots.has(ip)) {
      return Promise.resolve({ ok: true, ip, skipped: true, revision: getRevision() });
    }
    const existing = perIpRefreshInFlight.get(ip);
    if (existing) return existing;

    const task = (async () => {
      try {
        const dev = await probeApplianceFn(ip, { timeoutMs: 750, retries: 1 });
        if (stopped) {
          return { ok: true, ip, skipped: true, revision: getRevision() };
        }
        if (dev.isZw) {
          upsertKnownDevice(dev);
          if (!persisted.lastScanIps.includes(ip)) {
            persisted.lastScanIps.push(ip);
            persisted.lastScanIps.sort(compareIps);
          }
        } else if (persisted.knownDevices[ip]) {
          markDeviceOffline(ip);
        }
        bumpRevision();
        savePersistedState();
        return { ok: true, ip, online: Boolean(dev.isZw), revision: getRevision() };
      } catch (err) {
        console.error(`[zw_scanner] Single-device refresh error for ${ip}:`, err.message);
        return { ok: false, ip, error: err.message || 'Refresh failed' };
      } finally {
        perIpRefreshInFlight.delete(ip);
      }
    })();

    perIpRefreshInFlight.set(ip, task);
    return task;
  }

  function triggerPanelOpenRefresh() {
    if (stopped || activeScan.running) {
      return { ok: true, started: false, alreadyRunning: true };
    }
    if (buildDeviceList().length === 0) {
      return { ok: true, started: false, empty: true };
    }
    if (Date.now() - lastRefreshCompletedAt < 1500) {
      return { ok: true, started: false, recent: true };
    }
    return startBackgroundRefresh();
  }

  const registerRoutes = (app) => {
    app.page('/', () => {
      triggerPanelOpenRefresh();
      return readFileSync(join(__dirname, 'index.html'), 'utf-8')
        .replace('href="/styles.css"', `href="/styles.css?v=${BOOT_ASSET_VERSION}"`)
        .replace('src="/app.js"', `src="/app.js?v=${BOOT_ASSET_VERSION}"`);
    });

    for (const [route, [filePath, contentType]] of Object.entries(STATIC_ASSETS)) {
      app.api(
        route,
        () =>
          new ResponseCtor(readFileSync(filePath, 'utf-8'), {
            contentType,
            headers: { 'Cache-Control': 'no-store' },
          }),
        'GET'
      );
    }

    app.api(
      '/api/state',
      async (data) => {
        const clientRev = typeof data?.revision === 'string' ? data.revision : '';
        const waitMs = typeof data?.waitMs === 'number' && Number.isFinite(data.waitMs) ? data.waitMs : 0;

        if (clientRev && clientRev === getRevision() && waitMs > 0) {
          await waitForStateChange(clientRev, waitMs);
        }

        const currentRev = getRevision();
        if (clientRev && clientRev === currentRev) {
          return { unchanged: true, revision: currentRev };
        }
        return buildStateSnapshot();
      },
      'POST'
    );

    app.api(
      '/api/config',
      (data) => {
        const check = validateScanConfigInput(data, persisted.scanConfig, { requireInput: true });
        if (!check.ok) {
          return jsonError(ResponseCtor, check.error, check.status, { code: check.code });
        }
        persisted.scanConfig = check.scanConfig;
        bumpRevision();
        savePersistedState();
        return { ok: true, scanConfig: check.scanConfig, revision: getRevision() };
      },
      'POST'
    );

    app.api(
      '/api/sort',
      (data) => {
        if (!Array.isArray(data?.sortRules)) {
          return jsonError(ResponseCtor, 'sortRules must be an array.', 400, { code: 'INVALID_SORT_RULES' });
        }
        const sortRules = normalizeSortRules(data.sortRules);
        persisted.sortRules = sortRules;
        bumpRevision();
        savePersistedState();
        return { ok: true, sortRules, revision: getRevision() };
      },
      'POST'
    );

    app.api(
      '/api/scan',
      (data) => {
        if (activeScan.running) {
          return jsonError(ResponseCtor, 'A scan or refresh is already in progress.', 409, {
            code: 'SCAN_IN_PROGRESS',
          });
        }
        const check = validateScanConfigInput(data, persisted.scanConfig, { requireInput: false });
        if (!check.ok) {
          return jsonError(ResponseCtor, check.error, check.status, { code: check.code });
        }
        return startBackgroundScan(check.scanConfig);
      },
      'POST'
    );

    app.api(
      '/api/refresh',
      async (data) => {
        const singleIp = String(data?.ip || '').trim();
        if (singleIp) {
          if (!isValidIpv4(singleIp)) {
            return jsonError(ResponseCtor, 'Invalid IPv4 address.', 400, { code: 'INVALID_IP' });
          }
          return refreshSingleDevice(singleIp);
        }
        if (data?.reason === 'panel-open') {
          return triggerPanelOpenRefresh();
        }
        if (activeScan.running) {
          return jsonError(ResponseCtor, 'A scan or refresh is already in progress.', 409, {
            code: 'SCAN_IN_PROGRESS',
          });
        }
        return startBackgroundRefresh();
      },
      'POST'
    );

    app.api(
      '/api/nickname',
      (data) => {
        const ip = String(data?.ip || '').trim();
        if (!isValidIpv4(ip)) {
          return jsonError(ResponseCtor, 'Invalid IPv4 address.', 400, { code: 'INVALID_IP' });
        }
        if (data?.nickname !== undefined && data?.nickname !== null && typeof data.nickname !== 'string') {
          return jsonError(ResponseCtor, 'Nickname must be a string.', 400, { code: 'INVALID_NICKNAME' });
        }
        const nickname = String(data?.nickname ?? '').trim().slice(0, 64);
        const mac = persisted.knownDevices[ip]?.mac || '';
        if (nickname) {
          persisted.nicknames[ip] = nickname;
          if (mac) persisted.macNicknames[mac] = nickname;
        } else {
          delete persisted.nicknames[ip];
          if (mac) delete persisted.macNicknames[mac];
          if (
            persisted.knownDevices[ip] &&
            !persisted.knownDevices[ip].online &&
            !shouldRetainOfflineDevice(ip, persisted.knownDevices[ip]) &&
            !persisted.lastScanIps.includes(ip)
          ) {
            stopOfflineWatcher(ip);
            delete persisted.knownDevices[ip];
          }
        }
        bumpRevision();
        savePersistedState();
        return { ok: true, ip, nickname, revision: getRevision() };
      },
      'POST'
    );

    app.api(
      '/api/location',
      async (data) => {
        const ip = String(data?.ip || '').trim();
        if (!isValidIpv4(ip)) {
          return jsonError(ResponseCtor, 'Invalid IPv4 address.', 400, { code: 'INVALID_IP' });
        }
        if (data?.location !== undefined && data?.location !== null && typeof data.location !== 'string') {
          return jsonError(ResponseCtor, 'Location must be a string.', 400, { code: 'INVALID_LOCATION' });
        }
        const cleanLocation = String(data?.location ?? '').trim();
        const locErr = validateLocation(cleanLocation);
        if (locErr) {
          return jsonError(ResponseCtor, locErr, 400, { code: 'INVALID_LOCATION' });
        }

        try {
          const result = await updateApplianceLocationFn(ip, cleanLocation);
          if (result.device) {
            upsertKnownDevice(result.device);
            if (!persisted.lastScanIps.includes(ip)) {
              persisted.lastScanIps.push(ip);
              persisted.lastScanIps.sort(compareIps);
            }
          } else if (persisted.knownDevices[ip]) {
            persisted.knownDevices[ip].location = cleanLocation;
          }
          bumpRevision();
          savePersistedState();
          return { ok: true, ip, location: cleanLocation, revision: getRevision() };
        } catch (err) {
          void refreshSingleDevice(ip);
          return jsonError(ResponseCtor, err.message || 'Failed to update device location', 502, {
            code: 'LOCATION_UPDATE_FAILED',
          });
        }
      },
      'POST'
    );

    app.api(
      '/api/reboot/prepare',
      async (data) => {
        const ip = String(data?.ip || '').trim();
        if (!isValidIpv4(ip)) {
          return jsonError(ResponseCtor, 'Invalid IPv4 address.', 400, { code: 'INVALID_IP' });
        }
        rebootErrors.delete(ip);
        try {
          const bootSerial = await prepareRebootFn(ip);
          if (persisted.knownDevices[ip]) {
            persisted.knownDevices[ip].bootSerial = bootSerial;
            persisted.knownDevices[ip].online = true;
            stopOfflineWatcher(ip);
          }
          armedReboots.set(ip, {
            bootSerial,
            expiresAt: Date.now() + ARM_TTL_MS + ARM_SERVER_GRACE_MS,
          });
          bumpRevision();
          return { ok: true, ip, bootSerial, ttlMs: ARM_TTL_MS, revision: getRevision() };
        } catch (err) {
          void refreshSingleDevice(ip);
          return jsonError(ResponseCtor, err.message || 'Failed to query boot serial', 502, {
            code: 'REBOOT_PREPARE_FAILED',
          });
        }
      },
      'POST'
    );

    app.api(
      '/api/reboot/execute',
      async (data) => {
        const ip = String(data?.ip || '').trim();
        const bootSerial = String(data?.bootSerial || '').trim().toUpperCase();
        if (!isValidIpv4(ip) || !bootSerial) {
          return jsonError(ResponseCtor, 'Missing or invalid IP or bootSerial.', 400, {
            code: 'INVALID_REBOOT_PARAMS',
          });
        }

        const armed = armedReboots.get(ip);
        if (!armed || armed.bootSerial !== bootSerial || Date.now() > armed.expiresAt) {
          armedReboots.delete(ip);
          void refreshSingleDevice(ip);
          return jsonError(ResponseCtor, 'Reboot confirmation expired; please click Reboot again.', 409, {
            code: 'REBOOT_CONFIRMATION_EXPIRED',
          });
        }
        armedReboots.delete(ip);
        rebootErrors.delete(ip);

        try {
          await triggerRebootFn(ip, bootSerial);
        } catch (err) {
          void refreshSingleDevice(ip);
          return jsonError(ResponseCtor, err.message || 'Reboot request failed', 502, {
            code: 'REBOOT_EXECUTE_FAILED',
          });
        }

        stopOfflineWatcher(ip);
        activeReboots.set(ip, {
          status: 'rebooting',
          previousBootSerial: bootSerial,
          startedAt: Date.now(),
        });
        bumpRevision();

        (async () => {
          try {
            const outcome = await waitForRebootCompletionFn(ip, bootSerial);
            if (stopped) return;
            activeReboots.delete(ip);
            if (outcome.device) {
              upsertKnownDevice(outcome.device);
              if (!persisted.lastScanIps.includes(ip)) {
                persisted.lastScanIps.push(ip);
                persisted.lastScanIps.sort(compareIps);
              }
              if (!outcome.rebooted) {
                rebootErrors.set(ip, {
                  id: ++rebootErrorSeq,
                  message: 'Device remained on the same boot serial after reboot attempt',
                });
              }
            } else {
              if (persisted.knownDevices[ip]) {
                markDeviceOffline(ip);
              }
              rebootErrors.set(ip, {
                id: ++rebootErrorSeq,
                message: 'Timed out waiting for device to come back online after reboot',
              });
            }
            bumpRevision();
            savePersistedState();
          } catch (err) {
            if (stopped) return;
            console.error(`[zw_scanner] Error polling reboot of ${ip}:`, err.message);
            activeReboots.delete(ip);
            rebootErrors.set(ip, {
              id: ++rebootErrorSeq,
              message: err.message || 'Error while waiting for device reboot',
            });
            bumpRevision();
          }
        })();

        return { ok: true, ip, status: 'rebooting', revision: getRevision() };
      },
      'POST'
    );

    app.api(
      '/api/open',
      (data) => {
        const ip = String(data?.ip || '').trim();
        if (!isValidIpv4(ip)) {
          return jsonError(ResponseCtor, 'Invalid IPv4 address.', 400, { code: 'INVALID_IP' });
        }
        const pathCheck = validateOpenPath(data?.path);
        if (!pathCheck.ok) {
          return jsonError(ResponseCtor, pathCheck.error, 400, { code: 'INVALID_PATH' });
        }
        return openExternalUrlFn(ip, pathCheck.path);
      },
      'POST'
    );
  };

  const lifecycle = createSidecarApp({
    createApp: () => new SidecarAppCtor(),
    registerRoutes,
    onStart: () => {
      scheduleStandardAutoRefresh();
      console.log(`[zw_scanner] state file: ${STATE_FILE}`);
    },
    onShutdown: async () => {
      stopped = true;
      activeScanCancelled = true;
      clearStandardRefreshTimer();
      stopAllOfflineWatchers();
      notifyStateWaiters();
      if (activeScanPromise) {
        try {
          await activeScanPromise;
        } catch {}
      }
    },
  });

  const started = await lifecycle.start({ autoRun });
  return {
    ...started,
    dataDir: DATA_DIR,
    stateFile: STATE_FILE,
    getRevision,
    cancelActiveScan: () => {
      activeScanCancelled = true;
    },
  };
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  await startSidecar();
}
