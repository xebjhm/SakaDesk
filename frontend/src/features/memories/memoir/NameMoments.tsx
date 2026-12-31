import React, { useCallback, useState } from 'react';
import { ChevronLeft, Sparkles } from 'lucide-react';
import { Virtuoso, type ContextProp, type ItemProps, type ListProps } from 'react-virtuoso';
import { useTranslation } from '../../../i18n';
import { Avatar, Button, EmptyState, Pill } from '../../../design/primitives';
import { fetchNameMoments } from '../api';
import { FilmStrip } from '../favorites/FilmStrip';
import { logMemoriesToggle } from '../memoriesLog';
import { formatJstDate } from '../shared/jst';
import { MemoriesStatus } from '../shared/memoriesStatus';
import { MemoryText } from '../shared/MemoryText';
import { useMemoriesQuery } from '../shared/useMemoriesQuery';
import { ViewInChatButton } from '../../../core/common/ViewInChatButton';
import { jumpToChat } from '../shared/jumpToChat';
import type { NameMoment } from '../types';
import { formatCardDate } from './binderModel';
import { resizedAvatarUrl } from '../../messages/mediaUrl';
import { useAvatarWidth } from '../../messages/hooks/useAvatarWidth';

/** A row's avatar is `sm` (32 CSS px): it is loaded resized for that size. */
const ROW_AVATAR_PX = 32;

/** One moment row, memoised: opening or closing the film strip re-renders no row. */
const MomentRow = React.memo<{ moment: NameMoment; name: string; onOpen: (moment: NameMoment) => void }>(({ moment, name, onOpen }) => {
    const { i18n } = useTranslation();
    const avatarWidth = useAvatarWidth(ROW_AVATAR_PX);
    const m = moment.message;
    return (
        <div className="flex items-start gap-1">
            <button
                type="button"
                data-testid="name-moment"
                onClick={() => onOpen(moment)}
                className="flex min-w-0 flex-1 items-start gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent motion-reduce:transition-none"
            >
                <Avatar src={resizedAvatarUrl(m.avatar_url, avatarWidth)} name={name} size="sm" className="shrink-0" />
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-caption tabular-nums text-muted">{formatCardDate(formatJstDate(m.ts), i18n.language)}</span>
                    <MemoryText as="span" text={moment.sentence} underlineNickname className="text-body text-primary" />
                </span>
            </button>
            {/* Beside the row's own button (a button cannot hold another). */}
            <ViewInChatButton display="icon" className="mt-1 shrink-0" onJump={() => jumpToChat(m, name, 'names')} />
        </div>
    );
});
MomentRow.displayName = 'MomentRow';

/** The windowed list keeps list semantics: a `list` of `listitem`s. */
const MomentList = React.forwardRef<HTMLDivElement, ListProps & ContextProp<unknown>>(({ context: _context, ...rest }, ref) => (
    <div {...rest} ref={ref} role="list" />
));
MomentList.displayName = 'MomentList';
const MomentItem: React.FC<ItemProps<NameMoment> & ContextProp<unknown>> = ({ item: _item, context: _context, ...rest }) => (
    <div {...rest} role="listitem" />
);
const LIST_COMPONENTS = { List: MomentList, Item: MomentItem };

const momentKey = (i: number, moment: NameMoment) => `${moment.message.room}|${moment.message.id}|${i}`;

interface NameMomentsProps {
    service: string;
    /** Her chat path (any of her rooms). */
    memberPath: string;
    /** Her display name (the avatar's alt text). */
    name: string;
    /** Back to the binder tab. */
    onBack: () => void;
}

/**
 * The 被叫名字的瞬間 tab (spec 5.2): every sentence in which she wrote the nickname code, newest
 * first, each with its JST date, her avatar at the time and the sentence (`MemoryText` with the
 * nickname underlined). Year `Pill`s (「すべて」 then newest first) refetch with `year`; the pills
 * come from the unfiltered `years` and stay while a filtered list loads. A row opens the film strip
 * of that day at the message (`FilmStrip`, logged as `names`); the button beside it opens her chat
 * at the message (`memories_jump` from `names`). The list scrolls inside the pane and
 * is windowed (`react-virtuoso`, memoised rows): a heavy user has about 1,500 moments. Without any
 * moment a gentle `EmptyState` (no number) replaces the list and the pills.
 */
export const NameMoments: React.FC<NameMomentsProps> = ({ service, memberPath, name, onBack }) => {
    const { t } = useTranslation();
    const [picked, setPicked] = useState<{ path: string; year: number } | null>(null);
    const year = picked?.path === memberPath ? picked.year : undefined;
    const query = useMemoriesQuery('names', (signal) => fetchNameMoments(service, memberPath, year, signal), [service, memberPath, year], {
        count: (d) => d.items.length,
    });
    // `years` is the same for every filter: keep the person's last one for the pills.
    // Adopted during render (not in an effect), so the pills land in the same commit as the
    // list: an effect would leave one commit where the rows show and the pills do not yet.
    const [years, setYears] = useState<{ path: string; years: number[] } | null>(null);
    const loadedYears = query.data?.years;
    if (loadedYears && (years?.path !== memberPath || years.years !== loadedYears)) {
        setYears({ path: memberPath, years: loadedYears });
    }
    const pills = years?.path === memberPath ? years.years : [];

    const [open, setOpen] = useState<NameMoment | null>(null);
    const openMoment = useCallback((moment: NameMoment) => {
        setOpen(moment);
        logMemoriesToggle('film_strip', true);
    }, []);
    const close = () => {
        setOpen(null);
        logMemoriesToggle('film_strip', false);
    };

    let body: React.ReactNode;
    if (query.status !== 'ready' || !query.data) {
        body = <MemoriesStatus query={query} view="names" />;
    } else if (query.data.items.length === 0) {
        body = <EmptyState icon={<Sparkles />} title={t('memories.names.empty')} />;
    } else {
        body = (
            <Virtuoso
                data-testid="name-moments-list"
                className="min-h-0 flex-1"
                data={query.data.items}
                computeItemKey={momentKey}
                components={LIST_COMPONENTS}
                itemContent={(_i, moment) => <div className="px-2"><MomentRow moment={moment} name={name} onOpen={openMoment} /></div>}
            />
        );
    }

    return (
        <section className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-col gap-2 px-4 pb-2">
                <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-title text-primary">{t('memories.names.title')}</h3>
                    <Button variant="ghost" size="sm" onClick={onBack}>
                        <ChevronLeft aria-hidden="true" className="h-4 w-4" />
                        {t('memories.names.back')}
                    </Button>
                </div>
                {pills.length > 0 && (
                    <div role="group" className="flex flex-wrap gap-2">
                        <Pill selected={year === undefined} onClick={() => setPicked(null)}>{t('memories.names.allYears')}</Pill>
                        {pills.map((y) => (
                            <Pill key={y} selected={year === y} onClick={() => setPicked({ path: memberPath, year: y })}>{y}</Pill>
                        ))}
                    </div>
                )}
            </div>
            <div className="flex min-h-0 flex-1 flex-col pb-4">{body}</div>
            {open && (
                <FilmStrip
                    service={service}
                    memberPath={open.message.member_path}
                    date={formatJstDate(open.message.ts)}
                    focusId={open.message.id}
                    onClose={close}
                    from="names"
                />
            )}
        </section>
    );
};
