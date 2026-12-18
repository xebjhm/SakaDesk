/**
 * The recap's member id as a log value: kept only when it is a safe log code. Shared by
 * `RecapEntry` and the poster page (`poster/PosterPage.tsx`), which `RecapEntry` imports, so it
 * lives in its own module rather than in either of them.
 */

/** The member id when it is a safe log code (`[a-z0-9_]{1,40}`), else undefined. */
export const safeMemberId = (id: string): string | undefined => (/^[a-z0-9_]{1,40}$/.test(id) ? id : undefined);
