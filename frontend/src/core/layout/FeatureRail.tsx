// frontend/src/core/layout/FeatureRail.tsx
import React, { useRef, useState } from 'react';
import { useAppStore, FeatureId } from '../../store/appStore';
import { useShallow } from 'zustand/react/shallow';
import { getAvailableFeatures, inRailOrder, isFeaturePaid } from '../../config/features';
import { useAuth } from '../../shell/hooks/useAuth';
import { LoginModal } from '../../shell/components/LoginModal';
import { RailItem } from '../../design/primitives';
import { useTranslation } from '../../i18n';

export interface FeatureRailProps {
    service: string;
    /** Opens the report dialog; handed to the login dialog. */
    onReportIssue?: () => void;
}

/** Whether messages of `service` are already on disk; false when that cannot be read. */
async function hasMessagesOnDisk(service: string): Promise<boolean> {
    try {
        const res = await fetch(`/api/content/groups?service=${encodeURIComponent(service)}`);
        if (!res.ok) return false;
        const data: unknown = await res.json();
        const groups = Array.isArray(data) ? data : (data as { groups?: unknown } | null)?.groups;
        return Array.isArray(groups) && groups.length > 0;
    } catch {
        return false;
    }
}

/**
 * Feature rail (D-5): icon-only entries (label in a hover tooltip) on the group canvas, in the same level-0 block as
 * the feature's sidebar. The selected entry is a white card (RailItem) with the group accent on
 * its icon and left bar (the pre-D2 colour cues).
 *
 * Messages already on disk never need a sign-in: for a group that is not signed in, Messages opens
 * the login dialog only when there are none, or when it is already the open feature.
 */
export const FeatureRail: React.FC<FeatureRailProps> = ({ service, onReportIssue }) => {
    const { t } = useTranslation();
    const activeFeature = useAppStore((s) => s.getActiveFeature(service));
    const featureOrder = useAppStore(useShallow((s) => s.getFeatureOrder(service)));
    const setActiveFeature = useAppStore((s) => s.setActiveFeature);
    const triggerBlogViewReset = useAppStore((s) => s.triggerBlogViewReset);
    const { isServiceConnected, isServiceRenewing, checkAuth, isServiceDisconnected } = useAuth();
    const [loginModal, setLoginModal] = useState<{ featureId: FeatureId } | null>(null);
    // The newest click, and the group shown: an answer about the disk that comes after either changed is dropped.
    const clickRef = useRef(0);
    const serviceRef = useRef(service);
    serviceRef.current = service;

    const sortedFeatures = inRailOrder(getAvailableFeatures(service), featureOrder);

    const handleFeatureClick = async (featureId: FeatureId) => {
        const click = ++clickRef.current;
        // A paid feature needs a sign-in: not connected and not merely renewing
        // (a renewing sign-in is retried by the backend and needs no login).
        if (isFeaturePaid(featureId) && !isServiceConnected(service) && !isServiceRenewing(service)) {
            // An expired login keeps the way to what it backed up. After a restart such a group
            // can read as never signed in, so the disk decides.
            const readable = featureId === 'messages' && activeFeature !== 'messages'
                && (isServiceDisconnected(service) || await hasMessagesOnDisk(service));
            if (click !== clickRef.current || service !== serviceRef.current) return;
            if (!readable) {
                setLoginModal({ featureId });
                return;
            }
        }

        // If clicking on blogs, trigger a reset to go back to recent posts
        if (featureId === 'blogs') {
            triggerBlogViewReset();
        }
        setActiveFeature(service, featureId);
    };

    const handleLoginSuccess = async () => {
        await checkAuth();
        if (loginModal) {
            // After login, navigate to the feature
            if (loginModal.featureId === 'blogs') {
                triggerBlogViewReset();
            }
            setActiveFeature(service, loginModal.featureId);
        }
        setLoginModal(null);
    };

    return (
        <>
            <nav aria-label={t('featureRail.label')} className="flex w-12 shrink-0 flex-col items-center py-3">
                {/* The nav fills the window's height: the feature tour lights only the entries. */}
                <div data-tour="features" className="flex flex-col items-center gap-1">
                    {sortedFeatures.map(feature => {
                        const Icon = feature.icon;
                        return (
                            <RailItem
                                key={feature.id}
                                icon={<Icon className="h-5 w-5" />}
                                label={t(feature.labelKey)}
                                selected={activeFeature === feature.id}
                                onClick={() => { void handleFeatureClick(feature.id); }}
                            />
                        );
                    })}
                </div>
            </nav>

            {/* Login Modal for paid features */}
            {loginModal && (
                <LoginModal
                    serviceId={service}
                    featureId={loginModal.featureId}
                    onClose={() => setLoginModal(null)}
                    onSuccess={handleLoginSuccess}
                    isDisconnected={isServiceDisconnected(service)}
                    onReport={onReportIssue}
                />
            )}
        </>
    );
};
