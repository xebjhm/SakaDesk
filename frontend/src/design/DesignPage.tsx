/**
 * Dev-only living style page (`?view=design`). Shows every token and every
 * primitive state for the selected group. Never shipped: main.tsx loads it
 * only behind `import.meta.env.DEV`.
 */
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, MessageCircle, Newspaper, Search, Settings, X } from 'lucide-react';
import { SUPPORTED_LANGUAGES, useTranslation, type SupportedLanguage } from '../i18n';
import { serviceThemes } from '../config/serviceThemes';
import { cn } from '../utils/classnames';
import { BrandScope } from './brandScope';
import { applyGroupTokens } from './applyTokens';
import { groupTokenVars } from './cssVars';
import { contrastRatio } from './contrast';
import { GROUP_IDS, SCALE_STEPS, brandInk, color, groupRoles, groupTokens, radius, shadow, typeScale, type GroupId, type RadiusStep, type ShadowStep, type TypeStep } from './tokens';
import {
    Atmosphere, Avatar, Badge, BusyContent, Button, Canvas, Card, CelebrationToast, EmptyState, MilestoneCard, DatePill, IconButton, InfoTip, Input, Menu, MenuItem, MenuSeparator, Modal, Pill,
    ProgressBar, RailItem, Select, Sheet, Skeleton, Spinner, StatusBlock, Switch, Textarea,
} from './primitives';
import { useLoadingStages } from './loading';
import { motion } from './tokens/motion';
import { PostcardPreview } from '../features/memories/memoir/PostcardPreview';
import { PaperPreview } from '../features/memories/shared/PaperPreview';
import { OpeningShot, PosterGalleryPage, PosterPageShot, PosterStyleGalleryPage, RecapEntryShot, SlideGallery, SlideGalleryPage } from '../features/memories/recap/SlideGallery';
import { PersonalGallery } from '../features/memories/recap/personal/PersonalGallery';
import { galleryEntryStage, galleryOpeningQuery, galleryPersonalQuery, galleryPosterPageCase, galleryPosterQuery, galleryPosterStyleQuery, galleryQuery } from '../features/memories/recap/gallery';
import { SERVICES } from '../data/services';
import { serviceGroupId } from '../config/serviceGroup';

// Full class names so Tailwind's scanner generates them.
const RADIUS_CLASS: Record<RadiusStep, string> = {
    none: 'rounded-none', xs: 'rounded-xs', sm: 'rounded-sm', md: 'rounded-md', lg: 'rounded-lg', xl: 'rounded-xl', full: 'rounded-full',
    tail: 'rounded-tail', card: 'rounded-card', sheet: 'rounded-sheet', pill: 'rounded-pill',
};
const SHADOW_CLASS: Record<ShadowStep, string> = {
    none: 'shadow-none', pill: 'shadow-pill', card: 'shadow-card', sheet: 'shadow-sheet',
};
const TYPE_CLASS: Record<TypeStep, string> = {
    caption: 'text-caption', small: 'text-small', body: 'text-body', title: 'text-title', heading: 'text-heading', display: 'font-display text-display', reading: 'text-reading',
};

const SEMANTIC_BANNER = {
    success: 'flex items-center gap-3 rounded-md border border-semantic-success bg-semantic-success-subtle px-4 py-2',
    warning: 'flex items-center gap-3 rounded-md border border-semantic-warning bg-semantic-warning-subtle px-4 py-2',
    danger: 'flex items-center gap-3 rounded-md border border-semantic-danger bg-semantic-danger-subtle px-4 py-2',
    info: 'flex items-center gap-3 rounded-md border border-semantic-info bg-semantic-info-subtle px-4 py-2',
} as const;
const SEMANTIC_ICON = {
    success: 'flex h-6 w-6 items-center justify-center rounded-full border border-semantic-success bg-semantic-success-icon text-caption font-bold text-semantic-success',
    warning: 'flex h-6 w-6 items-center justify-center rounded-full border border-semantic-warning bg-semantic-warning-icon text-caption font-bold text-semantic-warning',
    danger: 'flex h-6 w-6 items-center justify-center rounded-full border border-semantic-danger bg-semantic-danger-icon text-caption font-bold text-semantic-danger',
    info: 'flex h-6 w-6 items-center justify-center rounded-full border border-semantic-info bg-semantic-info-icon text-caption font-bold text-semantic-info',
} as const;
const SEMANTIC_TEXT = {
    success: 'text-small font-semibold text-semantic-success',
    warning: 'text-small font-semibold text-semantic-warning',
    danger: 'text-small font-semibold text-semantic-danger',
    info: 'text-small font-semibold text-semantic-info',
} as const;
const CONTEXTS = ['brand', ...GROUP_IDS] as const;

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
    <section className="flex flex-col gap-4">
        <h2 className="text-heading font-semibold text-primary">{title}</h2>
        {children}
    </section>
);

