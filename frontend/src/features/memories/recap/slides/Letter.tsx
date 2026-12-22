/**
 * Her letter (Ref §B.9): the best-scored long message of her year (`recap_text._consider_letter`)
 * on a paper sheet, with the day she wrote it, its character count as served, the phrases the
 * backend's word list marked drawn as highlights, and a polaroid of a photo
 * (`recap_slides_fan.letter_photo`: the best within ten days of the letter, else the best of the
 * letter's month, else the cover photo, never the closing sentence's photo; none without one),
 * captioned with that photo's own month. Without a letter, two or three of her short lines to the
 * fan as paper notes. The slide states
 * only what is served: it never ranks the letter, reads its marks or says why she wrote it.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Star } from 'lucide-react';
import { Trans, useTranslation } from '../../../../i18n';
import { cn } from '../../../../utils/classnames';
import { logRecapPlay } from '../../memoriesLog';
import type { LetterData } from '../api';
import { letterDate, letterNotes, letterPhotoMonth, letterTitleCopy, monthDay, type DatePart } from '../recapCopy';
import type { SlideProps } from './common';
import { heldAt } from './style';
import { Eyebrow, SlideSub, SlideTitle, Stamp } from './kit/chrome';
import { fitLetter, nextLetterFit, type LetterFit } from './kit/fitLetter';
import { HerText } from './kit/HerText';
import { letterLines, letterPieces, type LetterPiece } from './kit/letterPieces';
import { SlideFrame } from './kit/SlideFrame';
import { StagePhoto } from './kit/StagePhoto';
import { useSlideClockAt } from './kit/useSlideClock';

type LetterMode = Extract<LetterData, { mode: 'letter' }>;
type NotesMode = Extract<LetterData, { mode: 'notes' }>;

/** The highlights start drawing a second after the sheet, each this long after the one before. */
export const MARKS_AFTER_MS = 1000;
export const MARK_STEP_MS = 400;
/** The polaroid drops last, after the marks have begun (Ref §B.9.5). */
export const POLAROID_AFTER_MS = 2200;
/** Notes come up one after another. */
const NOTE_STEP_MS = 160;

/** The polaroid's window (Ref §B.9.1: 190 wide less the 8 px border, aspect 1 : 1.05), design px. */
const POLAROID_W = 174;
const POLAROID_H = 183;

const LETTER_SIZE: Record<LetterFit['size'], string> = {
    16: 'text-stage-16', 15: 'text-stage-15', 14: 'text-stage-14', 13: 'text-stage-13',
};

/** A title's clause (`<c>`): kept whole on its line, so a two-clause title breaks between them. */
const Clause: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <span data-testid="letter-clause" className="inline-block max-w-full">{children}</span>
);

/** The ★ inside the starred line: the fixed star colour, named, since it carries the word. */
const StarWord: React.FC<{ label: string; children?: React.ReactNode }> = ({ label }) => (
    <Star
        role="img"
        aria-label={label}
        strokeWidth={1.75}
        className="inline-block h-[1.1em] w-[1.1em] shrink-0 fill-current align-text-bottom text-semantic-star"
    />
);

/** The day as the large numeral; the units (月 / 日) small beside their numbers. */
const DateNumeral: React.FC<{ parts: DatePart[] }> = ({ parts }) => (
    <p data-testid="letter-date" className="mt-5 whitespace-nowrap font-display text-stage-60 font-light text-primary">
        {parts.map((part, i) => (part.small
            ? <span key={i} data-testid="letter-date-unit" className="mx-1 text-stage-25 font-normal text-secondary">{part.text}</span>
            : <React.Fragment key={i}>{part.text}</React.Fragment>))}
    </p>
);

