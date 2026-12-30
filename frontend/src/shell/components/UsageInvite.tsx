import { useEffect, useId, useRef } from 'react';
import { BrandScope } from '../../design/brandScope';
import { Button, announce } from '../../design/primitives';
import { useAnyDialogOpen } from '../../design/dialog/useAnyDialogOpen';
import { useTranslation } from '../../i18n';
import { Z_INDEX } from '../../constants/zIndex';
import { useCallShowing } from '../../features/incomingCall/callShowing';
import { answerInvite, useUsageStore } from '../../core/usage/usageStore';

/**
 * The one invitation to app usage notes: a quiet card beside the rails, above the row of floating
 * controls at the bottom, while the backend says it is due. It lives in #root and is hidden, still
 * mounted, while a dialog (the terms too), a call or another message (`held`) is on screen, so that
 * focus can return to it; menus lie above it. Either button moves focus to the page's main content
 * (where a dialog opened from here returns it) and answers it for good: "See what would be sent" opens the
 * Privacy tab, where the choice stays open, and does not leave a reminder behind.
 */
export function UsageInvite({ onSee, held = false }: { onSee: () => void; held?: boolean }) {
    const { t } = useTranslation();
    const due = useUsageStore((s) => !!s.status && s.status.available && s.status.invite && !s.status.on && !s.inviteAnswered);
    const dialogOpen = useAnyDialogOpen();
    const callShowing = useCallShowing();
    const titleId = useId();
    const announced = useRef(false);
    const shown = due && !held && !dialogOpen && !callShowing;
    const title = t('usage.inviteTitle');
    const body = t('usage.inviteBody');
    // Once, not each time it comes back from behind a dialog.
    useEffect(() => {
        if (!shown || announced.current) return;
        announced.current = true;
        announce(`${title} ${body}`);
    }, [shown, title, body]);
    if (!due) return null;
    const answer = () => {
        document.getElementById('sd-main')?.focus({ preventScroll: true });
        answerInvite();
    };
    return (
        <div hidden={!shown} style={{ zIndex: Z_INDEX.DROPDOWN }} className="fixed bottom-20 left-32">
            <BrandScope className="max-w-sm">
                <section
                    data-testid="usage-invite"
                    aria-labelledby={titleId}
                    className="flex flex-col gap-3 rounded-card bg-card p-4 shadow-card animate-reveal motion-reduce:animate-none"
                >
                    <h2 id={titleId} className="text-body font-semibold text-primary">{title}</h2>
                    <p className="phrase-break text-pretty text-small text-secondary">{body}</p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="secondary" size="sm" onClick={answer}>{t('usage.inviteLater')}</Button>
                        <Button variant="secondary" size="sm" onClick={() => { answer(); onSee(); }}>{t('usage.inviteSee')}</Button>
                    </div>
                </section>
            </BrandScope>
        </div>
    );
}
