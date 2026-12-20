import type React from 'react';
import { clientLog } from '../../utils/clientLog';

/** The held controls whose swallowed press is logged. */
export type HeldControlKind = 'button' | 'icon_button' | 'pill' | 'switch';

const CODE = /^[a-z0-9_]{1,40}$/;

/**
 * Swallow a press on a held control (`disabledReason`, or a `Button` while `loading`) and leave one
 * `control_blocked` breadcrumb: the control's `kind`, `reason` (`held` or `loading`) and `target`
 * (the caller's `logTarget` code, `unknown` when none or not a code). Codes only.
 */
export function swallowHeldPress(
    e: React.MouseEvent<HTMLButtonElement>,
    kind: HeldControlKind,
    reason: 'held' | 'loading',
    logTarget: string | undefined,
): void {
    e.preventDefault();
    e.stopPropagation();
    clientLog('control_blocked', { kind, reason, target: logTarget !== undefined && CODE.test(logTarget) ? logTarget : 'unknown' });
}
