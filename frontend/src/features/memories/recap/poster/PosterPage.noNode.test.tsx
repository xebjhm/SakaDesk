import React from 'react';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';
import { recapCase } from '../__fixtures__/v8';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
vi.mock('../posterImage', async (importOriginal) => {
    const real = await importOriginal<typeof import('../posterImage')>();
    return { ...real, renderToCanvas: vi.fn(), canvasToPng: vi.fn(), savePng: vi.fn() };
});
import { renderToCanvas } from '../posterImage';
vi.mock('./useSoftFocus', () => ({ useSoftFocus: () => ({ status: 'off', urlOf: () => null, failed: [] }) }));
// A view that takes no ref: the export copy's node is never there, as when its portal failed to mount.
// (It takes the ref, as the real one does, and never attaches it.)
vi.mock('./PosterView', () => ({ PosterView: React.forwardRef<HTMLDivElement>(function PosterView(_props, _ref) { return <div data-testid="poster-view" />; }) }));
import { PosterPage } from './PosterPage';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

describe('PosterPage without an export node', () => {
    it('Save says the image could not be made and logs why, instead of returning silently', async () => {
        const recap = recapCase('full_final');
        render(
            <PosterPage
                recap={recap} service="hinatazaka46" memberPath={recap.poster!.photos[0].member_path} nickname="ゆき"
                surface="end" onRecap={() => {}} onWatchAgain={() => {}} onBack={() => {}}
            />,
        );
        await userEvent.click(screen.getByRole('button', { name: '画像を保存' }));
        expect(screen.getByTestId('poster-error')).toHaveTextContent('画像を作れませんでした');
        expect(vi.mocked(clientLog).mock.calls.filter(([, f]) => (f as { phase?: string }).phase === 'save_failed')).toEqual([
            ['recap_poster', { phase: 'save_failed', reason: 'render_failed', error_code: 'no_node', style: 'sentence', soft: false, nickname_shown: true, member_id: '58' }],
        ]);
        expect(renderToCanvas).not.toHaveBeenCalled();
    });
});
