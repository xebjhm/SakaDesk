import { useRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../__tests__/mocks/server';
import { SERVICE_FEATURES } from '../../config/features';
import { SearchModal, type SearchModalHandle } from '../../features/search/SearchModal';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { Tour } from './Tour';
import type { TourStepId } from './steps';
import { anchor, stubVisibility } from './tourFixtures';
import { useTour } from './useTour';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('./tourMarks', () => ({ markTourSeen: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });
afterEach(() => {
    vi.restoreAllMocks();
    delete SERVICE_FEATURES.plain;
    act(() => useAppStore.setState({ activeService: null, featureOrders: {} }));
});

const handlers = { start: vi.fn(), next: vi.fn(), back: vi.fn(), skip: vi.fn(), giveWay: vi.fn(), waiting: false };
const at = (id: TourStepId, index: number, total: number) => ({ active: true, ...handlers, step: { id, target: null, index, total } });
const buttons = () => screen.getAllByRole('button').map((b) => b.textContent);

describe('Tour', () => {
    it('renders nothing without a step', () => {
        render(<Tour tour={{ active: false, step: null, ...handlers }} />);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('shows the first step without Back', () => {
        render(<Tour tour={at('welcome', 0, 9)} />);
        const card = screen.getByRole('dialog', { name: 'A quick look around' });
        expect(card).toHaveTextContent('1 / 9');
        expect(card).toHaveTextContent('You can watch it again from Settings whenever you like.');
        expect(buttons()).toEqual(['Skip', 'Next']);
    });

    it('has Back in between and Start on the last step', () => {
        const { rerender } = render(<Tour tour={at('sync', 7, 9)} />);
        expect(buttons()).toEqual(['Skip', 'Back', 'Next']);
        rerender(<Tour tour={at('settings', 8, 9)} />);
        expect(screen.getByRole('dialog')).toHaveTextContent('9 / 9');
        expect(buttons()).toEqual(['Skip', 'Back', 'Start']);
    });

    it.each([
        ['hinatazaka46', undefined, 'Messages, Blogs, Memories'],
        ['hinatazaka46', ['blogs', 'messages', 'memories'] as const, 'Blogs, Messages, Memories'],
        ['yodel', undefined, 'Messages, Memories'],
    ])('names the features of %s as its rail does (order %s)', (service, order, title) => {
        useAppStore.setState({ activeService: service, featureOrders: order ? { [service]: [...order] } : {} });
        render(<Tour tour={at('features', 2, 9)} />);
        expect(screen.getByRole('dialog', { name: title })).toHaveAccessibleDescription(
            'Each group keeps its things in these places. Memories gathers what you have kept so far.',
        );
    });

    it('does not speak of Memories for a group without them', () => {
        SERVICE_FEATURES.plain = ['messages'];
        useAppStore.setState({ activeService: 'plain' });
        render(<Tour tour={at('features', 2, 9)} />);
        expect(screen.getByRole('dialog', { name: 'Messages' })).toHaveAccessibleDescription('Each group keeps its things in these places.');
    });

    it.each([['Win32', 'Ctrl+K'], ['MacIntel', '\u2318K']])('names the search keys of %s', (platform, keys) => {
        vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
        render(<Tour tour={at('search', 3, 9)} />);
        expect(screen.getByRole('dialog')).toHaveTextContent(`${keys} opens it from anywhere.`);
    });
});

describe('Tour with the real search dialog', () => {
    let restoreRect: () => void;
    beforeEach(() => {
        stubVisibility();
        const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40));
        restoreRect = () => spy.mockRestore();
        server.use(
            http.get('/api/search/status', () => HttpResponse.json({ is_building: false })),
            http.get('/api/search/members', () => HttpResponse.json({ members: [] })),
        );
    });
    afterEach(() => { restoreRect(); document.querySelectorAll('body > [data-tour]').forEach((el) => el.remove()); });

    it('keeps the focus on the card while search is open, and gives it to the page at the end', async () => {
        const Harness = () => {
            const search = useRef<SearchModalHandle>(null!);
            const tour = useTour({
                search: { open: (o) => search.current.open(o), close: () => search.current.close(), isOpen: false },
                activeService: null, getFeature: () => 'blogs', setFeature: vi.fn(), interrupted: false,
            });
            return (
                <>
                    <main id="sd-main" tabIndex={-1}><button onClick={() => tour.start('replay')}>go</button></main>
                    <SearchModal ref={search} />
                    <Tour tour={tour} />
                </>
            );
        };
        anchor('search');
        anchor('settings');
        render(<Harness />);
        await userEvent.click(screen.getByRole('button', { name: 'go' }));
        await userEvent.keyboard('{Enter}');
        // groups and features have no anchor here.
        await screen.findByRole('dialog', { name: 'Search' });
        await userEvent.keyboard('{Enter}');
        const card = await screen.findByRole('dialog', { name: 'Narrow it down' });
        expect(screen.getByRole('combobox', { name: /search/i })).toBeInTheDocument();
        expect(card).toContainElement(document.activeElement as HTMLElement);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(document.getElementById('sd-main')).toHaveFocus());
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
