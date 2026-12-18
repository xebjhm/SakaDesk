/**
 * The poster page's "Pick…" dialog (spec §8.3, R4 Task 8): every photo of her year and her
 * sentences, so the fan can choose any of them for the poster. Two tabs (the tab pattern of
 * `MediaGalleryModal`: ← / → / Home / End move and select, roving `tabIndex`) in the `Modal`'s
 * toolbar, over one panel (the Photos tab alone with `photosOnly`: the Title page style picks only
 * its photo):
 *
 * - **Photos**: a four-column grid of square thumbnails, drawn only through `MemoryThumb` with
 *   `px` (the thumbnail route; like every media tile it falls back to the original file when no
 *   thumbnail can be served), ★ marked, 48 a page with Load more.
 * - **Sentences**: a filter field (sent {@link FILTER_DEBOUNCE_MS} after the last committed key,
 *   nothing during an IME composition, trimmed, at most 40 characters as the route accepts; while
 *   a new filter loads, the shown rows stay, busy and quiet, until its answer replaces them) over a list of her lines in Japanese with the
 *   nickname the poster draws (`nickname` is `posterNickname(...)`: a hidden one shows the mask,
 *   so a capture of the dialog gives nothing away), each with its date and ★; 50 a page. Her lines
 *   are stored with the placeholder `%%%` where the dialog shows the nickname, so a filter holding
 *   the fan's own nickname (`filterNickname`) is sent with the placeholder in its place (cut to
 *   the route's 40 characters).
 *
 * The routes order both lists (★ first). Every open loads from the top (the dialog's content
 * mounts with it); a page appended by Load more drops the items already shown (`samePhoto` /
 * `sameSentence`: the lists may change between two requests). A request superseded by a new
 * filter, a Retry, closing the dialog or unmount is aborted and its answer ignored, so nothing
 * sets state after unmount. Choosing an item closes the dialog (the `Modal` returns focus to its
 * opener, "Pick…") and hands the item to the page's choice machine. A list that fails to load
 * shows Retry and logs `recap_poster` `picker_failed` (`reason`, `error_code`, the filter's
 * length as `count`; never the filter text).
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { Button, Input, Modal, StatusBlock } from '../../../../design/primitives';
import { MemoriesFetchError, MemoriesTimeoutError, fetchRecapPhotos, fetchRecapSentences } from '../../api';
import { logRecapPoster } from '../../memoriesLog';
import { MemoryThumb } from '../../shared/MemoryThumb';
import type { RecapPhoto, RecapPickerPage, RecapSentence } from '../api';
import { monthDay } from '../recapCopy';
import { HerText } from '../slides/kit/HerText';
import { samePhoto, sameSentence } from './posterSelect';

/** The placeholder her stored lines hold where the fan's nickname is shown. */
const NICKNAME_PLACEHOLDER = '%%%';

/** The filter is sent this long after the last key. */
export const FILTER_DEBOUNCE_MS = 250;
/** The longest filter the sentences route accepts (after trimming). */
const FILTER_MAX = 40;

/**
 * The filter as the route matches it: the fan's own (non-empty) nickname replaced by the
 * placeholder, cut to {@link FILTER_MAX} (a short nickname grows into `%%%`). A cut filter is a
 * prefix of the intended one, so it finds more, never an error.
 */
function storedFilter(query: string, nickname: string): string {
    const nick = nickname.trim();
    return nick === '' ? query : query.split(nick).join(NICKNAME_PLACEHOLDER).slice(0, FILTER_MAX);
}
/** A grid tile's drawn edge in CSS px: the dialog's 464 px body in four columns with 8 px gaps. */
const TILE_PX = 110;

export interface PosterPickerProps {
    isOpen: boolean;
    service: string;
    year: number;
    memberPath: string;
    /** Her safe id (`safeMemberId`), for the breadcrumbs only; absent when it is not safe to log. */
    memberId?: string;
    /** The nickname as the poster draws it (`posterNickname`): '' shows the mask. */
    nickname: string;
    /** The fan's own nickname ('' when none): typed in the filter, it is sent as the placeholder. */
    filterNickname?: string;
    /** Focus returns to "Pick…" (the `Modal` restores focus to its opener). */
    onClose: () => void;
    onPickPhoto: (photo: RecapPhoto) => void;
    onPickSentence: (sentence: RecapSentence) => void;
    /** Draw the Photos tab alone (the Title page style picks only its photo). */
    photosOnly?: boolean;
}

