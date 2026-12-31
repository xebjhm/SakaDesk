import React from 'react';
import { cn } from '../../utils/classnames';

interface InlineToastProps {
    /** From `useInlineToast`; null draws nothing. */
    message: string | null;
    /** Placement (`self-start`, `mx-auto`, an absolute position); `MediaActionToast` also makes it a larger pill over a viewer. */
    className?: string;
}

/**
 * The app's dark inline toast (`bg-toast text-viewer`) for a short result shown beside what was
 * pressed. `aria-hidden`: `useInlineToast` announces the text, so it is not read twice.
 */
export const InlineToast: React.FC<InlineToastProps> = ({ message, className }) => (message ? (
    <div
        aria-hidden="true"
        className={cn('w-fit max-w-full rounded-md bg-toast px-3 py-1 text-caption text-viewer animate-reveal motion-reduce:animate-none', className)}
    >
        {message}
    </div>
) : null);
