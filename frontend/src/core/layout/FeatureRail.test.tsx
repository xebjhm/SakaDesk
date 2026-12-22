import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { FeatureRail } from './FeatureRail';

const auth = vi.hoisted(() => ({ connected: true, renewing: false }));
vi.mock('../../shell/hooks/useAuth', () => ({
    useAuth: () => ({
        isServiceConnected: () => auth.connected,
        isServiceRenewing: () => auth.renewing,
        checkAuth: vi.fn(),
        isServiceDisconnected: () => false,
    }),
}));
vi.mock('../../shell/components/LoginModal', () => ({
    LoginModal: ({ featureId }: { featureId: string }) => <div data-testid="login">{featureId}</div>,
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('FeatureRail', () => {
    it('shows icon + translated label entries and marks the active one', async () => {
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'messages' } });
        const { container } = render(<FeatureRail service="hinatazaka46" />);
        expect(screen.getByRole('button', { name: 'Messages' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('button', { name: 'Blogs' })).not.toHaveAttribute('aria-current');
        expect(container.querySelector('[style]:not([role="tooltip"])')).toBeNull(); // no inline group colour (tooltips carry only a z-index)
        await userEvent.click(screen.getByRole('button', { name: 'Blogs' }));
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('blogs');
    });

    it('is icon-only and does not clip its tooltips', () => {
        const { container } = render(<FeatureRail service="hinatazaka46" />);
        const nav = screen.getByRole('navigation', { name: 'Features' });
        expect(nav).toHaveClass('w-12');
        expect(nav.className).not.toMatch(/overflow/);
        expect(container.querySelectorAll('[role="tooltip"]')).toHaveLength(3);
    });

    it('shows a Memories item for every service', () => {
        for (const service of ['hinatazaka46', 'sakurazaka46', 'nogizaka46', 'yodel']) {
            const { unmount } = render(<FeatureRail service={service} />);
            expect(screen.getByRole('button', { name: 'Memories' })).toBeInTheDocument();
            unmount();
        }
    });

    it('is a labelled nav', () => {
        render(<FeatureRail service="hinatazaka46" />);
        expect(screen.getByRole('navigation', { name: 'Features' })).toBeInTheDocument();
    });

    it('opens the login modal for a paid feature when not connected', async () => {
        auth.connected = false;
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(screen.getByTestId('login')).toHaveTextContent('messages');
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('blogs');
        auth.connected = true;
    });

    it('opens a paid feature without a login modal while the sign-in is renewing', async () => {
        auth.connected = false;
        auth.renewing = true;
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(screen.queryByTestId('login')).toBeNull();
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('messages');
        auth.connected = true;
        auth.renewing = false;
    });

    it('resets the blog view when blogs is clicked', async () => {
        const triggerBlogViewReset = vi.fn();
        useAppStore.setState({ triggerBlogViewReset });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Blogs' }));
        expect(triggerBlogViewReset).toHaveBeenCalledOnce();
    });
});
