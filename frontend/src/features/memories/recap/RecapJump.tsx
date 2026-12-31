import React, { useRef, useState } from 'react';
import { useTranslation } from '../../../i18n';
import { Menu, MenuItem } from '../../../design/primitives';
import { ViewInChatButton, ViewInChatIcon } from '../../../core/common/ViewInChatButton';
import { replaceNickname } from '../../messages/utils/nickname';
import { monthDay } from './recapCopy';
import type { SlideJumpTarget } from './slideRegistry';

/** The longest piece of her words a list row shows (the row truncates the rest by width). */
const ROW_TEXT_CHARS = 40;

export interface RecapJumpProps {
    /** The messages the slide shows (`slideJumps`), in its order; never empty. */
    targets: readonly SlideJumpTarget[];
    /** The fan's nickname, for her words in the list. */
    nickname: string;
    /** The controls sit on a dark ground: the overlay look. */
    dark: boolean;
    /** Opens her chat at the message. */
    onJump: (target: SlideJumpTarget) => void;
    /** The list opened or closed: the player holds the slide while it is open. */
    onListOpen: (open: boolean) => void;
}

/**
 * The recap player's "View in chat": the shared `ViewInChatButton`. A slide about one message
 * jumps straight to it; a slide with several opens a list (the shared `Menu`), one row per
 * message with its date and her words (or "Photo from …" for a piece without words), and the
 * row jumps. Only codes are logged, by the caller's jump.
 */
export const RecapJump: React.FC<RecapJumpProps> = ({ targets, nickname, dark, onJump, onListOpen }) => {
    const { t } = useTranslation();
    const anchor = useRef<HTMLSpanElement>(null);
    const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
    const variant = dark ? 'overlay' : 'ghost';

    if (targets.length === 1) {
        return <ViewInChatButton display="icon" variant={variant} data-testid="recap-jump" onJump={() => onJump(targets[0])} />;
    }

    const setOpen = (next: { x: number; y: number } | null) => {
        setPoint(next);
        onListOpen(next !== null);
    };
    const toggle = () => {
        if (point) return setOpen(null);
        const rect = anchor.current?.getBoundingClientRect();
        setOpen(rect ? { x: rect.left, y: rect.bottom } : { x: 0, y: 0 });
    };
    const label = t('memories.common.jumpToChat');
    const rowLabel = (target: SlideJumpTarget) => {
        const date = target.date ? monthDay(target.date, t) : '';
        const words = target.text ? replaceNickname(target.text, nickname).replace(/\s+/g, ' ').trim().slice(0, ROW_TEXT_CHARS) : '';
        if (!words) return date ? t('recap.picker.photoLabel', { date }) : label;
        return date ? `${date} · ${words}` : words;
    };
    return (
        <>
            <span ref={anchor} className="inline-flex">
                <ViewInChatButton display="icon" variant={variant} data-testid="recap-jump" aria-haspopup="menu" aria-expanded={point !== null} onJump={toggle} />
            </span>
            {point && (
                <Menu aria-label={label} onClose={() => setOpen(null)} point={point} ignoreRefs={[anchor]} estimatedSize={{ width: 320, height: Math.min(targets.length, 8) * 36 }} className="max-w-xs">
                    {targets.map((target) => (
                        <MenuItem
                            key={`${target.member_path}\u0000${target.message_id}`}
                            icon={<ViewInChatIcon />}
                            onClick={() => { setOpen(null); onJump(target); }}
                        >
                            <span lang={target.text ? 'ja' : undefined} className="block truncate">{rowLabel(target)}</span>
                        </MenuItem>
                    ))}
                </Menu>
            )}
        </>
    );
};
