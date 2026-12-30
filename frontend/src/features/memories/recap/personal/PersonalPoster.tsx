/**
 * The personal year poster (spec §4.1): the year as a rising line, the fan's
 * moments on it in date order. 448 × 560 poster px; exported at 1080 × 1350. Geometry is in
 * export units (`slope.ts`) scaled by `K`; type sizes go through `--ds-recap-poster-fit-size` and
 * `text-recap-poster-fit`, never an inline font size. Names are drawn `lang="ja"`. The drawing is
 * the same for every group; only the title's words follow the group (`personalTitle`). The foot
 * ends with the wordmark alone: no tagline, for any group. Colour: the slope (line and dots), the
 * eyebrow, the year and the signature are the group's; each date is `text-secondary` (metadata, not identity).
 * Text uses exact glyph widths (`geometricPrecision`): rounded ones differ with the display scaling, and a
 * long line would then wrap at another place in the saved image than on screen.
 */
import React, { forwardRef } from 'react';
import { useTranslation } from '../../../../i18n';
import { recap } from '../../../../design/tokens/recap';
import { cn } from '../../../../utils/classnames';
import type { RecapPersonal } from './api';
import type { PersonalFit } from './fitPersonal';
import { signature, type Part, type PersonalCopy } from './personalCopy';
import { K, SLOPE, entryPoint, segment, tailDots } from './slope';

export interface PersonalPosterProps {
    data: RecapPersonal;
    copy: PersonalCopy;
    fit: PersonalFit;
    serviceId: string;
    /** The nickname drawn in the signature; null when hidden or absent. */
    nickname: string | null;
}

const u = (v: number) => v * K;
const size = (v: number): React.CSSProperties => ({ ['--ds-recap-poster-fit-size' as string]: `${u(v)}px` });

export const Parts: React.FC<{ parts: Part[] }> = ({ parts }) => (
    <>
        {parts.map((p, i) => (p.name
            ? <span key={i} lang="ja" data-testid="personal-name">{p.text}</span>
            : <React.Fragment key={i}>{p.text}</React.Fragment>))}
    </>
);

/**
 * Shapes in export units over the whole poster, in the one colour of `className`. An SVG, not CSS
 * boxes: a box a few px wide is snapped to whole px in the saved image before it is enlarged, and a
 * dot turns oval. One colour each: `html-to-image` copies the computed style of an SVG's root only,
 * so a class on a shape inside would be lost in the image, while the root's fill is inherited.
 */
const Drawing: React.FC<{ name: string; className: string; children: React.ReactNode }> = ({ name, className, children }) => (
    <svg
        aria-hidden="true"
        data-testid={`personal-${name}`}
        className={cn('absolute left-0 top-0', className)}
        width={recap.poster.width}
        height={recap.poster.height}
        viewBox={`0 0 ${SLOPE.W} ${SLOPE.H}`}
    >
        {children}
    </svg>
);

