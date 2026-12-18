/**
 * The DOM measurer for `fitPoster` / `fitPaper`: one hidden node on `document.body` with the poster
 * text's classes (`posterTextClass`) at `recap.poster.measureAt` (20 px, set through
 * `--ds-recap-poster-fit-size` as the drawn text is), so a block is measured in the real fonts.
 * A block is measured once at 20 px and scaled linearly to the size asked; when the node measures
 * 0 (jsdom, a detached document) the em estimate (`estimateMeasure`) is used instead. The node is
 * created on first use and removed when the component unmounts. When a web font finishes loading
 * (`document.fonts` `loadingdone`), the measurer is renewed, so fits computed with it recompute.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { recap } from '../../../../design/tokens/recap';
import { estimateMeasure, type Measure } from './fitPoster';
import { posterTextClass, posterTextHtml } from './posterTextStyle';

const AT = recap.poster.measureAt;

/** The DOM measurer: a hidden node with the poster text's classes at `measureAt` (20 px), scaled linearly; the estimate when it measures 0. */
export function useMeasure(nickname: string): Measure {
    const node = useRef<HTMLDivElement | null>(null);
    const cache = useRef(new Map<string, { w: number; h: number }>());
    const [fontsLoaded, setFontsLoaded] = useState(0);

    useEffect(() => {
        const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
        const renew = () => setFontsLoaded((n) => n + 1);
        fonts?.addEventListener?.('loadingdone', renew);
        return () => {
            fonts?.removeEventListener?.('loadingdone', renew);
            node.current?.remove();
            node.current = null;
        };
    }, []);

    return useCallback<Measure>((mode, lines, size) => {
        const key = `${fontsLoaded}\u0000${nickname}\u0000${mode}\u0000${lines.join('\n')}`;
        let at = cache.current.get(key);
        if (!at) {
            if (!node.current) {
                const el = document.createElement('div');
                el.setAttribute('aria-hidden', 'true');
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
            el.innerHTML = posterTextHtml(mode, lines, nickname);
            at = { w: el.offsetWidth, h: el.offsetHeight };
            // A 0 is not cached: a later call (fonts and layout ready) may measure.
            if (at.w > 0 && at.h > 0) cache.current.set(key, at);
        }
        if (at.w === 0 || at.h === 0) return estimateMeasure(nickname)(mode, lines, size);
        return { w: (at.w * size) / AT, h: (at.h * size) / AT };
    }, [nickname, fontsLoaded]);
}