const Swatch: React.FC<{ name: string; value: string }> = ({ name, value }) => {
    const { t } = useTranslation();
    const ratio = contrastRatio(value, color.text.inverse);
    return (
        <Card className="flex w-44 flex-col overflow-hidden">
            <div className="h-14" style={{ background: value }} />
            <div className="flex flex-col gap-1 p-3">
                <span className="text-small font-semibold text-primary">{name}</span>
                <span className="break-all text-caption text-muted">{value}</span>
                <span className="text-caption text-secondary">
                    {ratio === null ? t('designPage.contrastNA') : t('designPage.contrast', { ratio: ratio.toFixed(1) })}
                </span>
            </div>
        </Card>
    );
};

// The recap stage tokens (docs/design/DESIGN_SYSTEM.md, "Recap stage"); full class names so Tailwind's scanner sees them.
const STAGE_TYPE: ReadonlyArray<readonly [step: number, cls: string]> = [
    [11, 'text-stage-11'],
    [12, 'text-stage-12'],
    [13, 'text-stage-13'],
    [14, 'text-stage-14'],
    [15, 'text-stage-15'],
    [16, 'text-stage-16'],
    [18, 'text-stage-18'],
    [22, 'text-stage-22'],
    [25, 'text-stage-25'],
    [30, 'text-stage-30'],
    [34, 'text-stage-34'],
    [38, 'text-stage-38'],
    [42, 'text-stage-42'],
    [46, 'text-stage-46'],
    [60, 'text-stage-60'],
    [72, 'text-stage-72'],
    [84, 'text-stage-84'],
    [132, 'text-stage-132'],
    [170, 'text-stage-170'],
];
const STAGE_COLORS = [
    'bg-recap-tint', 'bg-recap-heat-1', 'bg-recap-heat-2', 'bg-recap-heat-3', 'bg-recap-heat-4',
    'bg-recap-black', 'bg-recap-highlight', 'bg-recap-cell-line', 'bg-recap-on-dark-faint',
    'bg-recap-on-dark-soft', 'bg-recap-on-dark-mid', 'bg-recap-on-dark-strong', 'bg-recap-on-dark',
    'bg-recap-ink-faint', 'bg-recap-ink-mid', 'bg-recap-ink',
] as const;
const STAGE_BACKGROUNDS = [
    'bg-recap-warm', 'bg-recap-you', 'bg-recap-day', 'bg-recap-night', 'bg-recap-letter',
    'bg-recap-scrim-corner', 'bg-recap-scrim-top', 'bg-recap-hatch', 'bg-recap-mark',
] as const;
const STAGE_RADII = ['rounded-recap-bubble', 'rounded-recap-ask', 'rounded-recap-bar', 'rounded-recap-card'] as const;
const STAGE_SHADOWS = ['shadow-recap-card', 'shadow-recap-print', 'shadow-recap-ask', 'shadow-recap-ring'] as const;

