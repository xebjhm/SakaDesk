import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { VoicePlayer } from './VoicePlayer';
import { VideoPlayer } from './VideoPlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const ids = { messageId: 5, service: 'hinatazaka46', memberPath: '日向坂46/messages/34 空野 ひかり/58 空野 ひかり' };
let lookups = 0;
const transcribe = () => screen.queryByRole('button', { name: i18n.t('transcription.transcribe') });

describe('players and the transcription switch (FEMM-10)', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        lookups = 0;
        server.use(http.get('/api/transcription/:service/:id', () => {
            lookups += 1;
            return new HttpResponse(null, { status: 404 });
        }));
    });
    afterEach(() => { useAppStore.setState({ transcriptionEnabled: true }); });

    const cases: [string, () => React.ReactElement][] = [
        ['the gallery voice player', () => <VoicePlayer src="/v.m4a" variant="gallery" viewerMode {...ids} />],
        ['the full-screen voice player', () => <VoicePlayer src="/v.m4a" variant="fullscreen" viewerMode {...ids} />],
        ['the full-screen video player', () => <VideoPlayer src="/v.mp4" variant="fullscreen" {...ids} />],
    ];

    it.each(cases)('%s offers it while it is on', async (_name, player) => {
        useAppStore.setState({ transcriptionEnabled: true });
        render(player());
        expect(transcribe()).toBeInTheDocument();
        await waitFor(() => expect(lookups).toBe(1));
    });

    it.each(cases)('%s neither offers it nor asks for a transcript while it is off', async (_name, player) => {
        useAppStore.setState({ transcriptionEnabled: false });
        render(player());
        expect(transcribe()).toBeNull();
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(lookups).toBe(0);
    });

    // The gallery's video viewer shows subtitles only, so it has no button to check.
    it.each([[true, 1], [false, 0]])('the gallery video viewer, switch %s: %i lookup(s)', async (enabled, expected) => {
        useAppStore.setState({ transcriptionEnabled: enabled });
        render(<VideoPlayer src="/v.mp4" variant="gallery" {...ids} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(lookups).toBe(expected);
    });
});