type Tab = 'photos' | 'sentences';
const TABS: readonly Tab[] = ['photos', 'sentences'];
const TAB_LABEL: Record<Tab, string> = { photos: 'recap.picker.tabPhotos', sentences: 'recap.picker.tabSentences' };

/** A failed load as a log code: `timeout`, the server's reason code or HTTP status, else `network`. */
function loadErrorCode(e: unknown): string {
    if (e instanceof MemoriesTimeoutError) return 'timeout';
    if (e instanceof MemoriesFetchError) return e.code ?? String(e.httpStatus);
    return 'network';
}

interface ListState<T> {
    items: T[];
    next: number | null;
    /**
     * The first page's state. While it loads, the items of the last answer (a previous filter's)
     * stay on screen, busy; with none, the loading block shows. An error replaces the list.
     */
    status: 'loading' | 'ready' | 'error';
    /** Load more's state. */
    more: 'idle' | 'loading' | 'error';
}

/** A list whose first page is on its way. */
const loading = <T,>(): ListState<T> => ({ items: [], next: null, status: 'loading', more: 'idle' });

/**
 * One paged list: loads from the top while `active` and whenever `query` changes (keeping the
 * shown items until the answer replaces them), appends the next page on `loadMore`, de-duplicated
 * by `same`. One request at a time: a new one aborts the last, and an aborted request's answer
 * (or failure) is ignored. Unmount aborts.
 */
