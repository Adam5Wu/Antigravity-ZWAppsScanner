import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { readSidecarVersion } from '../shared/js/sidecarBootstrap.mjs';
import {
  launchBrowser,
  resolveChromiumExecutable,
  shouldFailOnMissingBrowser,
  waitUntil,
} from '../shared/test/headlessBrowser.mjs';
import { runOrderedSubtests } from '../shared/test/orderGuard.mjs';
import {
  createZwSidecarEnvGuard,
  makeMockZwDevice,
  withIsolatedZwSidecar,
} from './lib/zwSidecarTestHarness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXPECTED_PANEL_VERSION = readSidecarVersion(path.resolve(__dirname, '..', 'sidecars', 'scanner'));
assert.match(EXPECTED_PANEL_VERSION, /^v\d+\.\d+\.\d+/);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createDevicesFixture() {
  return [
    makeMockZwDevice('192.168.1.20', {
      mac: 'AA:BB:CC:DD:EE:20',
      hostname: 'beta-node',
      location: 'Kitchen',
      bootSerial: 'BBBB2222',
      latencyMs: 18,
    }),
    makeMockZwDevice('192.168.1.10', {
      mac: 'AA:BB:CC:DD:EE:10',
      hostname: 'alpha-node',
      location: 'Garage',
      bootSerial: 'AAAA1111',
      latencyMs: 9,
    }),
  ];
}

async function withBrowserSidecar({ seedDevices = false } = {}, fn) {
  const openCalls = [];
  const locationCalls = [];
  const rebootExecuteCalls = [];
  let scanMode = 'normal';
  let failNextRebootPrepare = false;
  let releaseReboot = null;
  let releaseSlowScan = null;

  const devicesFixture = createDevicesFixture();
  const seedState = seedDevices
    ? {
        version: 2,
        scanConfig: { prefix: '192.168.1', start: 1, end: 254 },
        sortRules: [{ key: 'ip', dir: 'asc' }],
        lastScanAt: new Date().toISOString(),
        lastScanDurationMs: 25,
        nicknames: {},
        macNicknames: {},
        knownDevices: Object.fromEntries(devicesFixture.map((dev) => [dev.ip, { ...dev }])),
        lastScanIps: devicesFixture.map((d) => d.ip),
      }
    : null;

  return withIsolatedZwSidecar(
    {
      tempPrefix: 'zw-browser-ui-',
      autoRun: false,
      enableAutoRefresh: false,
      seedState,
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
      onCleanup: () => {
        releaseReboot?.();
        releaseSlowScan?.();
      },
    },
    ({ sidecar, panelUrl, dataDir }) =>
      fn({
        sidecar,
        baseUrl: panelUrl,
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
      }),
  );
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

  const token = 'zw-browser-secret';
  const envGuard = createZwSidecarEnvGuard({ token });
  const browser = await launchBrowser({ executablePath: browserExe, viewport: { width: 420, height: 800 } });

  try {
    await runOrderedSubtests(
      t,
      [
        {
          name: 'empty state, theme & POST auth, range controls & invalid prefix toast',
          fn: async () => {
            await withBrowserSidecar({ seedDevices: false }, async ({ baseUrl }) => {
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

                // Paste-safe regression (ZW-11): bare /24 prefix and plain octet paste must not clobber bounds or throw
                await page.paste('#range-prefix', '10.0.0');
                assert.equal(await page.getValue('#range-start'), '10');
                assert.equal(await page.getValue('#range-end'), '20');
                await page.paste('#range-start', '42');
                assert.equal(await page.getValue('#range-start'), '10');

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
                assert.equal(await page.hasClass('#toast', 'agy-toast'), true);
                assert.equal(await page.hasClass('#toast', 'visible'), true);
                assert.equal(await page.hasClass('#toast', 'error'), true);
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
            await withBrowserSidecar({ seedDevices: false }, async ({ baseUrl, devicesFixture }) => {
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
            await withBrowserSidecar(
              { seedDevices: true },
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

                  // Two-Click Arm Reboot (XPROJ-03: agy-confirm-btn, warning tone, agy-recede progress)
                  const rebootSel = `${card10} [data-action="reboot"]`;
                  assert.equal(await page.hasClass(rebootSel, 'agy-confirm-btn'), true);
                  assert.equal(await page.getAttr(rebootSel, 'data-arm-tone'), 'warning');
                  await page.click(rebootSel);
                  await page.waitFor((sel) => document.querySelector(sel)?.classList.contains('armed'), {
                    args: [rebootSel],
                    message: 'reboot button armed',
                  });
                  assert.match(await page.getText(`${card10} .reboot-btn-label`), /Confirm/);
                  const rebootArmMeta = await page.evaluate((sel) => {
                    const btn = document.querySelector(sel);
                    const bar = btn?.querySelector('.agy-confirm-progress');
                    return {
                      hasBar: Boolean(bar),
                      animName: bar ? getComputedStyle(bar).animationName : '',
                      armMs: btn?.style.getPropertyValue('--agy-arm-ms') || '',
                    };
                  }, rebootSel);
                  assert.equal(rebootArmMeta.hasBar, true);
                  assert.match(rebootArmMeta.animName, /agy-recede/);
                  assert.ok(rebootArmMeta.armMs.endsWith('ms'), `Expected --agy-arm-ms on armed reboot button, got "${rebootArmMeta.armMs}"`);

                  await sleep(300);
                  await page.click(rebootSel);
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
                  await page.click(rebootSel);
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
            await withBrowserSidecar(
              { seedDevices: true },
              async ({ baseUrl, sidecar, setScanMode, releaseSlowScan }) => {
                await browser.withPage('zw-browser-ui-slow-scan', async (page) => {
                  await page.goto(baseUrl);
                  await page.waitFor(() => document.querySelectorAll('.device-card').length === 2, { message: 'device cards loaded' });
                  await page.waitFor(() => !document.getElementById('scan-btn')?.disabled, {
                    message: 'scan button enabled after initial refresh',
                  });
                  assert.equal(await page.hasClass('#scan-btn', 'agy-confirm-btn'), true);
                  assert.equal(await page.getAttr('#scan-btn', 'data-arm-tone'), 'warning');
                  assert.equal(await page.getAttr('#scan-btn', 'data-arm-cue'), 'none');

                  setScanMode('slow');
                  try {
                    await page.click('#scan-btn');
                    await page.waitFor(() => Boolean(document.querySelector('#scan-btn.armed')), {
                      message: 'scan button armed on first click',
                    });
                    const scanArmMeta = await page.evaluate(() => {
                      const btn = document.getElementById('scan-btn');
                      const bar = btn?.querySelector('.agy-confirm-progress');
                      return {
                        hasBar: Boolean(bar),
                        animName: bar ? getComputedStyle(bar).animationName : '',
                        armMs: btn?.style.getPropertyValue('--agy-arm-ms') || '',
                        armDelay: btn?.style.getPropertyValue('--agy-arm-delay') || '',
                      };
                    });
                    assert.equal(scanArmMeta.hasBar, true);
                    assert.match(scanArmMeta.animName, /agy-recede/);
                    assert.ok(scanArmMeta.armMs.endsWith('ms'), `Expected --agy-arm-ms on armed scan button, got "${scanArmMeta.armMs}"`);
                    assert.ok(scanArmMeta.armDelay.endsWith('ms'), `Expected --agy-arm-delay on armed scan button, got "${scanArmMeta.armDelay}"`);

                    await sleep(300);
                    await page.click('#scan-btn');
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
