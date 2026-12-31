import React from 'react';
import { Play } from 'lucide-react';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';
import type { MemoryMessage } from '../types';
import { MemoryThumb } from './MemoryThumb';

interface MemoryStillProps {
    /** A picture or video message. */
    message: Pick<MemoryMessage, 'type' | 'media_url'>;
    /** The still's drawn longest side in CSS px (`MemoryThumb` `px`). */
    px: number;
    /** Allow the 640 px thumbnail (`MemoryThumb` `large`). */
    large?: boolean;
    /** The frame: a positioned box with its size, radius and ground. */
    className: string;
    /**
     * Opens the media viewer on the message (`useDayMediaViewer` `opener`). With it the still is a
     * button ("Open photo" / "Open video"); without it (no file to show) a plain frame.
     */
    onOpen?: () => void;
}

/**
 * The still of a picture or video message in a card (`MemoryThumb`, a play mark on a video), as a
 * button that opens the shared media viewer when `onOpen` is given. Shared by the film strip, the
 * gacha card and the memoir's word slots.
 */
export const MemoryStill: React.FC<MemoryStillProps> = ({ message: m, px, large, className, onOpen }) => {
    const { t } = useTranslation();
    const still = (
        <>
            <MemoryThumb message={m} px={px} large={large} className="h-full w-full" />
            {m.type === 'video' && (
                <Play aria-hidden="true" className="absolute left-2 top-2 h-4 w-4 fill-current text-inverse drop-shadow-sm" />
            )}
        </>
    );
    if (!onOpen) return <span className={className}>{still}</span>;
    return (
        <button
            type="button"
            aria-label={t(m.type === 'video' ? 'memories.filmStrip.openVideo' : 'messageList.openPhoto')}
            onClick={onOpen}
            className={cn(
                className,
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                m.type === 'picture' && 'cursor-zoom-in',
            )}
        >
            {still}
        </button>
    );
};
