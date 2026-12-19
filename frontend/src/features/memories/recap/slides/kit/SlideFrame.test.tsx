import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SlideFrame, type SlideVariant } from './SlideFrame';

describe('SlideFrame', () => {
    it.each<[SlideVariant, string, boolean]>([
        ['paper', 'bg-memories-paper', false],
        ['warm', 'bg-recap-warm', false],
        ['you', 'bg-recap-you', false],
        ['day', 'bg-recap-day', false],
        ['night', 'bg-recap-night', true],
        ['letter', 'bg-recap-letter', false],
        ['black', 'bg-recap-black', true],
    ])('%s: %s, dark %s', (variant, bg, dark) => {
        render(<SlideFrame variant={variant} slideKey="first_words"><p>x</p></SlideFrame>);
        const root = screen.getByTestId('slide-frame');
        expect(root).toHaveClass(bg, 'absolute', 'inset-0', 'h-[800px]', 'w-[1280px]', 'overflow-hidden');
        expect(root).toHaveClass(dark ? 'text-recap-on-dark' : 'text-primary');
        expect(root).toHaveAttribute('data-dark', String(dark));
        expect(root).toHaveAttribute('data-variant', variant);
        expect(root).toHaveAttribute('data-slide-key', 'first_words');
    });
});