/** The recap stage tokens in design px, unscaled; colours on dark show over `bg-recap-black`. */
const RecapStageSection: React.FC = () => {
    const { t } = useTranslation();
    const label = (text: string) => <span className="text-caption text-muted">{text}</span>;
    return (
        <Section title={t('designPage.recapStage')}>
            <div data-testid="recap-stage-preview" className="flex flex-col gap-6">
                <div className="flex flex-col gap-1 overflow-x-auto">
                    {STAGE_TYPE.map(([step, cls]) => (
                        <div key={step} className="flex items-baseline gap-4">
                            <span className="w-24 shrink-0 text-caption text-muted">{cls}</span>
                            <span className={cn('whitespace-nowrap font-display text-primary', cls)}>{t('designPage.sample')}</span>
                        </div>
                    ))}
                    <div className="flex flex-wrap gap-6 pt-2">
                        <span className="text-stage-13 tracking-stage-eyebrow text-accent-strong">tracking-stage-eyebrow</span>
                        <span className="text-stage-13 tracking-stage-meta text-muted">tracking-stage-meta</span>
                        <span className="font-display text-stage-46 tracking-stage-tight text-accent-strong">tracking-stage-tight</span>
                        <span className="h-40 font-reading text-stage-22 leading-stage-vertical tracking-stage-vertical text-primary [writing-mode:vertical-rl]"><span className="block">{t('designPage.sample')}</span><span className="block">{t('designPage.sample')}</span></span>
                    </div>
                </div>
                <div className="flex flex-wrap gap-3">
                    {STAGE_COLORS.map((cls) => (
                        <div key={cls} className="flex w-32 flex-col gap-1">
                            <div className={cn('rounded-sm p-1', cls.startsWith('bg-recap-ink') ? 'bg-memories-paper' : 'bg-recap-black')}><div className={cn('h-10 rounded-xs', cls)} /></div>
                            {label(cls)}
                        </div>
                    ))}
                    <div className="flex w-32 flex-col gap-1">
                        <div className="flex h-12 items-center justify-center rounded-sm bg-recap-black text-stage-16 font-semibold text-recap-highlight">{t('designPage.sample')}</div>
                        {label('text-recap-highlight')}
                    </div>
                    <div className="flex w-32 flex-col gap-1">
                        <div className="flex h-12 items-center justify-center rounded-sm bg-recap-letter font-reading text-stage-16 text-recap-letter-ink">{t('designPage.sample')}</div>
                        {label('text-recap-letter-ink')}
                    </div>
                </div>
                <div className="flex flex-wrap gap-3">
                    {STAGE_BACKGROUNDS.map((cls) => (
                        <div key={cls} className="flex w-48 flex-col gap-1">
                            <div className={cn('h-[120px] w-48 rounded-sm bg-recap-black', cls === 'bg-recap-hatch' || cls === 'bg-recap-mark' ? 'bg-memories-paper' : null, cls)} />
                            {label(cls)}
                        </div>
                    ))}
                </div>
                <div className="flex flex-wrap items-end gap-6 bg-memories-paper p-6 rounded-lg">
                    {STAGE_RADII.map((cls) => (
                        <div key={cls} className="flex flex-col gap-2">
                            <div className={cn('h-16 w-28 border-2 border-recap-heat-2 bg-recap-tint', cls)} />
                            {label(cls)}
                        </div>
                    ))}
                    {STAGE_SHADOWS.map((cls) => (
                        <div key={cls} className="flex flex-col gap-2">
                            <div className={cn('h-16 w-28 bg-memories-paper', cls === 'shadow-recap-ring' ? 'rounded-full w-16' : 'rounded-sm', cls)} />
                            {label(cls)}
                        </div>
                    ))}
                    <div className="flex flex-col gap-2">
                        <div className="relative h-16 w-28 overflow-hidden rounded-sm bg-recap-night">
                            <span className="absolute inset-0 m-auto h-8 w-8 rounded-full border border-recap-on-dark-mid motion-safe:animate-recap-ring" />
                            <span className="absolute inset-0 m-auto h-6 w-6 rounded-full bg-status-success motion-safe:animate-recap-pulse" />
                        </div>
                        {label('animate-recap-ring · animate-recap-pulse')}
                    </div>
                    <div className="flex flex-col gap-2">
                        <div className="flex h-16 w-28 items-end justify-center gap-1 rounded-sm bg-recap-day p-2">
                            {['h-6', 'h-10', 'h-12', 'h-8'].map((h) => (
                                <span key={h} className={cn('w-3 origin-bottom rounded-recap-bar bg-recap-on-dark motion-safe:animate-recap-grow', h)} />
                            ))}
                        </div>
                        {label('animate-recap-grow')}
                    </div>
                    <div className="flex flex-col gap-2">
                        <div className="flex h-16 w-28 items-center justify-center rounded-sm bg-recap-letter p-2">
                            <span lang="ja" className="bg-recap-mark bg-no-repeat font-reading text-small font-semibold text-recap-letter-ink box-decoration-clone motion-safe:animate-recap-mark">ありがとう</span>
                        </div>
                        {label('animate-recap-mark')}
                    </div>
                </div>
            </div>
        </Section>
    );
};

/** How long the "Play a wait" demo runs: past `verySlow`, so every stage shows. */
const LIVE_WAIT_MS = motion.loading.verySlow + 2000;

