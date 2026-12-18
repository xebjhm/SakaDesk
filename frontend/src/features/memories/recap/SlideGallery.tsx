/**
 * Dev-only gallery of the recap 2.0 slides, on the `?view=design` page, so a slide author can
 * look at a slide against every data shape the backend really serves (the contract fixture).
 * The design page holds only an index (`#recap-gallery`): a row per fixture case with a link per
 * registered slide, then a row per named variant (`__fixtures__/galleryVariants.ts`), which the
 * gallery treats like a fixture case narrowed to the one slide its name starts with
 * (`variantSlideKey`). `&recap=<case>` draws that case's registered slides (a variant's own
 * slide only), each on its own 1280 × 800 layer; `&recap=<case>&slide=<key>` draws one alone (bare, or with `&stage=fit`
 * through `RecapStage` filling the window), which `scripts/shoot-recap-gallery.mjs` photographs;
 * `&at=<ms>` draws that one slide playing, its own clock (`useSlideClock`) held at that time;
 * `&call=<state>` draws the voice slide's call at a state only a press reaches, without sound.
 * `&player=<key>` draws the real `RecapPlayer` on the case, paused at that slide (`GalleryPlayer`),
 * so the player's chrome over a slide (the progress bar, a focused step zone) can be shot; a case
 * with a poster also gets the cover's Poster (a no-op here).
 * `?view=design&recapEntry=<stage>` draws the recap's member wait held at a stage, or its failed card
 * (`failed`) (`RecapEntryShot`).
 * `?view=design&posterPage=<case>` draws the poster page on a fixture case with a poster, as the
 * end of the story opens it (`PosterPageShot`), which `--poster-page <case>` photographs.
 * `?view=design&poster=<layout>` draws every year poster variant (`POSTER_VARIANTS`) in that layout,
 * unscaled, each under a link to its own page; `&variant=<name>` draws that one alone
 * (`PosterGalleryPage`), which `scripts/shoot-recap-gallery.mjs --poster <layout>` photographs.
 * `?view=design&posterStyle=<style>[&variant=<name>]` draws the Title page, Year map or Twelve months style of every style variant (`POSTER_STYLE_VARIANTS`), each under a link to its own page (`PosterStyleGalleryPage`), which `--poster-style <style>` photographs.
 * `?view=design&recapOpening=<key>[&roster=<n>][&stage=fit]`: one slide of the multi-member
 * opening, still (`OpeningShot`), which `--opening <key>` photographs.
 * Imported only by `design/DesignPage.tsx`, which main.tsx loads behind `import.meta.env.DEV`.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../../../i18n';
import { Atmosphere } from '../../../design/primitives';
import type { RecapOverview, RecapPayload, RecapSlide } from './api';
import { RECAP_CASES, recapCase, type RecapCaseName } from './__fixtures__/v8';
import { GALLERY_VARIANTS, GALLERY_VARIANT_NAMES, POSTER_STYLE_VARIANTS, POSTER_STYLE_VARIANT_SERVICE, POSTER_VARIANTS, galleryNickname, isGalleryVariant, type PosterVariant } from './__fixtures__/galleryVariants';
import { galleryHref, galleryPosterHref, galleryPosterStyleHref, galleryRecap, variantSlideKey, type EntryShotStage, type GalleryQuery, type OpeningQuery, type OpeningShotKey, type PosterPageCase, type PosterStyleShot } from './gallery';
import { openingRoster } from './__fixtures__/openingRoster';
import { openingPayload } from './openingSlides';
import { PosterPage } from './poster/PosterPage';
import { groupScopeStyle } from '../../../design/groupScope';
import { serviceGroupId } from '../../../config/serviceGroup';
import { posterFits, posterNickname, shownLayout, type PosterLayout } from './poster/posterFits';
import { PosterView } from './poster/PosterView';
import { slideSentence } from './poster/posterSelect';
import { styleData } from './poster/posterStyles';
import { TitlePage } from './poster/styles/TitlePage';
import { TwelveMonths } from './poster/styles/TwelveMonths';
import { YearMapPoster } from './poster/styles/YearMapPoster';
import { POSTER } from './poster/fitPoster';
import { useSoftFocus } from './poster/useSoftFocus';
import { useMeasure } from './poster/useMeasure';
import { RecapPlayer } from './RecapPlayer';
import { EntryPage, Failed } from './RecapEntry';
import { RecapPreparing } from './RecapPreparing';
import { RecapStage } from './RecapStage';
import { SLIDE_KEYS, SLIDE_REGISTRY, entryOf, showDurationMs, slideIsDark, type SlideEntry, type SlideRegistry, type PlayerSlide } from './slideRegistry';
import type { SlideProps } from './slides/common';
import { OpeningStars, OpeningTitles } from './slides/OpeningSlides';
import { SlideCallAt, type CallShotState } from './slides/kit/callShot';
import { SlideClockAt } from './slides/kit/useSlideClock';

/** The fan's nickname in the gallery (sample data); a named variant may draw another (`galleryNickname`). */
const GALLERY_NICKNAME = 'ゆき';

