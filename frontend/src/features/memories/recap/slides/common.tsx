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
    reducedMotion: boolean;
    /** The player is paused (Space or its pause button): media and CSS animations on the slide hold until it resumes. */
    paused: boolean;
    /**
     * A slide that waits for media calls this when playback ends. While the
     * player is paused the player holds the step and takes it on resume.
     */
    onMediaEnd: () => void;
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
