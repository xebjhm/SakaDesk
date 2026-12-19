/**
 * The year recap's narration type role: the app's narration is the smaller sans UI face
 * (`Narration`), so it is never mistaken for her words (serif, `lang="ja"`). `data-voice` names
 * the role for tests.
 */
import React from 'react';
import { cn } from '../../../utils/classnames';

/** App narration: smaller sans, so it never reads as her words. */
export const NARRATION_CLASS = 'font-sans text-small';

interface NarrationProps {
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
}

export const Narration: React.FC<NarrationProps> = ({ children, className, style }) => (
    <p data-voice="narration" className={cn(NARRATION_CLASS, 'text-secondary', className)} style={style}>
        {children}
    </p>
);
