import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  launchBrowser,
  resolveChromiumExecutable,
  runWithFailureArtifacts,
  shouldFailOnMissingBrowser,
} from '../shared/test/headlessBrowser.mjs';
import { startSidecar } from '../sidecars/scanner/main.mjs';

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

function createSavedEnv() {
  const keys = [
    'ANTIGRAVITY_LS_ADDRESS',
    'ANTIGRAVITY_CSRF_TOKEN',
    'ANTIGRAVITY_SIDECAR_WEB_PORT',
    'ANTIGRAVITY_SIDECAR_UI_TOKEN',
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  return {
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('BrowserUi: full ZW Appliances side-pane workflows in Headless Chromium', async (t) => {
  const browserExe = resolveChromiumExecutable();
  if (!browserExe) {
    if (shouldFailOnMissingBrowser()) {
      assert.fail('No Chromium/Chrome/Edge executable available in CI.');
    }
    t.skip('No local Chromium/Chrome/Edge executable available.');
    return;
  }

  const savedEnv = createSavedEnv();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-browser-ui-'));
  const token = 'zw-browser-secret';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:1';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'zw-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

  const openCalls = [];
  const locationCalls = [];
  const rebootExecuteCalls = [];
  let scanMode = 'normal';
  let failNextRebootPrepare = false;
  let releaseReboot = null;
  let releaseSlowScan = null;

  const devicesFixture = [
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
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;

  let browser;
  let page;
  try {
    browser = await launchBrowser({ executablePath: browserExe, viewport: { width: 420, height: 800 } });
    page = await browser.newPage();

    await runWithFailureArtifacts(page, 'zw-browser-ui', async () => {
      // 1. Empty state load, theme sync, zero overflow, POST-only tokenized /api/*
      await page.goto(baseUrl);
      await page.waitFor(() => document.getElementById('summary-badge')?.textContent?.trim() === 'Ready', {
        message: 'initial Ready badge',
      });
      assert.equal(await page.isVisible('#empty-state'), true);
      assert.equal(await page.isVisible('#device-list'), false);
      assert.equal(await page.isVisible('#sort-bar'), false);
      await page.assertNoHorizontalOverflow();

      await page.dispatchHostMessage({
        type: 'theme-change',
        payload: { cssVariables: { '--background': '#1a1a1a', '--foreground': '#e6e6e6' } },
      });
      await page.waitFor(() => document.documentElement.dataset.theme === 'dark', { message: 'dark theme sync' });
      await page.dispatchHostMessage({
        type: 'theme-change',
        payload: { cssVariables: { '--background': '#ffffff', '--foreground': '#222222' } },
      });
      await page.waitFor(() => document.documentElement.dataset.theme === 'light', { message: 'light theme sync' });

      const apiReqs = page.networkRequests.filter((r) => new URL(r.url).pathname.startsWith('/api/'));
      assert.ok(apiReqs.length >= 1, 'Expected at least one /api/state request');
      assert.ok(
        apiReqs.every((r) => r.method === 'POST'),
        `All /api/* requests must use POST, got: ${apiReqs.map((r) => `${r.method} ${r.url}`).join(', ')}`,
      );
      assert.ok(
        apiReqs.every((r) => {
          const headers = Object.fromEntries(
            Object.entries(r.requestHeaders || {}).map(([k, v]) => [k.toLowerCase(), v]),
          );
          return headers['x-sidecar-token'] === token;
        }),
        'All /api/* requests must carry X-Sidecar-Token',
      );

      // 2. Range controls: paste, wheel, reset All, and invalid prefix toast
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

      // Restore 192.168.1 prefix, test invalid prefix toast
      await page.assertClean();
      await page.fill('#range-prefix', '999.999.1');
      await page.click('#scan-btn');
      await page.waitForSelector('#toast', { visible: true, timeoutMs: 4000 });
      assert.match(await page.getText('#toast'), /Invalid IPv4/i);
      const badScanReq = page.networkRequests.find((r) => new URL(r.url).pathname === '/api/scan' && r.status === 400);
      assert.ok(badScanReq, 'Expected 400 response for invalid subnet prefix');
      page.resetDiagnostics();

      await page.fill('#range-prefix', '192.168.1');
      await page.fill('#range-start', '1');
      await page.fill('#range-end', '254');

      // 3. Live scan + device card rendering via long-poll
      await page.click('#scan-btn');
      await page.waitFor(
        () => document.querySelectorAll('.device-card').length === 2,
        { message: 'two discovered device cards' },
      );
      await page.waitFor(
        () => (document.getElementById('summary-badge')?.textContent || '').includes('2 online'),
        { message: '2 online summary badge' },
      );
      assert.equal(await page.isVisible('#empty-state'), false);
      assert.equal(await page.isVisible('#sort-bar'), true);
      assert.match(await page.getText('#last-scan'), /Last scan/i);
      await page.assertNoHorizontalOverflow();

      // Default sort: IP asc -> .10 before .20
      const orderInitial = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.device-card')).map((el) => el.dataset.ip),
      );
      assert.deepEqual(orderInitial, ['192.168.1.10', '192.168.1.20']);

      // 4. Sort bar flip dir & persistence across reload
      await page.click('button[data-sort-action="dir"][data-idx="0"]');
      await page.waitFor(() => {
        const ips = Array.from(document.querySelectorAll('.device-card')).map((el) => el.dataset.ip);
        return ips[0] === '192.168.1.20';
      }, { message: 'IP desc order' });

      await page.reload();
      await page.waitFor(() => {
        const ips = Array.from(document.querySelectorAll('.device-card')).map((el) => el.dataset.ip);
        return ips.length === 2 && ips[0] === '192.168.1.20';
      }, { message: 'persisted sort order after reload' });

      // Multi-rule cascading sort bar: add, duplicate-key swap, remove
      // .sort-key-select is an opacity:0 native <select> overlay.
      await page.click('button[data-sort-action="add"]');
      await page.waitFor(
        () => Boolean(document.querySelector('select[data-sort-action="key"][data-idx="1"]')),
        { message: 'secondary sort rule select rendered' },
      );
      const key0Before = await page.getValue('select[data-sort-action="key"][data-idx="0"]');
      const key1Before = await page.getValue('select[data-sort-action="key"][data-idx="1"]');
      assert.notEqual(key0Before, key1Before);
      await page.evaluate((val) => {
        const sel = document.querySelector('select[data-sort-action="key"][data-idx="0"]');
        sel.value = val;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }, key1Before);
      let swapped = false;
      for (let i = 0; i < 60; i += 1) {
        if ((await page.getValue('select[data-sort-action="key"][data-idx="1"]')) === key0Before) {
          swapped = true;
          break;
        }
        await sleep(50);
      }
      assert.equal(swapped, true, 'duplicate sort key swapped into secondary rule');
      await page.click('button[data-sort-action="remove"][data-idx="1"]');
      await page.waitFor(
        () => !document.querySelector('select[data-sort-action="key"][data-idx="1"]'),
        { message: 'secondary sort rule removed' },
      );

      // 5. Device card workflows: nickname edit, location edit, Open UI, Two-Click Arm Reboot
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="edit-nick"]');
      await page.fill('.device-card[data-ip="192.168.1.10"] .nick-input', 'Bench Sensor');
      await page.press('Enter');
      await page.waitFor(
        () => (document.querySelector('.device-card[data-ip="192.168.1.10"] .nick-primary')?.textContent || '').includes('Bench Sensor'),
        { message: 'nickname updated' },
      );

      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="edit-loc"]');
      await page.fill('.device-card[data-ip="192.168.1.10"] .loc-input', 'Attic');
      await page.press('Enter');
      await page.waitFor(
        () => (document.querySelector('.device-card[data-ip="192.168.1.10"] .loc-text')?.textContent || '').includes('Attic'),
        { message: 'location updated' },
      );
      assert.deepEqual(locationCalls[0], { ip: '192.168.1.10', location: 'Attic' });

      // Open UI (top-level uses window.open; verify exact URL + also verify POST /api/open contract)
      await page.evaluate(() => {
        window.__openedUrls = [];
        window.open = (url) => { window.__openedUrls.push(String(url)); return null; };
      });
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="open-config"]');
      const opened = await page.evaluate(() => window.__openedUrls);
      assert.deepEqual(opened, ['http://192.168.1.10/config/']);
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
      const rebBtnSel = '.device-card[data-ip="192.168.1.10"] [data-action="reboot"]';
      await page.click(rebBtnSel);
      await page.waitFor(
        () => document.querySelector('.device-card[data-ip="192.168.1.10"] [data-action="reboot"]')?.classList.contains('is-armed'),
        { message: 'reboot button armed' },
      );
      assert.match(await page.getText('.device-card[data-ip="192.168.1.10"] .reboot-btn-label'), /Confirm/);
      await sleep(300); // pass 250ms TwoClickArmController guardMs
      await page.click(rebBtnSel);
      await page.waitFor(
        () => (document.querySelector('.device-card[data-ip="192.168.1.10"] .status-state')?.textContent || '').includes('Rebooting'),
        { message: 'device enters rebooting state' },
      );
      assert.deepEqual(rebootExecuteCalls[0], { ip: '192.168.1.10', bootSerial: 'AAAA1111' });

      releaseReboot?.();
      await page.waitFor(
        () => document.querySelector('.device-card[data-ip="192.168.1.10"] .status-link')?.classList.contains('status-online'),
        { message: 'device returns online after reboot' },
      );

      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="edit-nick"]');
      await page.fill('.device-card[data-ip="192.168.1.10"] .nick-input', 'Discarded Name');
      await page.press('Escape');
      await page.waitFor(
        () => !document.querySelector('.device-card[data-ip="192.168.1.10"] .nick-input'),
        { message: 'nickname edit cancelled on Escape' },
      );
      assert.equal(
        (await page.getText('.device-card[data-ip="192.168.1.10"] .nick-primary')).includes('Bench Sensor'),
        true,
      );

      // Blur commit saves nickname (click a focusable element outside the card so focusout fires)
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="edit-nick"]');
      await page.fill('.device-card[data-ip="192.168.1.10"] .nick-input', 'Blur Saved');
      await page.click('#range-prefix');
      await page.waitFor(
        () => (document.querySelector('.device-card[data-ip="192.168.1.10"] .nick-primary')?.textContent || '').includes('Blur Saved'),
        { message: 'nickname saved on blur' },
      );

      // Invalid location (>64 UTF-8 bytes) -> .is-invalid + card error banner -> Escape + dismiss
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="edit-loc"]');
      await page.fill('.device-card[data-ip="192.168.1.10"] .loc-input', 'é'.repeat(40));
      await page.press('Enter');
      await page.waitForSelector('.device-card[data-ip="192.168.1.10"] .loc-input.is-invalid', { visible: true });
      await page.waitForSelector('.device-card[data-ip="192.168.1.10"] .card-error', { visible: true });
      assert.match(await page.getText('.device-card[data-ip="192.168.1.10"] .card-error-text'), /64 UTF-8 bytes/i);
      await page.press('Escape');
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="dismiss-card-error"]');
      await page.waitFor(
        () => !document.querySelector('.device-card[data-ip="192.168.1.10"] .card-error'),
        { message: 'location validation card error dismissed' },
      );

      // Backend reboot prepare error -> card error banner -> dismiss
      await page.assertClean();
      failNextRebootPrepare = true;
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="reboot"]');
      await page.waitForSelector('.device-card[data-ip="192.168.1.10"] .card-error', { visible: true });
      assert.match(await page.getText('.device-card[data-ip="192.168.1.10"] .card-error-text'), /Device busy/i);
      page.resetDiagnostics();
      await page.click('.device-card[data-ip="192.168.1.10"] [data-action="dismiss-card-error"]');
      await page.waitFor(
        () => !document.querySelector('.device-card[data-ip="192.168.1.10"] .card-error'),
        { message: 'reboot error card banner dismissed' },
      );

      // Offline device disables edit-loc, open-config, and reboot
      devicesFixture[0].online = false;
      devicesFixture[0].status = 'offline';
      await page.evaluate(async () => {
        await window.sidecar.fetch('/api/refresh', {
          method: 'POST',
          body: JSON.stringify({ ip: '192.168.1.20' }),
        });
      });
      await page.waitFor(
        () => document.querySelector('.device-card[data-ip="192.168.1.20"]')?.classList.contains('is-offline'),
        { message: 'device card transitioned to offline' },
      );
      assert.equal(
        await page.evaluate(() => document.querySelector('.device-card[data-ip="192.168.1.20"] [data-action="edit-loc"]')?.disabled),
        true,
      );
      assert.equal(
        await page.evaluate(() => document.querySelector('.device-card[data-ip="192.168.1.20"] [data-action="open-config"]')?.disabled),
        true,
      );
      assert.equal(
        await page.evaluate(() => document.querySelector('.device-card[data-ip="192.168.1.20"] [data-action="reboot"]')?.disabled),
        true,
      );

      // Restore device .20 online before slow scan test
      devicesFixture[0].online = true;
      devicesFixture[0].status = 'online';

      // 6. Slow scan + backend cancel returns UI to idle
      scanMode = 'slow';
      await page.click('#scan-btn'); // Arms Refresh -> Re-scan
      await page.waitFor(() => document.getElementById('scan-btn')?.classList.contains('is-armed'), {
        message: 'scan button armed for re-scan',
      });
      await sleep(300);
      await page.click('#scan-btn');
      await page.waitFor(() => (document.getElementById('summary-badge')?.textContent || '').includes('Scanning'), {
        message: 'slow scan active',
      });
      sidecar.cancelActiveScan();
      releaseSlowScan?.();
      await page.waitFor(() => !(document.getElementById('summary-badge')?.textContent || '').includes('Scanning'), {
        message: 'UI returns to idle after cancel',
      });

      await page.assertClean();
    });
  } finally {
    releaseReboot?.();
    releaseSlowScan?.();
    if (page) await page.close();
    if (browser) await browser.close();
    await sidecar.stop('test');
    fs.rmSync(dataDir, { recursive: true, force: true });
    savedEnv.restore();
  }
});
