import { createRef } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import { useAppStore, type FeatureId } from '../../store/appStore';
import { persisted } from '../persistence/persisted';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { ContentArea } from '../layout/ContentArea';
import { BlogReader } from '../../features/blogs/components/BlogReader';
import { CallOverlay } from '../../features/incomingCall/CallOverlay';
import type { IncomingCall } from '../../features/incomingCall/useIncomingCall';
import { useCallShowing } from '../../features/incomingCall/callShowing';
import { RecapEntry } from '../../features/memories/recap/RecapEntry';
import { SearchModal, type SearchModalHandle } from '../../features/search/SearchModal';
import { setTourShowing } from '../../shell/tour/tourShowing';
import { useMessageTranslation } from '../../hooks/useMessageTranslation';
import { useTranscription } from '../../hooks/useTranscription';
import { resetUsageNotes, useUsageStore } from './usageStore';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));
vi.mock('../../features/blogs', () => ({ BlogsFeature: () => <div>pane</div> }));
vi.mock('../../features/memories/MemoriesFeature', () => ({ MemoriesFeature: () => <div>pane</div> }));

/** What the page told the backend about use. */
let told: unknown[];

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    told = [];
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== '/api/usage-notes/use') return new Response('{}', { status: 404 });
        told.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
    }));
    vi.spyOn(persisted, 'getTranslations').mockResolvedValue({});
    vi.spyOn(persisted, 'putTranslations').mockResolvedValue(undefined);
    useAppStore.setState({
        activeService: 'hinatazaka46', selectedServices: ['hinatazaka46'], translationEnabled: true, translationTargetLanguage: 'en',
    });
    useUsageStore.setState({ status: { available: true, on: true, invite: false, forgetWaiting: false, unreadable: false } });
});
afterEach(() => {
    act(() => resetUsageNotes());
    useAppStore.setState({ translationEnabled: false, translationTargetLanguage: null, activeFeatures: {} });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const showArea = async (feature: FeatureId) => {
    useAppStore.setState({ activeFeatures: { hinatazaka46: feature } });
    render(<ContentArea service="hinatazaka46" messagesContent={<div>pane</div>} />);
    await screen.findByText('pane');
};

const showPost = () => render(
    <BlogReader
        content={{
            meta: { id: '142', member_name: '春野 ひなた', title: '春の日記 🌸', published_at: '2026-11-03T09:00:00Z', url: '' },
            content: { html: '<p>春が来た🌸</p>' },
            images: [],
        }}
        member={{ id: '9901', name: '春野 ひなた' }}
        blog={{ id: '142', title: '春の日記 🌸', published_at: '2026-11-03T09:00:00Z', url: '', thumbnail: null, cached: true }}
        memberBlogs={[]}
        currentIndex={-1}
        loading={false}
        error={null}
        onBack={vi.fn()}
        onRetry={vi.fn()}
        onNavigate={vi.fn()}
        onMemberClick={vi.fn()}
        serviceId="hinatazaka46"
    />,
);

describe('what is on screen is noted', () => {
    it.each<[string, string, () => void | Promise<void>]>([
        ['the chats', 'chats', () => showArea('messages')],
        ['the blogs', 'blogs', () => showArea('blogs')],
        ['Memories', 'memories', () => showArea('memories')],
        ['the recap', 'recap', () => { render(<RecapEntry service="hinatazaka46" year={2026} years={null} onBack={() => {}} />); }],
    ])('%s: %s', async (_name, feature, show) => {
        await show();
        await waitFor(() => expect(told).toEqual([{ feature }]));
    });
});

describe('what is asked for is noted, not that it could be', () => {
    it.each<[string, string, () => () => void | Promise<void>]>([
        ['the search', 'search', () => {
            const ref = createRef<SearchModalHandle>();
            render(<SearchModal ref={ref} />);
            return () => ref.current!.open();
        }],
        ['a blog post in translation', 'translation', () => {
            showPost();
            return () => { fireEvent.click(screen.getByRole('button', { name: 'Translate' })); };
        }],
        ['a message in translation', 'translation', () => {
            const { result } = renderHook(() => useMessageTranslation({
                service: 'hinatazaka46', messageId: 500, memberPath: '日向坂46/messages/34 x/58 x', targetLanguage: 'en',
            }));
            return () => result.current.trigger();
        }],
        ['a message translated again', 'translation', () => {
            const { result } = renderHook(() => useMessageTranslation({
                service: 'hinatazaka46', messageId: 500, memberPath: '日向坂46/messages/34 x/58 x', targetLanguage: 'en',
            }));
            return () => result.current.retrigger();
        }],
        ['a transcription', 'transcription', () => {
            const { result } = renderHook(() => useTranscription('hinatazaka46', 7, 'room/member'));
            return () => result.current.trigger();
        }],
    ])('%s: %s', async (_name, feature, mount) => {
        const use = mount();
        await act(async () => {});
        expect(told).toEqual([]);
        await act(async () => { await use(); });
        await waitFor(() => expect(told).toEqual([{ feature }]));
    });
});

describe('what the feature tour opens is not noted', () => {
    afterEach(() => act(() => setTourShowing(false)));

    it('the search', async () => {
        const ref = createRef<SearchModalHandle>();
        render(<SearchModal ref={ref} />);
        setTourShowing(true);
        await act(async () => ref.current!.open({ filtersExpanded: true }));
        act(() => ref.current!.close());
        expect(told).toEqual([]);
        setTourShowing(false);
        await act(async () => ref.current!.open());
        expect(told).toEqual([{ feature: 'search' }]);
    });

    it('the chats, until the tour is over and they are still on screen', async () => {
        setTourShowing(true);
        await showArea('messages');
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(told).toEqual([]);
        act(() => setTourShowing(false));
        expect(told).toEqual([{ feature: 'chats' }]);
    });
});

it('a page that crashed is noted, and its fallback still shows', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom = () => { throw new TypeError('boom'); };
    render(<ErrorBoundary onReportIssue={vi.fn()}><Boom /></ErrorBoundary>);
    expect(screen.getByRole('heading', { name: i18n.t('errorBoundary.title') })).toBeInTheDocument();
    expect(told).toEqual([{ problem: 'page_crash' }]);
});

it('the call overlay says that a call is on screen, from the ringing until it is gone', () => {
    const Probe = () => <output>{String(useCallShowing())}</output>;
    const call = (phase: IncomingCall['phase']): IncomingCall => ({
        phase,
        message: phase === 'idle' ? null : { id: 10, timestamp: '2026-11-01T10:00:00Z', type: 'voice', is_favorite: false, content: null },
        name: '空野 ひかり', photoUrl: '/img/phone.jpg', audioUrl: '/a.m4a', talkStartedAt: null,
        answer: vi.fn(), decline: vi.fn(), hangUp: vi.fn(), onPlaybackEnded: vi.fn(), onPlaybackError: vi.fn(),
    });
    const page = (overlay: IncomingCall | null) => (
        <><Probe />{overlay && <CallOverlay call={overlay} answerStyle="solid" groupLabel="日向坂46" />}</>
    );
    const says = () => screen.getByText(/^(true|false)$/).textContent;
    const { rerender } = render(page(call('idle')));
    expect(says()).toBe('false');
    rerender(page(call('ringing')));
    expect(says()).toBe('true');
    rerender(page(call('idle')));
    expect(says()).toBe('false');
    rerender(page(call('ringing')));
    rerender(page(null)); // The chat was left while it rang.
    expect(says()).toBe('false');
});
