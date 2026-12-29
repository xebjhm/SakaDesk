import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render } from '@testing-library/react';
import { SearchResultItem } from './SearchResultItem';
import type { SearchResult } from '../types';
import { restoreTz } from '../../../__tests__/timeZone';

const RESULT: SearchResult = {
    result_type: 'message',
    message_id: 1,
    content: 'x',
    snippet: '%%%さん a &lt;b&gt; <mark>桜</mark>',
    service: 'hinatazaka46',
    group_id: 1,
    group_name: 'G',
    member_id: 2,
    member_name: 'M',
    timestamp: '2026-11-03T00:00:00Z',
    type: 'text',
};

describe('SearchResultItem snippet', () => {
    it('shows escaped archive text and the nickname as text, with only the marks as markup', () => {
        const { container } = render(
            <SearchResultItem
                result={RESULT}
                isSelected={false}
                onSelect={vi.fn()}
                index={0} optionId="o-0" onHover={vi.fn()}
                userNickname="<img src=x onerror=alert(1)>"
            />,
        );
        const snippet = container.querySelector('.search-snippet')!;
        expect(snippet.querySelector('img')).toBeNull();
        expect(snippet.querySelector('b')).toBeNull();
        expect(snippet.textContent).toBe('<img src=x onerror=alert(1)>さん a <b> 桜');
        expect(snippet.querySelector('mark')!.textContent).toBe('桜');
    });
});

describe('SearchResultItem blog date', () => {
    const savedTz = process.env.TZ;
    afterAll(() => { restoreTz(savedTz); });

    const shownDate = (published_at: string) => {
        const result: SearchResult = {
            result_type: 'blog', blog_id: '10001', title: '日記🌸', snippet: null, service: 'hinatazaka46',
            member_id: 58, member_name: '空野 ひかり', published_at, blog_url: '',
        };
        const { container, unmount } = render(
            <SearchResultItem result={result} isSelected={false} onSelect={vi.fn()} index={0} optionId="o-0" onHover={vi.fn()} />,
        );
        const text = container.querySelector('.tabular-nums')!.textContent;
        unmount();
        return text;
    };

    describe.each(['Asia/Taipei', 'America/Los_Angeles'])('west of Japan (%s)', (zone) => {
        beforeAll(() => { process.env.TZ = zone; });

        it('shows the Japan day for a post stored at 0:00 in Japan', () => {
            expect(shownDate('2025-01-01T00:00:00+09:00')).toBe('2025/1/1');
        });

        it('converts every other time as before', () => {
            for (const time of ['2025-01-01T00:00:01+09:00', '2025-01-01T00:00:00Z', '2025-01-01T20:15:00+09:00']) {
                expect(shownDate(time)).toBe(new Date(time).toLocaleDateString('ja-JP'));
            }
            expect(shownDate('2025-01-01T00:00:01+09:00')).toBe('2024/12/31');
        });
    });
});
