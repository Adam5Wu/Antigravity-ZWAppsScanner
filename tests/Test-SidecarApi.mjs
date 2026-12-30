import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { createEnvGuard } from '../shared/test/headlessBrowser.mjs';
import { registerOrderedTests } from '../shared/test/orderGuard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_MODULE_URL = pathToFileURL(path.resolve(__dirname, '..', 'sidecars', 'scanner', 'main.mjs')).href;
const MANIFEST_VERSION = String(
  JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'plugin.json'), 'utf8')).version || ''
).trim().replace(/^[vV]/, '');
const EXPECTED_PANEL_VERSION = `v${MANIFEST_VERSION}`;
const ESCAPED_PANEL_VERSION = EXPECTED_PANEL_VERSION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const sdkLoader = process.env.AGY_HOST_SIDECAR_SDK_LOADER;

const apiTestCases = [
  {
    name: 'importing main.mjs has zero side effects (no state file creation or server start)',
    fn: () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_import_'));
      try {
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            [
              'const mod = await import(process.env.ZW_TEST_MAIN_URL);',
              "if (typeof mod.startSidecar !== 'function') {",
              "  throw new Error('Expected startSidecar function export');",
              '}',
            ].join('\n'),
          ],
          {
            env: {
              ...process.env,
              ZWAPPS_SCANNER_DATA_DIR: tmpDir,
              ZW_TEST_MAIN_URL: MAIN_MODULE_URL,
            },
            encoding: 'utf8',
            timeout: 10000,
          }
        );
        assert.equal(fs.existsSync(path.join(tmpDir, 'state.json')), false);
        assert.deepEqual(fs.readdirSync(tmpDir), []);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'POST-only API auth, zero JSON GET routes, 400/409 validation, long-poll & shouldCancel',
    fn: async () => {
      const { startSidecar } = await import('../sidecars/scanner/main.mjs');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_api_'));
      const token = 'zw-secret-token';
      const envGuard = createEnvGuard([
        'ANTIGRAVITY_LS_ADDRESS',
        'ANTIGRAVITY_CSRF_TOKEN',
        'ANTIGRAVITY_SIDECAR_WEB_PORT',
        'ANTIGRAVITY_SIDECAR_UI_TOKEN',
      ]);
      process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
      process.env.ANTIGRAVITY_CSRF_TOKEN = 'zw-csrf';
      process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
      process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

      let releaseSlowScan = null;
      let observedShouldCancel = null;
      let failSingleProbe = false;
      const openedUrls = [];

      const sidecar = await startSidecar({
        dataDir: tmpDir,
        enableAutoRefresh: false,
        deps: {
          detectDefaultScanConfig: () => ({ prefix: '192.168.10', start: 1, end: 5 }),
          probeAppliance: async (ip) => {
            if (failSingleProbe) {
              throw new Error('Probe timeout');
            }
            return { isZw: false, ip };
          },
          openExternalHttpUrl: (ip, subPath) => {
            const url = `http://${ip}${subPath}`;
            openedUrls.push(url);
            return { ok: true, url };
          },
          scanIps: async (ips, { shouldCancel, onProgress }) => {
            observedShouldCancel = shouldCancel;
            onProgress?.({ scanned: 1, total: ips.length, foundCount: 0 });
            await new Promise((resolve) => {
              releaseSlowScan = resolve;
              const t = setInterval(() => {
                if (shouldCancel?.()) {
                  clearInterval(t);
                  resolve();
                }
              }, 15);
              t.unref();
            });
            return [];
          },
        },
      });

      try {
        const port = sidecar.server.address().port;
        const baseUrl = `http://127.0.0.1:${port}`;
        const authHeaders = {
          'Content-Type': 'application/json',
          'x-sidecar-token': token,
        };

        // 1. Unauthenticated POST must return 401
        for (const apiPath of ['/api/state', '/api/config', '/api/scan', '/api/open']) {
          const r = await fetch(`${baseUrl}${apiPath}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          });
          assert.equal(r.status, 401, `Expected 401 on unauthenticated POST ${apiPath}`);
        }

        // 2. GET on /api/state (and other /api/* routes) must return 405
        for (const apiPath of ['/api/state', '/api/config', '/api/scan', '/api/open', '/api/sort']) {
          const r = await fetch(`${baseUrl}${apiPath}`, {
            method: 'GET',
            headers: { 'x-sidecar-token': token },
          });
          assert.equal(r.status, 405, `Expected 405 on GET ${apiPath}`);
        }

        // 3. Zero JSON data GET routes (all GET routes are strictly HTML/CSS/classic JS bundle)
        const htmlRes = await fetch(`${baseUrl}/`);
        assert.equal(htmlRes.status, 200, 'Expected 200 on GET /');
        assert.equal(htmlRes.headers.get('cache-control'), 'no-store', 'Expected Cache-Control: no-store on GET /');
        assert.ok(htmlRes.headers.get('content-type')?.startsWith('text/html'), 'Unexpected content-type for /');
        const htmlBody = await htmlRes.text();
        assert.match(
          htmlBody,
          new RegExp(`<span\\b[^>]*\\bid="panel-version"[^>]*>${ESCAPED_PANEL_VERSION}<\\/span>`),
          `GET / must render #panel-version with ${EXPECTED_PANEL_VERSION}`
        );
        assert.equal(htmlBody.includes('<!--SIDECAR_VERSION-->'), false, 'GET / must replace SIDECAR_VERSION placeholder');
        assert.match(htmlBody, /<script\b[^>]*\bsrc="\/app\.js\?v=[0-9a-f]{12}"/i, 'GET / should reference versioned classic /app.js');
        assert.doesNotMatch(htmlBody, /\btype=["']?module\b/i, 'GET / must not contain type="module"');

        const cssRes = await fetch(`${baseUrl}/styles.css`);
        assert.equal(cssRes.status, 200, 'Expected 200 on GET /styles.css');
        assert.equal(cssRes.headers.get('cache-control'), 'no-store', 'Expected Cache-Control: no-store on GET /styles.css');
        assert.ok(cssRes.headers.get('content-type')?.startsWith('text/css'), 'Unexpected content-type for /styles.css');

        const appRes = await fetch(`${baseUrl}/app.js`);
        assert.equal(appRes.status, 200, 'Expected 200 on GET /app.js');
        assert.ok(appRes.headers.get('content-type')?.startsWith('application/javascript'), 'Unexpected content-type for /app.js');
        assert.equal(appRes.headers.get('cache-control'), 'no-store', 'Expected Cache-Control: no-store on GET /app.js');
        const appBody = await appRes.text();
        assert.doesNotThrow(() => new vm.Script(appBody), 'GET /app.js must compile as classic script');

        for (const removedRoute of [
          '/ui/api.js',
          '/ui/deviceRules.js',
          '/ui/sort.js',
          '/ui/render.js',
          '/ui/armControls.js',
          '/shared/ui/twoClickArm.js',
          '/shared/ui/sidecarClient.js',
          '/shared/ui/themeSync.js',
        ]) {
          const r = await fetch(`${baseUrl}${removedRoute}`);
          assert.equal(r.status, 404, `Expected 404 on removed ESM route GET ${removedRoute}`);
        }

        // 4. Initial POST /api/state returns revision (not etag)
        const stateRes1 = await fetch(`${baseUrl}/api/state`, {
          method: 'POST',
          headers: authHeaders,
          body: '{}',
        });
        assert.equal(stateRes1.status, 200);
        const snap1 = await stateRes1.json();
        assert.equal(snap1.unchanged, false);
        assert.equal('etag' in snap1, false);
        assert.ok(typeof snap1.revision === 'string' && snap1.revision.length > 0);
        assert.deepEqual(snap1.scanConfig, { prefix: '192.168.10', start: 1, end: 5 });

        // 5. Long-poll POST /api/state returns unchanged on timeout, and wakes immediately on state mutation
        const unchangedRes = await fetch(`${baseUrl}/api/state`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ revision: snap1.revision, waitMs: 40 }),
        });
        const unchangedBody = await unchangedRes.json();
        assert.equal(unchangedBody.unchanged, true);
        assert.equal(unchangedBody.revision, snap1.revision);

        const longPollPromise = fetch(`${baseUrl}/api/state`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ revision: snap1.revision, waitMs: 5000 }),
        });
        await new Promise((r) => setTimeout(r, 30));
        const nickRes = await fetch(`${baseUrl}/api/nickname`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ip: '192.168.10.22', nickname: 'Porch Light' }),
        });
        assert.equal(nickRes.status, 200);
        const nickBody = await nickRes.json();
        assert.ok(nickBody.revision && nickBody.revision !== snap1.revision);

        const wokeRes = await longPollPromise;
        assert.equal(wokeRes.status, 200);
        const wokeBody = await wokeRes.json();
        assert.equal(wokeBody.unchanged, false);
        assert.equal(wokeBody.devices.some((d) => d.ip === '192.168.10.22' && d.nickname === 'Porch Light'), true);

        // 6. Input validation -> HTTP 400 { ok: false, error, code }
        const badCases = [
          ['/api/config', {}],
          ['/api/config', { range: 'not-a-range' }],
          ['/api/config', { prefix: '999.1.1', start: 1, end: 10 }],
          ['/api/config', { prefix: '192.168.1', start: 0, end: 10 }],
          ['/api/config', { prefix: '192.168.1', start: 1, end: 300 }],
          ['/api/scan', { range: 'bad' }],
          ['/api/scan', { prefix: '192.168.1', start: 'abc', end: 10 }],
          ['/api/open', { ip: '999.1.1.1', path: '/' }],
          ['/api/open', { ip: '192.168.1.10', path: '/../secret' }],
          ['/api/open', { ip: '192.168.1.10', path: 'http://evil.example/' }],
          ['/api/sort', { sortRules: 'invalid' }],
          ['/api/location', { ip: '192.168.1.10', location: 'bad\nloc' }],
        ];
        for (const [endpoint, payload] of badCases) {
          const r = await fetch(`${baseUrl}${endpoint}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(payload),
          });
          assert.equal(r.status, 400, `Expected 400 for ${endpoint} payload=${JSON.stringify(payload)}`);
          const errBody = await r.json();
          assert.equal(errBody.ok, false);
          assert.ok(typeof errBody.error === 'string' && errBody.error.length > 0);
          assert.ok(typeof errBody.code === 'string' && errBody.code.length > 0);
        }

        // Valid /api/open
        const openRes = await fetch(`${baseUrl}/api/open`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ip: '192.168.10.22', path: '/config/' }),
        });
        assert.equal(openRes.status, 200);
        assert.deepEqual(openedUrls, ['http://192.168.10.22/config/']);

        // Single-device /api/refresh probe failure returns HTTP 502 { ok: false, code: 'REFRESH_FAILED' }
        failSingleProbe = true;
        try {
          const refreshErrRes = await fetch(`${baseUrl}/api/refresh`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ ip: '192.168.10.99' }),
          });
          assert.equal(refreshErrRes.status, 502);
          const refreshErrBody = await refreshErrRes.json();
          assert.equal(refreshErrBody.ok, false);
          assert.equal(refreshErrBody.code, 'REFRESH_FAILED');
          assert.equal(refreshErrBody.ip, '192.168.10.99');
          assert.match(refreshErrBody.error, /Probe timeout/i);
        } finally {
          failSingleProbe = false;
        }

        // 7. Active scan conflict -> 409, and shutdown cancels via shouldCancel
        const scanStartRes = await fetch(`${baseUrl}/api/scan`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ prefix: '192.168.10', start: 1, end: 3 }),
        });
        assert.equal(scanStartRes.status, 200);

        const conflictRes = await fetch(`${baseUrl}/api/scan`, {
          method: 'POST',
          headers: authHeaders,
          body: '{}',
        });
        assert.equal(conflictRes.status, 409);
        const conflictBody = await conflictRes.json();
        assert.equal(conflictBody.ok, false);
        assert.equal(conflictBody.code, 'SCAN_IN_PROGRESS');

        sidecar.server?.closeAllConnections?.();
        await sidecar.stop();
        assert.equal(observedShouldCancel?.(), true);
      } finally {
        if (releaseSlowScan) releaseSlowScan();
        sidecar.server?.closeAllConnections?.();
        await sidecar.stop();
        envGuard.restore();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'HTTP /api/location, /api/reboot/prepare, and /api/reboot/execute (200, 400, 409, 502)',
    fn: async () => {
      const { startSidecar } = await import('../sidecars/scanner/main.mjs');
      const { ARM_SERVER_GRACE_MS, ARM_TTL_MS } = await import('../sidecars/scanner/uiApi.mjs');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_reboot_loc_api_'));
      const token = 'zw-reboot-token';
      const envGuard = createEnvGuard([
        'ANTIGRAVITY_LS_ADDRESS',
        'ANTIGRAVITY_CSRF_TOKEN',
        'ANTIGRAVITY_SIDECAR_WEB_PORT',
        'ANTIGRAVITY_SIDECAR_UI_TOKEN',
      ]);
      process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
      process.env.ANTIGRAVITY_CSRF_TOKEN = 'zw-csrf';
      process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
      process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

      let failLocation = false;
      let failPrepare = false;
      let failTrigger = false;
      const locationUpdates = [];
      const triggeredReboots = [];

      const sidecar = await startSidecar({
        dataDir: tmpDir,
        autoRun: true,
        enableAutoRefresh: false,
        deps: {
          detectDefaultScanConfig: () => ({ prefix: '192.168.10', start: 1, end: 5 }),
          scanIps: async () => [],
          probeAppliance: async (ip) => ({ isZw: false, ip }),
          updateApplianceLocation: async (ip, location) => {
            if (failLocation) {
              throw new Error('Location write rejected');
            }
            locationUpdates.push({ ip, location });
            return {
              ok: true,
              device: {
                isZw: true,
                ip,
                online: true,
                supportsDiscover: true,
                mac: 'AA:BB:CC:DD:EE:44',
                hostname: 'zw-test-node',
                location,
                bootSerial: 'CAFE0001',
              },
            };
          },
          prepareReboot: async () => {
            if (failPrepare) {
              throw new Error('Boot serial query failed');
            }
            return 'CAFE1234';
          },
          triggerReboot: async (ip, bootSerial) => {
            if (failTrigger) {
              throw new Error('Reboot trigger failed');
            }
            triggeredReboots.push({ ip, bootSerial });
          },
          waitForRebootCompletion: async (ip) => ({
            rebooted: true,
            device: {
              isZw: true,
              ip,
              online: true,
              supportsDiscover: true,
              mac: 'AA:BB:CC:DD:EE:44',
              hostname: 'zw-test-node',
              bootSerial: 'CAFE9999',
            },
          }),
        },
      });

      const origDateNow = Date.now;
      try {
        const port = sidecar.server.address().port;
        const baseUrl = `http://127.0.0.1:${port}`;
        const authHeaders = {
          'Content-Type': 'application/json',
          'x-sidecar-token': token,
        };
        const postJson = async (endpoint, payload) => {
          const res = await fetch(`${baseUrl}${endpoint}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(payload),
          });
          return { status: res.status, body: await res.json() };
        };

        // /api/location: 200 success & 502 backend error
        const locOk = await postJson('/api/location', { ip: '192.168.10.44', location: '  Workshop  ' });
        assert.equal(locOk.status, 200);
        assert.equal(locOk.body.ok, true);
        assert.equal(locOk.body.ip, '192.168.10.44');
        assert.equal(locOk.body.location, 'Workshop');
        assert.ok(typeof locOk.body.revision === 'string' && locOk.body.revision.length > 0);
        assert.deepEqual(locationUpdates, [{ ip: '192.168.10.44', location: 'Workshop' }]);

        failLocation = true;
        const locErr = await postJson('/api/location', { ip: '192.168.10.44', location: 'Garage' });
        failLocation = false;
        assert.equal(locErr.status, 502);
        assert.equal(locErr.body.ok, false);
        assert.equal(locErr.body.code, 'LOCATION_UPDATE_FAILED');
        assert.match(locErr.body.error, /Location write rejected/i);

        // /api/reboot/prepare: 400 invalid IP, 502 error, 200 happy path
        const prepBadIp = await postJson('/api/reboot/prepare', { ip: '999.1.1.1' });
        assert.equal(prepBadIp.status, 400);
        assert.equal(prepBadIp.body.ok, false);
        assert.equal(prepBadIp.body.code, 'INVALID_IP');

        failPrepare = true;
        const prepErr = await postJson('/api/reboot/prepare', { ip: '192.168.10.44' });
        failPrepare = false;
        assert.equal(prepErr.status, 502);
        assert.equal(prepErr.body.ok, false);
        assert.equal(prepErr.body.code, 'REBOOT_PREPARE_FAILED');
        assert.match(prepErr.body.error, /Boot serial query failed/i);

        const prepOk = await postJson('/api/reboot/prepare', { ip: '192.168.10.44' });
        assert.equal(prepOk.status, 200);
        assert.equal(prepOk.body.ok, true);
        assert.equal(prepOk.body.ip, '192.168.10.44');
        assert.equal(prepOk.body.bootSerial, 'CAFE1234');
        assert.equal(prepOk.body.ttlMs, ARM_TTL_MS);
        assert.ok(typeof prepOk.body.revision === 'string' && prepOk.body.revision.length > 0);

        // /api/reboot/execute: 400 invalid IP / missing bootSerial
        for (const badPayload of [
          { ip: 'not-an-ip', bootSerial: 'CAFE1234' },
          { ip: '192.168.10.44', bootSerial: '' },
          { ip: '192.168.10.44' },
        ]) {
          const r = await postJson('/api/reboot/execute', badPayload);
          assert.equal(r.status, 400);
          assert.equal(r.body.ok, false);
          assert.equal(r.body.code, 'INVALID_REBOOT_PARAMS');
        }

        // /api/reboot/execute: 409 REBOOT_CONFIRMATION_EXPIRED for unarmed IP
        const execUnarmed = await postJson('/api/reboot/execute', { ip: '192.168.10.99', bootSerial: 'CAFE1234' });
        assert.equal(execUnarmed.status, 409);
        assert.equal(execUnarmed.body.ok, false);
        assert.equal(execUnarmed.body.code, 'REBOOT_CONFIRMATION_EXPIRED');

        // /api/reboot/execute: 409 REBOOT_CONFIRMATION_EXPIRED for wrong bootSerial (clears arm)
        const execWrongSerial = await postJson('/api/reboot/execute', { ip: '192.168.10.44', bootSerial: 'DEAD0000' });
        assert.equal(execWrongSerial.status, 409);
        assert.equal(execWrongSerial.body.ok, false);
        assert.equal(execWrongSerial.body.code, 'REBOOT_CONFIRMATION_EXPIRED');

        // /api/reboot/execute: 409 REBOOT_CONFIRMATION_EXPIRED for expired TTL
        let fakeNow = origDateNow();
        Date.now = () => fakeNow;
        try {
          const prepForExpiry = await postJson('/api/reboot/prepare', { ip: '192.168.10.44' });
          assert.equal(prepForExpiry.status, 200);
          fakeNow += ARM_TTL_MS + ARM_SERVER_GRACE_MS + 50;
          const execExpired = await postJson('/api/reboot/execute', {
            ip: '192.168.10.44',
            bootSerial: prepForExpiry.body.bootSerial,
          });
          assert.equal(execExpired.status, 409);
          assert.equal(execExpired.body.ok, false);
          assert.equal(execExpired.body.code, 'REBOOT_CONFIRMATION_EXPIRED');
        } finally {
          Date.now = origDateNow;
        }

        // /api/reboot/execute: 200 happy path + 409 on already-consumed arm
        const prepForHappy = await postJson('/api/reboot/prepare', { ip: '192.168.10.44' });
        assert.equal(prepForHappy.status, 200);
        const execOk = await postJson('/api/reboot/execute', {
          ip: '192.168.10.44',
          bootSerial: prepForHappy.body.bootSerial.toLowerCase(),
        });
        assert.equal(execOk.status, 200);
        assert.equal(execOk.body.ok, true);
        assert.equal(execOk.body.ip, '192.168.10.44');
        assert.equal(execOk.body.status, 'rebooting');
        assert.deepEqual(triggeredReboots, [{ ip: '192.168.10.44', bootSerial: 'CAFE1234' }]);

        const execConsumed = await postJson('/api/reboot/execute', {
          ip: '192.168.10.44',
          bootSerial: 'CAFE1234',
        });
        assert.equal(execConsumed.status, 409);
        assert.equal(execConsumed.body.ok, false);
        assert.equal(execConsumed.body.code, 'REBOOT_CONFIRMATION_EXPIRED');

        // /api/reboot/execute: 502 triggerReboot error
        const prepForFail = await postJson('/api/reboot/prepare', { ip: '192.168.10.44' });
        assert.equal(prepForFail.status, 200);
        failTrigger = true;
        const execErr = await postJson('/api/reboot/execute', {
          ip: '192.168.10.44',
          bootSerial: prepForFail.body.bootSerial,
        });
        failTrigger = false;
        assert.equal(execErr.status, 502);
        assert.equal(execErr.body.ok, false);
        assert.equal(execErr.body.code, 'REBOOT_EXECUTE_FAILED');
        assert.match(execErr.body.error, /Reboot trigger failed/i);
      } finally {
        Date.now = origDateNow;
        sidecar.server?.closeAllConnections?.();
        await sidecar.stop();
        await new Promise((r) => setTimeout(r, 0));
        envGuard.restore();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'real sidecar_sdk smoke check when SIDECAR_SDK_LOADER is available',
    skip: !sdkLoader,
    fn: () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_sdk_'));
      const token = 'real-sdk-token';
      const childScript = [
        "import assert from 'node:assert/strict';",
        'const token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;',
        'const tmpDir = process.env.ZW_SDK_TEST_DATA_DIR;',
        'const mainUrl = process.env.ZW_SDK_TEST_MAIN_URL;',
        'const { startSidecar } = await import(mainUrl);',
        'const sidecar = await startSidecar({ dataDir: tmpDir, autoRun: false, enableAutoRefresh: false });',
        'const server = await sidecar.app.run();',
        'const port = server.address().port;',
        'assert.ok(Number.isInteger(port) && port > 0);',
        'try {',
        "  const r401 = await fetch(`http://127.0.0.1:${port}/api/state`, { method: 'POST', body: '{}' });",
        '  assert.equal(r401.status, 401);',
        '  const r405 = await fetch(`http://127.0.0.1:${port}/api/state`, {',
        "    method: 'GET',",
        "    headers: { 'x-sidecar-token': token },",
        '  });',
        '  assert.equal(r405.status, 405);',
        '  const r200 = await fetch(`http://127.0.0.1:${port}/api/state`, {',
        "    method: 'POST',",
        "    headers: { 'Content-Type': 'application/json', 'x-sidecar-token': token },",
        "    body: '{}',",
        '  });',
        '  assert.equal(r200.status, 200);',
        '  const body = await r200.json();',
        '  assert.ok(body.revision);',
        '} finally {',
        '  await sidecar.stop();',
        '}',
      ].join('\n');

      try {
        execFileSync(
          process.execPath,
          [`--import=${sdkLoader}`, '--input-type=module', '-e', childScript],
          {
            env: {
              ...process.env,
              ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:0',
              ANTIGRAVITY_CSRF_TOKEN: 'csrf',
              ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
              ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
              ZW_SDK_TEST_DATA_DIR: tmpDir,
              ZW_SDK_TEST_MAIN_URL: MAIN_MODULE_URL,
            },
            encoding: 'utf8',
            timeout: 15000,
          }
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
];

registerOrderedTests(test, apiTestCases, { salt: 'Test-SidecarApi' });
