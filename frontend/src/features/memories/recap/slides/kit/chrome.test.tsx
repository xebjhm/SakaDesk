import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SlideFrame } from './SlideFrame';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './chrome';

describe('chrome', () => {
    it('sets the shared type of Ref §A.4 on the ladder, ink on paper', () => {
        render(
            <SlideFrame variant="warm" slideKey="stars">
                <Eyebrow>EYEBROW</Eyebrow>
                <SlideTitle size={34}>{'一行目\n二行目'}</SlideTitle>
                <SlideSub>sub</SlideSub>
                <Stamp>10/14</Stamp>
            </SlideFrame>,
        );
        expect(screen.getByText('EYEBROW')).toHaveClass('text-stage-13', 'tracking-stage-eyebrow', 'font-medium', 'text-accent-strong');
        const title = screen.getByRole('heading', { level: 2 });
        expect(title).toHaveClass('font-display', 'font-semibold', 'text-stage-34', 'whitespace-pre-line', 'text-primary');
        expect(title).not.toHaveAttribute('lang');
        expect(screen.getByText('sub')).toHaveClass('font-display', 'text-stage-18', 'text-secondary', 'whitespace-pre-line');
        expect(screen.getByText('10/14')).toHaveClass('font-sans', 'text-stage-13', 'tracking-stage-meta', 'text-muted');
    });

    it('defaults the title to 42 and takes the light inks on a dark slide', () => {
        render(
            <SlideFrame variant="night" slideKey="voice">
                <Eyebrow>EYEBROW</Eyebrow>
                <SlideTitle>title</SlideTitle>
                <SlideSub>sub</SlideSub>
                <Stamp size={12}>meta</Stamp>
            </SlideFrame>,
        );
        expect(screen.getByText('EYEBROW')).toHaveClass('text-recap-on-dark-strong');
        expect(screen.getByText('title')).toHaveClass('text-stage-42', 'text-recap-on-dark');
        expect(screen.getByText('sub')).toHaveClass('text-recap-on-dark-strong');
        expect(screen.getByText('meta')).toHaveClass('text-stage-12', 'text-recap-on-dark-mid');
    });

    it('lets a slide override the colour', () => {
        render(<Eyebrow className="text-recap-letter-ink">EYEBROW</Eyebrow>);
        const el = screen.getByText('EYEBROW');
        expect(el).toHaveClass('text-recap-letter-ink');
        expect(el).not.toHaveClass('text-accent-strong');
    });
});
