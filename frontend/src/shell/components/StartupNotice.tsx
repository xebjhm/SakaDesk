import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Info, X } from 'lucide-react';
import { BrandScope } from '../../design/brandScope';
import { IconButton, LiveRegion } from '../../design/primitives';
import { useTranslation } from '../../i18n';
import { Z_INDEX } from '../../constants/zIndex';
import { NOTICE_INSET_PROPERTY } from '../../design/noticeInset';
import { useStartupNotices, type StartupNoticeId } from '../hooks/useStartupNotices';

const TEXT_KEY: Record<StartupNoticeId, string> = {
    held: 'startupNotice.preferencesHeld',
    settings: 'startupNotice.settingsSetAside',
    settings_run_only: 'startupNotice.settingsNotKept',
    app_state: 'startupNotice.appStateSetAside',
    app_state_partial: 'startupNotice.appStatePartial',
    app_state_copy_missing: 'startupNotice.appStateCopyMissing',
    app_state_run_only: 'startupNotice.appStateNotKept',
    sign_in_run_only: 'login.keptForThisRun',
};

/**
 * One quiet card at the top of the window, with a line for each thing `useStartupNotices` lists:
 * something saved could not be read, or a sign-in is held for this run only
 * (docs/design/DESIGN_SYSTEM.md, "Layering"). The lines are handed to the polite announcer
 * (`LiveRegion`) whenever the text shown changes. It lives in <body>, above any dialog and outside
 * the inert #root, because a start where something could not be read usually shows the terms or
 * the setup dialog. While it shows, it publishes the bottom edge of its frame (the card's resting
 * bottom edge) as `--sd-notice-inset`, and sheet dialogs built on `Modal` and the welcome page
 * open below it.
 * The frame is measured, not the card: the card enters with a short upward slide, so its own rectangle
 * is not its resting place.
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
        const measure = () => root.style.setProperty(NOTICE_INSET_PROPERTY, `${Math.ceil(frame.getBoundingClientRect().bottom)}px`);
        measure();
        window.addEventListener('resize', measure);
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
        observer?.observe(frame);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', measure);
            root.style.removeProperty(NOTICE_INSET_PROPERTY);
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
