/**
 * Dev-only gallery of the recap 2.0 slides, on the `?view=design` page: every registered slide
 * of every case of the contract fixture, each on its own 1280 × 800 layer, so a slide author can
 * look at the slide against all the data shapes the backend really serves. With
 * `&recap=<case>&slide=<key>` the page shows that one slide alone (bare, or with `&stage=fit`
 * through `RecapStage` filling the window), which `scripts/shoot-recap-gallery.mjs` photographs.
 * Imported only by `design/DesignPage.tsx`, which main.tsx loads behind `import.meta.env.DEV`.
 */
import React, { useMemo } from 'react';
import { useTranslation } from '../../../i18n';
import type { RecapPayload, RecapSlide } from './api';
import { RECAP_CASES, recapCase, type RecapCaseName } from './__fixtures__/v7';
import { galleryRecap, type GalleryQuery } from './gallery';
import { RecapStage } from './RecapStage';
import { SLIDE_REGISTRY, entryOf, slideIsDark, type SlideEntry, type SlideRegistry, type PlayerSlide } from './slideRegistry';

/** The fan's nickname in the gallery (sample data). */
const GALLERY_NICKNAME = 'ゆき';

const noop = () => {};

interface SlideOnLayerProps {
    recap: RecapPayload;
    slide: RecapSlide;
    entry: SlideEntry<PlayerSlide['data']>;
    serviceId: string;
}

/** One slide at its final frame (`still`, not paused), with the callbacks the player would give it. */
const SlideOnLayer: React.FC<SlideOnLayerProps> = ({ recap, slide, entry, serviceId }) => {
    const Slide = entry.component;
    const callbacks = entry.gate ? { onStart: noop } : { onHoldForMedia: noop, onMediaEnd: noop };
    return (
        <Slide
            data={slide.data}
            recap={recap}
            nickname={GALLERY_NICKNAME}
            serviceId={serviceId}
            reducedMotion={false}
            paused={false}
            still
            {...callbacks}
        />
    );
};

interface Shot {
    recapCase: RecapCaseName;
    recap: RecapPayload;
    slide: RecapSlide;
    entry: SlideEntry<PlayerSlide['data']>;
}

/** Every (case, slide) pair the registry can render, in fixture and slide order. */
function useShots(registry: SlideRegistry): Shot[] {
    return useMemo(() => RECAP_CASES.flatMap((name) => {
        const recap = galleryRecap(recapCase(name));
        return recap.slides.flatMap((slide) => {
            const entry = entryOf(slide, registry);
            return entry ? [{ recapCase: name, recap, slide, entry }] : [];
        });
    }), [registry]);
}

interface GalleryProps {
    /** The slides to show; the app's registry unless a test hands its own. */
    registry?: SlideRegistry;
    /** The service the design page previews (its group colours are applied to the page). */
    serviceId: string;
}

/** The gallery section of the design page (`#recap-gallery`). */
export const SlideGallery: React.FC<GalleryProps> = ({ registry = SLIDE_REGISTRY, serviceId }) => {
    const { t } = useTranslation();
    const shots = useShots(registry);
    return (
        <section id="recap-gallery" data-testid="recap-gallery" className="flex flex-col gap-4">
            <h2 className="text-heading font-semibold text-primary">{t('designPage.recapGallery')}</h2>
            {shots.length === 0 && <p className="text-body text-muted">{t('designPage.recapGalleryEmpty')}</p>}
            {shots.map(({ recapCase: name, recap, slide, entry }) => (
                <figure key={`${name}-${slide.key}`} data-recap-shot={`${name}-${slide.key}`} data-case={name} data-key={slide.key} className="flex flex-col gap-2">
                    <figcaption className="text-caption text-muted">{`${name} · ${slide.key}`}</figcaption>
                    <div className="overflow-x-auto">
                        <div data-testid="recap-gallery-layer" className="relative h-[800px] w-[1280px] shrink-0 overflow-hidden rounded-xl bg-memories-paper shadow-sheet">
                            <SlideOnLayer recap={recap} slide={slide} entry={entry} serviceId={serviceId} />
                        </div>
                    </div>
                </figure>
            ))}
        </section>
    );
};

/** One slide of one case alone, with no page chrome (the screenshot page). */
export const SlideGallerySingle: React.FC<GalleryProps & { query: GalleryQuery }> = ({ query, registry = SLIDE_REGISTRY, serviceId }) => {
    const { t } = useTranslation();
    const found = useMemo(() => {
        if (!(RECAP_CASES as string[]).includes(query.recapCase)) return null;
        const recap = galleryRecap(recapCase(query.recapCase as RecapCaseName));
        const slide = recap.slides.find((s) => s.key === query.slide);
        const entry = slide && entryOf(slide, registry);
        return slide && entry ? { recap, slide, entry } : null;
    }, [query.recapCase, query.slide, registry]);

    if (!found) {
        return (
            <p data-testid="recap-gallery-missing" className="p-6 text-body text-secondary">
                {t('designPage.recapGalleryMissing', { recapCase: query.recapCase, slide: query.slide })}
            </p>
        );
    }
    const { recap, slide, entry } = found;
    const shot = `${query.recapCase}-${slide.key}`;
    const onLayer = <SlideOnLayer recap={recap} slide={slide} entry={entry} serviceId={serviceId} />;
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
