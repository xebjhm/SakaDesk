import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, delay } from 'msw';
import { server } from '../../__tests__/mocks/server';
import i18n from '../../i18n';
import { clientLog } from '../../utils/clientLog';
import { appSettingsStore } from '../appSettingsStore';
import type { AppSettings } from '../../features/messages/MessagesFeature';
import { BeforeYouStart } from './BeforeYouStart';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    appSettingsStore.setState({ appSettings: { close_to_tray: true } as AppSettings });
});
afterEach(() => appSettingsStore.setState({ appSettings: null }));

const FOLDER = 'C:\\SakaDesk-データ';
const GIB = 1024 ** 3;
const SPACE_ONLY = 'Photos, videos and voice take up space.';

/** Answers the free-space question per folder; returns the folders asked for. */
function pinSpace(answer: (folder: string | null) => Response | Promise<Response>) {
    const asked: (string | null)[] = [];
    server.use(http.get('/api/settings/free-space', ({ request }) => {
        const folder = new URL(request.url).searchParams.get('path');
        asked.push(folder);
        return answer(folder);
    }));
    return asked;
}
const space = (free: number | null, low = false) => HttpResponse.json({ path: FOLDER, free_bytes: free, total_bytes: free === null ? null : 500 * GIB, low });

describe('BeforeYouStart before the setup', () => {
    it('shows its five points under a heading, and asks for the chosen folder', async () => {
        const asked = pinSpace(() => space(53687091200));
        render(<BeforeYouStart folder={FOLDER} variant="setup" />);
        const section = screen.getByRole('region', { name: 'Before you start' });
        expect(within(section).getAllByRole('listitem')).toHaveLength(5);
        for (const key of ['takesTime', 'depends', 'background', 'resumes']) {
            expect(within(section).getByText(i18n.t(`setup.before.${key}`))).toBeInTheDocument();
        }
        expect(await screen.findByText(`${SPACE_ONLY} Free on this drive: 50.0 GB`)).toBeInTheDocument();
        expect(within(section).getAllByRole('listitem')).toHaveLength(5);
        expect(asked).toEqual([FOLDER]);
    });

    it('shows the figure alone when the drive is called low: nobody measured what is enough', async () => {
        pinSpace(() => space(2 * GIB, true));
        render(<BeforeYouStart folder={FOLDER} variant="setup" />);
        expect(await screen.findByText(`${SPACE_ONLY} Free on this drive: 2.0 GB`)).toBeInTheDocument();
        expect(screen.getAllByRole('listitem')).toHaveLength(5);
    });

    it.each([
        ['the drive cannot be read', () => space(null)],
        ['nothing is free', () => space(0)],
        ['the folder is refused', () => HttpResponse.json({ detail: 'output_dir_rejected' }, { status: 400 })],
        ['the request fails', () => HttpResponse.error()],
    ])('keeps the sentence without a figure when %s', async (_why, answer) => {
        const fetched = vi.spyOn(globalThis, 'fetch');
        try {
            const asked = pinSpace(answer);
            render(<BeforeYouStart folder={FOLDER} variant="setup" />);
            await waitFor(() => expect(asked).toHaveLength(1));
            await fetched.mock.results[0].value.catch(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(screen.getByText(SPACE_ONLY)).toBeInTheDocument();
            expect(screen.queryByText(/Free on this drive|NaN|0 B/)).toBeNull();
            expect(screen.queryByRole('alert')).toBeNull();
        } finally {
            fetched.mockRestore();
        }
    });

    it('logs a refused or failed request by its code only', async () => {
        pinSpace(() => new HttpResponse(null, { status: 400 }));
        render(<BeforeYouStart folder={FOLDER} variant="setup" />);
        await waitFor(() => expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'setup_free_space', outcome: 'error', reason: 'failed' }));
    });

    it('asks again for another folder and never shows the answer for the old one', async () => {
        const other = 'D:\\保存';
        const asked = pinSpace(async (folder) => {
            if (folder !== other) return space(50 * GIB);
            await delay(100);
            return space(7 * GIB);
        });
        const { rerender } = render(<BeforeYouStart folder={FOLDER} variant="setup" />);
        await screen.findByText(/50\.0 GB/);
        rerender(<BeforeYouStart folder={other} variant="setup" />);
        expect(screen.queryByText(/50\.0 GB/)).toBeNull();
        expect(screen.getByText(SPACE_ONLY)).toBeInTheDocument();
        expect(await screen.findByText(/7\.0 GB/)).toBeInTheDocument();
        expect(asked).toEqual([FOLDER, other]);
    });

    it('says that the blog backup starts at once when no group is signed in', () => {
        const { rerender } = render(<BeforeYouStart folder={null} variant="setup" />);
        expect(screen.getByText(/starts after the sync\.$/)).toBeInTheDocument();
        rerender(<BeforeYouStart folder={null} variant="setup" signedIn={false} />);
        expect(screen.queryByText(/after the sync/)).toBeNull();
        expect(screen.getByText(/starts right away\.$/)).toBeInTheDocument();
    });

    it('follows the close-to-tray setting', () => {
        render(<BeforeYouStart folder={null} variant="setup" />);
        expect(screen.getByText(i18n.t('setup.before.background'))).toBeInTheDocument();
        act(() => appSettingsStore.setState({ appSettings: { close_to_tray: false } as AppSettings }));
        expect(screen.queryByText(i18n.t('setup.before.background'))).toBeNull();
        expect(screen.getByText(i18n.t('setup.before.backgroundKeepOpen'))).toBeInTheDocument();
    });

    it('asks nothing while no folder is chosen', async () => {
        const asked = pinSpace(() => space(50 * GIB));
        render(<BeforeYouStart folder={null} variant="setup" />);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(asked).toEqual([]);
        expect(screen.getByText(SPACE_ONLY)).toBeInTheDocument();
    });
});

describe('BeforeYouStart during the sync', () => {
    it('is the short form and makes no request, even with a folder', async () => {
        const asked = pinSpace(() => space(50 * GIB));
        render(<BeforeYouStart folder={FOLDER} variant="sync" />);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(asked).toEqual([]);
        expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            i18n.t('setup.before.takesTime'), i18n.t('setup.before.background'),
        ]);
        expect(screen.queryByText('Before you start')).toBeNull();
    });
});
