/**
 * Persisted device inventory, revision tracking, and long-poll state store
 * for Antigravity-ZWAppsScanner (`esp-zw-app-scanner/scanner`).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveOwnSidecarDataDir } from '../../shared/js/dataDir.mjs';
import {
  compareIps,
  detectDefaultScanConfig,
  isValidIpv4,
  isValidMac,
  normalizeScanConfig,
  normalizeSortRules,
  sortDevices,
} from './scanner.mjs';

export const MAX_STATE_WAIT_MS = 25000;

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

export function loadPersistedState(stateFile, detectConfigFn = detectDefaultScanConfig) {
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

export function createStateStore({
  dataDir = null,
  env = process.env,
  detectDefaultScanConfigFn = detectDefaultScanConfig,
} = {}) {
  const DATA_DIR = resolveScannerDataDir({ dataDir, env });
  const STATE_FILE = join(DATA_DIR, 'state.json');
  const persisted = loadPersistedState(STATE_FILE, detectDefaultScanConfigFn);

  let stateRevision = 1;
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

  function isDeviceListed(ip) {
    const known = persisted.knownDevices[ip];
    if (!known) return false;
    return Boolean(
      persisted.lastScanIps.includes(ip) ||
        persisted.nicknames[ip] ||
        shouldRetainOfflineDevice(ip, known)
    );
  }

  function markDeviceOffline(ip, onTransitionOffline = null) {
    const existing = persisted.knownDevices[ip];
    if (!existing) return;
    const wasOnline = Boolean(existing.online);
    persisted.knownDevices[ip] = {
      ...existing,
      online: false,
    };
    if (wasOnline && typeof onTransitionOffline === 'function') {
      onTransitionOffline(ip);
    }
  }

  function upsertKnownDevice(dev, { onStopOfflineWatcher = null, onUpsert = null } = {}) {
    let prevEntry = persisted.knownDevices[dev.ip] || null;

    if (dev.mac) {
      for (const [existingIp, existingDev] of Object.entries(persisted.knownDevices)) {
        if (existingDev?.mac === dev.mac) {
          if (!prevEntry) prevEntry = existingDev;
          if (existingIp !== dev.ip) {
            onStopOfflineWatcher?.(existingIp);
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
      onStopOfflineWatcher?.(dev.ip);
    }
    onUpsert?.(dev.ip);
    persisted.knownDevices[dev.ip] = {
      ...(prevEntry || {}),
      ...dev,
    };
  }

  function addScanIp(ip) {
    if (!persisted.lastScanIps.includes(ip)) {
      persisted.lastScanIps.push(ip);
      persisted.lastScanIps.sort(compareIps);
    }
  }

  function updateNickname(ip, nickname, onStopOfflineWatcher = null) {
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
        onStopOfflineWatcher?.(ip);
        delete persisted.knownDevices[ip];
      }
    }
    bumpRevision();
    savePersistedState();
  }

  function pruneOfflineDevices(onStopOfflineWatcher = null) {
    for (const [ip, dev] of Object.entries(persisted.knownDevices)) {
      if (!dev?.online && !shouldRetainOfflineDevice(ip, dev)) {
        onStopOfflineWatcher?.(ip);
        delete persisted.knownDevices[ip];
      }
    }
  }

  function getRevision(activeScan) {
    return `v${stateRevision}:${activeScan?.running ? `${activeScan.scanned}/${activeScan.total}` : 'idle'}`;
  }

  function buildDeviceList({ liveScanFoundIps = new Set(), activeReboots = new Map(), rebootErrors = new Map() } = {}) {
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

  function buildStateSnapshot({ activeScan, liveScanFoundIps, activeReboots, rebootErrors }) {
    return {
      unchanged: false,
      revision: getRevision(activeScan),
      scanConfig: persisted.scanConfig,
      sortRules: persisted.sortRules,
      activeScan: { ...activeScan },
      lastScanAt: persisted.lastScanAt,
      lastScanDurationMs: persisted.lastScanDurationMs,
      devices: buildDeviceList({ liveScanFoundIps, activeReboots, rebootErrors }),
    };
  }

  async function waitForStateChange(clientRevision, waitMs, { isStopped, getCurrentRevision }) {
    const clampedWait = Math.max(0, Math.min(MAX_STATE_WAIT_MS, Math.trunc(waitMs)));
    if (isStopped() || !clientRevision || getCurrentRevision() !== clientRevision || clampedWait === 0) {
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

  return {
    dataDir: DATA_DIR,
    stateFile: STATE_FILE,
    persisted,
    notifyStateWaiters,
    bumpRevision,
    savePersistedState,
    shouldRetainOfflineDevice,
    isDeviceListed,
    markDeviceOffline,
    upsertKnownDevice,
    addScanIp,
    updateNickname,
    pruneOfflineDevices,
    getRevision,
    buildDeviceList,
    buildStateSnapshot,
    waitForStateChange,
  };
}
