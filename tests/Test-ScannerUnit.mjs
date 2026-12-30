import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerOrderedTests } from '../shared/test/orderGuard.mjs';
import {
  buildTargetIps,
  isValidIpv4,
  isValidMac,
  isValidPrefix,
  normalizeScanConfig,
  parseRangeExpression,
  scanIps,
} from '../sidecars/scanner/scanner.mjs';
import {
  compareDevices,
  compareIps,
  compareVersionsDesc,
  ipToSortableInt,
  normalizeSortRules,
  parseBuildTimestamp,
  sortDevices,
  validateLocation,
} from '../sidecars/scanner/ui/deviceRules.js';
import {
  createStateStore,
  loadPersistedState,
  resolveScannerDataDir,
} from '../sidecars/scanner/stateStore.mjs';
import {
  validateOpenPath,
  validateScanConfigInput,
} from '../sidecars/scanner/uiApi.mjs';
import {
  buildSortBarHtml,
  nextUnusedSortKey,
  normalizeSortRules as uiNormalizeSortRules,
  sortDevices as uiSortDevices,
} from '../sidecars/scanner/ui/sort.js';
import { createArmControls } from '../sidecars/scanner/ui/armControls.js';
import { renderHeader } from '../sidecars/scanner/ui/render.js';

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
    name: 'deviceRules.js exports: ipToSortableInt, compareIps, normalizeSortRules, parseBuildTimestamp, compareVersionsDesc, compareDevices, sortDevices, validateLocation',
    fn: () => {
      // 1. ipToSortableInt & compareIps
      assert.equal(ipToSortableInt('0.0.0.0'), 0);
      assert.equal(ipToSortableInt('255.255.255.255'), 0xFFFFFFFF);
      assert.equal(ipToSortableInt('invalid'), 0);
      assert.ok(ipToSortableInt('192.168.1.10') > ipToSortableInt('10.0.0.1'));
      assert.ok(compareIps('192.168.1.2', '192.168.1.10') < 0);
      assert.ok(compareIps('192.168.1.20', '192.168.1.10') > 0);
      assert.equal(compareIps('192.168.1.10', '192.168.1.10'), 0);

      // 2. normalizeSortRules (fallback, deduplication, dir normalization, 3-rule cap)
      assert.deepEqual(normalizeSortRules(null), [{ key: 'ip', dir: 'asc' }]);
      assert.deepEqual(normalizeSortRules([{ key: 'bogus', dir: 'desc' }]), [{ key: 'ip', dir: 'asc' }]);
      assert.deepEqual(
        normalizeSortRules([
          { key: '  NAME ', dir: 'DESC' },
          { key: 'name', dir: 'asc' },
          { key: 'location', dir: 'invalid' },
          { key: 'hostname', dir: 'desc' },
          { key: 'ip', dir: 'asc' },
        ]),
        [
          { key: 'name', dir: 'desc' },
          { key: 'location', dir: 'asc' },
          { key: 'hostname', dir: 'desc' },
        ]
      );

      // 3. parseBuildTimestamp (C __DATE__ __TIME__, ISO, invalid)
      assert.equal(parseBuildTimestamp('Jul 14 2025 22:08:26'), Date.UTC(2025, 6, 14, 22, 8, 26));
      assert.equal(parseBuildTimestamp('Nov  5 2026 08:01:02'), Date.UTC(2026, 10, 5, 8, 1, 2));
      assert.equal(parseBuildTimestamp('2026-12-20T10:00:00Z'), Date.UTC(2026, 11, 20, 10, 0, 0));
      assert.equal(parseBuildTimestamp(''), null);
      assert.equal(parseBuildTimestamp('not-a-timestamp'), null);

      // 4. compareVersionsDesc (pre-release vs release, v-prefix, empty last)
      assert.ok(compareVersionsDesc('2.0.0', '2.0.0-rc.1') < 0);
      assert.ok(compareVersionsDesc('2.0.0-rc.1', '2.0.0') > 0);
      assert.equal(compareVersionsDesc('v1.2.0', 'V1.2.0'), 0);
      assert.ok(compareVersionsDesc('v1.10.0', '1.2.0') < 0);
      assert.ok(compareVersionsDesc('0.1.0', '') < 0);
      assert.ok(compareVersionsDesc('', '0.1.0') > 0);
      assert.equal(compareVersionsDesc('', ''), 0);

      // 5. compareDevices: all 6 sort keys, desc, and IP tie-breaker
      const devA = { ip: '192.168.1.20', nickname: 'Alpha', hostname: 'host-z', location: 'Attic', project: 'AppB', version: '1.0.0', buildTime: 'Nov 01 2026 10:00:00' };
      const devB = { ip: '192.168.1.10', nickname: 'Beta', hostname: 'host-a', location: 'Basement', project: 'AppA', version: '2.0.0', buildTime: 'Nov 10 2026 10:00:00' };
      assert.ok(compareDevices(devB, devA, [{ key: 'ip', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devB, devA, [{ key: 'ip', dir: 'desc' }]) > 0);
      assert.ok(compareDevices(devA, devB, [{ key: 'name', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devA, devB, [{ key: 'name', dir: 'desc' }]) > 0);
      assert.ok(compareDevices(devA, devB, [{ key: 'nickname', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devB, devA, [{ key: 'hostname', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devA, devB, [{ key: 'location', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devB, devA, [{ key: 'app', dir: 'asc' }]) < 0);
      assert.ok(compareDevices(devB, devA, [{ key: 'app', dir: 'desc' }]) > 0);
      // Same location & empty nicknames -> tie-break by ascending IP
      assert.ok(
        compareDevices(
          { ip: '192.168.1.20', location: 'Lab' },
          { ip: '192.168.1.10', location: 'Lab' },
          [{ key: 'location', dir: 'asc' }]
        ) > 0
      );

      // 6. sortDevices: non-mutating copy + 3-rule cap drops 4th rule in favor of IP tie-breaker
      assert.deepEqual(sortDevices(null), []);
      const unsorted = [
        { ip: '192.168.1.30', location: 'Lab', project: 'P', version: '1.0.0', nickname: 'Same', hostname: 'h1' },
        { ip: '192.168.1.10', location: 'Lab', project: 'P', version: '1.0.0', nickname: 'Same', hostname: 'h2' },
      ];
      const rules4 = [
        { key: 'location', dir: 'asc' },
        { key: 'app', dir: 'asc' },
        { key: 'nickname', dir: 'asc' },
        { key: 'hostname', dir: 'desc' }, // 4th rule dropped by 3-rule cap
      ];
      const sorted = sortDevices(unsorted, rules4);
      assert.deepEqual(sorted.map((d) => d.ip), ['192.168.1.10', '192.168.1.30']);
      assert.deepEqual(unsorted.map((d) => d.ip), ['192.168.1.30', '192.168.1.10']);

      // 7. validateLocation: non-string, control chars, multi-byte UTF-8 >64 bytes
      assert.ok(validateLocation(null));
      assert.ok(validateLocation(123));
      assert.ok(validateLocation('bad\x00loc'));
      assert.ok(validateLocation('bad\x7Floc'));
      assert.equal(validateLocation('a'.repeat(64)), null);
      assert.ok(validateLocation('a'.repeat(65)));
      assert.equal(validateLocation('é'.repeat(32)), null); // 64 UTF-8 bytes
      assert.ok(validateLocation('é'.repeat(33)));         // 66 UTF-8 bytes
      assert.equal(validateLocation('🎉'.repeat(16)), null); // 64 UTF-8 bytes
      assert.ok(validateLocation('🎉'.repeat(17)));         // 68 UTF-8 bytes
    },
  },
  {
    name: 'stateStore.mjs: corrupt fallback, v1->v2 pruning, macNicknames across IP change, resolveScannerDataDir',
    fn: () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw_state_store_'));
      try {
        // 1. resolveScannerDataDir env precedence: explicit dataDir > ZWAPPS_SCANNER_DATA_DIR > ANTIGRAVITY_EXECUTABLE_DATA_DIR > ANTIGRAVITY_APP_DATA_DIR
        const explicitDir = path.join(tmpDir, 'explicit');
        const zwEnvDir = path.join(tmpDir, 'zw-env');
        const exeEnvDir = path.join(tmpDir, 'exe-env');
        const appEnvDir = path.join(tmpDir, 'app-env');

        assert.equal(
          resolveScannerDataDir({
            dataDir: explicitDir,
            env: {
              ZWAPPS_SCANNER_DATA_DIR: zwEnvDir,
              ANTIGRAVITY_EXECUTABLE_DATA_DIR: exeEnvDir,
              ANTIGRAVITY_APP_DATA_DIR: appEnvDir,
            },
          }),
          path.resolve(explicitDir)
        );
        assert.equal(
          resolveScannerDataDir({
            env: {
              ZWAPPS_SCANNER_DATA_DIR: zwEnvDir,
              ANTIGRAVITY_EXECUTABLE_DATA_DIR: exeEnvDir,
              ANTIGRAVITY_APP_DATA_DIR: appEnvDir,
            },
          }),
          path.resolve(zwEnvDir)
        );
        assert.equal(
          resolveScannerDataDir({
            env: {
              ANTIGRAVITY_EXECUTABLE_DATA_DIR: exeEnvDir,
              ANTIGRAVITY_APP_DATA_DIR: appEnvDir,
            },
          }),
          path.resolve(exeEnvDir)
        );
        assert.equal(
          resolveScannerDataDir({
            env: {
              ANTIGRAVITY_APP_DATA_DIR: appEnvDir,
            },
          }),
          path.join(path.resolve(appEnvDir), 'sidecar_data', 'esp-zw-app-scanner', 'scanner', 'data')
        );

        // 2. Corrupt state.json fallback
        const corruptFile = path.join(tmpDir, 'corrupt-state.json');
        fs.writeFileSync(corruptFile, '{not valid json!!!', 'utf-8');
        const detectStub = () => ({ prefix: '10.1.2', start: 1, end: 254 });
        const corruptLoaded = loadPersistedState(corruptFile, detectStub);
        assert.equal(corruptLoaded.version, 2);
        assert.deepEqual(corruptLoaded.scanConfig, { prefix: '10.1.2', start: 1, end: 254 });
        assert.deepEqual(corruptLoaded.knownDevices, {});
        assert.deepEqual(corruptLoaded.macNicknames, {});

        // 3. v1 -> v2 legacy field pruning (nextBootPending, nextProject, nextVersion)
        const legacyFile = path.join(tmpDir, 'legacy-state.json');
        fs.writeFileSync(
          legacyFile,
          JSON.stringify({
            version: 1,
            scanConfig: { prefix: '192.168.50', start: 5, end: 25 },
            knownDevices: {
              '192.168.50.10': {
                ip: '192.168.50.10',
                mac: 'aa:bb:cc:dd:ee:01',
                hostname: 'zw-old',
                location: 'Hall',
                supportsDiscover: 1,
                nextBootPending: true,
                nextProject: 'LegacyProj',
                nextVersion: '9.9.9',
              },
            },
          }),
          'utf-8'
        );
        const migrated = loadPersistedState(legacyFile, detectStub);
        assert.equal(migrated.version, 2);
        const migratedDev = migrated.knownDevices['192.168.50.10'];
        assert.equal(migratedDev.mac, 'AA:BB:CC:DD:EE:01');
        assert.equal(migratedDev.supportsDiscover, true);
        assert.equal('nextBootPending' in migratedDev, false);
        assert.equal('nextProject' in migratedDev, false);
        assert.equal('nextVersion' in migratedDev, false);

        // 4. macNicknames persistence across IP changes
        const storeDir = path.join(tmpDir, 'store');
        const store = createStateStore({ dataDir: storeDir, detectDefaultScanConfigFn: detectStub });
        store.upsertKnownDevice({
          ip: '10.1.2.10',
          mac: 'AA:BB:CC:DD:EE:77',
          online: true,
          hostname: 'node-a',
        });
        store.addScanIp('10.1.2.10');
        store.updateNickname('10.1.2.10', 'Kitchen Heater');
        assert.equal(store.persisted.macNicknames['AA:BB:CC:DD:EE:77'], 'Kitchen Heater');

        // Same MAC moves to new IP
        store.upsertKnownDevice({
          ip: '10.1.2.55',
          mac: 'AA:BB:CC:DD:EE:77',
          online: true,
          hostname: 'node-a',
        });
        store.addScanIp('10.1.2.55');
        store.savePersistedState();

        assert.equal(store.persisted.knownDevices['10.1.2.10'], undefined);
        assert.equal(store.persisted.nicknames['10.1.2.10'], undefined);
        assert.equal(store.persisted.nicknames['10.1.2.55'], 'Kitchen Heater');
        assert.equal(store.persisted.macNicknames['AA:BB:CC:DD:EE:77'], 'Kitchen Heater');

        const reloaded = loadPersistedState(store.stateFile, detectStub);
        assert.equal(reloaded.nicknames['10.1.2.55'], 'Kitchen Heater');
        assert.equal(reloaded.macNicknames['AA:BB:CC:DD:EE:77'], 'Kitchen Heater');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'uiApi.mjs validation: validateOpenPath and validateScanConfigInput',
    fn: () => {
      // validateOpenPath
      assert.deepEqual(validateOpenPath(undefined), { ok: true, path: '/' });
      assert.deepEqual(validateOpenPath(null), { ok: true, path: '/' });
      assert.deepEqual(validateOpenPath('   '), { ok: true, path: '/' });
      assert.deepEqual(validateOpenPath(' /config/ '), { ok: true, path: '/config/' });
      assert.equal(validateOpenPath(123).ok, false);
      assert.equal(validateOpenPath({}).ok, false);
      assert.equal(validateOpenPath(`/${'a'.repeat(256)}`).ok, false);
      assert.equal(validateOpenPath('//evil.example/').ok, false);
      assert.equal(validateOpenPath('/a//b').ok, false);
      assert.equal(validateOpenPath('/a b').ok, false);
      assert.equal(validateOpenPath('/../secret').ok, false);
      assert.equal(validateOpenPath('config').ok, false);

      // validateScanConfigInput
      const fallback = { prefix: '192.168.1', start: 1, end: 254 };
      assert.equal(validateScanConfigInput(null, fallback).code, 'INVALID_PAYLOAD');
      assert.equal(validateScanConfigInput('bad', fallback).code, 'INVALID_PAYLOAD');
      assert.equal(validateScanConfigInput(123, fallback).code, 'INVALID_PAYLOAD');
      assert.equal(validateScanConfigInput([], fallback).code, 'INVALID_PAYLOAD');

      assert.deepEqual(validateScanConfigInput(undefined, fallback, { requireInput: false }), {
        ok: true,
        scanConfig: fallback,
      });
      assert.deepEqual(validateScanConfigInput({}, fallback, { requireInput: false }), {
        ok: true,
        scanConfig: fallback,
      });
      assert.equal(validateScanConfigInput({}, fallback, { requireInput: true }).code, 'INVALID_SCAN_CONFIG');
      assert.deepEqual(validateScanConfigInput({ prefix: '10.0.0', start: 20, end: 10 }, fallback), {
        ok: true,
        scanConfig: { prefix: '10.0.0', start: 10, end: 20 },
      });
      assert.deepEqual(validateScanConfigInput({ range: '172.16.0.5-15' }, fallback), {
        ok: true,
        scanConfig: { prefix: '172.16.0', start: 5, end: 15 },
      });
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
  {
    name: 'renderHeader deduplicates activeScan.error toasts by scan id or error fallback',
    fn: () => {
      const makeEl = () => {
        const classes = new Set();
        return {
          textContent: '',
          innerHTML: '',
          disabled: false,
          style: {},
          classList: {
            add: (...names) => names.forEach((n) => classes.add(n)),
            remove: (...names) => names.forEach((n) => classes.delete(n)),
            toggle: (name, force) => {
              const on = force === undefined ? !classes.has(name) : Boolean(force);
              if (on) classes.add(name);
              else classes.delete(name);
            },
          },
        };
      };
      const elems = {
        'summary-badge': makeEl(),
        'last-scan': makeEl(),
        'scan-btn': makeEl(),
        'scan-btn-label': makeEl(),
        'scan-countdown-bar': makeEl(),
        'scan-progress-wrap': makeEl(),
        'scan-progress-bar': makeEl(),
        'sort-bar': makeEl(),
      };
      const byId = (id) => elems[id] || null;
      const ui = {
        snap: null,
        sortRules: [{ key: 'ip', dir: 'asc' }],
        renderedSortSig: '',
        rangeInitialized: true,
        scanArmed: null,
        seenScanErrorId: null,
      };
      const toasts = [];
      const opts = {
        applyScanConfigToInputs: () => {},
        onScanArmedCleared: () => {},
        onScanError: (msg) => toasts.push(msg),
      };

      // 1. Same scan id + error across re-renders toasts only once
      ui.snap = {
        devices: [],
        lastScanAt: null,
        lastScanDurationMs: null,
        activeScan: { id: 1, running: false, error: 'Scan failed' },
      };
      renderHeader(ui, byId, opts);
      renderHeader(ui, byId, opts);
      assert.deepEqual(toasts, ['Scan failed']);
      assert.equal(ui.seenScanErrorId, 1);

      // 2. Clearing activeScan.error resets seenScanErrorId
      ui.snap = {
        ...ui.snap,
        activeScan: { id: 1, running: false, error: null },
      };
      renderHeader(ui, byId, opts);
      assert.equal(ui.seenScanErrorId, null);
      assert.deepEqual(toasts, ['Scan failed']);

      // 3. New scan id with the same error message toasts again
      ui.snap = {
        ...ui.snap,
        activeScan: { id: 2, running: false, error: 'Scan failed' },
      };
      renderHeader(ui, byId, opts);
      renderHeader(ui, byId, opts);
      assert.deepEqual(toasts, ['Scan failed', 'Scan failed']);
      assert.equal(ui.seenScanErrorId, 2);

      // 4. Fallback key when activeScan.id is nullish deduplicates same message and fires on new message
      ui.snap = {
        ...ui.snap,
        activeScan: { running: false, error: 'Fallback error' },
      };
      renderHeader(ui, byId, opts);
      renderHeader(ui, byId, opts);
      assert.equal(ui.seenScanErrorId, 'Fallback error');
      assert.deepEqual(toasts, ['Scan failed', 'Scan failed', 'Fallback error']);

      ui.snap = {
        ...ui.snap,
        activeScan: { running: false, error: 'Different fallback error' },
      };
      renderHeader(ui, byId, opts);
      assert.equal(ui.seenScanErrorId, 'Different fallback error');
      assert.deepEqual(toasts, ['Scan failed', 'Scan failed', 'Fallback error', 'Different fallback error']);
    },
  },
];

registerOrderedTests(test, unitTestCases, { salt: 'Test-ScannerUnit' });
