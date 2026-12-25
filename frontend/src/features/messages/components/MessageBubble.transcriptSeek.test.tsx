import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { useAppStore } from '../../../store/appStore';
import type { Message } from '../../../types';
import { MessageBubble } from './MessageBubble';

const media = (type: 'voice' | 'video', file: string) => ({
    id: 5, timestamp: '2024-01-15T09:00:00Z', type, content: null, is_favorite: false, media_file: file, width: 10, height: 10,
} as unknown as Message);

describe('MessageBubble transcript seek (FEMM-5)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
        useAppStore.setState({ transcriptionEnabled: true });
        server.use(
            http.get('/api/app-state/translations', () => HttpResponse.json({})),
            http.get('/api/transcription/:service/:id', () => HttpResponse.json({
                ok: true,
                transcription: {
                    message_id: 5, media_type: 'voice', language: 'ja', model: 'm', created_at: '', duration_seconds: 9, full_text: '',
                    segments: [
                        { start: 0, end: 4, text: 'おはよう🌸', confidence: 1 },
                        { start: 4, end: 9, text: 'またね', confidence: 1 },
                    ],
                },
            })),
        );
    });
    afterEach(() => { useAppStore.setState({ transcriptionEnabled: false }); });

    it.each([
        ['audio', media('voice', 'messages/1 R/1 R/voice/5.m4a')],
        ['video', media('video', 'messages/1 R/1 R/video/5.mp4')],
    ])('clicking the same line again returns to it (%s)', async (tag, message) => {
        const { container } = render(
            <MessageBubble message={message} member_name="n" service="hinatazaka46" memberPath="hinatazaka46/messages/1 R/1 R" isUnread={false} />,
        );
        fireEvent.click(await screen.findByRole('button', { name: 'Voice Content' }));
        const line = screen.getByRole('button', { name: /またね/ });
        const player = container.querySelector(tag) as HTMLMediaElement;
        fireEvent.click(line);
        expect(player.currentTime).toBe(4);
        player.currentTime = 7; // playback went on
        fireEvent.click(line);
        expect(player.currentTime).toBe(4);
    });
});