/** One piece of the letter: her words, her marked words, or the backend's cut mark. */
const Piece: React.FC<{
    piece: LetterPiece; nickname: string; markStyle?: React.CSSProperties; animate: boolean; elided: string; afterMark: boolean;
}> = ({ piece, nickname, markStyle, animate, elided, afterMark }) => {
    if (piece.kind === 'elided') {
        // Not her words: muted, never marked, and said as what it is.
        return (
            <span data-testid="letter-elided" className="text-muted">
                <span aria-hidden="true">{piece.text}</span>
                <span className="sr-only">{elided}</span>
            </span>
        );
    }
    const words = <HerText as="span" text={piece.text} nickname={nickname} />;
    if (piece.kind === 'text') return words;
    const mark = (
        <mark
            data-testid="letter-mark"
            // A band behind each line of the phrase (`box-decoration-clone`), drawn left to right.
            className={cn(
                'bg-transparent bg-recap-mark bg-no-repeat font-semibold text-recap-letter-ink box-decoration-clone',
                animate && 'animate-recap-mark motion-reduce:animate-none',
            )}
            style={markStyle}
        >
            {words}
        </mark>
    );
    // A mark right after another stands a little apart, so two phrases read as two: a spacer
    // before it (a margin on the mark would repeat on each of its lines under box-decoration-clone).
    if (!afterMark) return mark;
    return (
        <>
            <span data-testid="letter-mark-gap" aria-hidden="true" className="inline-block w-0.5" />
            {mark}
        </>
    );
};

const LetterSheet: React.FC<{
    data: LetterMode; nickname: string; estimated: LetterFit; pieces: LetterPiece[]; calm: boolean; paused: boolean; at: number | null;
    onHold?: () => void;
}> = ({ data, nickname, estimated, pieces, calm, paused, at, onHold }) => {
    const { t } = useTranslation();
    // The estimate (`fitLetter`) is made against a font that may not be the one drawn. After
    // layout, a fitted letter taller than its paper takes the next outcome of the ladder (a
    // smaller size, two columns, at the end the scrolling letter) and is measured again, before
    // paint; once more when the fonts have loaded. Bounded by the ladder; nothing is ever cut.
    const [fit, setFit] = useState(estimated);
    const fitRef = useRef(fit);
    fitRef.current = fit;
    const paper = useRef<HTMLDivElement>(null);
    const overflowLogged = useRef(false);
    const checkFit = useRef(() => {});
    checkFit.current = () => {
        const el = paper.current;
        if (!el || fitRef.current.columns === 'scroll' || el.scrollHeight - el.clientHeight <= 1) return;
        if (!overflowLogged.current) {
            overflowLogged.current = true;
            logRecapPlay('data_fallback', { key: 'letter', reason: 'fit_overflow' });
        }
        setFit(nextLetterFit(fitRef.current));
    };
    useLayoutEffect(() => { checkFit.current(); }, [fit]);
    useEffect(() => {
        const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
        let live = true;
        fonts?.ready?.then(() => { if (live) checkFit.current(); });
        return () => { live = false; };
    }, []);
    const scroll = fit.columns === 'scroll';
    const scroller = useRef<HTMLDivElement>(null);
    // Whether the scrolling letter has more below: the fade says so, and goes at the end.
    const [more, setMore] = useState(true);
    const measure = () => {
        const el = scroller.current;
        if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 2);
    };
    useEffect(measure, [scroll]);
    // A reader who scrolls is reading: ask the player to hold the slide until they step on (once
    // a visit). Focus or hover alone is not a scroll. Never gated by `still` (a motion flag).
    const askedHold = useRef(false);
    const onScroll = () => {
        measure();
        if (askedHold.current) return;
        askedHold.current = true;
        onHold?.();
    };

    let mark = 0;
    const body = (
        <div
            data-testid="letter-text"
            className={cn(
                'whitespace-pre-wrap break-words font-reading text-recap-letter-ink [&_.underline]:whitespace-nowrap',
                LETTER_SIZE[fit.size],
                // Two balanced columns with the paper's hairline between them; a line never splits across.
                fit.columns === 2 && 'columns-2 gap-x-12 [column-fill:balance] [column-rule:1px_solid_var(--ds-mem-paper-line)]',
            )}
        >
            {letterLines(pieces).map((line, l) => (
                // One block per served line, so a column break falls between her lines, never
                // leaving a single visual line of one on either side (orphans / widows 2); strict
                // line breaking, so no line starts with a small kana, ー or closing punctuation.
                <p key={l} data-testid="letter-line" className="text-pretty [line-break:strict] [orphans:2] [widows:2]">
                    {line.length === 0 ? <br /> : line.map((piece, i) => {
                        // Each mark (a mark over a line break is one per line) draws in order.
                        const style = piece.kind === 'mark' ? heldAt(calm, paused, at, MARKS_AFTER_MS + mark++ * MARK_STEP_MS) : undefined;
                        const afterMark = piece.kind === 'mark' && line[i - 1]?.kind === 'mark';
                        return <Piece key={i} piece={piece} nickname={nickname} markStyle={style} animate={!calm} elided={t('recap.letter.elided')} afterMark={afterMark} />;
                    })}
                </p>
            ))}
        </div>
    );

    return (
        <div
            data-testid="letter-sheet"
            data-columns={String(fit.columns)}
            data-size={fit.size}
            // The sheet's area; a fitted letter's paper is its own size, centred in it.
            className={cn(
                'absolute bottom-[36px] top-[58px] flex flex-col justify-center',
                fit.columns === 2 ? 'left-[372px] right-[48px]' : 'left-[520px] right-[170px]',
            )}
        >
            {/* The paper fades up on an inner box, so the sheet's own placement never moves. */}
            <div
                ref={paper}
                data-testid="letter-paper"
                className={cn(
                    'relative overflow-hidden rounded-xs bg-memories-paper shadow-recap-print',
                    // A fitted letter's paper hugs it, equal space above and below (two columns
                    // balance at about half its height), never a strip; a scrolling one fills the area.
                    scroll ? 'h-full' : 'max-h-full min-h-[160px] px-11 py-9',
                    !calm && 'animate-reveal motion-reduce:animate-none',
                )}
                style={heldAt(calm, paused, at, 0)}
            >
                {data.favorited && (
                    <Star data-testid="letter-sheet-star" aria-hidden="true" strokeWidth={1.75} className="absolute right-5 top-3.5 h-5 w-5 fill-current text-semantic-star" />
                )}
                {scroll ? (
                    <>
                        {/* The one scrolling exception: the reader may Tab to it and scroll it (wheel,
                            arrows, Page keys, Space); the player leaves those keys to it. It never
                            scrolls by itself. The strip under it holds the hint that more follows. */}
                        <div
                            ref={scroller}
                            data-recap-scroll=""
                            role="region"
                            aria-label={t('recap.letter.scrollLabel')}
                            tabIndex={0}
                            onScroll={onScroll}
                            className="pointer-events-auto absolute inset-x-0 bottom-8 top-0 overflow-y-auto overscroll-contain px-11 pb-2 pt-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                        >
                            {body}
                        </div>
                        <ChevronDown
                            data-testid="letter-scroll-more"
                            aria-hidden="true"
                            strokeWidth={1.75}
                            className={cn('absolute bottom-2 left-1/2 h-5 w-5 -translate-x-1/2 text-muted', !more && 'invisible')}
                        />
                    </>
                ) : (
                    body
                )}
            </div>
        </div>
    );
};

