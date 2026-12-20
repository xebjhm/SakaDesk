/**
 * Puts `process.env.TZ` back as it was before a test changed it. When it was unset the variable
 * is deleted, so the machine's own zone applies again; assigning `undefined` would store the
 * string "undefined", which Node reads as UTC.
 */
export function restoreTz(saved: string | undefined): void {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
}
