import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Spotlight } from '../../design/tour';
import { getAvailableFeatures, inRailOrder } from '../../config/features';
import { useTranslation } from '../../i18n';
import { useAppStore } from '../../store/appStore';
import type { useTour } from './useTour';

/** The step on show of a running tour, with its translated copy; nothing while no tour runs. */
export const Tour: React.FC<{ tour: ReturnType<typeof useTour> }> = ({ tour }) => {
    const { t } = useTranslation();
    const { step } = tour;
    const service = useAppStore((s) => s.activeService);
    const featureOrder = useAppStore(useShallow((s) => s.getFeatureOrder(s.activeService ?? '')));
    if (!step) return null;
    const isMac = navigator.platform.toUpperCase().includes('MAC');
    const copy = () => {
        if (step.id === 'features') {
            // The group's own features, named and ordered as on its rail.
            const features = inRailOrder(getAvailableFeatures(service ?? ''), featureOrder);
            return {
                title: features.map((f) => t(f.labelKey)).join(t('tour.listJoin')),
                body: t(features.some((f) => f.id === 'memories') ? 'tour.features.body' : 'tour.features.bodyPlain'),
            };
        }
        return {
            title: t(`tour.${step.id}.title`),
            body: t(step.id === 'search' && isMac ? 'tour.search.bodyMac' : `tour.${step.id}.body`),
        };
    };
    const last = step.index + 1 === step.total;
    return (
        <Spotlight
            target={step.target}
            {...copy()}
            stepLabel={t('tour.progress', { n: step.index + 1, total: step.total })}
            nextLabel={t(last ? 'tour.start' : 'tour.next')}
            backLabel={step.index === 0 ? null : t('tour.back')}
            skipLabel={t('tour.skip')}
            busy={tour.waiting}
            onNext={tour.next}
            onBack={tour.back}
            onSkip={tour.skip}
        />
    );
};