const LetterView: React.FC<{ data: LetterMode; nickname: string; calm: boolean; paused: boolean; onHold?: () => void }> = ({ data, nickname, calm, paused, onHold }) => {
    const { t } = useTranslation();
    const at = useSlideClockAt();
    const estimated = useMemo(() => fitLetter(data.text, nickname), [data.text, nickname]);
    const { pieces, fallbacks: pieceFallbacks } = useMemo(() => letterPieces(data.text, data.highlights), [data.text, data.highlights]);
    const title = letterTitleCopy(data);
    const date = letterDate(data.date, t);
    const caption = data.photo ? letterPhotoMonth(data.photo.date, t) : null;

    const fallbacks = [
        ...pieceFallbacks,
        title.fallback,
        date ? null : 'bad_date',
        data.photo && !caption ? 'bad_photo_date' : null,
    ].filter((r): r is string => r !== null).join(',');
    useEffect(() => {
        // What the slide could not draw as served is left out or drawn plain; say so by code only.
        for (const reason of fallbacks ? fallbacks.split(',') : []) logRecapPlay('data_fallback', { key: 'letter', reason });
    }, [fallbacks]);

    return (
        <>
            <div data-testid="letter-column" className="absolute left-[60px] top-[96px] w-[300px]">
                <Eyebrow className="text-recap-letter-sepia">{t('recap.letter.eyebrow')}</Eyebrow>
                {date && <DateNumeral parts={date} />}
                <SlideTitle size={25} className="mt-4">
                    <span data-testid="letter-title">
                        <Trans i18nKey={title.key} count={title.params?.count as number | undefined} components={{ c: <Clause /> }} />
                    </span>
                </SlideTitle>
                {data.favorited && (
                    <SlideSub className="text-stage-15">
                        <span data-testid="letter-starred">
                            <Trans i18nKey="recap.letter.starred" components={{ star: <StarWord label={t('recap.letter.starLabel')} /> }} />
                        </span>
                    </SlideSub>
                )}
            </div>

            {data.photo && (
                // The tilt on the outer box, the drop on the inner one.
                <div data-testid="letter-polaroid" className="absolute bottom-[54px] left-[78px] w-[190px] -rotate-[4deg]">
                    <div
                        className={cn('relative bg-memories-paper p-2 pb-8 shadow-recap-print', !calm && 'origin-top animate-fan-in motion-reduce:animate-none')}
                        style={heldAt(calm, paused, at, POLAROID_AFTER_MS)}
                    >
                        <StagePhoto
                            photo={data.photo}
                            boxW={POLAROID_W}
                            boxH={POLAROID_H}
                            className="h-[183px] w-[174px] bg-memories-washi"
                        />
                        {caption && (
                            <Stamp size={11} className="absolute bottom-2.5 left-2.5 block">
                                <span data-testid="letter-polaroid-caption">{caption}</span>
                            </Stamp>
                        )}
                    </div>
                </div>
            )}

            <LetterSheet key={`${estimated.columns}-${estimated.size}`} data={data} nickname={nickname} estimated={estimated} pieces={pieces} calm={calm} paused={paused} at={at} onHold={onHold} />
        </>
    );
};

