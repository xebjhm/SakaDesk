import React from 'react';
import { Heart, Users } from 'lucide-react';
import { useDelayedLoading } from '../../../design/loading';
import { Avatar, Skeleton, StatusBlock } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { cn } from '../../../utils/classnames';
import type { MemberPaneStatus } from './memberPaneStatus';
import { resizedAvatarUrl } from '../../messages/mediaUrl';
import { useAvatarWidth } from '../../messages/hooks/useAvatarWidth';

export interface MemberPaneItem {
    key: string;
    memberPath?: string;
    name: string;
    avatarUrl?: string | null;
    oshi?: boolean;
    /** The row's detail (a count, progress): under the name, or beside it on a wide rail (`variant`). */
    trailing?: React.ReactNode;
}

interface MemberPaneProps {
    items: MemberPaneItem[];
    /** The selected item's key; null = the all row. */
    selectedKey: string | null;
    /** The item's key, or null for the all row. */
    onSelect: (key: string | null) => void;
    /** Shows a first row for everyone (「全員」 / 「全部收藏」) with this label. */
    allLabel?: string;
    /** The all row's detail, drawn as an item's `trailing` is. */
    allTrailing?: React.ReactNode;
    /**
     * The member list's load state (default `ready`): `loading` draws skeleton rows after the
     * reveal delay, `error` / `timeout` an inline line with Retry (`onRetry`) below the all row.
     */
    status?: MemberPaneStatus;
    /** Retry of the member list (shown with `status` `error` / `timeout`). */
    onRetry?: () => void;
    /**
     * `rail`: the paper pages' rail (memoir, album): the selected row a white tile with an accent
     * bar; from lg the trailing count sits at the right edge on the name's line and drops under the
     * name when both do not fit, below lg it is always under the name as a second quiet line (a name
     * is never cut for a number). `stack` (default) keeps the trailing detail under the name.
     */
    variant?: 'stack' | 'rail';
    className?: string;
}

const AVATAR_PX = 32;

/** The pane's narrowest width, in rem: what it gets at the 960 x 640 minimum window. */
export const MEMBER_PANE_MIN_REM = 12.5;

/**
 * The pane's width beside a Memories page: about a quarter of the row, between 12.5rem and 15rem,
 * so the page's own content keeps room at the smallest window. At the minimum the name line
 * still holds a five-character name plus the oshi heart.
 */
export const MEMBER_PANE_WIDTH = 'w-[clamp(12.5rem,24%,15rem)]';

/** A trailing detail worth drawing: never a bare 0 (spec 1.1: no call-out of an absence). */
const shown = (trailing: React.ReactNode) => trailing !== undefined && trailing !== null && trailing !== 0;
/** A text or number trailing detail as a tooltip (its full value, also when read on hover). */
const plain = (trailing: React.ReactNode) =>
    typeof trailing === 'string' || typeof trailing === 'number' ? String(trailing) : undefined;

const ROW = cn(
    'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-body text-primary',
    'transition-colors duration-fast ease-standard hover:bg-sunken',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
);
// Name first: the name (with the oshi heart) has the whole first line to itself and the
// trailing detail sits on its own line below, so neither competes for the row's width. A narrow
// pane truncates only a long name, never down to 「全…」 beside a 「3·」.
const TEXT = 'flex min-w-0 flex-1 flex-col';
const NAME_LINE = 'flex min-w-0 items-center gap-1';
const NAME = 'min-w-0 truncate';
// The detail is the point of its line (「ボイス合計 2時間30分」): it wraps onto a second line, never an
// ellipsis, and only at its spaces (keep-all), so 「2時間30分」 stays whole; a word too long for the pane still breaks.
const TRAILING = 'min-w-0 break-keep break-words text-small tabular-nums text-muted';
// Group colour only on the selected row (identity / current state).
const SELECTED = 'bg-accent-subtle font-semibold text-accent-strong hover:bg-accent-subtle';
// Rail variant: the selected row is a white tile with an accent bar (state). From lg the count sits
// at the right edge of the name's line while both fit and drops under the name when they do not;
// below lg (a narrow pane) it is always under the name as a second quiet line, as in the stack, so
// a name is never cut to make room for a number.
const RAIL_SELECTED = 'relative bg-card font-semibold text-primary hover:bg-card';
const RAIL_TEXT = 'flex min-w-0 flex-1 flex-col lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-1';
// From lg the name line keeps its whole width (up to the row's), so when the name and the count do
// not fit on one row the count wraps under the name; the name truncates only when it alone is wider.
const RAIL_NAME_LINE = cn(NAME_LINE, 'lg:max-w-full lg:shrink-0');
// The all row's label is words, not a name: it wraps instead of being cut.
const ALL_LABEL = 'min-w-0 break-words';
const RAIL_TRAILING = 'min-w-0 break-keep break-words text-small tabular-nums text-secondary lg:ml-auto lg:shrink-0';
const RAIL_BAR = 'absolute inset-y-2 left-0 w-1 rounded-pill bg-accent';

/** Skeleton rows drawn while the member list loads. */
const SKELETON_ROWS = 6;