function usePagedList<T>(
    active: boolean,
    query: string,
    fetchPage: (offset: number, signal: AbortSignal) => Promise<RecapPickerPage<T>>,
    same: (a: T, b: T) => boolean,
    onFail: (e: unknown) => void,
) {
    const [state, setState] = useState<ListState<T>>(loading);
    const ctl = useRef<AbortController | null>(null);
    // What a request reads when it starts (the callbacks of the latest render).
    const live = useRef({ fetchPage, same, onFail });
    useEffect(() => { live.current = { fetchPage, same, onFail }; });

    const load = (offset: number) => {
        ctl.current?.abort();
        const mine = new AbortController();
        ctl.current = mine;
        const first = offset === 0;
        setState((s) => (first ? { ...s, status: 'loading', more: 'idle' } : { ...s, more: 'loading' }));
        live.current.fetchPage(offset, mine.signal).then((page) => {
            // Unreachable with the real fetch (`api.ts` links the abort to the body read, so an
            // aborted request rejects), kept so an answer that resolves anyway after its abort (a
            // future cache, a different client) can never land on a newer query's list.
            if (mine.signal.aborted) return;
            setState((s) => {
                const kept = first ? [] : s.items;
                const fresh = page.items.filter((item) => !kept.some((k) => live.current.same(k, item)));
                return { items: [...kept, ...fresh], next: page.next_offset, status: 'ready', more: 'idle' };
            });
        }, (e: unknown) => {
            if (mine.signal.aborted) return;
            live.current.onFail(e);
            setState((s) => (first ? { ...loading<T>(), status: 'error' } : { ...s, more: 'error' }));
        });
    };

    useEffect(() => {
        if (!active) return undefined;
        load(0);
        return () => ctl.current?.abort();
    // `load` reads everything else through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, query]);

    return {
        state,
        reload: () => load(0),
        loadMore: () => { if (state.next !== null) load(state.next); },
    };
}

/** ★: the star colour, and its name for a screen reader. */
const StarMark: React.FC<{ label: string; className?: string }> = ({ label, className }) => (
    <>
        <Star aria-hidden="true" className={cn('h-4 w-4 shrink-0 fill-current text-semantic-star', className)} />
        <span className="sr-only">{label}</span>
    </>
);

/** Load more, or its failure with Retry, under a list. */
const More: React.FC<{ more: ListState<unknown>['more']; hasNext: boolean; onMore: () => void }> = ({ more, hasNext, onMore }) => {
    const { t } = useTranslation();
    if (more === 'error') {
        return <StatusBlock kind="error" variant="inline" surface="recap_picker" title={t('recap.picker.loadFailed')} onRetry={onMore} className="mt-4 justify-center" />;
    }
    if (!hasNext) return null;
    return (
        <div className="mt-4 flex justify-center">
            <Button variant="secondary" size="sm" loading={more === 'loading'} onClick={onMore}>{t('recap.picker.loadMore')}</Button>
        </div>
    );
};

/**
 * The first page's loading or error block; null once the list is there, or while a new query
 * loads over the items still shown (the list is then marked busy instead).
 */
function firstPageBlock(state: ListState<unknown>, onRetry: () => void, loadFailed: string): React.ReactNode {
    const { status } = state;
    if (status === 'loading' && state.items.length === 0) return <StatusBlock kind="loading" variant="dialog" surface="recap_picker" />;
    if (status === 'error') return <StatusBlock kind="error" variant="dialog" surface="recap_picker" title={loadFailed} onRetry={onRetry} />;
    return null;
}

/** The dialog while open: its content (and so its lists) mounts with every open. */
const OpenPicker: React.FC<PosterPickerProps> = ({
    service, year, memberPath, memberId, nickname, filterNickname = '', onClose, onPickPhoto, onPickSentence, photosOnly = false,
}) => {
    const { t } = useTranslation();
    const tabsId = useId();
    // One panel, shown for the selected tab: both tabs control it.
    const panelId = `${tabsId}-panel`;
    const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ photos: null, sentences: null });
    const bodyRef = useRef<HTMLDivElement>(null);
    const tabList: readonly Tab[] = photosOnly ? ['photos'] : TABS;
    const [tab, setTab] = useState<Tab>('photos');
    // The Sentences tab loads when first shown, and keeps its list across tab switches.
    const [sentencesSeen, setSentencesSeen] = useState(false);
    const [filter, setFilter] = useState('');
    const [query, setQuery] = useState('');
    // An IME composition in progress (as `SearchModal`): nothing is sent until it is committed.
    const [composing, setComposing] = useState(false);

    // The debounce runs from the last committed change (a composition's end included).
    useEffect(() => {
        const next = filter.trim();
        if (composing || next === query) return undefined;
        const timer = setTimeout(() => setQuery(next), FILTER_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [filter, query, composing]);

    const fail = (reason: 'photo' | 'sentence', count?: number) => (e: unknown) => {
        logRecapPoster('picker_failed', { reason, error_code: loadErrorCode(e), ...(count ? { count } : {}), member_id: memberId });
    };
    const photos = usePagedList<RecapPhoto>(
        true, '', (offset, signal) => fetchRecapPhotos(service, year, memberPath, offset, signal), samePhoto, fail('photo'),
    );
    const sentences = usePagedList<RecapSentence>(
        sentencesSeen, query, (offset, signal) => fetchRecapSentences(service, year, memberPath, storedFilter(query, filterNickname), offset, signal), sameSentence,
        fail('sentence', query.length),
    );

    const selectTab = (next: Tab) => {
        setTab(next);
        if (next === 'sentences') setSentencesSeen(true);
        if (bodyRef.current) bodyRef.current.scrollTop = 0;
    };
    const onTabsKeyDown = (e: React.KeyboardEvent) => {
        const at = tabList.indexOf(tab);
        const next = e.key === 'ArrowRight' ? (at + 1) % tabList.length
            : e.key === 'ArrowLeft' ? (at - 1 + tabList.length) % tabList.length
            : e.key === 'Home' ? 0
            : e.key === 'End' ? tabList.length - 1
            : -1;
        if (next === -1) return;
        e.preventDefault();
        e.stopPropagation();
        selectTab(tabList[next]);
        tabRefs.current[tabList[next]]?.focus();
    };

    const choosePhoto = (photo: RecapPhoto) => { onClose(); onPickPhoto(photo); };
    const chooseSentence = (sentence: RecapSentence) => { onClose(); onPickSentence(sentence); };
    const starred = t('recap.picker.starred');
    const loadFailed = t('recap.picker.loadFailed');

    const tabs = (
        <div role="tablist" aria-label={t('recap.picker.title')} className="flex px-6" onKeyDown={onTabsKeyDown}>
            {tabList.map((id) => {
                const selected = tab === id;
                return (
                    <button
                        key={id}
                        type="button"
                        ref={(el) => { tabRefs.current[id] = el; }}
                        id={`${tabsId}-${id}`}
                        role="tab"
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        aria-controls={panelId}
                        onClick={() => selectTab(id)}
                        className={cn(
                            'relative flex-1 py-3 text-body font-semibold transition-colors duration-fast ease-standard',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                            selected ? 'text-accent-strong' : 'text-muted hover:text-secondary',
                        )}
                    >
                        {t(TAB_LABEL[id])}
                        {/* Hidden in forced colours: its background is painted Canvas over the inset selection outline. */}
                        {selected && <span aria-hidden="true" className="absolute bottom-0 left-4 right-4 h-1 rounded-pill bg-accent-border forced-colors:hidden" />}
                    </button>
                );
            })}
        </div>
    );

    const photoPanel = () => {
        const { state } = photos;
        const block = firstPageBlock(state, photos.reload, loadFailed);
        if (block) return block;
        if (state.items.length === 0) return <StatusBlock kind="empty" variant="dialog" surface="recap_picker" title={t('recap.picker.emptyPhotos')} />;
        return (
            <>
                <ul className="grid grid-cols-4 gap-2">
                    {state.items.map((photo) => (
                        <li key={`${photo.member_path}\u0000${photo.message_id}`}>
                            <button
                                type="button"
                                onClick={() => choosePhoto(photo)}
                                className="relative block w-full rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 forced-colors:outline forced-colors:outline-1"
                            >
                                <span className="sr-only">{t('recap.picker.photoLabel', { date: monthDay(photo.date, t) })}</span>
                                <MemoryThumb message={{ type: 'picture', media_url: photo.media_url }} px={TILE_PX} className="aspect-square w-full rounded-sm object-cover" />
                                {photo.favorited && (
                                    <span className="absolute right-1 top-1 flex rounded-pill bg-sheet p-0.5 shadow-sheet">
                                        <StarMark label={starred} />
                                    </span>
                                )}
                            </button>
                        </li>
                    ))}
                </ul>
                <More more={state.more} hasNext={state.next !== null} onMore={photos.loadMore} />
            </>
        );
    };

    const sentenceList = () => {
        const { state } = sentences;
        const block = firstPageBlock(state, sentences.reload, loadFailed);
        if (block) return block;
        if (state.items.length === 0) {
            // No filter: she has no sentence to offer (a phrase year); with one: nothing matches.
            const title = t(query === '' ? 'recap.picker.emptySentences' : 'recap.picker.empty');
            return <StatusBlock kind="empty" variant="dialog" surface="recap_picker" title={title} />;
        }
        const busy = state.status === 'loading';
        return (
            <>
                <ul
                    aria-busy={busy || undefined}
                    className={cn('flex flex-col gap-1 transition-opacity duration-fast ease-standard', busy && 'opacity-60')}
                >
                    {state.items.map((sentence) => (
                        <li key={`${sentence.member_path}\u0000${sentence.message_id}\u0000${sentence.text}`}>
                            <button
                                type="button"
                                onClick={() => chooseSentence(sentence)}
                                className="flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                                <span className="flex min-w-0 flex-1 flex-col gap-1">
                                    <span lang="ja">
                                        <HerText text={sentence.text} nickname={nickname} as="span" className="text-body text-primary" />
                                    </span>
                                    <span className="text-caption text-secondary">{monthDay(sentence.date, t)}</span>
                                </span>
                                {sentence.favorited && <StarMark label={starred} className="mt-1" />}
                            </button>
                        </li>
                    ))}
                </ul>
                {!busy && <More more={state.more} hasNext={state.next !== null} onMore={sentences.loadMore} />}
            </>
        );
    };

    return (
        <Modal
            isOpen
            onClose={onClose}
            title={t('recap.picker.title')}
            closeLabel={t('common.close')}
            header="plain"
            toolbar={tabs}
            bodyRef={bodyRef}
            className="h-full max-h-[40rem]"
        >
            <div role="tabpanel" id={panelId} aria-labelledby={`${tabsId}-${tab}`}>
                {tab === 'photos' ? photoPanel() : (
                    <div className="flex flex-col gap-4">
                        <Input
                            type="search"
                            aria-label={t('recap.picker.filter')}
                            placeholder={t('recap.picker.filter')}
                            maxLength={FILTER_MAX}
                            // The pill's fill is dropped in High Contrast: a border keeps the field's edge.
                            className="forced-colors:border"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                            onCompositionStart={() => setComposing(true)}
                            onCompositionEnd={(e) => { setComposing(false); setFilter(e.currentTarget.value); }}
                            // An IME dismissed by leaving the field sends no compositionend: without
                            // this the filter would stay held until the dialog closes.
                            onBlur={(e) => { if (composing) { setComposing(false); setFilter(e.currentTarget.value); } }}
                        />
                        {sentenceList()}
                    </div>
                )}
            </div>
        </Modal>
    );
};

/** The "Pick…" dialog; its lists load each time it opens. */
export const PosterPicker: React.FC<PosterPickerProps> = (props) => (props.isOpen ? <OpenPicker {...props} /> : null);