const noop = () => {};

interface SlideOnLayerProps {
    recap: RecapPayload;
    slide: RecapSlide;
    entry: SlideEntry<PlayerSlide['data']>;
    /** The registry the gallery draws from: a gate is handed the show's time through it, as the player does. */
    registry: SlideRegistry;
    serviceId: string;
    /** The fan's nickname drawn for the placeholder (a variant may name its own). */
    nickname: string;
    /** Draw it playing at this fixed time on its own clock instead of at its final frame. */
    atMs?: number | null;
    /** The voice slide's call held at this state (`SlideCallAt`). */
    call?: CallShotState | null;
}

/**
 * One slide at its final frame (`still`, not paused), with the callbacks the player would give it;
 * with `atMs`, playing (not `still`) with its own clock held at that time (`SlideClockAt`); with
 * `call`, the voice slide's call held at that state (`SlideCallAt`), drawn without sound.
 */
const SlideOnLayer: React.FC<SlideOnLayerProps> = ({ recap, slide, entry, registry, serviceId, nickname, atMs = null, call = null }) => {
    const Slide = entry.component;
    const callbacks = entry.gate
        ? { onStart: noop, showMs: showDurationMs(recap.slides, registry) }
        : { onHoldForMedia: noop, onMediaEnd: noop };
    return (
        <SlideClockAt.Provider value={atMs}>
            <SlideCallAt.Provider value={call}>
                <Slide
                    data={slide.data}
                    recap={recap}
                    nickname={nickname}
                    serviceId={serviceId}
                    reducedMotion={false}
                    paused={false}
                    still={atMs === null}
                    {...callbacks}
                />
            </SlideCallAt.Provider>
        </SlideClockAt.Provider>
    );
};

interface Shot {
    slide: RecapSlide;
    entry: SlideEntry<PlayerSlide['data']>;
}

/**
 * The slides of case `name` the registry can render, in play order; for a named variant only the
 * slide it is about, read from the slide keys (never from a registered key that merely starts
 * the name), and none when that slide is not registered.
 */
function shotsOf(name: string, recap: RecapPayload, registry: SlideRegistry): Shot[] {
    const shots = recap.slides.flatMap((slide) => {
        const entry = entryOf(slide, registry);
        return entry ? [{ slide, entry }] : [];
    });
    if (!isGalleryVariant(name)) return shots;
    const own = variantSlideKey(name, SLIDE_KEYS);
    return own !== null && own in registry ? shots.filter(({ slide }) => slide.key === own) : [];
}

const isCase = (name: string): name is RecapCaseName => (RECAP_CASES as string[]).includes(name);

/** Every gallery case: the fixture's cases in file order, then the named variants. */
const GALLERY_CASES: Array<{ name: string; variant: boolean }> = [
    ...RECAP_CASES.map((name) => ({ name, variant: false })),
    ...GALLERY_VARIANT_NAMES.map((name) => ({ name, variant: true })),
];

/** The payload of a fixture case or a named variant, or null for an unknown name. */
function payloadOf(name: string): RecapPayload | null {
    if (isCase(name)) return recapCase(name);
    if (isGalleryVariant(name)) return GALLERY_VARIANTS[name]();
    return null;
}

interface GalleryProps {
    /** The slides to show; the app's registry unless a test hands its own. */
    registry?: SlideRegistry;
    /** The service the design page previews (its group colours are applied to the page). */
    serviceId: string;
}