/** The loading primitives (docs/design/DESIGN_SYSTEM.md, "Loading and waiting"), plus a live 0 → 12 s wait. */
const LoadingSection: React.FC = () => {
    const { t } = useTranslation();
    const [playing, setPlaying] = useState(false);
    const [busy, setBusy] = useState(false);
    const live = useLoadingStages(playing);
    useEffect(() => {
        if (!playing) return undefined;
        const timer = setTimeout(() => setPlaying(false), LIVE_WAIT_MS);
        return () => clearTimeout(timer);
    }, [playing]);
    const label = (text: string) => <span className="text-caption text-muted">{text}</span>;
    return (
        <Section title={t('designPage.loading')}>
            <div className="flex flex-wrap items-center gap-6">
                {(['sm', 'md', 'lg'] as const).map((size) => <Spinner key={size} size={size} />)}
                <Spinner tone="muted" />
                <span className="text-accent"><Spinner tone="current" /></span>
                <Spinner labelVisibility="always" />
            </div>
            <div className="flex flex-wrap items-end gap-4">
                <div className="flex w-40 flex-col gap-2">{label('line')}<Skeleton shape="line" className="w-full" /></div>
                <div className="flex w-40 flex-col gap-2">{label('block')}<Skeleton shape="block" className="h-16 w-full" /></div>
                <div className="flex flex-col gap-2">{label('circle')}<Skeleton shape="circle" className="w-12" /></div>
                <div className="flex flex-col gap-2">{label('tile')}<Skeleton shape="tile" className="w-16" /></div>
                <div className="flex flex-col gap-2 bg-memories-paper p-2 rounded-sm">{label('paper')}<Skeleton shape="tile" tone="paper" className="w-16" /></div>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {(['shown', 'slow', 'verySlow'] as const).map((stage) => (
                    <Card key={stage} className="flex flex-col">
                        <div className="px-3 pt-3">{label(`loading · ${stage}`)}</div>
                        <StatusBlock
                            kind="loading"
                            surface="design_preview"
                            stage={stage}
                            onCancel={stage === 'verySlow' ? () => {} : undefined}
                        />
                    </Card>
                ))}
                <Card className="flex flex-col">
                    <div className="px-3 pt-3">{label('empty')}</div>
                    <StatusBlock kind="empty" surface="design_preview" icon={<Search />} title={t('designPage.sample')} />
                </Card>
                <Card className="flex flex-col">
                    <div className="px-3 pt-3">{label('error')}</div>
                    <StatusBlock kind="error" surface="design_preview" icon={<X />} onRetry={() => {}} />
                </Card>
                <Card className="flex flex-col">
                    <div className="px-3 pt-3">{label('timeout')}</div>
                    <StatusBlock kind="timeout" surface="design_preview" onRetry={() => {}} />
                </Card>
            </div>
            <div className="flex max-w-md flex-col gap-3">
                <ProgressBar value={0.4} label={t('loading.label')} valueText="40%" showLabel />
                <ProgressBar label={t('loading.label')} />
            </div>
            <div className="flex flex-wrap items-start gap-4">
                <Button size="sm" onClick={() => setBusy((b) => !b)}>{t('designPage.animate')}</Button>
                <BusyContent busy={busy} className="w-64">
                    <Card className="flex flex-col gap-1 p-4">
                        <span className="text-body font-semibold text-primary">{t('designPage.sample')}</span>
                        <span className="text-small text-secondary">{t('designPage.sample')}</span>
                    </Card>
                </BusyContent>
            </div>
            <div className="flex flex-wrap items-start gap-4">
                <Button size="sm" onClick={() => setPlaying(true)} loading={playing}>{t('designPage.playWait')}</Button>
                {playing && (
                    <Card data-testid="live-wait" data-stage={live.stage} className="flex w-80 flex-col">
                        <div className="px-3 pt-3">{label(live.stage)}</div>
                        <StatusBlock kind="loading" surface="design_preview" stage={live.stage} />
                    </Card>
                )}
            </div>
        </Section>
    );
};

function daysAgo(n: number): Date {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d;
}

