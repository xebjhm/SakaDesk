import { screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import i18n from '../../../i18n';
import { MemoriesFetchError } from '../api';

/**
 * The backend's answer to a Memories read while the group's archive folder is away (the drive or
 * share cannot be reached): 503 with `detail` `rooms_unlisted`. The member routes give it since
 * 0.5.1; the service-wide reads (the hub, same-time, the memoir list, album, calendar, favorites,
 * radio, On This Day, the day view) give it from 0.5.2.
 */
export const archiveAway = (): MemoriesFetchError => new MemoriesFetchError(503, 'rooms_unlisted');

/**
 * The quiet Memories "could not load" state (`MemoriesStatus` error: `memories.common.loadError`
 * with `memories.common.retry`) inside `scope` (default the document), now: its Retry button.
 * The copy is read in the test's current language. For a test on fake timers (no `findBy`).
 */
export function cannotRead(scope?: HTMLElement): HTMLElement {
    const alert = (scope ? within(scope) : screen).getByRole('alert');
    expect(alert).toHaveTextContent(i18n.t('memories.common.loadError'));
    return within(alert).getByRole('button', { name: i18n.t('memories.common.retry') });
}

/** {@link cannotRead} once it shows (real timers). */
export function findCannotRead(scope?: HTMLElement): Promise<HTMLElement> {
    return waitFor(() => cannotRead(scope));
}
