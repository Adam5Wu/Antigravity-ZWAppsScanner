import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createEnvGuard } from '../../shared/test/headlessBrowser.mjs';
import { startSidecar } from '../../sidecars/scanner/main.mjs';

export const ZW_SIDECAR_ENV_KEYS = Object.freeze([
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_SIDECAR_WEB_PORT',
  'ANTIGRAVITY_SIDECAR_UI_TOKEN',
]);

export function createZwSidecarEnvGuard({
  token,
  csrfToken = 'zw-csrf',
  lsAddress = '127.0.0.1:1',
  webPort = '0',
} = {}) {
  const envGuard = createEnvGuard(ZW_SIDECAR_ENV_KEYS);
  process.env.ANTIGRAVITY_LS_ADDRESS = lsAddress;
  process.env.ANTIGRAVITY_CSRF_TOKEN = csrfToken;
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = String(webPort);
  if (token !== undefined && token !== null) {
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = String(token);
  }
  return envGuard;
}

export function makeMockZwDevice(ip, overrides = {}) {
  return {
    isZw: true,
    ip,
    online: true,
    supportsDiscover: true,
    mac: 'AA:BB:CC:DD:EE:01',
    hostname: 'esp-node',
    location: 'Lab',
    project: 'ESPZWApplianceT2',
    version: '1.2.3',
    buildTime: 'Dec 20 2026 10:00:00',
    bootSerial: '11223344',
    latencyMs: 12,
    lastSeenAt: new Date().toISOString(),
    ...overrides,
  };
}

export function createMockZwDeps(overrides = {}) {
  return {
    detectDefaultScanConfig: () => ({ prefix: '192.168.1', start: 1, end: 254 }),
    scanIps: async () => [],
    probeAppliance: async (ip) => ({ isZw: false, ip }),
    updateApplianceLocation: async (ip, location) => ({
      ok: true,
      device: makeMockZwDevice(ip, { location }),
    }),
    prepareReboot: async () => 'DEADBEEF',
    triggerReboot: async () => {},
    waitForRebootCompletion: async (ip) => ({
      rebooted: true,
      device: makeMockZwDevice(ip, { bootSerial: '99998888', online: true }),
    }),
    openExternalHttpUrl: (ip, subPath = '/') => ({ ok: true, url: `http://${ip}${subPath}` }),
    ...overrides,
  };
}

export async function withIsolatedZwSidecar(options = {}, fn) {
  const {
    tempPrefix = 'zw-sidecar-',
    token = null,
    csrfToken = 'zw-csrf',
    lsAddress = '127.0.0.1:1',
    webPort = '0',
    seedState = null,
    autoRun = true,
    enableAutoRefresh = false,
    registerSignalHandlers = false,
    stopReason = 'test',
    deps = {},
    createDeps = null,
    onCleanup = null,
  } = options;

  const envGuard = token !== null && token !== undefined
    ? createZwSidecarEnvGuard({ token, csrfToken, lsAddress, webPort })
    : null;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix));
  let sidecar = null;
  let server = null;

  try {
    const resolvedState = typeof seedState === 'function' ? seedState(dataDir) : seedState;
    if (resolvedState !== null && resolvedState !== undefined) {
      fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(resolvedState, null, 2), 'utf8');
    }

    const rawDeps = typeof createDeps === 'function' ? createDeps({ dataDir }) : deps;
    sidecar = await startSidecar({
      dataDir,
      autoRun,
      enableAutoRefresh,
      registerSignalHandlers,
      deps: createMockZwDeps(rawDeps),
    });

    server = sidecar.server || (await sidecar.app.run());
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const activeToken = token ?? process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    const panelUrl = activeToken
      ? `${baseUrl}/?token=${encodeURIComponent(activeToken)}`
      : `${baseUrl}/`;

    return await fn({ sidecar, server, port, baseUrl, panelUrl, dataDir });
  } finally {
    try {
      await onCleanup?.();
    } catch {}
    if (sidecar) {
      const stopPromise = sidecar.stop(stopReason);
      server?.closeAllConnections?.();
      await stopPromise;
    }
    envGuard?.restore();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
