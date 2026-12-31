import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { useWindowFullscreen, WINDOW_FULLSCREEN_CLASS } from './useWindowFullscreen';
import { cn } from '../../utils/classnames';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const onExit = vi.fn();

function Player() {
    const ref = useRef<HTMLDivElement>(null);
    const { isFullscreen, fillsWindow, toggle } = useWindowFullscreen(ref, onExit);
    return (
        <div ref={ref} data-testid="box" className={cn('relative', fillsWindow && WINDOW_FULLSCREEN_CLASS)}>
            <button type="button" onClick={toggle}>{isFullscreen ? 'exit' : 'enter'}</button>
        </div>
    );
}

/** Answers `POST /api/window/fullscreen` and records what was asked. */
function hostAnswers(applied: boolean) {
    const asked: boolean[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        asked.push((JSON.parse(String(init.body)) as { on: boolean }).on);
        return new Response(JSON.stringify({ applied }), { status: 200 });
    }));
    return asked;
}

describe('useWindowFullscreen', () => {
    beforeEach(() => {
        onExit.mockClear();
        HTMLElement.prototype.showPopover = vi.fn();
        HTMLElement.prototype.hidePopover = vi.fn();
        // The desktop window refuses the browser's own full screen.
        HTMLElement.prototype.requestFullscreen = vi.fn(async () => { throw new TypeError('not granted'); });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('asks the window and fills it as a popover', async () => {
        const asked = hostAnswers(true);
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        await screen.findByText('exit');
        const box = screen.getByTestId('box');
        expect(asked).toEqual([true]);
        expect(box.getAttribute('popover')).toBe('manual');
        expect(box.showPopover).toHaveBeenCalledTimes(1);
        expect(box.className).toContain('inset-0');
    });

    it('leaves on a second toggle and gives the window back', async () => {
        const asked = hostAnswers(true);
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        fireEvent.click(await screen.findByText('exit'));
        await screen.findByText('enter');
        const box = screen.getByTestId('box');
        expect(asked).toEqual([true, false]);
        expect(box.hasAttribute('popover')).toBe(false);
        expect(box.hidePopover).toHaveBeenCalledTimes(1);
        expect(box.className).not.toContain('inset-0');
        expect(onExit).toHaveBeenCalledTimes(1);
    });

    it('Escape leaves window full screen and nothing else sees the key', async () => {
        const asked = hostAnswers(true);
        const outer = vi.fn();
        window.addEventListener('keydown', outer);
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        await screen.findByText('exit');
        fireEvent.keyDown(screen.getByTestId('box'), { key: 'Escape' });
        await screen.findByText('enter');
        expect(outer).not.toHaveBeenCalled();
        expect(asked).toEqual([true, false]);
        window.removeEventListener('keydown', outer);
    });

    it('leaves Escape alone outside full screen', () => {
        hostAnswers(true);
        const outer = vi.fn();
        window.addEventListener('keydown', outer);
        render(<Player />);
        fireEvent.keyDown(screen.getByTestId('box'), { key: 'Escape' });
        expect(outer).toHaveBeenCalledTimes(1);
        window.removeEventListener('keydown', outer);
    });

    it('gives the window back when the player goes away in full screen', async () => {
        const asked = hostAnswers(true);
        const { unmount } = render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        await screen.findByText('exit');
        unmount();
        expect(asked).toEqual([true, false]);
    });

    it('where the browser full screen is granted, the window follows it in and out', async () => {
        const asked = hostAnswers(true);
        const request = vi.fn(async () => undefined);
        HTMLElement.prototype.requestFullscreen = request;
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        expect(request).toHaveBeenCalledTimes(1);
        const box = screen.getByTestId('box');

        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => box });
        act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
        expect(screen.getByText('exit')).toBeTruthy();
        expect(box.hasAttribute('popover')).toBe(false);
        expect(box.className).not.toContain('inset-0');
        expect(asked).toEqual([true]);

        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
        act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
        expect(screen.getByText('enter')).toBeTruthy();
        expect(onExit).toHaveBeenCalledTimes(1);
        expect(asked).toEqual([true, false]);
    });

    it('stays out of full screen, without an unhandled rejection, when both refuse', async () => {
        const asked = hostAnswers(false);
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        await waitFor(() => expect(asked).toEqual([true]));
        expect(screen.getByText('enter')).toBeTruthy();
    });

    it('treats a failed request to the window as not taken', async () => {
        const failing = vi.fn(async () => { throw new TypeError('offline'); });
        vi.stubGlobal('fetch', failing);
        render(<Player />);
        fireEvent.click(screen.getByText('enter'));
        await waitFor(() => expect(failing).toHaveBeenCalledTimes(1));
        expect(screen.getByText('enter')).toBeTruthy();
    });
});
