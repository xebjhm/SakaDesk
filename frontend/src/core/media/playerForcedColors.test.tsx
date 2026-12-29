import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { VideoPlayer } from './VideoPlayer';
import { VoicePlayer } from './VoicePlayer';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

/**
 * The rule itself (`[data-voice-progress]` a GrayText track, `> *` a CanvasText fill) is pinned by
 * design/forcedColors.test.ts; here: every player's bar is built so that the rule draws it right.
 */
describe('player progress in High Contrast (FEMM-13)', () => {
    it.each([
        ['voice bubble', <VoicePlayer key="v" src="/api/media/v.m4a" />],
        ['voice card', <VoicePlayer key="p" src="/api/media/v.m4a" variant="premium" />],
        ['gallery voice bar', <VoicePlayer key="g" src="/api/media/v.m4a" variant="gallery" />],
        ['video', <VideoPlayer key="m" src="/api/media/v.mp4" />],
    ])('%s: the track is marked and its played part can take the system colour', (_name, player) => {
        const { container } = render(player);
        const tracks = container.querySelectorAll('[data-voice-progress]');
        expect(tracks).toHaveLength(1);
        // The invisible range input may sit in the track (opacity 0 keeps it invisible); one visible fill.
        const visible = Array.from(tracks[0].children).filter((c) => !c.classList.contains('opacity-0')) as HTMLElement[];
        expect(visible).toHaveLength(1);
        expect(visible[0].style.width).toBe('0%');
        // An inline background would beat the stylesheet's rule and be painted Canvas.
        expect(visible[0].style.backgroundColor).toBe('');
    });
});
