import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { RecapStage } from './RecapStage';
import { STAGE_H, STAGE_W } from './slides/kit/stage';

/** A ResizeObserver the test drives: `resize(w, h)` reports a new content box for every observed element. */
class StubResizeObserver {
    static last: StubResizeObserver | null = null;
    private targets: Element[] = [];
    constructor(private cb: ResizeObserverCallback) { StubResizeObserver.last = this; }
    observe(target: Element) { this.targets.push(target); }
    unobserve() {}
    disconnect() { this.targets = []; }
    resize(width: number, height: number) {
        const entries = this.targets.map((target) => ({ target, contentRect: { width, height } }) as unknown as ResizeObserverEntry);
        this.cb(entries, this as unknown as ResizeObserver);
    }
}

const stage = (dark?: boolean) => (
    <RecapStage slideKey="first_words" paused={false} reducedMotion={false} dark={dark} label="recap" chrome={<button type="button">close</button>}>
        <p data-testid="on-layer">layer</p>
    </RecapStage>
);
const scale = () => screen.getByTestId('recap-stage').style.getPropertyValue('--recap-scale');

afterEach(() => {
    vi.unstubAllGlobals();
    StubResizeObserver.last = null;
});

describe('RecapStage', () => {
    it('is a 1280 x 800 design grid', () => {
        expect([STAGE_W, STAGE_H]).toEqual([1280, 800]);
    });

    it('draws a 16:10 clipped, rounded fit box with the 1280 x 800 layer centred and scaled inside', () => {
        render(stage());
        const box = screen.getByTestId('recap-stage');
        expect(box.tagName).toBe('SECTION');
        expect(box).toHaveClass('aspect-[16/10]', 'rounded-xl', 'overflow-hidden');
        expect(box).toHaveAttribute('aria-label', 'recap');
        expect(box).toHaveAttribute('aria-roledescription', 'carousel');
        expect(box).toHaveAttribute('data-slide', 'first_words');
        const layer = screen.getByTestId('recap-layer');
        expect(box).toContainElement(layer);
        expect(layer).toHaveClass('w-[1280px]', 'h-[800px]', 'left-1/2', 'top-1/2', 'absolute');
        expect(layer.style.transform).toBe('translate(-50%, -50%) scale(var(--recap-scale))');
        expect(layer).toContainElement(screen.getByTestId('on-layer'));
        // App chrome sits in the box but off the scaled layer.
        expect(box).toContainElement(screen.getByRole('button', { name: 'close' }));
        expect(layer).not.toContainElement(screen.getByRole('button', { name: 'close' }));
    });

    it('marks a dark slide', () => {
        render(stage(true));
        expect(screen.getByTestId('recap-stage')).toHaveAttribute('data-dark', 'true');
    });

    it('keeps scale 1 without ResizeObserver (jsdom has no layout)', () => {
        vi.stubGlobal('ResizeObserver', undefined);
        render(stage());
        expect(scale()).toBe('1');
    });

    it('scales to min(W / 1280, H / 800) of the fit box, and follows a resize', () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        render(stage());
        // Before the first report (a zero-size box in jsdom) the scale stays 1.
        expect(scale()).toBe('1');
        act(() => { StubResizeObserver.last!.resize(960, 800); });
        expect(scale()).toBe(String(960 / 1280));
        act(() => { StubResizeObserver.last!.resize(2560, 800); });
        expect(scale()).toBe('1');
        act(() => { StubResizeObserver.last!.resize(700, 300); });
        expect(scale()).toBe(String(300 / 800));
        // An empty report (the pane collapsed) keeps the last scale rather than 0.
        act(() => { StubResizeObserver.last!.resize(0, 0); });
        expect(scale()).toBe(String(300 / 800));
    });
});
