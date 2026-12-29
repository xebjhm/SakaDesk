import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Info, X } from 'lucide-react';
import { BrandScope } from '../../design/brandScope';
import { IconButton, LiveRegion } from '../../design/primitives';
import { useTranslation } from '../../i18n';
import { Z_INDEX } from '../../constants/zIndex';
import { useStartupNotices, type StartupNoticeId } from '../hooks/useStartupNotices';

const TEXT_KEY: Record<StartupNoticeId, string> = {
    held: 'startupNotice.preferencesHeld',
    settings: 'startupNotice.settingsSetAside',
    settings_run_only: 'startupNotice.settingsNotKept',
    app_state: 'startupNotice.appStateSetAside',
    app_state_partial: 'startupNotice.appStatePartial',
    app_state_copy_missing: 'startupNotice.appStateCopyMissing',
    app_state_run_only: 'startupNotice.appStateNotKept',
};

/**
 * On the root element while the notice shows: the bottom edge of the fixed frame around the card, in px
 * rounded up. Sheet dialogs built on `Modal` open below it; one that sets its own max height writes it
 * as `min(<value>, 100%)` to stay inside that space (Settings and the blog member dialogs do; the search
 * dialog and the poster picker are the exceptions named in docs/design/DESIGN_SYSTEM.md, "Layering").
 * The frame is measured, not the card: the card enters with a short upward slide, so its own rectangle
 * is not its resting place.
 */
const INSET_PROPERTY = '--sd-notice-inset';

/**
 * One quiet line at the top of the window when something saved could not be read
 * (docs/design/DESIGN_SYSTEM.md, "Layering"). It lives in <body>, above any dialog and outside the
 * inert #root, because the terms and the setup dialogs are what such a start usually shows. While it
 * shows, it publishes the bottom edge of its frame (the card's resting bottom edge) as
 * `--sd-notice-inset`, and sheet dialogs built on `Modal` open below it.
 */
export function StartupNotice() {
    const { t } = useTranslation();
    const { notices, dismiss } = useStartupNotices();
    const frameRef = useRef<HTMLDivElement>(null);
    const showing = notices.length > 0;
    useLayoutEffect(() => {
        const frame = frameRef.current;
        if (!showing || !frame) return undefined;
        const root = document.documentElement;
        const measure = () => root.style.setProperty(INSET_PROPERTY, `${Math.ceil(frame.getBoundingClientRect().bottom)}px`);
        measure();
        window.addEventListener('resize', measure);
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
        observer?.observe(frame);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', measure);
            root.style.removeProperty(INSET_PROPERTY);
        };
    }, [showing]);
    if (!showing) return null;
    const lines = notices.map((id) => ({ id, text: t(TEXT_KEY[id]) }));
    return createPortal(
        <div ref={frameRef} style={{ zIndex: Z_INDEX.TOAST }} className="pointer-events-none fixed inset-x-0 top-4 flex justify-center px-4">
            <LiveRegion message={lines.map(({ text }) => text).join(' ')} />
            <BrandScope className="pointer-events-auto max-w-lg">
                <div
                    data-testid="startup-notice"
                    className="flex items-start gap-3 rounded-card bg-card p-4 shadow-card animate-reveal motion-reduce:animate-none"
                >
                    <Info aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                        {lines.map(({ id, text }) => (
                            <p key={id} className="text-small text-secondary">{text}</p>
                        ))}
                    </div>
                    <IconButton size="sm" variant="ghost" aria-label={t('common.dismiss')} icon={<X />} onClick={dismiss} />
                </div>
            </BrandScope>
        </div>,
        document.body,
    );
}
