/**
 * Antigravity Sidecar Bootstrap & Runtime Coordinator for ZW Appliances (`esp-zw-app-scanner/scanner`).
 *
 * Persisted state lives in `stateStore.mjs` and HTTP routes/validation live in `uiApi.mjs`.
 */

import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createSidecarApp, isEntrypoint, loadSidecarSdk } from '../../shared/js/sidecarBootstrap.mjs';
import {
  buildTargetIps,
  compareIps,
  detectDefaultScanConfig,
  isValidIpv4,
  prepareReboot,
  probeAppliance,
  scanIps,
  triggerReboot,
  updateApplianceLocation,
  waitForRebootCompletion,
} from './scanner.mjs';
import { createStateStore, resolveScannerDataDir } from './stateStore.mjs';
import {
  ARM_SERVER_GRACE_MS,
  ARM_TTL_MS,
  registerScannerRoutes,
  validateOpenPath,
  validateScanConfigInput,
} from './uiApi.mjs';

export { resolveScannerDataDir, validateOpenPath, validateScanConfigInput };

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHARED_DIR = resolve(__dirname, '..', '..', 'shared');

const STANDARD_AUTO_REFRESH_MS = 5 * 60 * 1000; // 5 minutes
const OFFLINE_INITIAL_INTERVAL_MS = 7 * 1000;   // 7 seconds
const OFFLINE_STEP_WINDOW_MS = 60 * 1000;       // double every 1 minute
const OFFLINE_MAX_INTERVAL_MS = STANDARD_AUTO_REFRESH_MS / 2; // 150 seconds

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
    const sdk = await loadSidecarSdk({ env });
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

  const BOOT_ASSET_VERSION = Date.now().toString(36);
  const stateStore = createStateStore({ dataDir, env, detectDefaultScanConfigFn });

  let stopped = false;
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

  const armedReboots = new Map();
  const activeReboots = new Map();
  const rebootErrors = new Map();
  let rebootErrorSeq = 0;
  const perIpRefreshInFlight = new Map();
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

    const known = stateStore.persisted.knownDevices[ip];
    if (!known || known.online || !stateStore.isDeviceListed(ip)) {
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
    stateStore.markDeviceOffline(ip, startOfflineWatcher);
  }

  function upsertKnownDevice(dev) {
    stateStore.upsertKnownDevice(dev, {
      onStopOfflineWatcher: stopOfflineWatcher,
      onUpsert: (ip) => rebootErrors.delete(ip),
    });
  }

  function clearStandardRefreshTimer() {
    if (standardRefreshTimer) {
      clearTimeout(standardRefreshTimer);
      standardRefreshTimer = null;
    }
  }

  function buildDeviceList() {
    return stateStore.buildDeviceList({ liveScanFoundIps, activeReboots, rebootErrors });
  }

  function getRevision() {
    return stateStore.getRevision(activeScan);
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

  function startScanOrRefresh({
    mode,
    targetIps,
    scanConfig = stateStore.persisted.scanConfig,
    concurrency = 32,
    pruneOffline = false,
    updateLastScanMeta = false,
  }) {
    if (activeScan.running) {
      return { ok: false, started: false, alreadyRunning: true, scanConfig: stateStore.persisted.scanConfig };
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
    stateStore.bumpRevision();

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
            stateStore.bumpRevision();
          },
          onProgress: ({ scanned, total, foundCount }) => {
            if (shouldCancel()) return;
            activeScan.scanned = scanned;
            activeScan.total = total;
            activeScan.foundCount = foundCount;
            stateStore.bumpRevision();
          },
        });

        if (shouldCancel()) {
          liveScanFoundIps = new Set();
          activeScan.running = false;
          stateStore.bumpRevision();
          return;
        }

        const foundIpSet = new Set(foundDevices.map((d) => d.ip));
        for (const ip of scannedSet) {
          if (!foundIpSet.has(ip) && stateStore.persisted.knownDevices[ip]) {
            markDeviceOffline(ip);
          }
        }

        if (pruneOffline) {
          stateStore.persisted.lastScanIps = foundDevices.map((d) => d.ip);
          stateStore.pruneOfflineDevices(stopOfflineWatcher);
        } else {
          const mergedLastIps = new Set(stateStore.persisted.lastScanIps);
          for (const d of foundDevices) {
            mergedLastIps.add(d.ip);
          }
          stateStore.persisted.lastScanIps = [...mergedLastIps].sort(compareIps);
        }

        if (updateLastScanMeta) {
          stateStore.persisted.lastScanAt = new Date().toISOString();
          stateStore.persisted.lastScanDurationMs = Math.round(performance.now() - t0);
        }
        lastRefreshCompletedAt = Date.now();
        liveScanFoundIps = new Set();
        activeScan.running = false;
        stateStore.bumpRevision();
        stateStore.savePersistedState();
      } catch (err) {
        console.error(`[zw_scanner] ${mode} error:`, err);
        liveScanFoundIps = new Set();
        activeScan.running = false;
        activeScan.error = err.message || `${mode} failed`;
        stateStore.bumpRevision();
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
    stateStore.persisted.scanConfig = cfg;
    stateStore.savePersistedState();

    const extraIps = new Set([
      ...Object.keys(stateStore.persisted.nicknames),
      ...Object.keys(stateStore.persisted.knownDevices),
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
      return { ok: false, started: false, alreadyRunning: true, scanConfig: stateStore.persisted.scanConfig };
    }
    const targetIps = buildDeviceList().map((d) => d.ip);
    if (targetIps.length === 0) {
      return startBackgroundScan(stateStore.persisted.scanConfig);
    }
    return startScanOrRefresh({
      mode: 'refresh',
      targetIps,
      scanConfig: stateStore.persisted.scanConfig,
      concurrency: 16,
      pruneOffline: false,
      updateLastScanMeta: false,
    });
  }

  function refreshSingleDevice(ip) {
    if (!isValidIpv4(ip)) {
      return Promise.resolve({ ok: false, status: 400, code: 'INVALID_IP', error: 'Invalid IPv4 address' });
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
          stateStore.addScanIp(ip);
        } else if (stateStore.persisted.knownDevices[ip]) {
          markDeviceOffline(ip);
        }
        stateStore.bumpRevision();
        stateStore.savePersistedState();
        return { ok: true, ip, online: Boolean(dev.isZw), revision: getRevision() };
      } catch (err) {
        console.error(`[zw_scanner] Single-device refresh error for ${ip}:`, err.message);
        return { ok: false, status: 502, code: 'REFRESH_FAILED', ip, error: err.message || 'Refresh failed' };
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

  const controller = {
    isStopped: () => stopped,
    getActiveScan: () => activeScan,
    getRevision,
    buildStateSnapshot: () => stateStore.buildStateSnapshot({
      activeScan,
      liveScanFoundIps,
      activeReboots,
      rebootErrors,
    }),
    triggerPanelOpenRefresh,
    startBackgroundScan,
    startBackgroundRefresh,
    refreshSingleDevice,
    setNickname: (ip, nickname) => stateStore.updateNickname(ip, nickname, stopOfflineWatcher),
    updateLocation: async (ip, cleanLocation) => {
      const result = await updateApplianceLocationFn(ip, cleanLocation);
      if (result.device) {
        upsertKnownDevice(result.device);
        stateStore.addScanIp(ip);
      } else if (stateStore.persisted.knownDevices[ip]) {
        stateStore.persisted.knownDevices[ip].location = cleanLocation;
      }
      stateStore.bumpRevision();
      stateStore.savePersistedState();
    },
    prepareReboot: async (ip) => {
      rebootErrors.delete(ip);
      const bootSerial = await prepareRebootFn(ip);
      if (stateStore.persisted.knownDevices[ip]) {
        stateStore.persisted.knownDevices[ip].bootSerial = bootSerial;
        stateStore.persisted.knownDevices[ip].online = true;
        stopOfflineWatcher(ip);
      }
      armedReboots.set(ip, {
        bootSerial,
        expiresAt: Date.now() + ARM_TTL_MS + ARM_SERVER_GRACE_MS,
      });
      stateStore.bumpRevision();
      return bootSerial;
    },
    consumeArmedReboot: (ip, bootSerial) => {
      const armed = armedReboots.get(ip);
      if (!armed || armed.bootSerial !== bootSerial || Date.now() > armed.expiresAt) {
        armedReboots.delete(ip);
        return { ok: false };
      }
      armedReboots.delete(ip);
      rebootErrors.delete(ip);
      return { ok: true };
    },
    executeReboot: async (ip, bootSerial) => {
      await triggerRebootFn(ip, bootSerial);
      stopOfflineWatcher(ip);
      activeReboots.set(ip, {
        status: 'rebooting',
        previousBootSerial: bootSerial,
        startedAt: Date.now(),
      });
      stateStore.bumpRevision();

      (async () => {
        try {
          const outcome = await waitForRebootCompletionFn(ip, bootSerial);
          if (stopped) return;
          activeReboots.delete(ip);
          if (outcome.device) {
            upsertKnownDevice(outcome.device);
            stateStore.addScanIp(ip);
            if (!outcome.rebooted) {
              rebootErrors.set(ip, {
                id: ++rebootErrorSeq,
                message: 'Device remained on the same boot serial after reboot attempt',
              });
            }
          } else {
            if (stateStore.persisted.knownDevices[ip]) {
              markDeviceOffline(ip);
            }
            rebootErrors.set(ip, {
              id: ++rebootErrorSeq,
              message: 'Timed out waiting for device to come back online after reboot',
            });
          }
          stateStore.bumpRevision();
          stateStore.savePersistedState();
        } catch (err) {
          if (stopped) return;
          console.error(`[zw_scanner] Error polling reboot of ${ip}:`, err.message);
          activeReboots.delete(ip);
          rebootErrors.set(ip, {
            id: ++rebootErrorSeq,
            message: err.message || 'Error while waiting for device reboot',
          });
          stateStore.bumpRevision();
        }
      })();
    },
    openExternalUrl: (ip, subPath) => openExternalUrlFn(ip, subPath),
  };

  const lifecycle = createSidecarApp({
    createApp: () => new SidecarAppCtor(),
    registerRoutes: (app) =>
      registerScannerRoutes(app, {
        ResponseCtor,
        scannerDir: __dirname,
        sharedDir: SHARED_DIR,
        bootAssetVersion: BOOT_ASSET_VERSION,
        stateStore,
        controller,
      }),
    onStart: () => {
      scheduleStandardAutoRefresh();
      console.log(`[zw_scanner] state file: ${stateStore.stateFile}`);
    },
    onShutdown: async () => {
      stopped = true;
      activeScanCancelled = true;
      clearStandardRefreshTimer();
      stopAllOfflineWatchers();
      stateStore.notifyStateWaiters();
      if (activeScanPromise) {
        try {
          await activeScanPromise;
        } catch {}
      }
    },
  });

  const started = await lifecycle.start({
    autoRun,
    registerSignalHandlers: options.registerSignalHandlers,
  });
  return {
    ...started,
    dataDir: stateStore.dataDir,
    stateFile: stateStore.stateFile,
    getRevision,
    cancelActiveScan: () => {
      activeScanCancelled = true;
    },
  };
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  await startSidecar();
}
