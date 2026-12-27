import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { isEntrypoint } from '../shared/js/sidecarBootstrap.mjs';
import { registerOrderedTests } from '../shared/test/orderGuard.mjs';
import {
  buildTargetIps,
  isValidIpv4,
  isValidMac,
  isValidPrefix,
  normalizeScanConfig,
  normalizeSortRules,
  parseRangeExpression,
  scanIps,
  sortDevices,
  validateLocation,
} from '../sidecars/scanner/scanner.mjs';
import {
  buildSortBarHtml,
  nextUnusedSortKey,
  normalizeSortRules as uiNormalizeSortRules,
  sortDevices as uiSortDevices,
} from '../sidecars/scanner/ui/sort.js';
import { createArmControls } from '../sidecars/scanner/ui/armControls.js';

const unitTestCases = [
  {
    name: 'scanner validation and range parsing',
    fn: () => {
      assert.equal(isValidIpv4('192.168.1.50'), true);
      assert.equal(isValidIpv4('192.168.1.256'), false);
      assert.equal(isValidIpv4('not-an-ip'), false);

      assert.equal(isValidPrefix('192.168.1'), true);
      assert.equal(isValidPrefix('192.168.999'), false);

      assert.equal(isValidMac('AA:BB:CC:11:22:33'), true);
      assert.equal(isValidMac('aa:bb:cc:11:22:33'), true);
      assert.equal(isValidMac('AA:BB:CC'), false);

      assert.equal(validateLocation('Office Desk'), null);
      assert.ok(validateLocation('bad\nloc'));
      assert.ok(validateLocation('a'.repeat(65)));

      assert.deepEqual(parseRangeExpression('192.168.1.32-127'), { prefix: '192.168.1', start: 32, end: 127 });
      assert.deepEqual(parseRangeExpression('10.0.0.0/24'), { prefix: '10.0.0', start: 1, end: 254 });
      assert.deepEqual(parseRangeExpression('172.16.1.50'), { prefix: '172.16.1', start: 50, end: 50 });
      assert.throws(() => parseRangeExpression('192.168.1.1-192.168.2.5'));
      assert.throws(() => parseRangeExpression('bad'));

      assert.deepEqual(normalizeScanConfig({ prefix: '192.168.5.', start: 20, end: 10 }), {
        prefix: '192.168.5',
        start: 10,
        end: 20,
      });

      const ips = buildTargetIps({ prefix: '192.168.1', start: 10, end: 12 }, ['192.168.1.50', '10.0.0.5']);
      assert.deepEqual(ips, ['192.168.1.10', '192.168.1.11', '192.168.1.12', '192.168.1.50']);
    },
  },
  {
    name: 'scanner and UI sorting parity (cascading rules, semver, buildTime)',
    fn: () => {
      const devices = [
        { ip: '192.168.1.20', nickname: '', hostname: 'Lamp-2', location: 'Room B', project: 'TWiLight', version: '1.2.0', buildTime: 'Nov 10 2026 10:00:00' },
        { ip: '192.168.1.10', nickname: 'Desk', hostname: 'Lamp-1', location: 'Room A', project: 'TWiLight', version: '1.10.0', buildTime: 'Nov 01 2026 10:00:00' },
        { ip: '192.168.1.30', nickname: '', hostname: 'Clock-1', location: '', project: 'ClockMod', version: '2.0.0-rc.1', buildTime: '' },
      ];

      const rules = normalizeSortRules([{ key: 'app', dir: 'asc' }, { key: 'ip', dir: 'desc' }, { key: 'app', dir: 'desc' }]);
      assert.deepEqual(rules, [{ key: 'app', dir: 'asc' }, { key: 'ip', dir: 'desc' }]);
      assert.deepEqual(uiNormalizeSortRules(rules), rules);

      const s1 = sortDevices(devices, rules).map((d) => d.ip);
      const s2 = uiSortDevices(devices, rules).map((d) => d.ip);
      assert.deepEqual(s1, ['192.168.1.30', '192.168.1.10', '192.168.1.20']);
      assert.deepEqual(s2, s1);

      assert.equal(nextUnusedSortKey(rules), 'name');
      assert.ok(buildSortBarHtml(rules).includes('data-sort-action="add"'));
    },
  },
  {
    name: 'scanIps respects cooperative shouldCancel hook',
    fn: async () => {
      let cancelled = false;
      const ips = ['127.0.0.10', '127.0.0.11', '127.0.0.12', '127.0.0.13'];
      let progressCalls = 0;

      const found = await scanIps(ips, {
        concurrency: 1,
        timeoutMs: 25,
        retries: 0,
        shouldCancel: () => cancelled,
        onProgress: () => {
          progressCalls++;
          cancelled = true;
        },
      });

      assert.equal(Array.isArray(found), true);
      assert.ok(progressCalls <= 1, `Expected scan to stop after cancellation, got ${progressCalls} progress calls`);
    },
  },
  {
    name: 'isEntrypoint checks case sensitivity per platform (POSIX vs Windows)',
    fn: () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_entry_'));
      try {
        const fileUpper = path.join(tmpDir, 'Scanner.mjs');
        fs.writeFileSync(fileUpper, 'export {};\n');
        const urlWithQuery = `${pathToFileURL(fileUpper).href}?v=123`;
        const diffCase = path.join(tmpDir, 'scanner.mjs');

        assert.equal(isEntrypoint(urlWithQuery, fileUpper), true);
        if (process.platform === 'win32') {
          assert.equal(isEntrypoint(urlWithQuery, diffCase), true);
        } else {
          assert.equal(isEntrypoint(urlWithQuery, diffCase), false);
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'TwoClickArmController armControls: Refresh -> Re-scan (onExpire) and Reboot confirm',
    fn: async () => {
      const events = [];
      const controls = createArmControls({
        ttlMs: 120,
        guardMs: 40,
        tickIntervalMs: 20,
        onRefresh: () => events.push(['refresh']),
        onFullScan: () => events.push(['full-scan']),
        onRebootPrepare: async (ip) => ({ ip, bootSerial: 'ABCD1234', ttlMs: 140 }),
        onRebootExecute: async (ip, bootSerial) => events.push(['reboot-execute', ip, bootSerial]),
        onRebootError: (ip, err) => events.push(['reboot-error', ip, err.message]),
      });

      try {
        // 1. Empty list -> 1st click runs full scan directly
        assert.equal(controls.handleScanButtonSubmit({ hasEntries: false, isRunning: false }), 'scan');

        // 2. Non-empty list -> 1st click arms, expiry triggers Refresh
        assert.equal(controls.handleScanButtonSubmit({ hasEntries: true, isRunning: false }), 'armed');
        assert.ok(controls.getScanArmed());

        // Rapid double click inside guardMs is ignored ('guarded')
        assert.equal(controls.handleScanButtonSubmit({ hasEntries: true, isRunning: false }), 'guarded');

        // Wait for expiry -> invokes onRefresh
        await new Promise((r) => setTimeout(r, 170));
        assert.equal(controls.getScanArmed(), null);

        // 3. Non-empty list -> 1st click arms, 2nd click after guardMs triggers Full Re-scan
        assert.equal(controls.handleScanButtonSubmit({ hasEntries: true, isRunning: false }), 'armed');
        await new Promise((r) => setTimeout(r, 55));
        assert.equal(controls.handleScanButtonSubmit({ hasEntries: true, isRunning: false }), 'confirmed');

        // 4. Reboot -> 1st click prepares & arms with bootSerial; expiry cancels without executing
        assert.equal(await controls.handleRebootButtonClick('192.168.1.50'), 'armed');
        assert.equal(controls.getRebootUi()?.bootSerial, 'ABCD1234');
        await new Promise((r) => setTimeout(r, 180));
        assert.equal(controls.getRebootUi(), null);

        // 5. Reboot -> 1st click arms, 2nd click after guardMs executes with bootSerial
        assert.equal(await controls.handleRebootButtonClick('192.168.1.50'), 'armed');
        await new Promise((r) => setTimeout(r, 55));
        assert.equal(await controls.handleRebootButtonClick('192.168.1.50'), 'confirmed');

        assert.deepEqual(events, [
          ['full-scan'],
          ['refresh'],
          ['full-scan'],
          ['reboot-execute', '192.168.1.50', 'ABCD1234'],
        ]);
      } finally {
        controls.destroy();
      }
    },
  },
];

registerOrderedTests(test, unitTestCases, { salt: 'Test-ScannerUnit' });
