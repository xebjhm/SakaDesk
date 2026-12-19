/**
 * The DOM measurer for `fitPoster` / `fitPaper`: one hidden node on `document.body`, `lang="ja"`
 * like the drawn block, holding the drawn markup itself (`posterTextHtml`: the same classes, the
 * marked nickname span, the upright-digit spans) at `recap.poster.measureAt` (20 px, set through
 * `--ds-recap-poster-fit-size` as the drawn text is), in the real fonts, and scaled linearly to
 * the size asked. Columns never wrap (`whitespace-nowrap`), so one measurement serves every size.
 * Rows wrap where the drawn block does: they are measured in a box as many ems wide as the drawn
 * one (`(W − 2M) × measureAt / size`), so a row breaks in the measurer exactly where it breaks on
 * the poster, inside a run with no break point too (`break-words`, from `posterTextClass`), and the
 * size is part of their cache key. The scaling is exact for the text; the
 * nickname mark's fixed-px rule and padding scale with it (a few px at most, inside `GAP`). When the
 * node measures 0 (jsdom, a detached document) the em estimate (`estimateMeasure`) is used
 * instead. The node is created on first use and removed when the component unmounts. When a web
 * font finishes loading (`document.fonts` `loadingdone`) the measurements are dropped and the
 * measurer is renewed (a new function), so fits computed with it recompute in the loaded font.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { recap } from '../../../../design/tokens/recap';
import { POSTER, estimateMeasure, type Measure } from './fitPoster';
import { posterTextClass, posterTextHtml } from './posterTextStyle';

const AT = recap.poster.measureAt;

/** The DOM measurer: a hidden node with the drawn markup at `measureAt` (20 px), scaled linearly (rows in a box of as many ems as the drawn one); the estimate when it measures 0. */
export function useMeasure(nickname: string): Measure {
    const node = useRef<HTMLDivElement | null>(null);
    const cache = useRef(new Map<string, { w: number; h: number }>());
    const [fontsLoaded, setFontsLoaded] = useState(0);

    useEffect(() => {
        const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
        const renew = () => {
            // A measurement made in the fallback font is never served again.
            cache.current.clear();
            setFontsLoaded((n) => n + 1);
        };
        fonts?.addEventListener?.('loadingdone', renew);
        return () => {
            fonts?.removeEventListener?.('loadingdone', renew);
            node.current?.remove();
            node.current = null;
        };
    }, []);

    return useCallback<Measure>((mode, lines, size) => {
        // Rows wrap at the drawn width in ems, which depends on the size: it is part of their key.
        const key = `${fontsLoaded}\u0000${nickname}\u0000${mode === 'horizontal' ? `horizontal@${size}` : mode}\u0000${lines.join('\n')}`;
        let at = cache.current.get(key);
        if (!at) {
            if (!node.current) {
                const el = document.createElement('div');
                el.setAttribute('aria-hidden', 'true');
                el.setAttribute('lang', 'ja');
                el.setAttribute('data-poster-measure', '');
                el.style.position = 'fixed';
                el.style.visibility = 'hidden';
                el.style.left = '-10000px';
                el.style.top = '0px';
                el.style.setProperty('--ds-recap-poster-fit-size', `${AT}px`);
                document.body.appendChild(el);
                node.current = el;
            }
            const el = node.current;
            el.className = posterTextClass(mode, false);
            el.style.width = mode === 'horizontal' ? `${((POSTER.W - 2 * POSTER.M) * AT) / size}px` : '';
            el.innerHTML = posterTextHtml(mode, lines, nickname, false);
            at = { w: el.offsetWidth, h: el.offsetHeight };
            // A 0 is not cached: a later call (fonts and layout ready) may measure.
            if (at.w > 0 && at.h > 0) cache.current.set(key, at);
        }
        if (at.w === 0 || at.h === 0) return estimateMeasure(nickname)(mode, lines, size);
        return { w: (at.w * size) / AT, h: (at.h * size) / AT };
    }, [nickname, fontsLoaded]);
}
