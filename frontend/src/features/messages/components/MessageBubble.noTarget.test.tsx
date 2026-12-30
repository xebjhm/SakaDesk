import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { useAppStore } from '../../../store/appStore';
import { __resetTranslationHiddenLogForTests } from '../../../hooks/useTranslationTarget';
import { clientLog } from '../../../utils/clientLog';
import type { Message } from '../../../types';
import { MessageBubble } from './MessageBubble';

vi.mock('../../../utils/clientLog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../utils/clientLog')>()),
    clientLog: vi.fn(),
}));

const message: Message = { id: 5, timestamp: '2024-01-15T09:00:00Z', type: 'text', content: 'おはよう 🌸', is_favorite: false };
let bodies: Record<string, unknown>[] = [];
let stored: Record<string, string> = {};
let reads = 0;

const bubble = (id: number, over: Partial<ComponentProps<typeof MessageBubble>> = {}) => (
    <MessageBubble message={{ ...message, id }} member_name="空野 ひかり" service="hinatazaka46" memberPath="日向坂46/messages/1 空野/1 空野" {...over} />
);
/** Every control named Translate: the button of an untranslated bubble and the toggle of a translated one. */
const translateControls = () => screen.queryAllByRole('button', { name: i18n.t('translation.translate') });
const rerunButton = () => screen.queryByRole('button', { name: i18n.t('translation.rerun') });
const hiddenLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'translation_hidden');
/** Longer than the 50 ms window the bubbles' cache lookups are batched in. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)); });

describe('MessageBubble with no translation target', () => {
    beforeEach(async () => {
        bodies = [];
        stored = {};
        reads = 0;
        __resetTranslationHiddenLogForTests();
        vi.mocked(clientLog).mockClear();
        server.use(
            http.get('/api/app-state/translations', ({ request }) => {
                reads += 1;
                const keys = new URL(request.url).searchParams.get('keys')!.split(',');
                return HttpResponse.json(Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, stored[k]])));
            }),
            http.patch('/api/app-state/translations', () => HttpResponse.json({})),
            http.post('/api/translation/translate', async ({ request }) => {
                bodies.push(await request.json() as Record<string, unknown>);
                return HttpResponse.json({ ok: true, translation: '早安 🌸' });
            }),
        );
        await i18n.changeLanguage('ja');
        useAppStore.setState({ translationEnabled: true, translationTargetLanguage: null });
    });
    afterEach(async () => {
        // The bubbles are still mounted here.
        await act(async () => {
            useAppStore.setState({ translationEnabled: false, translationTargetLanguage: null });
            await i18n.changeLanguage('en');
        });
    });

    it('under a Japanese interface with no language chosen: no Translate button, no stored translation, nothing read or sent', async () => {
        stored['translation:message:hinatazaka46:71:en'] = 'Good morning 🌸';
        render(<>{bubble(71)}{bubble(72)}</>);
        await settle();
        expect(translateControls()).toEqual([]);
        expect(rerunButton()).toBeNull();
        expect(screen.queryByText('Good morning 🌸')).toBeNull();
        expect(reads).toBe(0);
        expect(bodies).toEqual([]);
    });

    it('a language chosen in Settings brings the button back, and is the one asked for', async () => {
        render(bubble(73));
        await settle();
        expect(translateControls()).toEqual([]);

        act(() => { useAppStore.setState({ translationTargetLanguage: 'zh-TW' }); });
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('translation.translate') }));
        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(bodies[0]).toMatchObject({ message_id: 73, target_language: 'zh-TW' });
        await waitFor(() => expect(rerunButton()).not.toBeNull());
    });

    it('a translation stored in the chosen language shows again once that language is chosen, and nothing is sent', async () => {
        stored['translation:message:hinatazaka46:74:en'] = 'Good morning 🌸';
        render(bubble(74));
        await settle();
        expect(translateControls()).toEqual([]);

        act(() => { useAppStore.setState({ translationTargetLanguage: 'en' }); });
        await userEvent.click(await screen.findByRole('button', { name: i18n.t('translation.translate'), expanded: false }));
        expect(screen.getByText('Good morning 🌸')).toHaveAttribute('lang', 'en');
        expect(bodies).toEqual([]);
    });

    it('a change to a Japanese interface takes the stored translation and the button away, and the change back shows them again', async () => {
        await i18n.changeLanguage('en');
        stored['translation:message:hinatazaka46:75:en'] = 'Good morning 🌸';
        render(<>{bubble(75)}{bubble(76)}</>);
        await waitFor(() => expect(rerunButton()).not.toBeNull());
        expect(translateControls()).toHaveLength(2);

        await act(async () => { await i18n.changeLanguage('ja'); });
        expect(translateControls()).toEqual([]);
        expect(rerunButton()).toBeNull();

        await act(async () => { await i18n.changeLanguage('en'); });
        await waitFor(() => expect(rerunButton()).not.toBeNull());
        expect(translateControls()).toHaveLength(2);
        expect(bodies).toEqual([]);
    });

    it('logs the hidden button once, however many bubbles there are', async () => {
        render(<>{bubble(77)}{bubble(78)}{bubble(79)}</>);
        await settle();
        expect(hiddenLogs()).toEqual([['translation_hidden', { surface: 'message', reason: 'no_target' }]]);
    });

    it.each<[string, () => void, Partial<ComponentProps<typeof MessageBubble>>]>([
        ['translation is off', () => useAppStore.setState({ translationEnabled: false }), {}],
        ['a language is chosen', () => useAppStore.setState({ translationTargetLanguage: 'zh-TW' }), {}],
        ['the message has no text', () => {}, { message: { ...message, id: 80, content: '' } }],
    ])('does not log it while %s', async (_name, arrange, over) => {
        arrange();
        render(bubble(80, over));
        await settle();
        expect(hiddenLogs()).toEqual([]);
    });
});
