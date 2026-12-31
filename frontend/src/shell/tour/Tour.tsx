import React from 'react';
import { Spotlight } from '../../design/tour';
import { useTranslation } from '../../i18n';
import type { useTour } from './useTour';

/** The step on show of a running tour, with its translated copy; nothing while no tour runs. */
export const Tour: React.FC<{ tour: ReturnType<typeof useTour> }> = ({ tour }) => {
    const { t } = useTranslation();
    const { step } = tour;
    if (!step) return null;
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    const last = step.index + 1 === step.total;
    return (
        <Spotlight
            target={step.target}
            title={t(`tour.${step.id}.title`)}
            body={t(step.id === 'search' && isMac ? 'tour.search.bodyMac' : `tour.${step.id}.body`)}
            stepLabel={t('tour.progress', { n: step.index + 1, total: step.total })}
            nextLabel={t(last ? 'tour.start' : 'tour.next')}
            backLabel={step.index === 0 ? null : t('tour.back')}
            skipLabel={t('tour.skip')}
            onNext={tour.next}
            onBack={tour.back}
            onSkip={tour.skip}
        />
    );
};
