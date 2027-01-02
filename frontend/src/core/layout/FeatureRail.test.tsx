import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { FeatureRail } from './FeatureRail';

const auth = vi.hoisted(() => ({ connected: true, renewing: false, lost: false }));
vi.mock('../../shell/hooks/useAuth', () => ({
    useAuth: () => ({
        isServiceConnected: () => auth.connected,
        isServiceRenewing: () => auth.renewing,
        checkAuth: vi.fn(),
        isServiceDisconnected: () => auth.lost,
    }),
}));
vi.mock('../../shell/components/LoginModal', () => ({
    LoginModal: ({ featureId, onReport }: { featureId: string; onReport?: () => void }) => (
        <div data-testid="login">{featureId}<button aria-label="report" onClick={onReport} /></div>
    ),
}));

/** What `/api/content/groups` finds on disk for a service. */
const onDisk = (answer: () => Response) => server.use(http.get('/api/content/groups', answer));
beforeEach(() => { Object.assign(auth, { connected: true, renewing: false, lost: false }); });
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

    it('marks its entries for the tour, not the nav, which fills the window\'s height', () => {
        const { container } = render(<FeatureRail service="hinatazaka46" />);
        expect(screen.getByRole('navigation', { name: 'Features' })).not.toHaveAttribute('data-tour');
        const [entries, ...more] = container.querySelectorAll('[data-tour="features"]');
        expect(more).toEqual([]);
        expect(entries.children).toHaveLength(3);
        expect([...entries.children].every((el) => el.tagName === 'BUTTON')).toBe(true);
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

    it('opens messages without a login modal when the login has expired', async () => {
        auth.connected = false;
        auth.lost = true;
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('messages');
        expect(screen.queryByTestId('login')).toBeNull();
    });

    it('opens messages that are on disk for a group that reads as never signed in', async () => {
        auth.connected = false;
        onDisk(() => HttpResponse.json({ groups: [{ id: '1', name: '架空の部屋🌸' }], last_sync: {} }));
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        await waitFor(() => expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('messages'));
        expect(screen.queryByTestId('login')).toBeNull();
    });

    it.each<[string, () => Response]>([
        ['nothing is on disk', () => HttpResponse.json({ groups: [], last_sync: {} })],
        ['the disk cannot be read', () => new HttpResponse(null, { status: 500 })],
    ])('opens the login modal for messages when not connected and %s', async (_name, answer) => {
        auth.connected = false;
        onDisk(answer);
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(await screen.findByTestId('login')).toHaveTextContent('messages');
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('blogs');
    });

    it.each([['expired', true], ['never signed in', false]])('a click on Messages that is already open signs in: %s', async (_name, lost) => {
        auth.connected = false;
        auth.lost = lost;
        onDisk(() => HttpResponse.json({ groups: [{ id: '1', name: '架空の部屋🌸' }], last_sync: {} }));
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'messages' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(await screen.findByTestId('login')).toHaveTextContent('messages');
    });

    it('opens a paid feature without a login modal while the sign-in is renewing', async () => {
        auth.connected = false;
        auth.renewing = true;
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        expect(screen.queryByTestId('login')).toBeNull();
        expect(useAppStore.getState().getActiveFeature('hinatazaka46')).toBe('messages');
    });

    it('hands the way to report to its login dialog', async () => {
        auth.connected = false;
        onDisk(() => HttpResponse.json({ groups: [], last_sync: {} }));
        useAppStore.setState({ activeFeatures: { hinatazaka46: 'blogs' } });
        const onReportIssue = vi.fn();
        render(<FeatureRail service="hinatazaka46" onReportIssue={onReportIssue} />);
        await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
        await userEvent.click(await screen.findByRole('button', { name: 'report' }));
        expect(onReportIssue).toHaveBeenCalledOnce();
    });

    it('resets the blog view when blogs is clicked', async () => {
        const triggerBlogViewReset = vi.fn();
        useAppStore.setState({ triggerBlogViewReset });
        render(<FeatureRail service="hinatazaka46" />);
        await userEvent.click(screen.getByRole('button', { name: 'Blogs' }));
        expect(triggerBlogViewReset).toHaveBeenCalledOnce();
    });
});
