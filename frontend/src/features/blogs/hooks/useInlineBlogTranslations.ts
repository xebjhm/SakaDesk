import { useEffect, type RefObject } from 'react';
import { isCjkLanguage } from '../../../design/fonts';

/** Classes of an injected translation line (design tokens; Tailwind sees them in this file). */
export const TRANSLATION_LINE_CLASS =
    'blog-translation-inline inline-block border-l-2 border-strong pl-3 text-body text-secondary';

/** Marks every node the hook injects; the segment walk skips them. */
const INJECTED_CLASS = 'blog-translation-inline';

/** Elements that end a paragraph on both sides (the block elements a sanitized post can hold). */
const BLOCK_TAGS: ReadonlySet<string> = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li']);

/** At least one character that shows: not white space, not a zero-width or control character. */
const VISIBLE = /[^\s\p{Cf}\p{Cc}]/u;

/** One paragraph of a post, as sent to the translator. */
export interface BlogSegment {
    text: string;
    /** The last node holding its text: the translation goes right after it. */
    anchor: ChildNode;
}

/**
 * The paragraphs of a whole rendered post, in reading order. A paragraph ends at the edge of a
 * block element and at a run of two or more <br> (blank text between them does not break the run;
 * a photo does). A paragraph has at least one visible character. An inline element with a <br> or a block in it
 * is walked too; any other one, and every link, is taken whole, so a translation never lands
 * inside a link. Injected translations are skipped.
 */
export function collectBlogSegments(container: HTMLElement): BlogSegment[] {
    const segments: BlogSegment[] = [];
    let text: string[] = [];
    let anchor: ChildNode | null = null;
    let brCount = 0;

    const flush = () => {
        if (anchor) segments.push({ text: text.join('').trim(), anchor });
        text = [];
        anchor = null;
        brCount = 0;
    };

    const walk = (parent: Node) => {
        for (const node of Array.from(parent.childNodes)) {
            if (node instanceof Element) {
                if (node.classList.contains(INJECTED_CLASS)) continue;
                if (node.localName === 'br') {
                    brCount += 1;
                    if (brCount >= 2 && anchor) flush();
                    continue;
                }
                if (BLOCK_TAGS.has(node.localName)) {
                    flush();
                    walk(node);
                    flush();
                    continue;
                }
                if (node.localName !== 'a' && node.querySelector(['br', ...BLOCK_TAGS].join(','))) {
                    walk(node);
                    continue;
                }
            }
            const content = node.textContent ?? '';
            text.push(content);
            if (VISIBLE.test(content)) {
                anchor = node;
                brCount = 0;
            } else if (node instanceof Element && (node.localName === 'img' || node.querySelector('img'))) {
                brCount = 0;
            }
        }
    };

    walk(container);
    flush();
    return segments;
}

/**
 * Inject blog translations into the rendered post DOM — immersive style.
 * Inserts translation text after each paragraph of {@link collectBlogSegments}, the same list the
 * translations were asked for with. Uses only inline elements and <br> to avoid breaking the <p>
 * flow. Injected nodes are removed when `enabled` turns false (collapsed) or the translations change.
 *
 * @param containerRef Element holding the sanitized post HTML.
 * @param translations One translation per paragraph, in order; an empty one shows nothing.
 * @param enabled Whether translations are currently shown (expanded).
 * @param targetLanguage The translations' language: set as `lang` on each line, italic only when not CJK.
 */
export function useInlineBlogTranslations(
    containerRef: RefObject<HTMLElement | null>,
    translations: string[],
    enabled: boolean,
    targetLanguage: string,
): void {
    useEffect(() => {
        const container = containerRef.current;
        if (!container || translations.length === 0 || !enabled) return;

        const removeInjected = () => {
            container.querySelectorAll(`.${INJECTED_CLASS}`).forEach(el => el.remove());
        };
        removeInjected();

        collectBlogSegments(container).forEach(({ anchor }, i) => {
            const translation = translations[i];
            if (!translation) return;
            // <br><span class="blog-translation-inline …">text</span>, before the <br> spacing run
            const br = document.createElement('br');
            br.className = INJECTED_CLASS;
            const span = document.createElement('span');
            span.className = TRANSLATION_LINE_CLASS;
            span.lang = targetLanguage;
            if (!isCjkLanguage(targetLanguage)) span.classList.add('italic');
            span.textContent = translation;
            anchor.after(br, span);
        });

        return removeInjected;
    }, [containerRef, translations, enabled, targetLanguage]);
}
