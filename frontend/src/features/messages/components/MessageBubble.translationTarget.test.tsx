import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { useAppStore } from '../../../store/appStore';
import type { Message } from '../../../types';
import { MessageBubble } from './MessageBubble';

const message: Message = { id: 5, timestamp: '2024-01-15T09:00:00Z', type: 'text', content: 'おはよう 🌸', is_favorite: false };
let bodies: Record<string, unknown>[] = [];
let stored: Record<string, string> = {};
let reads = 0;

describe('MessageBubble translation target (AI-10)', () => {
    beforeEach(async () => {
        bodies = [];
        stored = {};
        reads = 0;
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
        await i18n.changeLanguage('zh-TW');
        useAppStore.setState({ translationEnabled: true, translationTargetLanguage: null });
    });
    afterEach(async () => {
        useAppStore.setState({ translationEnabled: false, translationTargetLanguage: null });
        await act(async () => { await i18n.changeLanguage('en'); });
    });

    it('asks for the interface language when no target is chosen', async () => {
        render(<MessageBubble message={message} member_name="空野 ひかり" service="hinatazaka46" memberPath="日向坂46/messages/1 空野/1 空野" />);
        await userEvent.click(screen.getByRole('button', { name: i18n.t('translation.translate') }));
        await waitFor(() => expect(bodies).toHaveLength(1));
        expect(bodies[0]).toMatchObject({ message_id: 5, target_language: 'zh-TW' });
    });

    const bubble = (id: number) => <MessageBubble message={{ ...message, id }} member_name="空野 ひかり" service="hinatazaka46" memberPath="日向坂46/messages/1 空野/1 空野" />;

    it('keeps an English translation from before visible, as English, and sends nothing', async () => {
        stored['translation:message:hinatazaka46:61:en'] = 'Good morning 🌸';
        render(bubble(61));
        const toggle = await screen.findByRole('button', { name: i18n.t('translation.translate'), expanded: false });
        await userEvent.click(toggle);
        expect(screen.getByText('Good morning 🌸')).toHaveAttribute('lang', 'en');
        expect(screen.getByRole('button', { name: i18n.t('translation.rerun') })).toBeInTheDocument();
        expect(bodies).toEqual([]);
    });

    it('a chosen target does not show it', async () => {
        useAppStore.setState({ translationTargetLanguage: 'zh-TW' });
        stored['translation:message:hinatazaka46:62:en'] = 'Good morning 🌸';
        render(bubble(62));
        await waitFor(() => expect(reads).toBe(1));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(screen.queryByRole('button', { name: i18n.t('translation.rerun') })).toBeNull();
        expect(bodies).toEqual([]);
    });
});