export const DesignPage: React.FC = () => {
    const { t, i18n } = useTranslation();
    const [context, setContext] = useState<'brand' | GroupId>('hinatazaka');
    const group: GroupId = context === 'brand' ? 'hinatazaka' : context;
    const [replay, setReplay] = useState(0);
    const [filter, setFilter] = useState<'all' | 'unread'>('all');
    const [rail, setRail] = useState<'talk' | 'blog' | 'news'>('talk');
    const [moved, setMoved] = useState(false);
    const [landingKey, setLandingKey] = useState(0);
    const [modalOpen, setModalOpen] = useState(false);
    const [switchOn, setSwitchOn] = useState(true);
    const [noteText, setNoteText] = useState('');
    const [menuOpen, setMenuOpen] = useState(false);
    const menuTrigger = useRef<HTMLButtonElement>(null);

    useEffect(() => applyGroupTokens(group), [group]);

    // `?view=design&lang=zh-TW` opens the page in a given UI language.
    useEffect(() => {
        const lang = new URLSearchParams(window.location.search).get('lang');
        if (lang && lang in SUPPORTED_LANGUAGES) void i18n.changeLanguage(lang);
    }, [i18n]);

    // The recap slides read a service id; the design page previews a group.
    const serviceId = SERVICES.find((s) => serviceGroupId(s.id) === group)?.id ?? '';
    // `&recapEntry=<stage>`: the recap's member wait held at a stage, no page chrome.
    const entryStage = galleryEntryStage(window.location.search);
    if (entryStage) return <RecapEntryShot stage={entryStage} />;
    // `&posterPage=<case>`: the year poster page on a fixture case, no page chrome.
    const posterPage = galleryPosterPageCase(window.location.search);
    if (posterPage) return <PosterPageShot recapCase={posterPage} serviceId={serviceId} />;
    // `&posterStyle=<style>[&variant=<name>]`: the Title page, Year map or Twelve months gallery, no page chrome.
    const posterStyle = galleryPosterStyleQuery(window.location.search);
    if (posterStyle) return <PosterStyleGalleryPage {...posterStyle} serviceId={serviceId} />;
    // `&poster=<layout>[&variant=<name>]`: the year poster gallery (every variant, or one alone), no page chrome.
    const posterQuery = galleryPosterQuery(window.location.search);
    if (posterQuery) return <PosterGalleryPage {...posterQuery} serviceId={serviceId} />;
    // `&personal=<variant>`: the personal year poster on one invented variant, no page chrome.
    const personalQuery = galleryPersonalQuery(window.location.search);
    if (personalQuery) return <PersonalGallery variant={personalQuery.variant} serviceId={serviceId} />;
    // `&recapOpening=<key>[&roster=<n>][&stage=fit]`: one slide of the multi-member opening, no page chrome.
    const opening = galleryOpeningQuery(window.location.search);
    if (opening) return <OpeningShot shot={opening.key} roster={opening.roster} fit={opening.fit} />;
    // `&recap=<case>[&slide=<key>]`: a gallery page (one case, or one slide alone), no page chrome.
    const gallery = galleryQuery(window.location.search);
    if (gallery) return <SlideGalleryPage query={gallery} serviceId={serviceId} />;

    const r = groupRoles(group);
    const neutral: Array<[string, string]> = Object.entries(color).filter(([role]) => role !== 'semantic').flatMap(([role, values]) =>
        Object.entries(values as Record<string, string | Record<string, string>>).flatMap(([name, value]): Array<[string, string]> =>
            typeof value === 'string'
                ? [[`${role}.${name}`, value]]
                : Object.entries(value).map(([step, v]): [string, string] => [`${role}.${name}.${step}`, v]),
        ),
    );
    const groupSwatches = [
        ['logo', r.logo], ['action (600)', r.action], ['strong (700)', r.strong], ['subtle (50)', r.subtle],
        ['subtleBorder (200)', r.subtleBorder], ['highlight (100)', r.highlight], ['linkUnderline (300)', r.linkUnderline],
        ['bubbleBorder', r.bubbleBorder], ['glow', r.glow],
        ['title.gradient', `linear-gradient(to right, ${groupTokenVars(group)['--ds-group-title-from']}, ${groupTokenVars(group)['--ds-group-title-via']}, ${groupTokenVars(group)['--ds-group-title-to']})`],
        ['title.text', groupTokenVars(group)['--ds-group-title-text']],
        ['title.bar', groupTokenVars(group)['--ds-group-title-bar']],
        ['canvas', groupTokenVars(group)['--ds-group-canvas']],
        ['ambient.orb1', groupTokenVars(group)['--ds-group-ambient-1']],
        ['ambient.orb2', groupTokenVars(group)['--ds-group-ambient-2']],
        ['ambient.orb3', groupTokenVars(group)['--ds-group-ambient-3']],
    ] as const;

    const body = (
        <>
                <Section title={t('designPage.colors')}>
                    <h3 className="text-title text-secondary">{t('designPage.neutral')}</h3>
                    <div className="flex flex-wrap gap-3">
                        {neutral.map(([name, value]) => <Swatch key={name} name={name} value={value} />)}
                    </div>
                    <h3 className="text-title text-secondary">{t('designPage.groupColors')}</h3>
                    <div className="flex flex-wrap gap-3">
                        {groupSwatches.map(([name, value]) => <Swatch key={name} name={name} value={value} />)}
                    </div>
                    <h3 className="text-title text-secondary">{t('designPage.scale')}</h3>
                    <div className="flex flex-wrap gap-2">
                        {SCALE_STEPS.map((step) => {
                            const value = groupTokens[group].scale[step];
                            const isLogo = value.toLowerCase() === groupTokens[group].logo.toLowerCase();
                            return (
                                <Card key={step} className={cn('flex w-20 flex-col overflow-hidden', isLogo && 'ring-2 ring-accent')}>
                                    <div className="h-10" style={{ background: value }} />
                                    <div className="flex flex-col p-2">
                                        <span className="text-caption font-semibold text-primary">{step}</span>
                                        <span className="text-caption text-muted">{value}</span>
                                        {isLogo && <span className="text-caption text-secondary">{t('designPage.logoStep')}</span>}
                                    </div>
                                </Card>
                            );
                        })}
                    </div>
                    <h3 className="text-title text-secondary">{t('designPage.roles')}</h3>
                    <Card className="p-4">
                        <div className="grid grid-cols-3 gap-2 text-small">
                            <span className="font-semibold text-secondary">{t('designPage.roleName')}</span>
                            <span className="font-semibold text-secondary">{t('designPage.roleStep')}</span>
                            <span />
                            {([
                                ['action', 600, r.action], ['strong', 700, r.strong], ['subtle', 50, r.subtle],
                                ['subtleBorder', 200, r.subtleBorder], ['highlight', 100, r.highlight], ['linkUnderline', 300, r.linkUnderline], ['ring', 600, r.ring],
                            ] as const).map(([role, step, value]) => (
                                <React.Fragment key={role}>
                                    <span className="text-primary">{role}</span>
                                    <span className="text-muted">{step}</span>
                                    <span className="h-5 w-12 rounded-pill" style={{ background: value }} />
                                </React.Fragment>
                            ))}
                        </div>
                    </Card>
                    <h3 className="text-title text-secondary">{t('designPage.railLogo')}</h3>
                    <div className="flex items-center gap-4 p-2">
                        <div className="flex h-11 w-11 items-center justify-center rounded-pill bg-card ring-2 ring-group-logo ring-offset-2 shadow-accent-halo">
                            <span className="text-small font-semibold text-accent-strong">{(serviceThemes[group].name || group).slice(0, 1)}</span>
                        </div>
                        <span className="text-small text-muted">ring-group-logo</span>
                    </div>
                </Section>

                <Section title={t('designPage.brand')}>
                    <div className="flex flex-wrap gap-3">
                        {SCALE_STEPS.map((step) => <Swatch key={step} name={`ink ${step}`} value={brandInk[step]} />)}
                    </div>
                    <div className="h-24 rounded-xl bg-aurora" />
                </Section>

                <Section title={t('designPage.semantic')}>
                    {(['success', 'warning', 'danger', 'info'] as const).map((k) => (
                        <div key={k} className="flex flex-col gap-2">
                            <div className="flex flex-wrap gap-3">
                                {(['subtle', 'icon', 'border', 'solid', 'text'] as const).map((step) => (
                                    <Swatch key={step} name={`${k} ${step}`} value={color.semantic[k][step]} />
                                ))}
                            </div>
                            <div className={SEMANTIC_BANNER[k]}>
                                <span className={SEMANTIC_ICON[k]}>!</span>
                                <span className={SEMANTIC_TEXT[k]}>{k}</span>
                            </div>
                        </div>
                    ))}
                    <div className="flex flex-wrap gap-3">
                        {(['subtle', 'border', 'solid', 'text'] as const).map((step) => (
                            <Swatch key={step} name={`oshi ${step}`} value={color.semantic.oshi[step]} />
                        ))}
                        <Swatch name="star" value={color.semantic.star} />
                        <Swatch name="console" value={color.console.bg} />
                        <Swatch name="console prompt" value={color.console.prompt} />
                        <Swatch name="scrollbar thumb" value={color.scrollbar.thumb} />
                        <Swatch name="scrollbar thumb (dark)" value={color.scrollbar.thumbOnDark} />
                    </div>
                </Section>

                <Section title={t('designPage.buttons')}>
                    <div className="flex flex-wrap items-center gap-3">
                        {(['primary', 'tonal', 'secondary', 'ghost', 'warning', 'danger'] as const).map((v) => <Button key={v} variant={v}>{v}</Button>)}
                        <Button variant="primary" loading>loading</Button>
                        <Button variant="primary" disabledReason={t('designPage.sampleDisabledReason')}>disabled</Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <IconButton variant="accent" aria-label={t('designPage.accent')} icon={<ChevronDown />} />
                        <span className="inline-flex items-center gap-2 rounded-card bg-viewer-stage p-2">
                            <Button variant="overlay" size="sm">{t('designPage.overlay')}</Button>
                            <IconButton variant="overlay" size="sm" aria-label={t('designPage.close')} icon={<X />} />
                        </span>
                        <Button size="sm">{t('designPage.secondary')}</Button>
                        <IconButton aria-label={t('designPage.close')} icon={<X />} />
                        <IconButton aria-label={t('designPage.close')} icon={<Settings />} variant="secondary" size="sm" />
                        <IconButton aria-label={t('designPage.accent')} icon={<Settings />} variant="soft" shape="circle" />
                        <IconButton aria-label={t('designPage.accent')} icon={<Settings />} variant="soft" />
                    </div>
                </Section>

                <Section title={t('designPage.tiers')}>
                    <div className="grid grid-cols-3 gap-4">
                        <Card className="p-4"><p className="text-caption text-muted">{t('designPage.tierQuiet')}</p>
                            <div className="mt-2 rounded-sm bg-accent-subtle px-3 py-2 text-small font-semibold text-accent-strong">Selected</div>
                            <div className="px-3 py-2 text-small text-secondary">Item</div></Card>
                        <Card className="p-4 shadow-accent-glow"><p className="text-caption text-muted">{t('designPage.tierInteractive')}</p>
                            <div className="mt-3 flex gap-2"><Button variant="primary" size="sm">primary</Button><Button variant="tonal" size="sm">tonal</Button></div></Card>
                        <Atmosphere className="h-40 rounded-lg bg-sheet">
                            <div className="m-6 rounded-lg bg-sheet p-4 shadow-card"><p className="text-caption text-muted">{t('designPage.tierAtmosphere')}</p></div>
                        </Atmosphere>
                    </div>
                </Section>

                <Section title={t('designPage.moments')}>
                    <div className="grid grid-cols-3 items-start gap-4">
                        <Card><EmptyState icon={<BookOpen />} title={t('designPage.sampleEmptyTitle')} description={t('designPage.sampleEmptyBody')} /></Card>
                        <CelebrationToast key={`t${replay}`} title={t('designPage.sampleToastTitle')} description={t('designPage.sampleToastBody')} />
                        <MilestoneCard key={`m${replay}`} value="365" label={t('designPage.sampleMilestone')} />
                    </div>
                    <div><Button size="sm" onClick={() => setReplay((n) => n + 1)}>{t('designPage.replay')}</Button></div>
                </Section>

                <Section title={t('designPage.radius')}>
                    <div className="flex flex-wrap gap-4">
                        {(Object.keys(radius) as RadiusStep[]).map((step) => (
                            <div key={step} className="flex flex-col items-center gap-2">
                                <div className={cn('h-16 w-24 bg-sunken', RADIUS_CLASS[step])} />
                                <span className="text-caption text-muted">{step} · {radius[step]}</span>
                            </div>
                        ))}
                    </div>
                </Section>

                <Section title={t('designPage.shadow')}>
                    <div className="flex flex-wrap gap-6 bg-elevated p-6 rounded-card">
                        {(Object.keys(shadow) as ShadowStep[]).map((step) => (
                            <div key={step} className={cn('flex h-16 w-28 items-center justify-center bg-card rounded-card text-caption text-muted', SHADOW_CLASS[step])}>
                                {step}
                            </div>
                        ))}
                    </div>
                </Section>

                <Section title={t('designPage.type')}>
                    <div className="flex flex-col gap-2">
                        {(Object.keys(typeScale) as TypeStep[]).map((step) => (
                            <div key={step} className="flex items-baseline gap-4">
                                <span className="w-32 text-caption text-muted">{step} · {typeScale[step].size}/{typeScale[step].leading}</span>
                                <span className={cn('text-primary', TYPE_CLASS[step])}>{t('designPage.sample')}</span>
                            </div>
                        ))}
                    </div>
                    {(['ja', 'zh-TW', 'yue', 'zh-CN', 'en'] as const).map((lng) => (
                        <p key={lng} lang={lng} className="font-display text-display text-primary">{lng} · {t('designPage.displaySample', { lng })}</p>
                    ))}
                </Section>

                <Section title={t('designPage.motion')}>
                    <div className="flex items-center gap-4">
                        <Button size="sm" onClick={() => setMoved((m) => !m)}>{t('designPage.animate')}</Button>
                        {(['duration-fast', 'duration-base'] as const).map((d) => (
                            <div key={d} className="flex w-48 flex-col gap-1">
                                <span className="text-caption text-muted">{d}</span>
                                <div className="h-8 bg-sunken rounded-pill">
                                    <div className={cn('h-8 w-8 bg-accent rounded-pill transition-transform ease-standard', d, moved && 'translate-x-40')} />
                                </div>
                            </div>
                        ))}
                    </div>
                </Section>

                <LoadingSection />

                <Section title={t('designPage.postcards')}>
                    <PostcardPreview />
                </Section>

                <Section title={t('designPage.memoriesPaper')}>
                    <PaperPreview />
                </Section>

                <RecapStageSection />

                <SlideGallery />

                <Section title={t('designPage.landing')}>
                    <div className="flex items-center gap-4">
                        <Button size="sm" onClick={() => setLandingKey((k) => k + 1)}>{t('designPage.replay')}</Button>
                        <div key={landingKey} data-testid="landing-sample" className="px-4 py-1 rounded-card animate-landing text-body text-primary">
                            {t('designPage.sample')}
                        </div>
                    </div>
                </Section>

                <Section title={t('designPage.primitives')}>
                    <h3 className="text-title text-secondary">{t('designPage.surfaces')}</h3>
                    <Canvas className="p-4 rounded-card">
                        <Sheet className="p-4">
                            <Card className="p-4 text-body text-primary">{t('designPage.levelsSample')}</Card>
                        </Sheet>
                    </Canvas>

                    <h3 className="text-title text-secondary">{t('designPage.pills')}</h3>
                    <div className="flex gap-2">
                        <Pill selected={filter === 'all'} onClick={() => setFilter('all')}>{t('designPage.filterAll')}</Pill>
                        <Pill selected={filter === 'unread'} onClick={() => setFilter('unread')}>{t('designPage.filterUnread')}</Pill>
                        <Pill disabledReason={t('designPage.sampleDisabledReason')}>{t('designPage.disabled')}</Pill>
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.badges')}</h3>
                    <div className="flex items-center gap-3">
                        {[0, 1, 99, 100].map((n) => <Badge key={n} count={n} />)}
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.avatars')}</h3>
                    <div className="flex items-center gap-4">
                        <Avatar src="/logo-192.png" name="SakaDesk" size="sm" />
                        <Avatar src="/logo-192.png" name="SakaDesk" size="md" />
                        <Avatar src="/logo-192.png" name="SakaDesk" size="lg" selected />
                        <Avatar name="日向坂" size="xl" />
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.datePills')}</h3>
                    <div className="flex flex-wrap gap-2">
                        {[0, 1, 10, 400].map((n) => <DatePill key={n} date={daysAgo(n)} />)}
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.forms')}</h3>
                    <div className="flex max-w-md flex-col gap-3">
                        <Switch checked={switchOn} onCheckedChange={setSwitchOn} aria-label={t('designPage.switchSample')} />
                        <Switch checked onCheckedChange={() => {}} aria-label={t('designPage.disabled')} disabledReason={t('designPage.sampleDisabledReason')} />
                        <Input aria-label={t('designPage.inputSample')} placeholder={t('designPage.inputSample')} />
                        <Select aria-label={t('designPage.selectSample')}><option>{t('designPage.selectSample')}</option></Select>
                        <Textarea label={t('designPage.inputSample')} value={noteText} onChange={(e) => setNoteText(e.target.value)} hint={t('designPage.sampleEmptyBody')} countMax={200} rows={3} />
                        <Textarea label={t('designPage.danger')} value="" readOnly error={t('designPage.sampleDisabledReason')} rows={3} />
                        <Textarea label={t('designPage.disabled')} value={t('designPage.sample')} readOnly disabled hint={t('designPage.sampleDisabledReason')} rows={3} />
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.menu')}</h3>
                    <div className="relative h-40">
                        <Button ref={menuTrigger} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
                            {t('designPage.menuOpen')}
                        </Button>
                        {menuOpen && (
                            <Menu
                                aria-label={t('designPage.menu')}
                                onClose={() => setMenuOpen(false)}
                                returnFocusRef={menuTrigger}
                                ignoreRefs={[menuTrigger]}
                                className="absolute left-0 top-12 w-48"
                            >
                                <MenuItem icon={<Settings />}>{t('designPage.menuItem')}</MenuItem>
                                <MenuItem radio selected>{t('designPage.menuSelected')}</MenuItem>
                                <MenuSeparator />
                                <MenuItem destructive>{t('designPage.danger')}</MenuItem>
                            </Menu>
                        )}
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.rail')}</h3>
                    <div className="flex w-24 flex-col gap-1 bg-group-canvas p-2 rounded-card">
                        <RailItem icon={<MessageCircle />} label={t('features.messages')} selected={rail === 'talk'} onClick={() => setRail('talk')} />
                        <RailItem icon={<BookOpen />} label={t('features.blogs')} selected={rail === 'blog'} onClick={() => setRail('blog')} />
                        <RailItem icon={<Newspaper />} label={t('features.news')} selected={rail === 'news'} onClick={() => setRail('news')} />
                        <RailItem icon={<Search />} label={t('designPage.search')} />
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.infoTip')}</h3>
                    <div className="flex items-center gap-1 text-body text-primary">
                        {t('designPage.sampleMilestone')}
                        <InfoTip label={t('designPage.infoTipLabel')} data-testid="design-info-tip">{t('designPage.infoTipNote')}</InfoTip>
                    </div>

                    <h3 className="text-title text-secondary">{t('designPage.modal')}</h3>
                    <div>
                        <Button onClick={() => setModalOpen(true)}>{t('designPage.openModal')}</Button>
                    </div>
                    <Modal
                        scope={context === 'brand' ? 'brand' : 'inherit'}
                        isOpen={modalOpen}
                        onClose={() => setModalOpen(false)}
                        title={t('designPage.modalTitle')}
                        footer={<Button variant="primary" onClick={() => setModalOpen(false)}>{t('designPage.close')}</Button>}
                    >
                        {t('designPage.modalBody')}
                    </Modal>
                </Section>

                <Section title={t('designPage.rules')}>
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {(['1', '2', '3'] as const).map((n) => (
                            <React.Fragment key={n}>
                                <Card className="flex flex-col gap-1 p-4">
                                    <span className="text-caption font-semibold text-secondary">{t('designPage.do')}</span>
                                    <span className="text-body text-primary">{t(`designPage.do${n}`)}</span>
                                </Card>
                                <Card className="flex flex-col gap-1 p-4">
                                    <span className="text-caption font-semibold text-muted">{t('designPage.dont')}</span>
                                    <span className="text-body text-primary">{t(`designPage.dont${n}`)}</span>
                                </Card>
                            </React.Fragment>
                        ))}
                    </div>
                </Section>
        </>
    );

    return (
        <Canvas data-testid="design-page" className="h-screen overflow-y-auto p-6">
            <Sheet className="mx-auto flex max-w-5xl flex-col gap-10 p-8">
                <header className="flex flex-col gap-3">
                    <h1 className="text-heading font-semibold text-primary">{t('designPage.title')}</h1>
                    <p className="text-body text-secondary">{t('designPage.subtitle')}</p>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-small text-muted">{t('designPage.context')}</span>
                        {CONTEXTS.map((option) => (
                            <Pill key={option} selected={context === option} onClick={() => setContext(option)}>
                                {option === 'brand' ? t('designPage.contextBrand') : serviceThemes[option].name || option}
                            </Pill>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-small text-muted">{t('settings.language')}</span>
                        {(Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[]).map((code) => (
                            <Pill key={code} selected={i18n.language === code} onClick={() => void i18n.changeLanguage(code)}>
                                {SUPPORTED_LANGUAGES[code].nativeName}
                            </Pill>
                        ))}
                    </div>
                </header>

                {context === 'brand' ? <BrandScope className="contents">{body}</BrandScope> : body}
            </Sheet>
        </Canvas>
    );
};
