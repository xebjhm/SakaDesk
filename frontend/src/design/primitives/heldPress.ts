import type React from 'react';
import { clientLog } from '../../utils/clientLog';

/** The held controls whose swallowed press is logged. */
export type HeldControlKind = 'button' | 'icon_button' | 'pill' | 'switch';

const CODE = /^[a-z0-9_]{1,40}$/;

/**
 * Swallow a press on a held control (`disabledReason`, or a `Button` while `loading`). A control
 * tagged with a `logTarget` code (`^[a-z0-9_]{1,40}$`) leaves one `control_blocked` breadcrumb:
 * the control's `kind`, `reason` (`held` or `loading`) and `target` (the tag). An untagged control,
 * or a tag that is not a code, logs nothing: a line with no target cannot be traced. Codes only.
 */
export function swallowHeldPress(
    e: React.MouseEvent<HTMLButtonElement>,
    kind: HeldControlKind,
    reason: 'held' | 'loading',
    logTarget: string | undefined,
): void {
    e.preventDefault();
    e.stopPropagation();
    if (logTarget === undefined || !CODE.test(logTarget)) return;
    clientLog('control_blocked', { kind, reason, target: logTarget });
}
