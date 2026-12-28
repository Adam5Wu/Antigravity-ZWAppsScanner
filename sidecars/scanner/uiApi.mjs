/**
 * HTTP static asset serving, payload validation, and authenticated POST-only
 * API route registration for Antigravity-ZWAppsScanner (`esp-zw-app-scanner/scanner`).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonError } from '../../shared/js/sidecarBootstrap.mjs';
import {
  isValidIpv4,
  isValidPrefix,
  normalizeScanConfig,
  normalizeSortRules,
  parseRangeExpression,
  validateLocation,
} from './scanner.mjs';

export const ARM_TTL_MS = 1500;
export const ARM_SERVER_GRACE_MS = 1000;

const SAFE_OPEN_PATH_RE = /^\/[A-Za-z0-9_./-]*$/;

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

export function createStaticAssetMap({ scannerDir, sharedDir }) {
  return {
    '/styles.css': [join(scannerDir, 'styles.css'), 'text/css; charset=utf-8'],
    '/app.js': [join(scannerDir, 'app.js'), 'application/javascript; charset=utf-8'],
    '/ui/api.js': [join(scannerDir, 'ui', 'api.js'), 'application/javascript; charset=utf-8'],
    '/ui/sort.js': [join(scannerDir, 'ui', 'sort.js'), 'application/javascript; charset=utf-8'],
    '/ui/render.js': [join(scannerDir, 'ui', 'render.js'), 'application/javascript; charset=utf-8'],
    '/ui/armControls.js': [join(scannerDir, 'ui', 'armControls.js'), 'application/javascript; charset=utf-8'],
    '/shared/ui/twoClickArm.js': [join(sharedDir, 'ui', 'twoClickArm.js'), 'application/javascript; charset=utf-8'],
    '/shared/ui/sidecarClient.js': [join(sharedDir, 'ui', 'sidecarClient.js'), 'application/javascript; charset=utf-8'],
    '/shared/ui/themeSync.js': [join(sharedDir, 'ui', 'themeSync.js'), 'application/javascript; charset=utf-8'],
  };
}

export function registerScannerRoutes(
  app,
  {
    ResponseCtor,
    scannerDir,
    sharedDir,
    bootAssetVersion,
    stateStore,
    controller,
  }
) {
  const staticAssets = createStaticAssetMap({ scannerDir, sharedDir });

  app.page('/', () => {
    controller.triggerPanelOpenRefresh();
    return readFileSync(join(scannerDir, 'index.html'), 'utf-8')
      .replace('href="/styles.css"', `href="/styles.css?v=${bootAssetVersion}"`)
      .replace('src="/app.js"', `src="/app.js?v=${bootAssetVersion}"`);
  });

  for (const [route, [filePath, contentType]] of Object.entries(staticAssets)) {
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

      if (clientRev && clientRev === controller.getRevision() && waitMs > 0) {
        await stateStore.waitForStateChange(clientRev, waitMs, {
          isStopped: controller.isStopped,
          getCurrentRevision: controller.getRevision,
        });
      }

      const currentRev = controller.getRevision();
      if (clientRev && clientRev === currentRev) {
        return { unchanged: true, revision: currentRev };
      }
      return controller.buildStateSnapshot();
    },
    'POST'
  );

  app.api(
    '/api/config',
    (data) => {
      const check = validateScanConfigInput(data, stateStore.persisted.scanConfig, { requireInput: true });
      if (!check.ok) {
        return jsonError(ResponseCtor, check.error, check.status, { code: check.code });
      }
      stateStore.persisted.scanConfig = check.scanConfig;
      stateStore.bumpRevision();
      stateStore.savePersistedState();
      return { ok: true, scanConfig: check.scanConfig, revision: controller.getRevision() };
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
      stateStore.persisted.sortRules = sortRules;
      stateStore.bumpRevision();
      stateStore.savePersistedState();
      return { ok: true, sortRules, revision: controller.getRevision() };
    },
    'POST'
  );

  app.api(
    '/api/scan',
    (data) => {
      if (controller.getActiveScan().running) {
        return jsonError(ResponseCtor, 'A scan or refresh is already in progress.', 409, {
          code: 'SCAN_IN_PROGRESS',
        });
      }
      const check = validateScanConfigInput(data, stateStore.persisted.scanConfig, { requireInput: false });
      if (!check.ok) {
        return jsonError(ResponseCtor, check.error, check.status, { code: check.code });
      }
      return controller.startBackgroundScan(check.scanConfig);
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
        const refreshRes = await controller.refreshSingleDevice(singleIp);
        if (refreshRes && refreshRes.ok === false) {
          return jsonError(
            ResponseCtor,
            refreshRes.error || 'Refresh failed.',
            refreshRes.status || 502,
            { code: refreshRes.code || 'REFRESH_FAILED', extra: { ip: singleIp } }
          );
        }
        return refreshRes;
      }
      if (data?.reason === 'panel-open') {
        return controller.triggerPanelOpenRefresh();
      }
      if (controller.getActiveScan().running) {
        return jsonError(ResponseCtor, 'A scan or refresh is already in progress.', 409, {
          code: 'SCAN_IN_PROGRESS',
        });
      }
      return controller.startBackgroundRefresh();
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
      controller.setNickname(ip, nickname);
      return { ok: true, ip, nickname, revision: controller.getRevision() };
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
        await controller.updateLocation(ip, cleanLocation);
        return { ok: true, ip, location: cleanLocation, revision: controller.getRevision() };
      } catch (err) {
        void controller.refreshSingleDevice(ip);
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
      try {
        const bootSerial = await controller.prepareReboot(ip);
        return { ok: true, ip, bootSerial, ttlMs: ARM_TTL_MS, revision: controller.getRevision() };
      } catch (err) {
        void controller.refreshSingleDevice(ip);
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

      const check = controller.consumeArmedReboot(ip, bootSerial);
      if (!check.ok) {
        void controller.refreshSingleDevice(ip);
        return jsonError(ResponseCtor, 'Reboot confirmation expired; please click Reboot again.', 409, {
          code: 'REBOOT_CONFIRMATION_EXPIRED',
        });
      }

      try {
        await controller.executeReboot(ip, bootSerial);
      } catch (err) {
        void controller.refreshSingleDevice(ip);
        return jsonError(ResponseCtor, err.message || 'Reboot request failed', 502, {
          code: 'REBOOT_EXECUTE_FAILED',
        });
      }

      return { ok: true, ip, status: 'rebooting', revision: controller.getRevision() };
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
      return controller.openExternalUrl(ip, pathCheck.path);
    },
    'POST'
  );
}
