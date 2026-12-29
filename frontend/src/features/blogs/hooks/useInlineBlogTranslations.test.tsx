import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { collectBlogSegments, useInlineBlogTranslations } from './useInlineBlogTranslations';

// Two segments separated by a <br><br> run, as official blog HTML is structured.
const HTML = '<p>今日は晴れ🌸<br><br>ありがとう</p>';

function Harness({ translations, enabled, lang = 'en', html = HTML }: { translations: string[]; enabled: boolean; lang?: string; html?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useInlineBlogTranslations(ref, translations, enabled, lang);
    return <div ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
}

const injected = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('span.blog-translation-inline')).map(s => s.textContent);

describe('useInlineBlogTranslations', () => {
    it('injects one translation after each segment when enabled', () => {
        const { container } = render(<Harness translations={['Sunny today 🌸', 'Thank you']} enabled />);
        expect(injected(container)).toEqual(['Sunny today 🌸', 'Thank you']);
        // Original text is untouched.
        expect(container.textContent).toContain('今日は晴れ🌸');
    });

    it('removes the injected translations when collapsed and restores them when re-expanded', () => {
        // Same array instance across renders, as BlogReader's state provides — so
        // only the `enabled` flip can drive the effect.
        const translations = ['A', 'B'];
        const { container, rerender } = render(<Harness translations={translations} enabled />);
        expect(injected(container)).toHaveLength(2);

        rerender(<Harness translations={translations} enabled={false} />);
        expect(injected(container)).toHaveLength(0);
        expect(container.querySelectorAll('.blog-translation-inline')).toHaveLength(0);

        rerender(<Harness translations={translations} enabled />);
        expect(injected(container)).toEqual(['A', 'B']);
    });

    it('injects nothing without translations', () => {
        const { container } = render(<Harness translations={[]} enabled />);
        expect(injected(container)).toHaveLength(0);
    });

    it('styles the translation line with token classes, not an inline style', () => {
        const { container } = render(<Harness translations={['Sunny today 🌸', 'Thank you']} enabled />);
        const span = container.querySelector('span.blog-translation-inline')!;
        expect(span.getAttribute('style')).toBeNull();
        expect(span).toHaveClass('text-secondary', 'border-strong', 'italic');
    });

    it('marks each line with its language and draws CJK upright', () => {
        const { container } = render(<Harness translations={['今天天氣好🌸', '謝謝']} enabled lang="zh-TW" />);
        const spans = Array.from(container.querySelectorAll('span.blog-translation-inline'));
        expect(spans.map(s => s.getAttribute('lang'))).toEqual(['zh-TW', 'zh-TW']);
        expect(spans[0]).not.toHaveClass('italic');
    });
});

describe('collectBlogSegments', () => {
    const texts = (html: string) => {
        const div = document.createElement('div');
        div.innerHTML = html;
        return collectBlogSegments(div).map(s => s.text);
    };

    it.each([
        ['several <p>', '<p>今日は晴れ🌸</p><p>ありがとう<br><br>またね</p>', ['今日は晴れ🌸', 'ありがとう', 'またね']],
        ['a wrapper without <p>', '<div>今日は晴れ🌸<br><br>ありがとう</div>', ['今日は晴れ🌸', 'ありがとう']],
        ['a first <p> with only a photo', '<p><img src="a.jpg"></p><p>桜🌸</p>', ['桜🌸']],
        ['headings and lists', '<h2>春</h2><ul><li>花見</li><li>団子🍡</li></ul>', ['春', '花見', '団子🍡']],
        ['text beside a block', 'はじめに<p>本文</p>おわり', ['はじめに', '本文', 'おわり']],
        ['breaks inside an inline element', '<p><span>朝<br><br>夜🌙</span></p>', ['朝', '夜🌙']],
        ['inline elements in one paragraph', '<p>今日は<strong>晴れ</strong>🌸<br>散歩</p>', ['今日は晴れ🌸散歩']],
        ['blank text between breaks', '<p>朝<br>\n<br>昼<br>\u3000<br>夜🌙</p>', ['朝', '昼', '夜🌙']],
        ['an invisible character', '<p>朝</p><p>\u200B</p><p>夜🌙</p>', ['朝', '夜🌙']],
        ['no text', '<p><br><br> </p>', []],
    ])('splits %s', (_name, html, expected) => {
        expect(texts(html)).toEqual(expected);
    });

    it('puts each translation under its own paragraph across blocks, and never reads it as text', () => {
        const { container } = render(
            <Harness html="<p>朝🌸</p><p>夜🌙</p>" translations={['Morning', 'Night']} enabled />,
        );
        const paragraphs = Array.from(container.querySelectorAll('p')).map(p => p.textContent);
        expect(paragraphs).toEqual(['朝🌸Morning', '夜🌙Night']);
        expect(collectBlogSegments(container).map(s => s.text)).toEqual(['朝🌸', '夜🌙']);
    });

    it('puts a translation after a link, not inside it', () => {
        const { container } = render(
            <Harness html='<p><a href="https://example.com">もっと<br>見る</a></p>' translations={['More']} enabled />,
        );
        expect(container.querySelector('a')).toHaveTextContent('もっと見る');
        expect(container.querySelector('span.blog-translation-inline')).toHaveTextContent('More');
    });
});
