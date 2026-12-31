import React, { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { IconButton } from '../../design/primitives';
import { keyCardSeen, markKeyCardSeen, type KeyCardKind } from '../../shell/tour/tourMarks';
import { persisted } from '../persistence/persisted';
import { KeyCard } from './KeyCard';

interface KeyCardControlsProps {
    /** The kind of the item on screen. */
    kind: KeyCardKind;
    /** The viewer holds only this item (see `KeyCard`). */
    single: boolean;
    /** The item is known to have no sound (see `KeyCard`). */
    silent: boolean;
    /** A caption row runs under a photo (see `KeyCard`). */
    captioned?: boolean;
}

/**
 * The keyboard button (left of Close) and the `KeyCard` of a full-window media viewer. Shared by
 * `MediaViewerModal` and the media gallery's own detail view; rendered inside the viewer's dialog.
 *
 * The first item ever shown of a kind brings the card up and marks it as seen, whichever viewer
 * shows it; the button shows or hides the card at any time. Closing the viewer drops an open card.
 */
export const KeyCardControls: React.FC<KeyCardControlsProps> = ({ kind, single, silent, captioned }) => {
    const { t } = useTranslation();
    const buttonRef = useRef<HTMLButtonElement>(null);
    // The kind whose key card is open; it shows only while an item of that kind does.
    const [cardKind, setCardKind] = useState<KeyCardKind | null>(null);
    const cardOpen = cardKind === kind;
    useEffect(() => {
        // A card left open for another kind does not come back with it.
        setCardKind(open => (open === kind ? open : null));
        if (!persisted.prefsReady()) {
            // A mark cannot be told from a missing one yet, and writing one could replace a saved one.
            clientLog('key_card', { phase: 'skipped', kind, reason: 'prefs_not_loaded' });
            return;
        }
        if (keyCardSeen(kind)) return;
        markKeyCardSeen(kind);
        setCardKind(kind);
        clientLog('key_card', { phase: 'shown', kind });
    }, [kind]);

    const focusViewer = () => buttonRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    const dismissCard = () => {
        setCardKind(null);
        clientLog('key_card', { phase: 'dismissed', kind });
    };
    const toggleCard = (e: React.MouseEvent) => {
        if (cardOpen) dismissCard();
        else {
            setCardKind(kind);
            clientLog('key_card', { phase: 'reopened', kind });
        }
        // After a mouse click (detail > 0) the button would keep Space, which the card gives to the player.
        if (e.detail > 0) focusViewer();
    };

    return (
        <>
            <IconButton
                ref={buttonRef}
                variant="overlay"
                className="absolute right-16 top-4 z-10"
                aria-label={t('keyCard.show')}
                title={t('keyCard.show')}
                aria-expanded={cardOpen}
                icon={<Keyboard />}
                onClick={toggleCard}
            />
            {cardOpen && (
                <KeyCard
                    kind={kind}
                    single={single}
                    silent={silent}
                    captioned={captioned}
                    onDismiss={() => {
                        dismissCard();
                        // The pressed button goes away with the card; without focus in the viewer its keys would stop.
                        focusViewer();
                    }}
                />
            )}
        </>
    );
};
