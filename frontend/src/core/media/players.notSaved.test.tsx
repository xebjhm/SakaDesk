import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { MessageBubble } from '../../features/messages/components/MessageBubble';
import { VoicePlayer } from './VoicePlayer';
import { VideoPlayer } from './VideoPlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const ids = { messageId: 7, service: 'hinatazaka46', memberPath: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり' };
const voice = { id: 7, timestamp: '2024-01-15T09:00:00Z', type: 'voice' as const, content: null, is_favorite: false, media_file: 'messages/a/voice/7.m4a' };

describe('a transcript that could not be saved (AI-7)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });

    it.each<[string, () => React.ReactElement]>([
        ['the chat bubble', () => <MessageBubble message={voice} member_name="空野 ひかり" service={ids.service} memberPath={ids.memberPath} />],
        ['the gallery voice player', () => <VoicePlayer src="/v.m4a" variant="gallery" viewerMode {...ids} />],
        ['the full-screen video player', () => <VideoPlayer src="/v.mp4" variant="fullscreen" {...ids} />],
    ])('%s says so', async (_name, player) => {
        server.use(http.get('/api/transcription/:service/:id', () => HttpResponse.json({
            ok: true, detail_code: 'transcript_not_saved',
            transcription: { message_id: 7, full_text: 'やあ', segments: [{ start: 0, end: 1, text: 'やあ', confidence: 1 }] },
        })));
        render(player());
        expect(await screen.findByText(i18n.t('transcription.notSaved'))).toBeInTheDocument();
    });
});