/** Notes lean like the reference: odd ones to the left edge tilted back, even ones to the right tilted forward. */
const NOTE_LEAN = ['self-start -rotate-[1.2deg]', 'self-end rotate-1'] as const;

const NotesView: React.FC<{ data: NotesMode; nickname: string; calm: boolean; paused: boolean }> = ({ data, nickname, calm, paused }) => {
    const { t } = useTranslation();
    const at = useSlideClockAt();
    const { notes, fallback } = useMemo(() => letterNotes(data), [data]);
    useEffect(() => {
        if (fallback) logRecapPlay('data_fallback', { key: 'letter', reason: fallback });
    }, [fallback]);

    return (
        <>
            <div data-testid="letter-column" className="absolute left-[60px] top-[96px] w-[300px]">
                <Eyebrow className="text-recap-letter-sepia">{t('recap.letter.notesEyebrow')}</Eyebrow>
                <SlideTitle size={30} className="mt-5">
                    <span data-testid="letter-title">
                        <Trans i18nKey="recap.letter.notesTitle" components={{ c: <Clause /> }} />
                    </span>
                </SlideTitle>
            </div>
            <ol className="absolute bottom-[60px] left-[392px] right-[56px] top-[96px] flex flex-col justify-center gap-6">
                {notes.map((note, i) => (
                    // 640 wide at most: the tilt and the side offset stay inside the 832 px column.
                    <li key={`${note.date}-${i}`} data-testid="letter-note" className={cn('max-w-[640px]', NOTE_LEAN[i % 2])}>
                        <div
                            className={cn('bg-memories-paper px-8 py-6 shadow-recap-print', !calm && 'animate-reveal motion-reduce:animate-none')}
                            style={heldAt(calm, paused, at, i * NOTE_STEP_MS)}
                        >
                            <Stamp size={12} className="mb-1.5 block">
                                <span data-testid="letter-note-date">{monthDay(note.date, t)}</span>
                            </Stamp>
                            <HerText
                                as="p"
                                text={note.text}
                                nickname={nickname}
                                className="text-stage-25 font-semibold text-recap-letter-ink phrase-break text-balance [line-break:strict] [&_.underline]:whitespace-nowrap"
                            />
                        </div>
                    </li>
                ))}
            </ol>
        </>
    );
};

export const Letter: React.FC<SlideProps<LetterData>> = ({ data, nickname, reducedMotion, paused, still, onHoldForMedia }) => {
    const calm = reducedMotion || still;
    return (
        <SlideFrame variant="letter" slideKey="letter">
            {data.mode === 'notes'
                ? <NotesView data={data} nickname={nickname} calm={calm} paused={paused} />
                : <LetterView data={data} nickname={nickname} calm={calm} paused={paused} onHold={onHoldForMedia && (() => onHoldForMedia('scroll'))} />}
        </SlideFrame>
    );
};
