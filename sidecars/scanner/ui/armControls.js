import { TwoClickArmController } from '../../../shared/ui/twoClickArm.js';

export const DEFAULT_ARM_TTL_MS = 1500;
export const DEFAULT_ARM_GUARD_MS = 250;

export function createArmControls({
  ttlMs = DEFAULT_ARM_TTL_MS,
  guardMs = DEFAULT_ARM_GUARD_MS,
  tickIntervalMs = 20,
  TwoClickArmCtor = TwoClickArmController,
  onScanUiChange = () => {},
  onScanTick = () => {},
  onRefresh = () => {},
  onFullScan = () => {},
  onRebootUiChange = () => {},
  onRebootTick = () => {},
  onRebootPrepare = async () => ({}),
  onRebootExecute = async () => {},
  onRebootError = () => {},
} = {}) {
  let scanArmed = null;
  let rebootUi = null;

  const scanController = new TwoClickArmCtor({
    ttlMs,
    guardMs,
    tickIntervalMs,
    onArm: (_key, ctx) => {
      scanArmed = {
        armedAt: ctx.armedAt,
        expiresAt: ctx.armedAt + ctx.ttlMs,
        ttlMs: ctx.ttlMs,
      };
      onScanUiChange(scanArmed);
    },
    onTick: (_key, ratio) => {
      onScanTick(ratio);
    },
    onExpire: () => {
      scanArmed = null;
      onScanUiChange(null);
      void onRefresh();
    },
    onCancel: () => {
      scanArmed = null;
      onScanUiChange(null);
    },
    onConfirm: () => {
      scanArmed = null;
      onScanUiChange(null);
      void onFullScan();
    },
  });

  const rebootController = new TwoClickArmCtor({
    ttlMs,
    guardMs,
    tickIntervalMs,
    onArm: (ip, ctx) => {
      rebootUi = {
        ip,
        phase: 'armed',
        bootSerial: ctx.payload?.bootSerial || '',
        armedAt: ctx.armedAt,
        expiresAt: ctx.armedAt + ctx.ttlMs,
        ttlMs: ctx.ttlMs,
      };
      onRebootUiChange(rebootUi);
    },
    onTick: (ip, ratio) => {
      onRebootTick(ip, ratio);
    },
    onCancel: (ip) => {
      if (rebootUi && rebootUi.ip === ip && rebootUi.phase === 'armed') {
        rebootUi = null;
        onRebootUiChange(null);
      }
    },
    onConfirm: async (ip, ctx) => {
      const bootSerial = ctx.payload?.bootSerial || '';
      rebootUi = { ip, phase: 'submitting' };
      onRebootUiChange(rebootUi);
      try {
        await onRebootExecute(ip, bootSerial);
        if (rebootUi?.ip === ip) {
          rebootUi = null;
          onRebootUiChange(null);
        }
      } catch (err) {
        if (rebootUi?.ip === ip) {
          rebootUi = null;
        }
        onRebootError(ip, err);
      }
    },
  });

  function handleScanButtonSubmit({ hasEntries, isRunning }) {
    if (isRunning) return 'ignored';
    if (!hasEntries) {
      void onFullScan();
      return 'scan';
    }
    return scanController.trigger('scan');
  }

  function cancelScanArm(reason = 'cancel') {
    const cancelled = scanController.cancel('scan', reason);
    if (scanArmed) {
      scanArmed = null;
      onScanUiChange(null);
    }
    return cancelled;
  }

  function cancelRebootArm(reason = 'cancel') {
    if (!rebootUi) return false;
    const ip = rebootUi.ip;
    if (rebootUi.phase === 'armed') {
      return rebootController.cancel(ip, reason);
    }
    return false;
  }

  async function handleRebootButtonClick(ip) {
    if (!ip) return 'ignored';

    if (rebootController.isArmed(ip)) {
      return rebootController.trigger(ip);
    }

    if (rebootUi && rebootUi.ip === ip && (rebootUi.phase === 'arming' || rebootUi.phase === 'submitting')) {
      return 'busy';
    }

    cancelRebootArm('rearm');
    rebootUi = { ip, phase: 'arming' };
    onRebootUiChange(rebootUi);

    try {
      const res = await onRebootPrepare(ip);
      if (!rebootUi || rebootUi.ip !== ip || rebootUi.phase !== 'arming') {
        return 'cancelled';
      }
      const armTtl = res?.ttlMs || ttlMs;
      return rebootController.arm(ip, {
        ttlMs: armTtl,
        payload: { bootSerial: res?.bootSerial || '' },
      });
    } catch (err) {
      if (rebootUi?.ip === ip) {
        rebootUi = null;
      }
      onRebootError(ip, err);
      return 'error';
    }
  }

  function destroy() {
    scanController.destroy();
    rebootController.destroy();
    scanArmed = null;
    rebootUi = null;
  }

  return {
    scanController,
    rebootController,
    getScanArmed: () => scanArmed,
    getRebootUi: () => rebootUi,
    handleScanButtonSubmit,
    cancelScanArm,
    cancelRebootArm,
    handleRebootButtonClick,
    destroy,
  };
}
