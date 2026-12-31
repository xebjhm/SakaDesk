import React from 'react';
import { MessageCircle } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { Button, IconButton } from '../../design/primitives';
import { cn } from '../../utils/classnames';

/**
 * How a bubble row's hover actions (the favourite button, the jump) show: hidden and not
 * clickable until the pointer is over the row (`group/row`) or keyboard focus is in it. They stay
 * in the Tab order, so focus reveals them.
 */
export const ROW_ACTION_REVEAL = 'pointer-events-none opacity-0 transition-opacity duration-fast ease-standard group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100';

/** The bare 24 px icon button of a bubble row's trailing column (the favourite button's box). */
export const ROW_ACTION_BUTTON = 'flex h-6 w-6 items-center justify-center rounded-sm text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** The jump's icon, for a menu item that offers the same jump. */
export const ViewInChatIcon = MessageCircle;

export interface ViewInChatButtonProps {
    /** Opens the chat at the message (and whatever the surface closes with it). */
    onJump: () => void;
    /**
     * `label` (default): a small text button with the icon. `icon`: an icon button named by the
     * label (also its tooltip). `row`: the bare 24 px icon button of a chat bubble's trailing
     * column, shown on row hover and on keyboard focus (`ROW_ACTION_REVEAL`).
     */
    display?: 'label' | 'icon' | 'row';
    /**
     * `label` and `icon`: `ghost` (default) inside cards and lists, `secondary` in a dialog
     * footer, `overlay` on a dark viewer surface.
     */
    variant?: 'ghost' | 'secondary' | 'overlay';
    className?: string;
    /** What the button belongs to (a card's date), when several share the name. */
    'aria-describedby'?: string;
    /** When the control opens a list of messages to choose from (the recap's slides with several). */
    'aria-haspopup'?: 'menu';
    'aria-expanded'?: boolean;
    'data-testid'?: string;
}

/**
 * The one "View in chat" control (`memories.common.jumpToChat`): every surface that shows a
 * message offers the jump through it. It only draws the control and stops the click from
 * reaching a parent; the caller decides what the jump does.
 */
export const ViewInChatButton: React.FC<ViewInChatButtonProps> = ({
    onJump, display = 'label', variant = 'ghost', className, ...rest
}) => {
    const { t } = useTranslation();
    const label = t('memories.common.jumpToChat');
    const onClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onJump();
    };
    if (display === 'row') {
        return (
            <button
                {...rest}
                type="button"
                aria-label={label}
                title={label}
                onClick={onClick}
                className={cn(ROW_ACTION_BUTTON, ROW_ACTION_REVEAL, className)}
            >
                <MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
        );
    }
    if (display === 'icon') {
        return (
            <IconButton
                {...rest}
                size="sm"
                variant={variant}
                aria-label={label}
                title={label}
                icon={<MessageCircle className="h-4 w-4" />}
                onClick={onClick}
                className={className}
            />
        );
    }
    return (
        <Button {...rest} variant={variant} size="sm" className={className} onClick={onClick}>
            <MessageCircle aria-hidden="true" className="h-4 w-4" />
            {label}
        </Button>
    );
};
