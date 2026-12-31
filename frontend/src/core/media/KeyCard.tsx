import React, { useId } from 'react';
import { useTranslation } from '../../i18n';
import { cn } from '../../utils/classnames';
import { Button } from '../../design/primitives';
import type { KeyCardKind } from '../../shell/tour/tourMarks';

interface KeyCardRow {
    /** Key caps: a literal key (`Esc`), or an i18n key (`keyCard.wheel`) for a mouse action. */
    keys: readonly string[];
    labelKey: string;
}

/** What each viewer's keys do, in the order the card lists them. */
export const KEY_CARD_ROWS: Record<KeyCardKind, readonly KeyCardRow[]> = {
    photo: [
        { keys: ['← →'], labelKey: 'keyCard.otherPhoto' },
        { keys: ['↑ ↓', 'keyCard.wheel'], labelKey: 'keyCard.zoom' },
        { keys: ['keyCard.doubleClick'], labelKey: 'keyCard.zoomToggle' },
        { keys: ['keyCard.drag'], labelKey: 'keyCard.move' },
        { keys: ['Esc'], labelKey: 'keyCard.close' },
    ],
    video: [
        { keys: ['Space'], labelKey: 'keyCard.playPause' },
        { keys: ['↑ ↓'], labelKey: 'keyCard.volume' },
        { keys: ['M'], labelKey: 'keyCard.mute' },
        { keys: ['F'], labelKey: 'keyCard.fullscreen' },
        { keys: ['← →'], labelKey: 'keyCard.otherItem' },
    ],
    voice: [
        { keys: ['Space'], labelKey: 'keyCard.playPause' },
        { keys: ['↑ ↓'], labelKey: 'keyCard.volume' },
        { keys: ['M'], labelKey: 'keyCard.mute' },
        { keys: ['← →'], labelKey: 'keyCard.otherItem' },
    ],
};

interface KeyCardProps {
    kind: KeyCardKind;
    onDismiss: () => void;
}

/**
 * The media viewer's keyboard shortcuts for one kind of media, at the bottom centre of the viewer.
 *
 * Not a dialog: it takes no focus and handles no keys. A click on the card itself does nothing (it
 * neither closes the viewer nor drags the photo); only its "Got it" button acts. It sits higher over a video, whose own control bar is below it.
 */
export const KeyCard: React.FC<KeyCardProps> = ({ kind, onDismiss }) => {
    const { t } = useTranslation();
    const titleId = useId();
    return (
        <div
            role="group"
            aria-labelledby={titleId}
            className={cn(
                'absolute left-1/2 z-10 flex w-max max-w-[90vw] -translate-x-1/2 flex-col gap-3 rounded-lg bg-toast p-4 text-small text-viewer animate-reveal motion-reduce:animate-none',
                kind === 'video' ? 'bottom-48' : 'bottom-14',
            )}
        >
            <div className="flex items-center justify-between gap-6">
                <p id={titleId} className="font-semibold">{t('keyCard.title')}</p>
                <Button variant="overlay" size="sm" className="shrink-0" onClick={onDismiss}>{t('keyCard.gotIt')}</Button>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
                {KEY_CARD_ROWS[kind].map(({ keys, labelKey }) => (
                    <div key={labelKey} className="flex items-center gap-2">
                        <dt className="flex shrink-0 items-center gap-1">
                            {keys.map((key, i) => (
                                <React.Fragment key={key}>
                                    {i > 0 && ' / '}
                                    <kbd className="rounded-pill bg-viewer-control px-2 py-1 font-mono text-caption text-viewer">
                                        {key.startsWith('keyCard.') ? t(key) : key}
                                    </kbd>
                                </React.Fragment>
                            ))}
                        </dt>
                        <dd>{t(labelKey)}</dd>
                    </div>
                ))}
            </dl>
        </div>
    );
};
