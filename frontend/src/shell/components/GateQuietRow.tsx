import React from 'react';
import { useTranslation } from '../../i18n';
import { Button } from '../../design/primitives';

/** `busy`: asked to quit, the app is closing. `unavailable`: it did not close. */
export type QuitState = 'idle' | 'busy' | 'unavailable';

/**
 * The quiet last row of a screen that cannot be closed (the first sync, the missing folder): Quit,
 * after the actions passed as children. The line below it shows `hint`, or how to close the app
 * when Quit did not work.
 */
export const GateQuietRow: React.FC<{ quit: QuitState; onQuit: () => void; hint?: string; children?: React.ReactNode }> = ({ quit, onQuit, hint, children }) => {
    const { t } = useTranslation();
    return (
        <div className="flex flex-col gap-1 border-t border-subtle pt-3">
            <div data-testid="sync-gate-quiet" className="flex flex-wrap items-center justify-end gap-2">
                {children}
                <Button variant="ghost" size="sm" loading={quit === 'busy'} onClick={onQuit}>{t('sync.gate.quit')}</Button>
            </div>
            <p aria-live="polite" className="text-right text-caption text-secondary">
                {quit === 'unavailable' ? t('sync.gate.quitUnavailable') : hint}
            </p>
        </div>
    );
};
