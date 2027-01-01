import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from '../../i18n';
import { logDialogLoad } from '../../design/dialog/dialogLog';
import { useClosesToTray } from '../appSettingsStore';
import { formatBytes } from '../../utils/formatBytes';

export interface BeforeYouStartProps {
    /** The chosen output folder, whose drive the free space is read for; null when none. */
    folder: string | null;
    /** `setup`: every point, before the first sync. `sync`: the short form, while it runs. */
    variant: 'setup' | 'sync';
    /** `setup`: a group is signed in, so a sync follows and the blog backup waits for it. Without one the backup starts at once. */
    signedIn?: boolean;
    /** `sync`: leave out what closing the window does, as the media notice already says it. */
    omitWindow?: boolean;
}

/**
 * Free bytes on the drive of `folder`; null while it is asked for, when the drive cannot be read
 * or has nothing free, and when the request fails or is refused. Never the figure of another folder.
 */
function useFreeSpace(folder: string | null): number | null {
    const [read, setRead] = useState<{ folder: string; free: number } | null>(null);
    useEffect(() => {
        if (!folder) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const res = await fetch(`/api/settings/free-space?path=${encodeURIComponent(folder)}`, { cache: 'no-store', signal: controller.signal });
                if (!res.ok) {
                    if (!controller.signal.aborted) logDialogLoad('setup_free_space', 'error', undefined, 'failed');
                    return;
                }
                const free = (await res.json() as { free_bytes?: unknown } | null)?.free_bytes;
                if (controller.signal.aborted) return;
                if (typeof free === 'number' && free > 0) setRead({ folder, free });
            } catch {
                if (!controller.signal.aborted) logDialogLoad('setup_free_space', 'error', undefined, 'unreachable');
            }
        })();
        return () => controller.abort();
    }, [folder]);
    return read !== null && read.folder === folder ? read.free : null;
}

/**
 * What to expect of the first sync, as a quiet list: that it takes a while, what makes it longer,
 * what closing the window does (by the close-to-tray setting), that it resumes, and what it does with the disk. It states no
 * duration and no needed size, as nobody has measured one; the only figure is the free space of
 * the chosen drive, left out (its sentence stays) while it is not known.
 */
export const BeforeYouStart: React.FC<BeforeYouStartProps> = ({ folder, variant, signedIn = true, omitWindow = false }) => {
    const { t, i18n } = useTranslation();
    const titleId = useId();
    const free = useFreeSpace(variant === 'setup' ? folder : null);
    const background = t(useClosesToTray() ? 'setup.before.background' : 'setup.before.backgroundKeepOpen');
    const points = variant === 'sync'
        ? [t('setup.before.takesTime'), ...(omitWindow ? [] : [background])]
        : [
            t('setup.before.takesTime'),
            t(signedIn ? 'setup.before.depends' : 'setup.before.dependsSignedOut'),
            background,
            t('setup.before.resumes'),
            free === null ? t('setup.before.spaceOnly') : t('setup.before.space', { free: formatBytes(free, i18n.language) }),
        ];
    const list = (
        <ul data-testid={`before-you-start-${variant}`} className="flex list-disc flex-col gap-1 pl-5 text-small text-secondary">
            {points.map((text, i) => <li key={i}>{text}</li>)}
        </ul>
    );
    if (variant === 'sync') return list;
    return (
        <section aria-labelledby={titleId} className="flex flex-col gap-2">
            <h3 id={titleId} className="text-small font-semibold text-secondary">{t('setup.before.title')}</h3>
            {list}
        </section>
    );
};
