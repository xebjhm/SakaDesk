import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import { BackgroundModal } from './BackgroundModal';
import { UI_CONSTANTS } from '../../config/uiConstants';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';

vi.mock('../../utils/backgroundSettings', async (orig) => ({
    ...(await orig<typeof import('../../utils/backgroundSettings')>()),
    saveBackgroundSettings: vi.fn(),
}));

import { saveBackgroundSettings } from '../../utils/backgroundSettings';
import { persisted } from '../persistence/persisted';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('BackgroundModal', () => {
    it('a preset is applied and reported', () => {
        const onSettingsChange = vi.fn();
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="hinatazaka46/messages/1 A/1 A" onSettingsChange={onSettingsChange} />);
        fireEvent.click(screen.getByTitle('#FEE2E2'));
        expect(onSettingsChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'color', color: '#FEE2E2' }));
    });

    it('Done closes', () => {
        const onClose = vi.fn();
        render(<BackgroundModal isOpen onClose={onClose} conversationPath="p" onSettingsChange={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(onClose).toHaveBeenCalled();
    });

    function upload(file: File) {
        const input = document.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [file] } });
    }
    const bigImage = () => {
        const f = new File(['x'], 'big.png', { type: 'image/png' });
        Object.defineProperty(f, 'size', { value: UI_CONSTANTS.limits.maxImageSizeBytes + 1 });
        return f;
    };

    it('logs a too-large upload as skipped with its reason, never the file name', () => {
        vi.mocked(clientLog).mockClear();
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="p" onSettingsChange={vi.fn()} />);
        upload(bigImage());
        expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('background.imageTooLarge'));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'background_upload', outcome: 'skipped', reason: 'too_large' });
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('big.png');
    });

    it('logs a non-image upload as skipped with its reason', () => {
        vi.mocked(clientLog).mockClear();
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="p" onSettingsChange={vi.fn()} />);
        upload(new File(['x'], 'notes.txt', { type: 'text/plain' }));
        expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('background.selectImageFile'));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'background_upload', outcome: 'skipped', reason: 'not_image' });
    });

    it('logs an accepted image as ok', async () => {
        vi.mocked(clientLog).mockClear();
        const onSettingsChange = vi.fn();
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="p" onSettingsChange={onSettingsChange} />);
        upload(new File(['x'], 'ok.png', { type: 'image/png' }));
        await waitFor(() => expect(onSettingsChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'image' })));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'background_upload', outcome: 'ok' });
    });

    it('says so when the picture cannot be read, and lets the same file be tried again', async () => {
        vi.mocked(clientLog).mockClear();
        const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
            this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
        });
        const onSettingsChange = vi.fn();
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="p" onSettingsChange={onSettingsChange} />);
        upload(new File(['x'], 'ok.png', { type: 'image/png' }));
        expect(await screen.findByRole('alert')).toHaveTextContent("This image couldn't be used just now");
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'background_upload', outcome: 'error' });
        expect(onSettingsChange).not.toHaveBeenCalled();
        read.mockRestore();
        upload(new File(['x'], 'ok.png', { type: 'image/png' }));
        await waitFor(() => expect(onSettingsChange).toHaveBeenCalled());
        expect(screen.queryByRole('alert')).toBeNull();
    });

    describe('when the picture is read but storing it', () => {
        const uploads = () => vi.mocked(clientLog).mock.calls.filter(([, f]) => f?.surface === 'background_upload').map(([, f]) => f?.outcome);
        const props = { onClose: vi.fn(), conversationPath: 'p', onSettingsChange: vi.fn() };
        /** Uploads one picture; the returned function answers its write. */
        async function start() {
            vi.mocked(clientLog).mockClear();
            let answer!: (stored: boolean) => void;
            vi.mocked(saveBackgroundSettings).mockClear();
            vi.mocked(saveBackgroundSettings).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
            const view = render(<BackgroundModal isOpen {...props} />);
            upload(new File(['x'], 'ok.png', { type: 'image/png' }));
            await waitFor(() => expect(saveBackgroundSettings).toHaveBeenCalled());
            return { ...view, answer: (stored: boolean) => act(async () => answer(stored)) };
        }

        it('fails, says so and logs the error, not an ok', async () => {
            const { answer } = await start();
            expect(uploads()).toEqual([]);
            await answer(false);
            expect(screen.getByRole('alert')).toHaveTextContent(i18n.t('background.uploadFailed'));
            expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'background_upload', outcome: 'error', reason: 'not_stored' });
            expect(uploads()).toEqual(['error']);
        });

        it('works, says nothing and logs ok once', async () => {
            const { answer } = await start();
            await answer(true);
            expect(screen.queryByRole('alert')).toBeNull();
            expect(uploads()).toEqual(['ok']);
        });

        it('fails after a colour was picked or the dialog closed, only logs it', async () => {
            const first = await start();
            fireEvent.click(screen.getByTitle('#FEE2E2'));
            await first.answer(false);
            expect(screen.queryByRole('alert')).toBeNull();
            expect(uploads()).toEqual(['error']);
            first.unmount();

            const second = await start();
            second.rerender(<BackgroundModal isOpen={false} {...props} />);
            await second.answer(false);
            second.rerender(<BackgroundModal isOpen {...props} />);
            expect(screen.queryByRole('alert')).toBeNull();
            expect(uploads()).toEqual(['error']);
        });
    });

    it('clears the upload error when the dialog closes', () => {
        const props = { onClose: vi.fn(), conversationPath: 'p', onSettingsChange: vi.fn() };
        const { rerender } = render(<BackgroundModal isOpen {...props} />);
        upload(bigImage());
        expect(screen.getByRole('alert')).toBeInTheDocument();
        rerender(<BackgroundModal isOpen={false} {...props} />);
        rerender(<BackgroundModal isOpen {...props} />);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('marks the selected preset with a ring offset on the surface colour', () => {
        render(<BackgroundModal isOpen onClose={vi.fn()} conversationPath="p" onSettingsChange={vi.fn()} />);
        fireEvent.click(screen.getByTitle('#FEE2E2'));
        expect(screen.getByTitle('#FEE2E2')).toHaveClass('ring-accent', 'ring-offset-2', 'ring-offset-surface');
    });
});

