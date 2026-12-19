/**
 * The ids of an `aria-describedby`, in the order given, without the empty ones; `undefined` when
 * none is left (so the attribute is not written). A held control uses it to keep its caller's
 * description in front of its own reason.
 */
export function joinIds(...ids: (string | false | null | undefined)[]): string | undefined {
    return ids.filter(Boolean).join(' ') || undefined;
}