/** Six avatar + name skeleton rows under a labelled `role="status"`, from the reveal delay on. */
const LoadingRows: React.FC = () => {
    const { t } = useTranslation();
    const shownNow = useDelayedLoading(true);
    const label = t('loading.label');
    if (!shownNow) return <div role="status" aria-busy="true" aria-label={label} />;
    return (
        <div role="status" aria-label={label} className="relative flex flex-col gap-1">
            {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <div key={i} data-testid="member-pane-skeleton-row" className="flex items-center gap-3 px-3 py-2">
                    <Skeleton shape="circle" className="h-8 w-8 shrink-0" />
                    <Skeleton shape="line" className="w-24" />
                </div>
            ))}
            {/* Under reduced motion the skeletons hold still: the label says what is happening. */}
            <span className="sr-only px-3 text-small text-secondary motion-reduce:not-sr-only">{label}</span>
        </div>
    );
};

/**
 * The Memories left list (album, favorites, memoir, radio): an optional all row, then one
 * row per person with her avatar, name (`lang="ja"`), an oshi heart in the semantic oshi tone
 * (never the group accent) and a trailing detail (never a bare 0) on its own line below the name
 * (the `rail` variant from lg: at the right of the name's line while both fit), so a long detail
 * (「1 小時 1 分」) never takes the name's width; a detail too long for the pane wraps onto another
 * line instead of being cut. Scrolls inside itself.
 * While the list loads (`status` `loading`) the all row stays and six skeleton rows follow from
 * the reveal delay (`role="status"`, `loading.label`); a failed load shows an inline
 * `StatusBlock` below the all row: `memories.common.membersError` (error) or the Memories
 * timeout copy (timeout), each with Retry (`onRetry`; without one the line shows no button).
 */
export const MemberPane: React.FC<MemberPaneProps> = ({ items, selectedKey, onSelect, allLabel, allTrailing, status = 'ready', onRetry, variant = 'stack', className }) => {
    const { t } = useTranslation();
    const rail = variant === 'rail';
    const selectedClass = rail ? RAIL_SELECTED : SELECTED;
    const width = useAvatarWidth(AVATAR_PX);
    return (
        <nav className={cn('flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain p-2', className)}>
            {allLabel !== undefined && (
                <button
                    type="button"
                    onClick={() => onSelect(null)}
                    aria-current={selectedKey === null ? 'true' : undefined}
                    className={cn(ROW, selectedKey === null && selectedClass)}
                >
                    {rail && selectedKey === null && <span aria-hidden="true" data-rail-bar="" className={RAIL_BAR} />}
                    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill bg-sunken text-secondary">
                        <Users className="h-4 w-4" />
                    </span>
                    <span className={rail ? RAIL_TEXT : TEXT}>
                        <span data-testid="member-pane-all-label" className={ALL_LABEL}>{allLabel}</span>
                        {shown(allTrailing) && (
                            <span data-testid="member-pane-all-trailing" title={plain(allTrailing)} className={rail ? RAIL_TRAILING : TRAILING}>{allTrailing}</span>
                        )}
                    </span>
                </button>
            )}
            {status === 'loading' && <LoadingRows />}
            {(status === 'error' || status === 'timeout') && (
                status === 'timeout' && onRetry ? (
                    <StatusBlock
                        kind="timeout"
                        variant="inline"
                        surface="memories_members"
                        title={t('memories.common.timeout')}
                        hint={t('memories.common.timeoutHint')}
                        onRetry={onRetry}
                        retryLabel={t('memories.common.retry')}
                        className="px-3 py-2"
                    />
                ) : (
                    <StatusBlock
                        kind="error"
                        variant="inline"
                        surface="memories_members"
                        title={t(status === 'timeout' ? 'memories.common.timeout' : 'memories.common.membersError')}
                        onRetry={onRetry}
                        retryLabel={t('memories.common.retry')}
                        className="px-3 py-2"
                    />
                )
            )}
            {status === 'ready' && items.map((item) => {
                const selected = item.key === selectedKey;
                return (
                    <button
                        key={item.key}
                        type="button"
                        onClick={() => onSelect(item.key)}
                        aria-current={selected ? 'true' : undefined}
                        className={cn(ROW, selected && selectedClass)}
                    >
                        {rail && selected && <span aria-hidden="true" data-rail-bar="" className={RAIL_BAR} />}
                        <Avatar src={resizedAvatarUrl(item.avatarUrl, width)} name={item.name} size="sm" decorative />
                        <span className={rail ? RAIL_TEXT : TEXT}>
                            <span data-testid="member-pane-name-line" className={rail ? RAIL_NAME_LINE : NAME_LINE}>
                                <span lang="ja" title={item.name} data-testid="member-pane-name" className={NAME}>{item.name}</span>
                                {item.oshi && (
                                    <Heart
                                        data-testid="member-pane-oshi"
                                        aria-hidden="true"
                                        className="h-3.5 w-3.5 shrink-0 fill-semantic-oshi text-semantic-oshi-solid"
                                    />
                                )}
                            </span>
                            {shown(item.trailing) && (
                                <span data-testid="member-pane-trailing" title={plain(item.trailing)} className={rail ? RAIL_TRAILING : TRAILING}>{item.trailing}</span>
                            )}
                        </span>
                    </button>
                );
            })}
        </nav>
    );
};