describe('BackgroundModal opacity slider (FEMM-15)', () => {
    const ROOM = '日向坂46/messages/1 春野/1 春野';
    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(saveBackgroundSettings).mockClear();
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    const setup = () => {
        const onSettingsChange = vi.fn();
        const view = (isOpen = true, path = ROOM) => (
            <BackgroundModal isOpen={isOpen} onClose={vi.fn()} conversationPath={path} onSettingsChange={onSettingsChange} />
        );
        return { onSettingsChange, view, ...render(view()) };
    };
    const drag = (...values: number[]) => {
        for (const value of values) fireEvent.change(screen.getByRole('slider'), { target: { value: String(value) } });
    };

    it('ten quick steps update the chat live and save once, with the last value', () => {
        const { onSettingsChange } = setup();
        drag(95, 90, 85, 80, 75, 70, 65, 60, 55, 50);
        expect(onSettingsChange).toHaveBeenCalledTimes(10);
        expect(onSettingsChange).toHaveBeenLastCalledWith(expect.objectContaining({ opacity: 50 }));
        expect(saveBackgroundSettings).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
        expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ opacity: 50 }));
    });

    it('closing saves the waiting value at once, and only once', () => {
        const { rerender, view } = setup();
        drag(60);
        rerender(view(false));
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
        expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ opacity: 60 }));
        vi.advanceTimersByTime(1000);
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
    });

    it('unmounting saves the waiting value', () => {
        const { unmount } = setup();
        drag(60);
        unmount();
        expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ opacity: 60 }));
    });

    it('a room change saves the waiting value for the room it was set in', () => {
        const { rerender, view } = setup();
        drag(60);
        rerender(view(true, '日向坂46/messages/2 海辺/2 海辺'));
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
        expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ opacity: 60 }));
    });

    it('a colour picked while a save waits is saved once, with the new opacity', () => {
        setup();
        drag(60);
        fireEvent.click(screen.getByTitle('#FEE2E2'));
        vi.advanceTimersByTime(1000);
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
        expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ color: '#FEE2E2', opacity: 60 }));
    });

    it('a reset drops the waiting save', () => {
        const setConv = vi.spyOn(persisted, 'setConv').mockImplementation(() => {});
        setup();
        drag(60);
        fireEvent.click(screen.getByRole('button', { name: 'Reset to Default' }));
        vi.advanceTimersByTime(1000);
        expect(setConv).toHaveBeenCalledTimes(1);
        expect(saveBackgroundSettings).not.toHaveBeenCalled();
    });

    it('closing the app hands the waiting value to a request that outlives the page', () => {
        const beacon = vi.spyOn(persisted, 'setConvBeacon').mockImplementation(() => {});
        setup();
        fireEvent(window, new Event('pagehide'));
        expect(beacon).not.toHaveBeenCalled(); // nothing waits
        drag(60);
        fireEvent(window, new Event('pagehide'));
        expect(beacon).toHaveBeenCalledTimes(1);
        const [key, patch] = beacon.mock.calls[0];
        expect(key).toBe(`bg_settings_${ROOM}`);
        expect(JSON.parse(patch.value as string)).toMatchObject({ opacity: 60 });
        vi.advanceTimersByTime(1000);
        expect(saveBackgroundSettings).not.toHaveBeenCalled();
    });

    it('an image chosen while a save waits is saved once, with the new opacity', async () => {
        vi.useRealTimers();
        setup();
        drag(60);
        const input = document.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] } });
        await waitFor(() => expect(saveBackgroundSettings).toHaveBeenCalledWith(ROOM, expect.objectContaining({ type: 'image', opacity: 60 })));
        expect(saveBackgroundSettings).toHaveBeenCalledTimes(1);
    });

    it('closing the app with a large picture logs that the last opacity may be lost, by size only', async () => {
        vi.useRealTimers();
        const beacon = vi.spyOn(persisted, 'setConvBeacon').mockImplementation(() => {});
        setup();
        const input = document.querySelector('input[type="file"]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [new File(['x'.repeat(70_000)], '春野.png', { type: 'image/png' })] } });
        await waitFor(() => expect(saveBackgroundSettings).toHaveBeenCalledTimes(1));
        vi.mocked(clientLog).mockClear();
        drag(60);
        fireEvent(window, new Event('pagehide'));
        expect(beacon).not.toHaveBeenCalled();
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['conv_write_failed', { kind: 'background', phase: 'hide', reason: 'too_large', size: expect.any(Number) }],
        ]);
        expect(saveBackgroundSettings).toHaveBeenLastCalledWith(ROOM, expect.objectContaining({ type: 'image', opacity: 60 }));
    });
});
