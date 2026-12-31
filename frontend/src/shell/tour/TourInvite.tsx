import React, { useEffect, useId, useRef } from 'react';
import { Z_INDEX } from '../../constants/zIndex';
import { BrandScope } from '../../design/brandScope';
import { useAnyDialogOpen } from '../../design/dialog/useAnyDialogOpen';
import { Button, announce } from '../../design/primitives';
import { useCallShowing } from '../../features/incomingCall/callShowing';
import { useTranslation } from '../../i18n';

/**
 * The one-time invitation to the feature tour, for a user who had the app before it: a quiet card
 * in the place of `UsageInvite` (never both: see `useTourStart`). It lives in #root, blocks nothing, and is
 * hidden, still mounted, while a dialog, a call or another message (`held`) is on screen. Either button moves the focus to
 * the page's main content, as the card goes away.
 */
export const TourInvite: React.FC<{ onAccept: () => void; onDecline: () => void; held?: boolean }> = ({ onAccept, onDecline, held = false }) => {
    const { t } = useTranslation();
    const dialogOpen = useAnyDialogOpen();
    const callShowing = useCallShowing();
    const titleId = useId();
    const announced = useRef(false);
    const shown = !held && !dialogOpen && !callShowing;
    const title = t('tour.invite.title');
    const body = t('tour.invite.body');
    // Once, not each time it comes back from behind a dialog.
    useEffect(() => {
        if (!shown || announced.current) return;
        announced.current = true;
        announce(`${title} ${body}`);
    }, [shown, title, body]);
    const answer = (then: () => void) => {
        document.getElementById('sd-main')?.focus({ preventScroll: true });
        then();
    };
    return (
        <div hidden={!shown} style={{ zIndex: Z_INDEX.DROPDOWN }} className="fixed bottom-20 left-32">
            <BrandScope className="max-w-sm">
                <section
                    data-testid="tour-invite"
                    aria-labelledby={titleId}
                    className="flex flex-col gap-3 rounded-card bg-card p-4 shadow-card animate-reveal motion-reduce:animate-none"
                >
                    <h2 id={titleId} className="text-body font-semibold text-primary">{title}</h2>
                    <p className="phrase-break text-pretty text-small text-secondary">{body}</p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="secondary" size="sm" onClick={() => answer(onDecline)}>{t('tour.invite.decline')}</Button>
                        <Button variant="primary" size="sm" onClick={() => answer(onAccept)}>{t('tour.invite.accept')}</Button>
                    </div>
                </section>
            </BrandScope>
        </div>
    );
};
