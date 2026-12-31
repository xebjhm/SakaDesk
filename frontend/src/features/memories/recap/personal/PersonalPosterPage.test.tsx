import React from 'react';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
vi.mock('../posterImage', async (importOriginal) => {
    const real = await importOriginal<typeof import('../posterImage')>();
    return { ...real, renderToCanvas: vi.fn(), canvasToPng: vi.fn(), savePng: vi.fn() };
});
import { SaveError, canvasToPng, renderToCanvas, savePng } from '../posterImage';
import { PersonalPosterPage } from './PersonalPosterPage';
import { PERSONAL_VARIANTS } from './personalVariants';

const logs = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'recap_personal').map(([, f]) => f as Record<string, unknown>);
const phase = (p: string) => logs().filter((f) => f.phase === p);

function page(over: Partial<React.ComponentProps<typeof PersonalPosterPage>> = {}) {
    const onBack = vi.fn();
    const r = render(<PersonalPosterPage data={PERSONAL_VARIANTS.nine()} service="hinatazaka46" nickname="ゆき" surface="list" onBack={onBack} {...over} />);
    return { ...r, onBack };
}

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    vi.mocked(renderToCanvas).mockResolvedValue({ canvas: document.createElement('canvas'), fontFallbacks: [], fontTruncation: null });
    vi.mocked(canvasToPng).mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    vi.mocked(savePng).mockResolvedValue({ outcome: 'handed_off' });
});

describe('PersonalPosterPage', () => {
    it('focuses its heading and logs open once, with the layout step', () => {
        page();
        expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
        // the poster's own title sits under the page's h1
        expect(screen.getAllByTestId('personal-title')[0].tagName).toBe('H2');
        expect(phase('open')).toEqual([{ phase: 'open', surface: 'list', count: 9 }]);
        expect(phase('layout')).toHaveLength(1);
        expect(typeof phase('layout')[0].index).toBe('number');
    });

    it('shows the switch only when there is a nickname, and hides the nickname when off', async () => {
        const { unmount } = page();
        // the preview and the copy that is saved
        const copies = () => [screen.getByTestId('personal-preview'), screen.getByTestId('personal-export')];
        expect(screen.getAllByTestId('personal-signature')[0]).toHaveTextContent('ゆき');
        for (const copy of copies()) expect(within(copy).getByTestId('personal-signature')).toHaveTextContent('ゆき');
        await userEvent.click(screen.getByRole('switch', { name: '顯示暱稱' }));
        expect(screen.getAllByTestId('personal-signature')[0]).not.toHaveTextContent('ゆき');
        for (const copy of copies()) {
            expect(within(copy).getByTestId('personal-signature')).not.toHaveTextContent('ゆき');
            expect(copy).not.toHaveTextContent('ゆき');
        }
        unmount();
        page({ nickname: null });
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('saves a PNG named for the year and the group, and logs the outcome', async () => {
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        expect(vi.mocked(savePng).mock.calls[0][1]).toBe('SakaDesk 2026 日向坂46.png');
        expect(vi.mocked(renderToCanvas).mock.calls[0][1]).toEqual({ width: 1080 });
        await waitFor(() => expect(phase('save')).toEqual([{ phase: 'save', outcome: 'handed_off', nickname_shown: true }]));
        expect(await screen.findByText(i18n.t('recap.poster.saveOpened'))).toBeInTheDocument();
    });

    it('holds Save while it runs and says why', async () => {
        let release!: () => void;
        vi.mocked(savePng).mockReturnValue(new Promise((r) => { release = () => r({ outcome: 'handed_off' }); }));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByTestId('personal-save-held')).toHaveTextContent(i18n.t('recap.poster.heldSaving'));
        await act(async () => { release(); });
    });

    it('says a failed write, and logs its code', async () => {
        vi.mocked(savePng).mockRejectedValue(new SaveError('export_rejected'));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.poster.saveFailedWrite'));
        expect(screen.queryByText(i18n.t('recap.poster.saveOpened'))).toBeNull();
        expect(phase('save_failed')).toEqual([{ phase: 'save_failed', reason: 'write_failed', error_code: 'export_rejected', nickname_shown: true }]);
    });

    it('says a failed render', async () => {
        vi.mocked(renderToCanvas).mockRejectedValue(new Error('boom'));
        page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('recap.poster.saveFailedRender'));
        expect(phase('save_failed')[0]).toMatchObject({ reason: 'render_failed' });
    });

    it('logs a font fallback once per code', async () => {
        vi.mocked(renderToCanvas).mockResolvedValue({ canvas: document.createElement('canvas'), fontFallbacks: ['font_partial'], fontTruncation: null });
        page();
        const save = screen.getByRole('button', { name: '儲存圖片' });
        await userEvent.click(save);
        await waitFor(() => expect(phase('save')).toHaveLength(1));
        await userEvent.click(save);
        await waitFor(() => expect(phase('save')).toHaveLength(2));
        expect(phase('font_fallback')).toEqual([{ phase: 'font_fallback', fallback: 'font_partial' }]);
    });

    it('goes back with Esc and logs close once', () => {
        const { onBack } = page();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(phase('close')).toHaveLength(1);
    });

    it('goes back with its Back button the same way: close once, then the list', async () => {
        const { onBack, unmount } = page();
        await userEvent.click(screen.getByRole('button', { name: i18n.t('recap.poster.backToList') }));
        expect(onBack).toHaveBeenCalledTimes(1);
        unmount();
        await act(async () => { await Promise.resolve(); });
        expect(phase('close')).toHaveLength(1);
    });

    it('logs a save that the page ended as cancelled', async () => {
        vi.mocked(savePng).mockReturnValue(new Promise(() => {}));
        const { unmount } = page();
        await userEvent.click(screen.getByRole('button', { name: '儲存圖片' }));
        await waitFor(() => expect(savePng).toHaveBeenCalled());
        unmount();
        await act(async () => { await Promise.resolve(); });
        expect(phase('save')).toEqual([{ phase: 'save', outcome: 'cancelled', nickname_shown: true }]);
        expect(phase('close')).toHaveLength(1);
    });

    it('logs text_unfit when no step fits', () => {
        const wide = PERSONAL_VARIANTS['long-merged']();
        page({ data: { ...wide, entries: wide.entries.map((e) => ({ ...e, members: [{ member_id: '72', name: 'あ'.repeat(60) }] })) } });
        expect(phase('layout')[0]).toMatchObject({ reason: 'text_unfit' });
    });

    it('labels the preview and keeps a live status line', () => {
        page();
        expect(screen.getByRole('figure', { name: i18n.t('recap.personal.previewLabel') })).toBeInTheDocument();
        expect(screen.getByTestId('personal-save-held')).toHaveAttribute('aria-live', 'polite');
    });
});
