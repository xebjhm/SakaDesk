/**
 * Shared pieces of the recap slides.
 *
 * Three type roles, never mixed up: her words are serif type marked `lang="ja"`; a slide's
 * title is serif display in the UI language, semibold and unmarked (`Headline`,
 * `data-voice="title"`); the app's narration is the smaller sans UI face (`Narration` in
 * `shared/typeRoles.tsx`), so it is never mistaken for her words. `data-voice` names the role
 * for tests.
 */
import React from 'react';
import { cn } from '../../../../utils/classnames';
import type { RecapPayload } from '../api';
import { TITLE_CLASS } from './style';

export interface SlideProps<D> {
    data: D;
    recap: RecapPayload;
    /** The fan's nickname, already resolved (never empty). */
    nickname: string;
    /** The service (group) the recap belongs to, e.g. for the eyebrow. Empty for the opening. */
    serviceId: string;
    reducedMotion: boolean;
    /** The player is paused (Space or its pause button): media and CSS animations on the slide hold until it resumes. */
    paused: boolean;
    /**
     * The slide was stepped to while paused: it is shown at its final frame (fully revealed),
     * and a slide with a played-out form (the months one month at a time) shows its whole view.
     */
    still: boolean;
    /** A gate slide's ▶: the player moves to the next slide. Given only to a gate. */
    onStart?: () => void;
    /**
     * The slide started media the viewer asked for (the voice call): from now on the player's
     * timer for this visit stops and the player waits for {@link onMediaEnd}. Until it is
     * called the slide runs on its own duration like any other.
     */
    onHoldForMedia?: () => void;
    /**
     * The media ended (or failed): the player moves on. While paused it holds the step and
     * takes it on resume.
     */
    onMediaEnd?: () => void;
}

interface TextProps {
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
}

/** A slide's title. `className` may override the colour (a dark slide). */
export const Headline: React.FC<TextProps> = ({ children, className, style }) => (
    <p data-voice="title" className={cn(TITLE_CLASS, 'text-primary', className)} style={style}>
        {children}
    </p>
);