export const PersonalPoster = forwardRef<HTMLDivElement, PersonalPosterProps>(({ data, copy, fit, serviceId, nickname }, ref) => {
    const { t } = useTranslation();
    const n = copy.entries.length;
    const s = fit.scale;
    const { SIZE, LH } = SLOPE;
    const line = segment(entryPoint(0, n), entryPoint(Math.max(n - 1, 0), n));
    const tail = data.phase === 'partial' && n > 0 ? tailDots(n) : [];
    const points = copy.entries.map((_, i) => entryPoint(i, n));
    const rowH = SIZE.line * s * LH.line;
    return (
        <div
            ref={ref}
            data-testid="personal-poster"
            data-step={fit.step}
            data-fits={String(fit.fits)}
            data-phase={data.phase}
            className="relative overflow-hidden bg-recap-warm text-primary [forced-color-adjust:none] [text-rendering:geometricPrecision]"
            style={{ width: recap.poster.width, height: recap.poster.height }}
        >
            {/* One line always: the saved image keeps the width measured on screen, which display scaling makes a little narrower than its text. */}
            <p
                className="absolute whitespace-nowrap font-sans text-recap-poster-fit font-semibold tracking-stage-eyebrow text-accent-strong"
                style={{ left: u(SLOPE.EYEBROW.x), top: u(SLOPE.EYEBROW.y), ...size(SIZE.eyebrow) }}
            >
                <span lang="ja">{copy.eyebrow}</span>
            </p>
            <p
                data-testid="personal-year"
                className="absolute font-display text-recap-poster-fit leading-none text-accent-strong"
                style={{ left: u(SLOPE.YEAR.x), top: u(SLOPE.YEAR.y), ...size(SIZE.year) }}
            >
                {data.year}
            </p>
            <h2
                data-testid="personal-title"
                className="absolute font-display text-recap-poster-fit font-semibold"
                style={{ left: u(SLOPE.TITLE.x), top: u(SLOPE.TITLE.y), width: u(SLOPE.TITLE.w), lineHeight: LH.title, ...size(SIZE.title * s) }}
            >
                {copy.title.map((row, i) => <span key={i} className="block"><Parts parts={row} /></span>)}
            </h2>

            {/* The rising line and a partial year's dotted stretch, the paper rings over them, then each moment's dot. */}
            <Drawing name="slope" className="fill-recap-heat-2">
                <rect
                    x={line.left} y={line.top - SLOPE.LINE_W / 2} width={line.length} height={SLOPE.LINE_W} rx={SLOPE.LINE_W / 2}
                    transform={`rotate(${line.angle} ${line.left} ${line.top})`}
                />
                {tail.map((p, i) => (
                    // A round-capped dash, 3 long and as thick as the line, along the line's angle.
                    <rect
                        key={i}
                        data-testid="personal-tail-dot"
                        x={p.x - SLOPE.DASH / 2} y={p.y - SLOPE.LINE_W / 2} width={SLOPE.DASH} height={SLOPE.LINE_W} rx={SLOPE.LINE_W / 2}
                        transform={`rotate(${line.angle} ${p.x} ${p.y})`}
                    />
                ))}
            </Drawing>
            <Drawing name="rings" className="fill-memories-paper">
                {points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={SLOPE.DOT / 2 + SLOPE.RING} />)}
            </Drawing>
            <Drawing name="dots" className="fill-accent-strong">
                {points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={SLOPE.DOT / 2} />)}
            </Drawing>

            <ol>
                {copy.entries.map((entry, i) => {
                    const p = entryPoint(i, n);
                    const wrapped = fit.wrapped[i] ?? false;
                    return (
                        <li key={i} data-testid="personal-entry" className="absolute" style={{ left: 0, top: u(p.y - rowH / 2), width: u(SLOPE.W) }}>
                            <span
                                className="absolute whitespace-nowrap text-right font-display text-recap-poster-fit text-secondary"
                                data-testid="personal-date"
                                style={{ left: u(p.x - SLOPE.DATE_GAP - SLOPE.DATE_W), width: u(SLOPE.DATE_W), lineHeight: `${u(rowH)}px`, ...size(SIZE.date * s) }}
                            >
                                {entry.date}
                            </span>
                            <span className="absolute flex flex-col" style={{ left: u(p.x + SLOPE.LINE_GAP), width: u(SLOPE.W - SLOPE.RIGHT - SLOPE.LINE_GAP - p.x) }}>
                                <span
                                    data-testid="personal-line"
                                    className={cn('font-sans text-recap-poster-fit font-semibold', wrapped ? 'phrase-break text-balance' : 'whitespace-nowrap')}
                                    style={{ lineHeight: `${u(rowH)}px`, ...size(SIZE.line * s) }}
                                >
                                    <Parts parts={entry.line} />
                                </span>
                                {entry.note && !wrapped && (
                                    <span
                                        data-testid="personal-note"
                                        className="whitespace-nowrap font-sans text-recap-poster-fit text-muted"
                                        style={{ lineHeight: LH.note, ...size(SIZE.note * s) }}
                                    >
                                        <Parts parts={entry.note} />
                                    </span>
                                )}
                            </span>
                        </li>
                    );
                })}
            </ol>

            <div data-testid="personal-foot" className="absolute flex flex-col" style={{ left: u(SLOPE.FOOT.side), right: u(SLOPE.FOOT.side), bottom: u(SLOPE.FOOT.bottom) }}>
                {copy.foot && <p className="whitespace-nowrap font-sans text-recap-poster-fit text-muted" style={{ lineHeight: LH.note, ...size(SIZE.foot * s) }}>{copy.foot}</p>}
                <span aria-hidden="true" className="block border-t border-dashed border-recap-heat-2" style={{ marginTop: u(SLOPE.FOOT.rule), marginBottom: u(SLOPE.FOOT.rule) }} />
                <div className="flex items-baseline justify-between gap-2">
                    <p
                        data-testid="personal-signature"
                        className="min-w-0 truncate font-sans text-recap-poster-fit font-semibold tracking-recap-poster-foot text-accent-strong"
                        style={size(SIZE.sign)}
                    >
                        <span lang="ja">{signature(t, data.year, serviceId, nickname)}</span>
                    </p>
                    <p className="shrink-0 font-sans text-stage-11 tracking-recap-poster-mark text-secondary">
                        <span lang="en">SakaDesk</span>
                    </p>
                </div>
            </div>
        </div>
    );
});
PersonalPoster.displayName = 'PersonalPoster';
