/**
 * The wait while one member's recap is built (spec §6.5). The backend may hold the request up to
 * 12 s while her photos are looked through (`recap.FACE_WAIT_S` in the backend); nothing tells the
 * page how far it has come, so the copy says only what every build does: it chooses photos. Timing
 * is the design system's (`motion.loading`): nothing for 200 ms, then this label on screen, a slow
 * line from 3 s, and from 10 s why plus a way back to the list (Back aborts the request; `ui_wait`
 * logs it). `stage` fixes the stage for previews (the gallery) and tests.
 */
import React from 'react';
import { useTranslation } from '../../../i18n';
import { StatusBlock } from '../../../design/primitives';
import type { LoadingStage } from '../../../design/loading';

/** `ui_wait` surface of the member wait (the overview keeps `memories_recap`). */
export const RECAP_PREPARING_SURFACE = 'memories_recap_member';

export interface RecapPreparingProps {
    /** Back to the member list, offered from the very-slow stage. */
    onCancel?: () => void;
    /** A fixed stage (no clock, no breadcrumb): previews and tests. */
    stage?: LoadingStage;
}

export const RecapPreparing: React.FC<RecapPreparingProps> = ({ onCancel, stage }) => {
    const { t } = useTranslation();
    return (
        <StatusBlock
            kind="loading"
            surface={RECAP_PREPARING_SURFACE}
            variant="pane"
            label={t('recap.entry.preparing')}
            labelVisibility="always"
            slowHint={t('recap.entry.preparingSlow')}
            verySlowHint={t('recap.entry.preparingVerySlow')}
            onCancel={onCancel}
            cancelLabel={t('recap.entry.back')}
            stage={stage}
        />
    );
};