/** The design page's index (`#recap-gallery`): no stage is drawn here. */
export const SlideGallery: React.FC<Omit<GalleryProps, 'serviceId'>> = ({ registry = SLIDE_REGISTRY }) => {
    const { t } = useTranslation();
    const rows = useMemo(() => GALLERY_CASES.flatMap(({ name, variant }) => {
        const recap = payloadOf(name);
        const keys = recap ? shotsOf(name, recap, registry).map(({ slide }) => slide.key) : [];
        return keys.length ? [{ name, variant, keys }] : [];
    }), [registry]);
    return (
        <section id="recap-gallery" data-testid="recap-gallery" className="flex flex-col gap-4">
            <h2 className="text-heading font-semibold text-primary">{t('designPage.recapGallery')}</h2>
            {rows.length === 0 && <p className="text-body text-muted">{t('designPage.recapGalleryEmpty')}</p>}
            {rows.length > 0 && (
                <ul className="flex flex-col gap-2">
                    {rows.map(({ name, variant, keys }) => (
                        <li key={name} data-gallery-case={name} data-variant={variant ? 'true' : undefined} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            {variant && <span className="rounded-pill bg-accent-subtle px-2 text-caption font-semibold text-accent-strong">{t('designPage.recapGalleryVariant')}</span>}
                            <a href={galleryHref(name)} className="text-body font-semibold text-accent-strong underline">{name}</a>
                            <span className="text-caption text-muted">{t('designPage.recapGalleryCase', { count: keys.length })}</span>
                            {keys.map((key) => (
                                <a key={key} href={galleryHref(name, key)} data-recap-shot={`${name}-${key}`} data-case={name} data-slide={key} className="text-small text-accent underline">
                                    {key}
                                </a>
                            ))}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
};

const Missing: React.FC<{ query: GalleryQuery }> = ({ query }) => {
    const { t } = useTranslation();
    return (
        <p data-testid="recap-gallery-missing" className="p-6 text-body text-secondary">
            {query.slide === null
                ? t('designPage.recapGalleryMissingCase', { recapCase: query.recapCase })
                : t('designPage.recapGalleryMissing', { recapCase: query.recapCase, slide: query.slide })}
        </p>
    );
};

/** The gap between the player's key presses: each lands after the previous step has rendered. */
const PRESS_GAP_MS = 120;

/**
 * The real player on `recap`, paused at slide `index` (of the slides the registry plays) and drawn
 * at its final frame. It is driven only by the keys a fan presses, sent to the window one at a
 * time: → leaves the cover (a gate), Space pauses, then → steps on, so the slide is reached by a
 * step while paused and is drawn complete (`STILL_CLASS`), never frozen mid-entrance; the slide
 * right after the cover is reached by stepping one past it and back. `data-ready` marks the end.
 */
const GalleryPlayer: React.FC<{ recap: RecapPayload; index: number; registry: SlideRegistry; serviceId: string; nickname: string }> = ({
    recap, index, registry, serviceId, nickname,
}) => {
    const [ready, setReady] = useState(index === 0);
    useEffect(() => {
        if (index === 0) return undefined;
        const keys = ['ArrowRight', ' ', ...(index === 1 ? ['ArrowRight', 'ArrowLeft'] : new Array<string>(index - 1).fill('ArrowRight'))];
        const timers = keys.map((key, i) => window.setTimeout(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key }));
            if (i === keys.length - 1) setReady(true);
        }, (i + 1) * PRESS_GAP_MS));
        return () => timers.forEach((id) => window.clearTimeout(id));
    }, [index]);
    return (
        <div data-testid="recap-gallery-player" data-ready={ready ? 'true' : 'false'} className="flex h-screen w-screen overflow-hidden bg-memories-paper">
            <RecapPlayer recap={recap} nickname={nickname} serviceId={serviceId} registry={registry} onClose={noop} onPoster={recap.poster ? noop : undefined} />
        </div>
    );
};

/**
 * The recap's member wait held at a stage (`?view=design&recapEntry=<stage>`), for the shoot script;
 * `failed` draws the member load's timeout card (Retry) that can follow the wait. Both sit on the
 * entry's paper page (`EntryPage`) with Back to the list in its header, as in the app.
 * `h-full`: the atmosphere's content box is not a flex row, and the page fills the full pane as
 * it does in the app's content sheet.
 */
export const RecapEntryShot: React.FC<{ stage: EntryShotStage }> = ({ stage }) => {
    const { t } = useTranslation();
    return (
        <Atmosphere className="flex h-screen w-screen">
            <div data-testid="recap-gallery-entry" data-ready="true" className="flex h-full flex-1">
                <EntryPage service="hinatazaka46" onBack={() => {}} backLabel={t('recap.poster.backToList')}>
                    {stage === 'failed'
                        ? <Failed failure="timeout" onRetry={() => {}} />
                        : <RecapPreparing stage={stage} onCancel={() => {}} />}
                </EntryPage>
            </div>
        </Atmosphere>
    );
};

const OPENING_SHOT: Record<OpeningShotKey, React.FC<SlideProps<RecapOverview>>> = {
    o1_stars: OpeningStars,
    o2_titles: OpeningTitles,
};

/**
 * One slide of the multi-member opening, drawn still (`?view=design&recapOpening=<key>`), for the
 * shoot script: on the bare 1280 × 800 layer, or through `RecapStage` with `&stage=fit`.
 * `&roster=<n>` swaps the fixture's overview for a generated roster of that size.
 */
export const OpeningShot: React.FC<{ shot: OpeningShotKey; roster: OpeningQuery['roster']; fit: boolean }> = ({ shot, roster, fit }) => {
    const overview = useMemo(() => openingRoster(roster), [roster]);
    const Slide = OPENING_SHOT[shot];
    const slide = (
        <Slide data={overview} recap={openingPayload(overview)} nickname={GALLERY_NICKNAME} serviceId="" reducedMotion={false} paused={false} still />
    );
    if (fit) {
        return (
            <div data-testid="recap-gallery-single" data-recap-shot={`opening-${shot}`} className="h-screen w-screen overflow-hidden bg-memories-paper">
                <RecapStage slideKey={shot} paused={false} reducedMotion={false} dark={false}>{slide}</RecapStage>
            </div>
        );
    }
    return (
        <div data-testid="recap-gallery-single" data-recap-shot={`opening-${shot}`} className="relative h-[800px] w-[1280px] overflow-hidden bg-memories-paper">
            {slide}
        </div>
    );
};

/**
 * The year poster page on a fixture case (`?view=design&posterPage=<case>`), opened from the end of
 * the story, on the app's sheet with the group's colours, for the shoot script. Its choice writes
 * go nowhere (no backend on the design page): they fail, which a shot of the first frame never sees.
 * A poster with no photos (`standard`: the Year map alone) takes a stand-in room path.
 */
export const PosterPageShot: React.FC<{ recapCase: PosterPageCase; serviceId: string }> = ({ recapCase, serviceId }) => {
    const [recap, setRecap] = useState(() => galleryRecap(payloadOf(recapCase)!));
    return (
        <div data-testid="recap-gallery-poster-page" data-ready="true" className="flex h-screen w-screen bg-sheet" style={groupScopeStyle(serviceGroupId(serviceId))}>
            <PosterPage
                recap={recap}
                service={serviceId}
                memberPath={recap.poster!.photos[0]?.member_path ?? `gallery/${recap.member.id}`}
                nickname={galleryNickname(recapCase, GALLERY_NICKNAME)}
                surface="end"
                onRecap={setRecap}
                onWatchAgain={noop}
                onBack={noop}
            />
        </div>
    );
};

/** A gallery page: one case's registered slides, or one slide of it alone with no page chrome. */
export const SlideGalleryPage: React.FC<GalleryProps & { query: GalleryQuery }> = ({ query, registry = SLIDE_REGISTRY, serviceId }) => {
    const recap = useMemo(() => {
        const payload = payloadOf(query.recapCase);
        return payload ? galleryRecap(payload) : null;
    }, [query.recapCase]);
    const shots = useMemo(() => (recap ? shotsOf(query.recapCase, recap, registry) : []), [query.recapCase, recap, registry]);
    const picked = query.slide === null ? shots : shots.filter(({ slide }) => slide.key === query.slide);
    const nickname = galleryNickname(query.recapCase, GALLERY_NICKNAME);
    if (recap && query.player !== undefined) {
        const playable = recap.slides.filter((s) => registry[s.key]);
        const index = playable.findIndex((s) => s.key === query.player);
        if (index >= 0) return <GalleryPlayer recap={recap} index={index} registry={registry} serviceId={serviceId} nickname={nickname} />;
        return <Missing query={{ ...query, slide: query.player }} />;
    }
    if (!recap || picked.length === 0) return <Missing query={query} />;

    if (query.slide === null) {
        return (
            <div data-testid="recap-gallery-case" data-case={query.recapCase} className="flex flex-col gap-8 bg-memories-paper p-6">
                {picked.map(({ slide, entry }) => (
                    <figure key={slide.key} data-case={query.recapCase} data-key={slide.key} className="flex flex-col gap-2">
                        <figcaption className="text-caption text-muted">{`${query.recapCase} · ${slide.key}`}</figcaption>
                        <div data-testid="recap-gallery-layer" className="relative h-[800px] w-[1280px] shrink-0 overflow-hidden rounded-xl bg-memories-paper shadow-sheet">
                            <SlideOnLayer recap={recap} slide={slide} entry={entry} registry={registry} serviceId={serviceId} nickname={nickname} />
                        </div>
                    </figure>
                ))}
            </div>
        );
    }

    const { slide, entry } = picked[0];
    const shot = `${query.recapCase}-${slide.key}`;
    const onLayer = <SlideOnLayer recap={recap} slide={slide} entry={entry} registry={registry} serviceId={serviceId} nickname={nickname} atMs={query.atMs ?? null} call={query.call ?? null} />;
    if (query.fit) {
        return (
            <div data-testid="recap-gallery-single" data-recap-shot={shot} className="h-screen w-screen overflow-hidden bg-memories-paper">
                <RecapStage slideKey={slide.key} paused={false} reducedMotion={false} dark={slideIsDark(slide, registry)}>
                    {onLayer}
                </RecapStage>
            </div>
        );
    }
    return (
        <div data-testid="recap-gallery-single" data-recap-shot={shot} className="relative h-[800px] w-[1280px] overflow-hidden bg-memories-paper">
            {onLayer}
        </div>
    );
};

/** The gallery's poster member and year (invented). */
const POSTER_MEMBER = '空野 ひかり';
const POSTER_YEAR = 2026;
const POSTER_VARIANT_NAMES = Object.keys(POSTER_VARIANTS);

/**
 * One poster variant in `layout`, or full-bleed when the paper layout cannot hold its sentence
 * (`shownLayout`, as the page draws it; the frame's `data-layout` is the layout asked for and the
 * view's the one drawn), its fits computed as the app computes them (`posterFits`, measured in the
 * real fonts by `useMeasure`, renewed when a web font loads) and its soft bitmap made once
 * (`useSoftFocus`). With `single`, it sits alone in the shot frame
 * (`recap-gallery-poster`), whose `data-ready` turns "true" only once the picture is settled
 * (Soft focus off, or its bitmap ready or failed), so a soft shot never captures a bitmap still being made.
 */
const GalleryPoster: React.FC<{ layout: PosterLayout; variant: PosterVariant; serviceId: string; single?: boolean; name?: string }> = ({
    layout, variant, serviceId, single = false, name,
}) => {
    const measure = useMeasure(posterNickname(variant));
    const { fit, paper } = useMemo(() => posterFits(variant, measure), [variant, measure]);
    // The page's own rule: paper is drawn only while it holds the sentence whole.
    const shown = shownLayout(layout, paper);
    const boxW = shown === 'full' ? POSTER.W : paper.photo.w;
    const boxH = shown === 'full' ? POSTER.H : paper.photo.h;
    const requests = useMemo(() => [{ src: variant.photo.media_url, box: { w: boxW, h: boxH } }], [variant.photo.media_url, boxW, boxH]);
    const softened = useSoftFocus(requests, variant.soft);
    const poster = (
        <PosterView
            layout={shown}
            photo={variant.photo}
            date={variant.date}
            phraseCount={variant.phraseCount ?? null}
            year={POSTER_YEAR}
            serviceId={serviceId}
            memberName={POSTER_MEMBER}
            nickname={variant.nickname}
            showNickname={variant.showNickname}
            soft={variant.soft}
            photoSrc={softened.urlOf(variant.photo.media_url)}
            weekly={variant.weekly}
            fit={fit}
            paper={paper}
        />
    );
    if (!single) return poster;
    const settled = softened.status !== 'pending';
    return (
        <div
            data-testid="recap-gallery-poster"
            data-ready={settled ? 'true' : 'false'}
            data-soft={softened.status}
            data-layout={layout}
            data-variant={name}
            className="inline-block bg-sunken p-6"
        >
            {poster}
        </div>
    );
};

/**
 * The poster gallery (`?view=design&poster=<layout>[&variant=<name>]`). Without a variant: every
 * variant drawn unscaled, each under a link `a[data-poster-shot][data-variant]` to its own page.
 * With one: that poster alone in a `p-6` frame (`recap-gallery-poster`, `data-ready` once its
 * picture is settled), which the shoot script photographs.
 */
export const PosterGalleryPage: React.FC<{ layout: PosterLayout; variant: string | null; serviceId: string }> = ({ layout, variant, serviceId }) => {
    const { t } = useTranslation();
    // Built once per page: a fresh variant each render would renew the fits every time.
    const built = useMemo(
        () => POSTER_VARIANT_NAMES.filter((name) => variant === null || name === variant).map((name) => ({ name, v: POSTER_VARIANTS[name]() })),
        [variant],
    );
    if (variant !== null) {
        if (built.length === 0) {
            return (
                <p data-testid="recap-gallery-missing" className="p-6 text-body text-secondary">
                    {t('designPage.recapGalleryMissingCase', { recapCase: variant })}
                </p>
            );
        }
        return <GalleryPoster layout={layout} variant={built[0].v} serviceId={serviceId} single name={variant} />;
    }
    return (
        <div data-testid="recap-gallery-posters" data-layout={layout} className="flex flex-wrap gap-8 bg-sunken p-6">
            {built.map(({ name, v }) => (
                <figure key={name} className="flex flex-col gap-2">
                    <a href={galleryPosterHref(layout, name)} data-poster-shot={`${layout}-${name}`} data-variant={name} className="text-small text-accent underline">
                        {`${layout} · ${name}`}
                    </a>
                    <GalleryPoster layout={layout} variant={v} serviceId={serviceId} />
                </figure>
            ))}
        </div>
    );
};

/** One style of a payload, as the page draws it with Soft focus off and the nickname shown. */
const PosterStyleShotView: React.FC<{ style: PosterStyleShot; recap: RecapPayload; serviceId: string }> = ({ style, recap, serviceId }) => {
    const nickname = GALLERY_NICKNAME;
    const base = recap.poster!.styles.includes('sentence') ? slideSentence(recap) : null;
    const data = styleData(recap, { photo: base?.photo ?? null, text: base?.sentence.text ?? null }, posterNickname({ nickname, showNickname: true }));
    const foot = { year: recap.year, serviceId, memberName: recap.member.name, nickname, showNickname: true };
    if (style === 'title_page' && data.title.photo) return <TitlePage {...foot} photo={data.title.photo} facts={data.title.facts} line={data.title.line} />;
    if (style === 'year_map' && data.map) return <YearMapPoster {...foot} data={data.map} period={recap.period} counts={recap.poster!.counts} />;
    if (style === 'twelve_months') return <TwelveMonths {...foot} tiles={data.tiles} weekly={recap.poster!.weekly} />;
    return null;
};

/**
 * The poster style gallery (`?view=design&posterStyle=<style>[&variant=<name>]`): every variant of
 * the style, each under a link `a[data-poster-style-shot][data-variant]` to its own page, or one
 * alone in the shot frame (`recap-gallery-poster-style`, `data-ready="true"`: these styles wait for
 * nothing but their pictures), which `scripts/shoot-recap-gallery.mjs --poster-style <style>`
 * photographs.
 */
export const PosterStyleGalleryPage: React.FC<{ style: PosterStyleShot; variant: string | null; serviceId: string }> = ({ style, variant, serviceId }) => {
    const { t } = useTranslation();
    const variants = POSTER_STYLE_VARIANTS[style];
    const built = useMemo(
        () => Object.keys(variants).filter((name) => variant === null || name === variant).map((name) => ({ name, recap: galleryRecap(variants[name]()) })),
        [variants, variant],
    );
    if (variant !== null) {
        if (built.length === 0) {
            return <p data-testid="recap-gallery-missing" className="p-6 text-body text-secondary">{t('designPage.recapGalleryMissingCase', { recapCase: variant })}</p>;
        }
        return (
            <div data-testid="recap-gallery-poster-style" data-ready="true" data-style={style} data-variant={variant} className="inline-block bg-sunken p-6" style={groupScopeStyle(serviceGroupId(serviceId))}>
                <PosterStyleShotView style={style} recap={built[0].recap} serviceId={POSTER_STYLE_VARIANT_SERVICE[built[0].name] ?? serviceId} />
            </div>
        );
    }
    return (
        <div data-testid="recap-gallery-poster-styles" data-style={style} className="flex flex-wrap gap-8 bg-sunken p-6" style={groupScopeStyle(serviceGroupId(serviceId))}>
            {built.map(({ name, recap }) => (
                <figure key={name} className="flex flex-col gap-2">
                    <a href={galleryPosterStyleHref(style, name)} data-poster-style-shot={`${style}-${name}`} data-variant={name} className="text-small text-accent underline">{`${style} · ${name}`}</a>
                    <PosterStyleShotView style={style} recap={recap} serviceId={POSTER_STYLE_VARIANT_SERVICE[name] ?? serviceId} />
                </figure>
            ))}
        </div>
    );
};
