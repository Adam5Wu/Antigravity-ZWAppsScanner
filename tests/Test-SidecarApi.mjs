import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { registerOrderedTests } from '../shared/test/orderGuard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAIN_MODULE_URL = pathToFileURL(path.resolve(__dirname, '..', 'sidecars', 'scanner', 'main.mjs')).href;

/**
 * Faithful in-test SidecarApp matching host sidecar_sdk HTTP routing and
 * x-sidecar-token enforcement on non-GET routes for CI-safe real HTTP testing.
 */
class MockResponse {
  constructor(body, { contentType = 'text/plain', status = 200, headers } = {}) {
    this.body = body;
    this.contentType = contentType;
    this.status = status;
    this.headers = headers;
  }
}

function createLoopbackMockSidecarApp(token = 'zw-test-token') {
  return class MockSidecarApp {
    #pages = new Map();
    #apis = new Map();
    #server = null;
    #port = 0;

    page(routePath, handler) {
      this.#pages.set(routePath, handler);
    }

    api(routePath, handler, method = 'POST') {
      if (!this.#apis.has(routePath)) {
        this.#apis.set(routePath, new Map());
      }
      this.#apis.get(routePath).set(method.toUpperCase(), handler);
    }

    get port() {
      return this.#port;
    }

    run() {
      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.method !== 'GET' && token) {
          const provided = req.headers['x-sidecar-token'] || url.searchParams.get('token');
          if (provided !== token) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
        }

        if (req.method === 'GET' && this.#pages.has(url.pathname)) {
          const content = await this.#pages.get(url.pathname)();
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(content);
          return;
        }

        if (this.#apis.has(url.pathname)) {
          const methodMap = this.#apis.get(url.pathname);
          if (!methodMap.has(req.method)) {
            res.writeHead(405, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Method Not Allowed' }));
            return;
          }
          const handler = methodMap.get(req.method);
          let body = '';
          req.on('data', (chunk) => { body += chunk; });
          req.on('end', async () => {
            try {
              const data = body ? JSON.parse(body) : {};
              const result = await handler(data);
              if (result instanceof MockResponse || (result && typeof result === 'object' && result.contentType && result.body !== undefined)) {
                res.writeHead(result.status || 200, { 'Content-Type': result.contentType, ...result.headers });
                res.end(result.body);
                return;
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(result));
            } catch (err) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: err.message }));
            }
          });
          return;
        }

        res.writeHead(404);
        res.end('Not found');
      });

      this.#server = server;
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          this.#port = server.address().port;
          resolve(server);
        });
      });
    }

    stop() {
      return new Promise((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
    }
  };
}

const sdkLoader = process.env.ZW_TEST_SIDECAR_SDK_LOADER;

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
      const MockSidecarApp = createLoopbackMockSidecarApp(token);

      let releaseSlowScan = null;
      let observedShouldCancel = null;
      const openedUrls = [];

      const sidecar = await startSidecar({
        dataDir: tmpDir,
        enableAutoRefresh: false,
        SidecarApp: MockSidecarApp,
        Response: MockResponse,
        deps: {
          detectDefaultScanConfig: () => ({ prefix: '192.168.10', start: 1, end: 5 }),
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
        const baseUrl = `http://127.0.0.1:${sidecar.app.port}`;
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

        // 3. Zero JSON data GET routes (all GET routes are strictly HTML/CSS/JS)
        for (const [staticPath, expectedPrefix] of [
          ['/', 'text/html'],
          ['/styles.css', 'text/css'],
          ['/app.js', 'application/javascript'],
          ['/ui/api.js', 'application/javascript'],
          ['/ui/sort.js', 'application/javascript'],
          ['/ui/render.js', 'application/javascript'],
          ['/ui/armControls.js', 'application/javascript'],
          ['/shared/ui/twoClickArm.js', 'application/javascript'],
        ]) {
          const r = await fetch(`${baseUrl}${staticPath}`);
          assert.equal(r.status, 200, `Expected 200 on GET ${staticPath}`);
          assert.ok(r.headers.get('content-type')?.startsWith(expectedPrefix), `Unexpected content-type for ${staticPath}`);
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

        await sidecar.stop();
        assert.equal(observedShouldCancel?.(), true);
      } finally {
        if (releaseSlowScan) releaseSlowScan();
        await sidecar.stop();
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
