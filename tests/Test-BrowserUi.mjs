import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { fileURLToPath } from 'node:url';

import {
  createEnvGuard,
  launchBrowser,
  resolveChromiumExecutable,
  shouldFailOnMissingBrowser,
  waitUntil,
} from '../shared/test/headlessBrowser.mjs';
import { runOrderedSubtests } from '../shared/test/orderGuard.mjs';
import { startSidecar } from '../sidecars/scanner/main.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_VERSION = String(
  JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'plugin.json'), 'utf8')).version || ''
).trim().replace(/^[vV]/, '');
const EXPECTED_PANEL_VERSION = `v${MANIFEST_VERSION}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeDevice(ip, overrides = {}) {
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
    runningSlot: 0,
    bootSerial: '11223344',
    latencyMs: 12,
    lastSeenAt: new Date().toISOString(),
    ...overrides,
  };
}

function createDevicesFixture() {
  return [
    makeDevice('192.168.1.20', {
      mac: 'AA:BB:CC:DD:EE:20',
      hostname: 'beta-node',
      location: 'Kitchen',
      bootSerial: 'BBBB2222',
      latencyMs: 18,
    }),
    makeDevice('192.168.1.10', {
      mac: 'AA:BB:CC:DD:EE:10',
      hostname: 'alpha-node',
      location: 'Garage',
      bootSerial: 'AAAA1111',
      latencyMs: 9,
    }),
  ];
}

async function withIsolatedZwSidecar({ token, seedDevices = false } = {}, fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-browser-ui-'));
  const openCalls = [];
  const locationCalls = [];
  const rebootExecuteCalls = [];
  let scanMode = 'normal';
  let failNextRebootPrepare = false;
  let releaseReboot = null;
  let releaseSlowScan = null;

  const devicesFixture = createDevicesFixture();
  if (seedDevices) {
    const knownDevices = {};
    for (const dev of devicesFixture) {
      knownDevices[dev.ip] = { ...dev };
    }
    fs.writeFileSync(
      path.join(dataDir, 'state.json'),
      JSON.stringify({
        version: 2,
        scanConfig: { prefix: '192.168.1', start: 1, end: 254 },
        sortRules: [{ key: 'ip', dir: 'asc' }],
        lastScanAt: new Date().toISOString(),
        lastScanDurationMs: 25,
        nicknames: {},
        macNicknames: {},
        knownDevices,
        lastScanIps: devicesFixture.map((d) => d.ip),
      }),
      'utf-8'
    );
  }

  const sidecar = await startSidecar({
    dataDir,
    autoRun: false,
    enableAutoRefresh: false,
    deps: {
      detectDefaultScanConfig: () => ({ prefix: '192.168.1', start: 1, end: 254 }),
      scanIps: async (targetIps, { onDevice, onProgress, shouldCancel }) => {
        if (scanMode === 'slow') {
          onProgress?.({ scanned: 1, total: targetIps.length, foundCount: 0 });
          await new Promise((resolve) => {
            releaseSlowScan = resolve;
            const poll = setInterval(() => {
              if (shouldCancel?.()) {
                clearInterval(poll);
                resolve();
              }
            }, 25);
          });
          return [];
        }
        const found = [];
        for (let i = 0; i < devicesFixture.length; i += 1) {
          if (shouldCancel?.()) break;
          const dev = devicesFixture[i];
          found.push(dev);
          onDevice?.(dev);
          onProgress?.({ scanned: Math.min(i + 1, targetIps.length), total: targetIps.length, foundCount: found.length });
        }
        onProgress?.({ scanned: targetIps.length, total: targetIps.length, foundCount: found.length });
        return found;
      },
      probeAppliance: async (ip) => {
        const hit = devicesFixture.find((d) => d.ip === ip);
        return hit ? { ...hit } : { isZw: false, ip };
      },
      updateApplianceLocation: async (ip, location) => {
        locationCalls.push({ ip, location });
        const dev = devicesFixture.find((d) => d.ip === ip);
        if (dev) dev.location = location;
        return { ok: true, device: dev ? { ...dev } : null };
      },
      prepareReboot: async (ip) => {
        if (failNextRebootPrepare) {
          failNextRebootPrepare = false;
          throw new Error('Device busy');
        }
        const dev = devicesFixture.find((d) => d.ip === ip);
        return dev?.bootSerial || 'DEADBEEF';
      },
      triggerReboot: async (ip, bootSerial) => {
        rebootExecuteCalls.push({ ip, bootSerial });
      },
      waitForRebootCompletion: async (ip) => {
        await new Promise((resolve) => {
          releaseReboot = resolve;
        });
        const dev = devicesFixture.find((d) => d.ip === ip);
        return { rebooted: true, device: { ...dev, bootSerial: '99998888', online: true } };
      },
      openExternalHttpUrl: (ip, subPath) => {
        openCalls.push({ ip, subPath });
        return { ok: true, url: `http://${ip}${subPath}` };
      },
    },
  });

  const server = await sidecar.app.run();
  const baseUrl = `http://127.0.0.1:${server.address().port}/?token=${encodeURIComponent(token)}`;

  try {
    return await fn({
      sidecar,
      baseUrl,
      dataDir,
      devicesFixture,
      openCalls,
      locationCalls,
      rebootExecuteCalls,
      setScanMode: (mode) => {
        scanMode = mode;
      },
      setFailNextRebootPrepare: (value) => {
        failNextRebootPrepare = Boolean(value);
      },
      releaseReboot: () => {
        releaseReboot?.();
      },
      releaseSlowScan: () => {
        releaseSlowScan?.();
      },
    });
  } finally {
    releaseReboot?.();
    releaseSlowScan?.();
    const stopPromise = sidecar.stop('test');
    server.closeAllConnections?.();
    await stopPromise;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('BrowserUi: full ZW Appliances side-pane workflows in Headless Chromium', async (t) => {
  const browserExe = resolveChromiumExecutable();
  if (!browserExe) {
    if (shouldFailOnMissingBrowser()) {
      assert.fail('No Chromium/Chrome/Edge executable available in CI.');
    }
    t.skip('No local Chromium/Chrome/Edge executable available.');
    return;
  }

  const envGuard = createEnvGuard([
    'ANTIGRAVITY_LS_ADDRESS',
    'ANTIGRAVITY_CSRF_TOKEN',
    'ANTIGRAVITY_SIDECAR_WEB_PORT',
    'ANTIGRAVITY_SIDECAR_UI_TOKEN',
  ]);
  const token = 'zw-browser-secret';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'zw-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

  const browser = await launchBrowser({ executablePath: browserExe, viewport: { width: 420, height: 800 } });

  try {
    await runOrderedSubtests(
      t,
      [
        {
          name: 'empty state, theme & POST auth, range controls & invalid prefix toast',
          fn: async () => {
            await withIsolatedZwSidecar({ token, seedDevices: false }, async ({ baseUrl }) => {
              await browser.withPage('zw-browser-ui-range', async (page) => {
                await page.goto(baseUrl);
                await page.waitForText('#summary-badge', 'Ready');
                assert.equal(await page.isVisible('#panel-version'), true);
                assert.equal(await page.getText('#panel-version'), EXPECTED_PANEL_VERSION);
                assert.equal(await page.isVisible('#empty-state'), true);
                assert.equal(await page.isVisible('#device-list'), false);
                assert.equal(await page.isVisible('#sort-bar'), false);
                await page.assertNoHorizontalOverflow();
                await page.setViewport(280, 800);
                try {
                  assert.equal(await page.isVisible('#panel-version'), true);
                  const versionRect = await page.getRect('#panel-version');
                  assert.ok(versionRect && versionRect.right <= 280, 'expected #panel-version to fit within narrow 280px viewport');
                  await page.assertNoHorizontalOverflow();
                } finally {
                  await page.setViewport(420, 800);
                }
                await page.assertThemeAndApiContract({ token, darkBg: '#1a1a1a', darkFg: '#e6e6e6', lightBg: '#ffffff', lightFg: '#222222' });

                await page.paste('#range-prefix', '192.168.42.10-20');
                assert.equal(await page.getValue('#range-prefix'), '192.168.42');
                assert.equal(await page.getValue('#range-start'), '10');
                assert.equal(await page.getValue('#range-end'), '20');
                assert.equal(await page.isVisible('#range-reset'), true);

                await page.wheel('#range-start', -120);
                assert.equal(await page.getValue('#range-start'), '11');
                await page.wheel('#range-start', -120, { shift: true });
                assert.equal(await page.getValue('#range-start'), '21');
                await page.wheel('#range-end', 120);
                assert.equal(await page.getValue('#range-end'), '19');
                await page.wheel('#range-end', 120, { shift: true });
                assert.equal(await page.getValue('#range-end'), '9');

                await page.click('#range-reset');
                assert.equal(await page.getValue('#range-start'), '1');
                assert.equal(await page.getValue('#range-end'), '254');
                assert.equal(await page.isVisible('#range-reset'), false);
                await page.assertClean();

                page.allowHttpStatus('/api/scan', 400);
                await page.fill('#range-prefix', '999.999.1');
                await page.click('#scan-btn');
                await page.waitForSelector('#toast', { visible: true, timeoutMs: 4000 });
                assert.match(await page.getText('#toast'), /Invalid IPv4/i);
                assert.ok(page.networkRequests.some((r) => new URL(r.url).pathname === '/api/scan' && r.status === 400), 'Expected 400 response for invalid subnet prefix');
                await page.assertClean();
              });
            });
          },
        },
        {
          name: 'live scan, cascading sort bar, reload persistence & offline card guards',
          fn: async () => {
            await withIsolatedZwSidecar({ token, seedDevices: false }, async ({ baseUrl, devicesFixture }) => {
              await browser.withPage('zw-browser-ui-scan-sort', async (page) => {
                await page.goto(baseUrl);
                await page.waitForText('#summary-badge', 'Ready');
                await page.fill('#range-prefix', '192.168.1');
                await page.fill('#range-start', '1');
                await page.fill('#range-end', '254');

                await page.click('#scan-btn');
                await page.waitFor(() => document.querySelectorAll('.device-card').length === 2, { message: 'two discovered device cards' });
                await page.waitForText('#summary-badge', /2 online/);
                assert.equal(await page.isVisible('#empty-state'), false);
                assert.equal(await page.isVisible('#sort-bar'), true);
                assert.match(await page.getText('#last-scan'), /Last scan/i);
                await page.assertNoHorizontalOverflow();

                const orderInitial = await page.evaluate(() => Array.from(document.querySelectorAll('.device-card')).map((el) => el.dataset.ip));
                assert.deepEqual(orderInitial, ['192.168.1.10', '192.168.1.20']);

                await page.click('button[data-sort-action="dir"][data-idx="0"]');
                await page.waitFor(() => Array.from(document.querySelectorAll('.device-card'))[0]?.dataset.ip === '192.168.1.20', {
                  message: 'IP desc order',
                });

                await page.reload();
                await page.waitFor(() => {
                  const ips = Array.from(document.querySelectorAll('.device-card')).map((el) => el.dataset.ip);
                  return ips.length === 2 && ips[0] === '192.168.1.20';
                }, { message: 'persisted sort order after reload' });

                // Multi-rule cascading sort bar: add, duplicate-key swap, remove
                await page.click('button[data-sort-action="add"]');
                await page.waitFor(() => Boolean(document.querySelector('select[data-sort-action="key"][data-idx="1"]')), {
                  message: 'secondary sort rule select rendered',
                });
                const key0Before = await page.getValue('select[data-sort-action="key"][data-idx="0"]');
                const key1Before = await page.getValue('select[data-sort-action="key"][data-idx="1"]');
                assert.notEqual(key0Before, key1Before);
                await page.setSelectValue('select[data-sort-action="key"][data-idx="0"]', key1Before);
                await waitUntil(async () => (await page.getValue('select[data-sort-action="key"][data-idx="1"]')) === key0Before, {
                  timeoutMs: 3000,
                  pollMs: 50,
                  message: 'duplicate sort key swapped into secondary rule',
                });
                await page.click('button[data-sort-action="remove"][data-idx="1"]');
                await page.waitFor(() => !document.querySelector('select[data-sort-action="key"][data-idx="1"]'), {
                  message: 'secondary sort rule removed',
                });

                // Offline device disables edit-loc, open-config, and reboot
                devicesFixture[0].online = false;
                devicesFixture[0].status = 'offline';
                try {
                  await page.evaluate(async () => {
                    await window.sidecar.fetch('/api/refresh', {
                      method: 'POST',
                      body: JSON.stringify({ ip: '192.168.1.20' }),
                    });
                  });
                  await page.waitFor(() => document.querySelector('.device-card[data-ip="192.168.1.20"]')?.classList.contains('is-offline'), {
                    message: 'device card transitioned to offline',
                  });
                  assert.equal(await page.isDisabled('.device-card[data-ip="192.168.1.20"] [data-action="edit-loc"]'), true);
                  assert.equal(await page.isDisabled('.device-card[data-ip="192.168.1.20"] [data-action="open-config"]'), true);
                  assert.equal(await page.isDisabled('.device-card[data-ip="192.168.1.20"] [data-action="reboot"]'), true);
                } finally {
                  devicesFixture[0].online = true;
                  devicesFixture[0].status = 'online';
                }
                await page.assertClean();
              });
            });
          },
        },
        {
          name: 'device card edits, Escape/blur race guard, UTF-8 validation, Open UI & Reboot',
          fn: async () => {
            await withIsolatedZwSidecar(
              { token, seedDevices: true },
              async ({ baseUrl, locationCalls, openCalls, rebootExecuteCalls, releaseReboot, setFailNextRebootPrepare }) => {
                await browser.withPage('zw-browser-ui-card-actions', async (page) => {
                  await page.goto(baseUrl);
                  await page.waitFor(() => document.querySelectorAll('.device-card').length === 2, { message: 'device cards loaded' });

                  const card10 = '.device-card[data-ip="192.168.1.10"]';
                  await page.click(`${card10} [data-action="edit-nick"]`);
                  await page.fill(`${card10} .nick-input`, 'Bench Sensor');
                  await page.press('Enter');
                  await page.waitForText(`${card10} .nick-primary`, /Bench Sensor/);

                  await page.click(`${card10} [data-action="edit-loc"]`);
                  await page.fill(`${card10} .loc-input`, 'Attic');
                  await page.press('Enter');
                  await page.waitForText(`${card10} .loc-text`, /Attic/);
                  assert.deepEqual(locationCalls[0], { ip: '192.168.1.10', location: 'Attic' });

                  await page.evaluate(() => {
                    window.__openedUrls = [];
                    window.open = (url) => { window.__openedUrls.push(String(url)); return null; };
                  });
                  await page.click(`${card10} [data-action="open-config"]`);
                  assert.deepEqual(await page.evaluate(() => window.__openedUrls), ['http://192.168.1.10/config/']);
                  const openApiStatus = await page.evaluate(async () => {
                    const res = await window.sidecar.fetch('/api/open', {
                      method: 'POST',
                      body: JSON.stringify({ ip: '192.168.1.10', path: '/config/' }),
                    });
                    return res.status;
                  });
                  assert.equal(openApiStatus, 200);
                  assert.deepEqual(openCalls[0], { ip: '192.168.1.10', subPath: '/config/' });

                  // Two-Click Arm Reboot
                  await page.click(`${card10} [data-action="reboot"]`);
                  await page.waitFor((sel) => document.querySelector(sel)?.classList.contains('armed'), {
                    args: [`${card10} [data-action="reboot"]`],
                    message: 'reboot button armed',
                  });
                  assert.match(await page.getText(`${card10} .reboot-btn-label`), /Confirm/);
                  await sleep(300);
                  await page.click(`${card10} [data-action="reboot"]`);
                  await page.waitForText(`${card10} .status-state`, /Rebooting/);
                  assert.deepEqual(rebootExecuteCalls[0], { ip: '192.168.1.10', bootSerial: 'AAAA1111' });

                  releaseReboot();
                  await page.waitFor(() => document.querySelector('.device-card[data-ip="192.168.1.10"] .status-link')?.classList.contains('status-online'), {
                    message: 'device returns online after reboot',
                  });

                  // Escape cancels nickname edit without stale focusout overwrite
                  await page.click(`${card10} [data-action="edit-nick"]`);
                  await page.fill(`${card10} .nick-input`, 'Discarded Name');
                  await page.press('Escape');
                  await page.waitFor(() => !document.querySelector('.device-card[data-ip="192.168.1.10"] .nick-input'), {
                    message: 'nickname edit cancelled on Escape',
                  });
                  assert.equal((await page.getText(`${card10} .nick-primary`)).includes('Bench Sensor'), true);

                  await page.click(`${card10} [data-action="edit-nick"]`);
                  await page.fill(`${card10} .nick-input`, 'Blur Saved');
                  await page.click('#range-prefix');
                  await page.waitForText(`${card10} .nick-primary`, /Blur Saved/);

                  // Invalid location (>64 UTF-8 bytes)
                  await page.click(`${card10} [data-action="edit-loc"]`);
                  await page.fill(`${card10} .loc-input`, 'é'.repeat(40));
                  await page.press('Enter');
                  await page.waitForSelector(`${card10} .loc-input.is-invalid`, { visible: true });
                  await page.waitForSelector(`${card10} .card-error`, { visible: true });
                  assert.match(await page.getText(`${card10} .card-error-text`), /64 UTF-8 bytes/i);
                  await page.press('Escape');
                  await page.click(`${card10} [data-action="dismiss-card-error"]`);
                  await page.waitFor(() => !document.querySelector('.device-card[data-ip="192.168.1.10"] .card-error'), {
                    message: 'location validation card error dismissed',
                  });
                  await page.assertClean();

                  // Backend reboot prepare error
                  page.allowHttpStatus('/api/reboot/prepare', 500);
                  page.allowHttpStatus('/api/reboot/prepare', 502);
                  setFailNextRebootPrepare(true);
                  await page.click(`${card10} [data-action="reboot"]`);
                  await page.waitForSelector(`${card10} .card-error`, { visible: true });
                  assert.match(await page.getText(`${card10} .card-error-text`), /Device busy/i);
                  await page.click(`${card10} [data-action="dismiss-card-error"]`);
                  await page.waitFor(() => !document.querySelector('.device-card[data-ip="192.168.1.10"] .card-error'), {
                    message: 'reboot error card banner dismissed',
                  });
                  await page.assertClean();
                });
              }
            );
          },
        },
        {
          name: 'slow scan cancel returns UI to idle',
          fn: async () => {
            await withIsolatedZwSidecar(
              { token, seedDevices: true },
              async ({ baseUrl, sidecar, setScanMode, releaseSlowScan }) => {
                await browser.withPage('zw-browser-ui-slow-scan', async (page) => {
                  await page.goto(baseUrl);
                  await page.waitFor(() => document.querySelectorAll('.device-card').length === 2, { message: 'device cards loaded' });
                  await page.waitFor(() => !document.getElementById('scan-btn')?.disabled, {
                    message: 'scan button enabled after initial refresh',
                  });
                  setScanMode('slow');
                  try {
                    await page.clickTwoClickArm('#scan-btn', { guardMs: 300 });
                    await page.waitForText('#summary-badge', /Scanning/);
                    sidecar.cancelActiveScan();
                    releaseSlowScan();
                    await page.waitFor(() => !(document.getElementById('summary-badge')?.textContent || '').includes('Scanning'), {
                      message: 'UI returns to idle after cancel',
                    });
                    await page.assertClean();
                  } finally {
                    setScanMode('normal');
                  }
                });
              }
            );
          },
        },
      ],
      { salt: 'zw-browser-ui' }
    );
  } finally {
    await browser.close();
    envGuard.restore();
  }
});
