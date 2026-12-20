/**
 * The shared type of the slides (Ref §A.4) on the stage ladder. Narration (titles, subs) is the
 * UI language's serif and never `lang="ja"`; meta (dates, counts, labels) is sans. Each piece
 * takes its light ink on a dark slide; `className` adds to or overrides a piece's classes where a
 * slide's reference says so (the letter's sepia eyebrow, a smaller sub, a wider gap).
 */
import React from 'react';
import { cn } from '../../../../../utils/classnames';
import { useSlideDark } from './slideContext';

interface TextProps {
    className?: string;
    children: React.ReactNode;
}

/** The chapter line above a title (`第三章 ・ 你的 ★`): 13, wide-tracked, the group's strong ink (identity). */
export const Eyebrow: React.FC<TextProps> = ({ className, children }) => {
    const dark = useSlideDark();
    return (
        <p
            data-voice="eyebrow"
            className={cn('font-sans text-stage-13 font-medium tracking-stage-eyebrow', dark ? 'text-recap-on-dark-strong' : 'text-accent-strong', className)}
        >
            {children}
        </p>
    );
};

/** The title sizes the slides use (Ref §A.4 `.h`, snapped to the ladder). */
export type TitleSize = 46 | 42 | 38 | 34 | 30 | 25;

const TITLE_SIZE: Record<TitleSize, string> = {
    46: 'text-stage-46', 42: 'text-stage-42', 38: 'text-stage-38', 34: 'text-stage-34', 30: 'text-stage-30', 25: 'text-stage-25',
};

/** A slide's title: serif semibold, `\n` breaks kept; 42 unless the slide's reference names another size. */
export const SlideTitle: React.FC<TextProps & { size?: TitleSize }> = ({ size = 42, className, children }) => {
    const dark = useSlideDark();
    return (
        <h2
            data-voice="title"
            className={cn('whitespace-pre-line break-words font-display font-semibold', TITLE_SIZE[size], dark ? 'text-recap-on-dark' : 'text-primary', className)}
        >
            {children}
        </h2>
    );
};

/** The narration under a title: serif 18, secondary ink, `\n` breaks kept, 16 px below the title. */
export const SlideSub: React.FC<TextProps> = ({ className, children }) => {
    const dark = useSlideDark();
    return (
        <p
            data-voice="narration"
            className={cn('mt-4 whitespace-pre-line break-words font-display text-stage-18', dark ? 'text-recap-on-dark-strong' : 'text-secondary', className)}
        >
            {children}
        </p>
    );
};

export type StampSize = 11 | 12 | 13 | 14;

const STAMP_SIZE: Record<StampSize, string> = {
    11: 'text-stage-11', 12: 'text-stage-12', 13: 'text-stage-13', 14: 'text-stage-14',
};

/** A date or meta stamp (`10/14 7:05`): sans, tracked, muted ink; 13 unless the reference names another size. */
export const Stamp: React.FC<TextProps & { size?: StampSize }> = ({ size = 13, className, children }) => {
    const dark = useSlideDark();
    return (
        <span
            data-voice="meta"
            className={cn('font-sans tracking-stage-meta', STAMP_SIZE[size], dark ? 'text-recap-on-dark-mid' : 'text-muted', className)}
        >
            {children}
        </span>
    );
};
