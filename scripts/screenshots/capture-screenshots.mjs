import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSidecarVersion } from '../../shared/js/sidecarBootstrap.mjs';
import {
  launchBrowser,
  resolveChromiumExecutable,
  shouldFailOnMissingBrowser,
} from '../../shared/test/headlessBrowser.mjs';
import {
  capturePanelThemes,
  parseScreenshotArgs,
} from '../../shared/test/screenshotHarness.mjs';
import { withIsolatedZwSidecar } from '../../tests/lib/zwSidecarTestHarness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'assets');
const MOCK_DATA_PATH = path.join(__dirname, 'mock-data.json');
const EXPECTED_PANEL_VERSION = readSidecarVersion(path.join(REPO_ROOT, 'sidecars', 'scanner'));
assert.match(EXPECTED_PANEL_VERSION, /^v\d+\.\d+\.\d+/);

const CLOCK_IP = '192.168.1.58';
const NIGHTSTAND_IP = '192.168.1.74';

async function main() {
  const { checkOnly, outDir, theme, scale } = parseScreenshotArgs(process.argv.slice(2));
  const targetOutDir = outDir ? path.resolve(outDir) : DEFAULT_OUT_DIR;

  const browserExe = resolveChromiumExecutable();
  if (!browserExe) {
    if (shouldFailOnMissingBrowser()) {
      throw new Error('No Chromium/Chrome/Edge executable found for screenshot capture.');
    }
    console.log('[SKIP] No Chromium/Chrome/Edge executable found.');
    return;
  }

  const mockData = JSON.parse(fs.readFileSync(MOCK_DATA_PATH, 'utf8'));
  const uiToken = 'zw-screenshot-token';
  const pendingRebootResolvers = [];
  let browser = null;

  try {
    await withIsolatedZwSidecar(
      {
        tempPrefix: 'zw-screenshots-',
        token: uiToken,
        csrfToken: 'zw-screenshot-csrf',
        autoRun: true,
        enableAutoRefresh: false,
        registerSignalHandlers: false,
        stopReason: 'screenshot-done',
        seedState: mockData,
        deps: {
          detectDefaultScanConfig: () => ({ ...mockData.scanConfig }),
          scanIps: async (targetIps, { onDevice, onProgress }) => {
            const onlineDevices = [];
            const list = Array.isArray(targetIps) ? targetIps : [];
            for (let i = 0; i < list.length; i += 1) {
              const ip = list[i];
              const fixture = mockData.knownDevices?.[ip];
              if (fixture && fixture.online) {
                const dev = { ...fixture };
                onlineDevices.push(dev);
                onDevice?.(dev);
              }
              onProgress?.({
                scanned: i + 1,
                total: list.length,
                foundCount: onlineDevices.length,
              });
            }
            return onlineDevices;
          },
          probeAppliance: async (ip) => {
            const fixture = mockData.knownDevices?.[ip];
            return fixture ? { ...fixture } : { isZw: false, ip };
          },
          prepareReboot: async () => '9F8E7D6C',
          triggerReboot: async () => {},
          waitForRebootCompletion: () =>
            new Promise((resolve) => {
              pendingRebootResolvers.push(resolve);
            }),
        },
        onCleanup: async () => {
          for (const resolve of pendingRebootResolvers) {
            try {
              resolve({ rebooted: false, device: null });
            } catch {}
          }
          if (browser) {
            await browser.close();
            browser = null;
          }
        },
      },
      async ({ baseUrl }) => {
        const panelUrl = `${baseUrl}/`;

        browser = await launchBrowser({
          executablePath: browserExe,
          viewport: { width: 460, height: 720, deviceScaleFactor: scale },
        });

        const themes = theme === 'both' ? ['dark', 'light'] : [theme];
        const outDark = theme === 'dark' || theme === 'both' ? path.join(targetOutDir, 'panel-dark.png') : null;
        const outLight = theme === 'light' || theme === 'both' ? path.join(targetOutDir, 'panel-light.png') : null;

        await capturePanelThemes({
          browser,
          url: panelUrl,
          token: uiToken,
          outDark,
          outLight,
          width: 460,
          minHeight: 720,
          deviceScaleFactor: scale,
          fullPage: true,
          scrollContainerSelector: null,
          checkOnly,
          artifactName: 'zw-panel-screenshot',
          themes,
          setupPage: async (page) => {
            await page.waitFor(
              () => document.querySelectorAll('.device-card').length === 5,
              { message: '5 seeded device cards rendered' },
            );
            await page.waitFor(
              () => {
                const btn = document.getElementById('scan-btn');
                const badge = document.getElementById('summary-badge')?.textContent || '';
                return Boolean(btn && !btn.disabled && !badge.includes('Refreshing') && !badge.includes('Scanning'));
              },
              { message: 'initial panel-open refresh settled' },
            );

            // Ensure cascading App ↑ > Location ↑ sort pills are selected
            if ((await page.getValue('select[data-sort-action="key"][data-idx="0"]')) !== 'app') {
              await page.setSelectValue('select[data-sort-action="key"][data-idx="0"]', 'app');
            }
            const hasSecondRule = await page.evaluate(() =>
              Boolean(document.querySelector('select[data-sort-action="key"][data-idx="1"]')),
            );
            if (!hasSecondRule) {
              await page.click('button[data-sort-action="add"]');
              await page.waitFor(
                () => Boolean(document.querySelector('select[data-sort-action="key"][data-idx="1"]')),
                { message: 'secondary sort pill added' },
              );
            }
            if ((await page.getValue('select[data-sort-action="key"][data-idx="1"]')) !== 'location') {
              await page.setSelectValue('select[data-sort-action="key"][data-idx="1"]', 'location');
            }
            await page.waitFor(
              () => document.querySelectorAll('#sort-bar .sort-pill').length === 2,
              { message: '2 cascading sort pills rendered' },
            );

            // Trigger Nightstand Lamp reboot into persistent rebooting state
            await page.clickTwoClickArm(`.device-card[data-ip="${NIGHTSTAND_IP}"] [data-action="reboot"]`, {
              guardMs: 300,
            });
            await page.waitForText(`.device-card[data-ip="${NIGHTSTAND_IP}"] .status-state`, /Rebooting/);
            await page.waitForText('#summary-badge', /1 rebooting/);
          },
          beforeThemeCapture: async (page) => {
            await page.evaluate(() => {
              window.__zwRestoreTimers?.();
            });
            const alreadyArmed = await page.evaluate((ip) =>
              Boolean(document.querySelector(`.device-card[data-ip="${ip}"] .reboot-btn.armed`)),
            CLOCK_IP);
            if (alreadyArmed) {
              await page.press('Escape');
              await page.waitFor(
                (ip) => !document.querySelector(`.device-card[data-ip="${ip}"] .reboot-btn.armed`),
                { args: [CLOCK_IP], message: 'ESPClock-8F3A1C reboot disarmed via Escape' },
              );
            }

            // Pause CSS arm countdown animation and freeze JS timers so dark/light captures are deterministic
            await page.evaluate(() => {
              if (!document.getElementById('zw-screenshot-freeze-style')) {
                const style = document.createElement('style');
                style.id = 'zw-screenshot-freeze-style';
                style.textContent = '.reboot-btn.armed .agy-confirm-progress { animation-play-state: paused !important; }';
                document.head.appendChild(style);
              }
              if (!window.__zwOrigTimers) {
                window.__zwOrigTimers = {
                  now: Date.now,
                  setTimeout: window.setTimeout.bind(window),
                  setInterval: window.setInterval.bind(window),
                };
              }
              const frozenNow = window.__zwOrigTimers.now.call(Date);
              let dummyTimerId = 900000;
              Date.now = () => frozenNow;
              window.setTimeout = () => ++dummyTimerId;
              window.setInterval = () => ++dummyTimerId;
              window.__zwRestoreTimers = () => {
                if (window.__zwOrigTimers) {
                  Date.now = window.__zwOrigTimers.now;
                  window.setTimeout = window.__zwOrigTimers.setTimeout;
                  window.setInterval = window.__zwOrigTimers.setInterval;
                }
              };
            });

            await page.click(`.device-card[data-ip="${CLOCK_IP}"] [data-action="reboot"]`);
            await page.waitFor(
              (ip) => Boolean(document.querySelector(`.device-card[data-ip="${ip}"] .reboot-btn.armed`)),
              { args: [CLOCK_IP], message: 'ESPClock-8F3A1C reboot button armed' },
            );
          },
          assertDom: async (page) => {
            assert.equal(await page.getText('#panel-version'), EXPECTED_PANEL_VERSION);
            const cardCount = await page.evaluate(() => document.querySelectorAll('.device-card').length);
            assert.equal(cardCount, 5, 'Expected 5 device cards');
            const armedCount = await page.evaluate(() => document.querySelectorAll('.device-card .reboot-btn.armed').length);
            assert.equal(armedCount, 1, 'Expected 1 armed reboot button');
            const pillCount = await page.evaluate(() => document.querySelectorAll('#sort-bar .sort-pill').length);
            assert.equal(pillCount, 2, 'Expected 2 cascading sort pills');
            const summary = await page.getText('#summary-badge');
            assert.match(summary || '', /3 online/, `Expected "3 online" in summary badge, got "${summary}"`);
            await page.assertNoHorizontalOverflow();
          },
        });
      },
    );
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

await main();
