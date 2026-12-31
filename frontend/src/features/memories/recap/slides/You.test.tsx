import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

vi.mock('../../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../../../utils/clientLog';
import i18n from '../../../../i18n';
import type { RecapPayload, YouData } from '../api';
import { recapCase, slideOf, withSlide, type RecapCaseName } from '../__fixtures__/v8';
import { GALLERY_VARIANTS } from '../__fixtures__/galleryVariants';
import { SLIDE_REGISTRY } from '../slideRegistry';
import { You } from './You';

interface Opts { reducedMotion?: boolean; still?: boolean; paused?: boolean; nickname?: string }

function renderYou(recap: RecapPayload, opts: Opts = {}) {
    return render(
        <You
            data={slideOf(recap, 'you')}
            recap={recap}
            nickname={opts.nickname ?? 'ゆき'}
            serviceId="hinatazaka46"
            reducedMotion={opts.reducedMotion ?? false}
            paused={opts.paused ?? false}
            still={opts.still ?? false}
            onHoldForMedia={() => {}}
            onMediaEnd={() => {}}
        />,
    );
}

const you = (name: RecapCaseName, opts?: Opts) => renderYou(recapCase(name), opts);
const withYou = (name: RecapCaseName, patch: Partial<YouData>) => withSlide(recapCase(name), 'you', patch);
const title = () => screen.getByTestId('you-title');
const call = () => screen.getByTestId('you-call');
const bubbles = () => screen.getAllByTestId('you-bubble');

beforeEach(async () => {
    await i18n.changeLanguage('zh-TW');
    vi.mocked(clientLog).mockClear();
});

describe('You', () => {
    it('is registered as a timed light slide on the default duration', () => {
        expect(SLIDE_REGISTRY.you?.component).toBe(You);
        expect(SLIDE_REGISTRY.you?.gate).toBeFalsy();
        expect(SLIDE_REGISTRY.you?.durationMs).toBeUndefined();
        expect(SLIDE_REGISTRY.you?.dark).toBeFalsy();
    });

    it('draws her form of address large, as she wrote it, lang="ja", the nickname in place and marked', () => {
        you('full_final');
        expect(screen.getByTestId('slide-frame')).toHaveAttribute('data-variant', 'you');
        expect(call()).toHaveTextContent(/^「ゆき」$/);
        const form = within(call()).getByTestId('memory-text');
        expect(form).toHaveAttribute('lang', 'ja');
        expect(form.querySelector('.underline')).toHaveTextContent('ゆき');
        expect(call()).toHaveClass('font-reading', 'text-accent-strong', 'whitespace-nowrap');
        // The call is her word: the narration around it is not lang="ja".
        expect(call()).not.toHaveAttribute('lang');
    });

    it.each([
        ['the bare name (bigLen 4)', 'v-you-nickname-name', 'ゆき', 72],
        ['a suffix (bigLen 7)', 'v-you-nickname-suffix', 'ゆき', 60],
        ['two forms (bigLen 9)', 'v-you-two-never', 'ゆき', 46],
        ['a shift (bigLen 10)', 'v-you-shift', 'ゆき', 42],
        ['a long form (bigLen 11)', 'v-you-call-38', 'ゆき', 38],
        ['a blank nickname, the mask (bigLen 7)', 'v-you-nickname-blank', '', 60],
    ] as const)('sizes the call on the ladder: %s → %i', (_label, variant, nickname, size) => {
        renderYou(GALLERY_VARIANTS[variant](), { nickname });
        expect(call()).toHaveClass(`text-stage-${size}`);
        expect(call()).toHaveAttribute('data-wraps', 'false');
    });

    it('measures the call as drawn: the mask for a blank nickname, a long Latin one past the floor', () => {
        renderYou(GALLERY_VARIANTS['v-you-nickname-blank'](), { nickname: '' });
        expect(call()).toHaveTextContent('「『＊＊＊』」');
        const latin = renderYou(GALLERY_VARIANTS['v-you-nickname-latin'](), { nickname: 'Alexandria Rose' });
        const latinCall = within(latin.container).getByTestId('you-call');
        // 15 × .55 + 3 + 2 = 13.25 → floor(430 / 13.25) = 32 < 38: the floor, and it may wrap after the name.
        expect(latinCall).toHaveClass('text-stage-38');
        expect(latinCall).toHaveAttribute('data-wraps', 'true');
        expect(latinCall).not.toHaveClass('whitespace-nowrap');
        // Her form in two whole pieces, the nickname and her suffix, with the one break between them.
        const pieces = within(latinCall).getAllByTestId('memory-text');
        expect(pieces.map((p) => p.textContent)).toEqual(['Alexandria Rose', 'ちゃん']);
        pieces.forEach((p) => expect(p).toHaveClass('whitespace-nowrap'));
        expect(pieces[0].querySelector('.underline')).toHaveTextContent('Alexandria Rose');
        expect(latinCall.querySelectorAll('wbr')).toHaveLength(1);
        expect(latinCall).toHaveTextContent(/^「Alexandria Roseちゃん」$/);
    });

    it('draws two forms side by side, and a shift with the arrow icon between them', () => {
        you('two_forms');
        expect(call()).toHaveTextContent(/^「きみ」「あなた」$/);
        expect(within(call()).getAllByTestId('memory-text')).toHaveLength(2);
        expect(screen.queryByTestId('you-call-arrow')).toBeNull();
        renderYou(recapCase('shift_resubscribed'));
        const shift = screen.getAllByTestId('you-call')[1];
        expect(shift).toHaveTextContent(/^「きみ」「あなた」$/);
        expect(within(shift).getByTestId('you-call-arrow')).toHaveAttribute('aria-hidden', 'true');
    });

    describe('title by mode', () => {
        it('the bare name: the form\'s own count (form_counts[0], not nickname_count)', () => {
            you('full_final');
            expect(title().textContent).toBe('她直接叫你的名字，32 次。');
        });

        it('a form with an honorific suffix (さん / 様)', () => {
            renderYou(withYou('full_final', { forms: ['%%%さん'], form_counts: [12] }));
            expect(title().textContent).toBe('她這樣稱呼你，12 次。');
        });

        it('any other form of the name', () => {
            renderYou(withYou('full_final', { forms: ['ねぇ%%%'], form_counts: [7] }));
            expect(title().textContent).toBe('她這樣叫你，7 次。');
        });

        it('a shift: her first form, then the month from which the second took over (shift_month)', () => {
            you('shift_resubscribed');
            expect(title().textContent).toBe('起初，她叫你「きみ」。\n從 6 月起，變成「あなた」。');
            const forms = within(title()).getAllByTestId('memory-text');
            expect(forms.map((f) => f.textContent)).toEqual(['きみ', 'あなた']);
            forms.forEach((f) => expect(f).toHaveAttribute('lang', 'ja'));
        });

        it('two forms: whether she used the nickname at all (nickname_count)', () => {
            you('two_forms');
            expect(title().textContent).toBe('她叫你「きみ」，也叫你「あなた」。\n你的暱稱，她也叫過。');
            renderYou(withYou('two_forms', { nickname_count: 0 }));
            expect(screen.getAllByTestId('you-title')[1].textContent).toBe('這一年，\n她叫你「きみ」，也叫你「あなた」。');
        });

        it('a pronoun: whether she used the nickname at all (nickname_count)', () => {
            you('pronoun_notes');
            expect(title().textContent).toBe('她叫你「きみ」。\n你的暱稱，她也叫過。');
            renderYou(withYou('pronoun_notes', { nickname_count: 0 }));
            expect(screen.getAllByTestId('you-title')[1].textContent).toBe('這一年，\n她叫你「きみ」。');
        });
    });

    describe('the line under the title', () => {
        it('a nickname member without asks: a pointer to her words', () => {
            you('full_final');
            expect(screen.getByTestId('you-sub').textContent).toBe('這些，是她對你說過的話。');
            expect(screen.queryByTestId('you-asks')).toBeNull();
        });

        it('another member without asks: her sentences to the fan (you_sentences)', () => {
            you('two_forms');
            expect(screen.getByTestId('you-sub').textContent).toBe('這一年，她對你說了 20 句話。');
        });

        it('with asks: how many times she asked, in bold, and the topics as labels (two or more)', () => {
            you('shift_resubscribed');
            expect(screen.queryByTestId('you-sub')).toBeNull();
            const asks = screen.getByTestId('you-asks');
            expect(asks.textContent).toBe('她問起你的事，12 次。');
            expect(asks.querySelector('b')).toHaveTextContent('12 次');
            const pills = screen.getAllByTestId('you-pill');
            expect(pills.map((p) => p.dataset.topic)).toEqual(['eat', 'sleep']);
            expect(pills[0]).toHaveTextContent('吃了什麼4次');
            expect(pills[1]).toHaveTextContent('睡了沒、醒了沒3次');
            // The count carries its unit, quieter than the number, and stays whole.
            const count = within(pills[0]).getByTestId('you-pill-count');
            expect(count).toHaveClass('whitespace-nowrap');
            expect(count.querySelector('small')).toHaveTextContent('次');
            // Labels, not buttons: nothing to press, nothing focusable; the icon is decoration.
            expect(screen.getByTestId('you-pills').querySelectorAll('button, [tabindex]')).toHaveLength(0);
            expect(pills[0].querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
        });

        it('draws no pills for one topic, and every one for six, in served order', () => {
            renderYou(GALLERY_VARIANTS['v-you-asks-one-topic']());
            expect(screen.getByTestId('you-asks')).toBeInTheDocument();
            expect(screen.queryByTestId('you-pills')).toBeNull();
            renderYou(GALLERY_VARIANTS['v-you-asks-topics']());
            expect(screen.getAllByTestId('you-pill').map((p) => p.dataset.topic)).toEqual(['eat', 'day', 'doing', 'sleep', 'watch', 'like']);
        });

        it('leaves out a topic it cannot name, and says so by code', () => {
            const recap = withYou('shift_resubscribed', {
                asks: { n: 12, topics: [{ key: 'eat', n: 4 }, { key: 'weather' as never, n: 3 }, { key: 'sleep', n: 3 }] },
            });
            renderYou(recap);
            expect(screen.getAllByTestId('you-pill').map((p) => p.dataset.topic)).toEqual(['eat', 'sleep']);
            expect(screen.getByTestId('you-pills').textContent).not.toMatch(/weather|recap\./);
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'you', reason: 'unknown_topic' });
        });
    });

    it('says how many messages were only the fan\'s name when that count is served', () => {
        you('shift_resubscribed');
        const line = screen.getByTestId('you-only-name');
        expect(line.textContent).toBe('有 2 次，她只叫了你的名字。');
        expect(line.querySelector('b')).toHaveTextContent('2 次');
        renderYou(withYou('shift_resubscribed', { only_name: null }));
        expect(screen.getAllByTestId('you-only-name')).toHaveLength(1);
    });

    describe('bubbles', () => {
        it('draws her lines in served order, lang="ja", each with its date', () => {
            you('full_final');
            const served = slideOf(recapCase('full_final'), 'you').bubbles;
            expect(bubbles()).toHaveLength(6);
            bubbles().forEach((b, i) => {
                const text = within(b).getByTestId('memory-text');
                expect(text).toHaveAttribute('lang', 'ja');
                expect(text).toHaveTextContent(served[i].text.replace('%%%', 'ゆき'));
                expect(text).toHaveClass('phrase-break', 'text-pretty', '[&_.underline]:whitespace-nowrap', 'line-clamp-2');
            });
            expect(screen.getAllByTestId('you-stamp').map((s) => s.textContent)).toEqual(['3/14', '4/25', '6/25', '7/17', '7/18', '9/20']);
        });

        it('leans them in turn: left and back, right and forward, every third indented', () => {
            you('full_final');
            const [one, two, three, , , six] = bubbles();
            expect(one).toHaveClass('self-start', '-rotate-1');
            expect(one).not.toHaveClass('ml-11');
            expect(two).toHaveClass('self-end', 'rotate-1');
            expect(three).toHaveClass('self-start', '-rotate-1', 'ml-11');
            expect(six).toHaveClass('self-end', 'rotate-1', 'ml-11');
        });

        it('leaves a third bubble unindented when the indent would wrap its line', () => {
            renderYou(GALLERY_VARIANTS['v-you-fullest']());
            const [, , three, , , six] = bubbles();
            expect(three).not.toHaveClass('ml-11');
            expect(six).not.toHaveClass('ml-11');
            expect(screen.getByTestId('you-bubbles')).toHaveAttribute('data-size', '22');
        });

        it('never indents a two-line bubble, and an indented one is narrower by its indent', () => {
            renderYou(GALLERY_VARIANTS['v-you-long-bubbles']());
            const [, , three] = bubbles();
            expect(three).not.toHaveClass('ml-11');
            expect(three).toHaveClass('max-w-full');
            cleanup();
            you('full_final');
            expect(bubbles()[2]).toHaveClass('ml-11', 'max-w-[calc(100%-44px)]');
            expect(bubbles()[2]).not.toHaveClass('max-w-full');
        });

        it('merges the name-only example in by its date, dashed, when fewer than six are served', () => {
            you('shift_resubscribed');
            // Served: 2/6, 2/19, 3/4, 6/4, 7/4, 8/18; six already, so the 3/3 example has no room.
            expect(bubbles()).toHaveLength(6);
            expect(bubbles().some((b) => b.dataset.kind === 'only')).toBe(false);
            renderYou(GALLERY_VARIANTS['v-you-only-name']());
            const drawn = screen.getAllByTestId('you-bubble').slice(6);
            expect(drawn.map((b) => b.dataset.kind)).toEqual(['form', 'form', 'only', 'form', 'form', 'form']);
            const only = drawn[2];
            expect(within(only).getByTestId('memory-text')).toHaveTextContent('ゆきー！');
            expect(only.firstElementChild).toHaveClass('border-dashed');
            expect(within(only).getByTestId('you-stamp')).toHaveTextContent('4/2');
        });

        it('draws no dashed bubble when the example has no text (every one shows elsewhere)', () => {
            you('two_forms');
            expect(bubbles().map((b) => b.dataset.kind)).toEqual(['form', 'form', 'form', 'form', 'form', 'form']);
            renderYou(GALLERY_VARIANTS['v-you-only-name-no-text']());
            expect(screen.getAllByTestId('you-bubble').slice(6)).toHaveLength(5);
        });

        it('draws one bubble alone, and keeps the served kinds of ask and note bubbles', () => {
            renderYou(GALLERY_VARIANTS['v-you-one-bubble']());
            expect(bubbles()).toHaveLength(1);
            renderYou(recapCase('pronoun_notes'));
            expect(screen.getAllByTestId('you-bubble').slice(1).map((b) => b.dataset.kind)).toEqual(['form', 'form', 'form', 'note', 'form', 'form']);
        });

        it('sets them at 22, and at 18 when six long lines would not fit the column', () => {
            you('full_final');
            expect(screen.getByTestId('you-bubbles')).toHaveAttribute('data-size', '22');
            const long = 'あ'.repeat(30);
            renderYou(withYou('full_final', {
                bubbles: Array.from({ length: 6 }, (_, i) => ({ text: long, date: `2026-0${i + 1}-01`, kind: 'note' as const, form: null, message_id: 1, member_path: 'svc/messages/1 room' })),
            }));
            const tall = screen.getAllByTestId('you-bubbles')[1];
            expect(tall).toHaveAttribute('data-size', '18');
            expect(within(tall).getAllByTestId('memory-text')[0]).toHaveClass('text-stage-18');
            expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
        });

        it('caps more than six served bubbles at six and says so', () => {
            const served = slideOf(recapCase('full_final'), 'you').bubbles;
            renderYou(withYou('full_final', { bubbles: [...served, { ...served[0], date: '2026-12-01' }] }));
            expect(bubbles()).toHaveLength(6);
            expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'you', reason: 'bad_bubbles' });
        });

        it('pops them in one after another when it plays; final at once when still or reduced; held while paused', () => {
            const { unmount } = you('full_final');
            const inner = (i: number) => bubbles()[i].firstElementChild as HTMLElement;
            expect(inner(0)).toHaveClass('animate-pop');
            expect(inner(1).style.animationDelay).toBe('420ms');
            // The tilt is on the outer box, so the pop never drops it.
            expect(bubbles()[0]).not.toHaveClass('animate-pop');
            expect(call()).toHaveClass('animate-reveal');
            unmount();
            const still = you('full_final', { still: true });
            expect(inner(0)).not.toHaveClass('animate-pop');
            expect(call()).not.toHaveClass('animate-reveal');
            still.unmount();
            const reduced = you('full_final', { reducedMotion: true });
            expect(inner(0)).not.toHaveClass('animate-pop');
            reduced.unmount();
            you('full_final', { paused: true });
            expect(inner(0).style.animationPlayState).toBe('paused');
            expect(call().style.animationPlayState).toBe('paused');
        });
    });

    it('has nothing focusable and logs nothing for served data', () => {
        const { container } = you('shift_resubscribed');
        expect(container.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0);
        expect(vi.mocked(clientLog)).not.toHaveBeenCalled();
    });

    it('draws the first form alone when a two-form mode is served one form, and says so', () => {
        renderYou(withYou('two_forms', { forms: ['きみ'], form_counts: [10] }));
        expect(call()).toHaveTextContent(/^「きみ」$/);
        expect(title().textContent).toBe('她叫你「きみ」。\n你的暱稱，她也叫過。');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'you', reason: 'bad_forms' });
    });

    it('speaks the UI language while her words stay as written', async () => {
        await i18n.changeLanguage('en');
        const { unmount } = you('shift_resubscribed');
        expect(screen.getByTestId('you-title').textContent).toBe('At first she called you \u201cきみ\u201d.\nFrom June on, it was \u201cあなた\u201d.');
        expect(screen.getByTestId('you-asks').textContent).toBe('She asked about you 12 times.');
        expect(screen.getByTestId('you-only-name').textContent).toBe('2 times, her message was just your name.');
        expect(screen.getAllByTestId('you-pill')[0]).toHaveTextContent('What you ate4 times');
        expect(call()).toHaveTextContent('「きみ」「あなた」');
        expect(within(bubbles()[0]).getByTestId('memory-text')).toHaveTextContent('きみは昨日ちゃんと寝れた？😴');
        unmount();
        await i18n.changeLanguage('ja');
        renderYou(recapCase('full_final'));
        expect(screen.getByTestId('you-title').textContent).toBe('名前をそのまま、32回呼んでくれました。');
    });

    it('in Japanese a pill counts in 回', async () => {
        await i18n.changeLanguage('ja');
        you('shift_resubscribed');
        expect(screen.getAllByTestId('you-pill')[0]).toHaveTextContent('4回');
    });

    describe('title clauses', () => {
        it('marks each clause as a whole inline block, so a line breaks between clauses', () => {
            renderYou(GALLERY_VARIANTS['v-you-two-never']());
            const clauses = within(title()).getAllByTestId('you-clause');
            expect(clauses.map((c) => c.textContent)).toEqual(['這一年，', '她叫你「きみ」，', '也叫你「あなた」。']);
            clauses.forEach((c) => expect(c).toHaveClass('inline-block', 'max-w-full'));
            expect(title().textContent).toBe('這一年，\n她叫你「きみ」，也叫你「あなた」。');
            // A line that starts with an opening bracket is trimmed like the call.
            expect(title().closest('h2')).toHaveClass('[text-spacing-trim:trim-start]');
        });

        it('marks the shift and pronoun titles too; the nickname mode\'s one clause has none', () => {
            you('shift_resubscribed');
            expect(within(title()).getAllByTestId('you-clause').map((c) => c.textContent))
                .toEqual(['起初，', '她叫你「きみ」。', '從 6 月起，', '變成「あなた」。']);
            cleanup();
            renderYou(GALLERY_VARIANTS['v-you-pronoun-rarely']());
            expect(within(title()).getAllByTestId('you-clause')).toHaveLength(3);
            cleanup();
            you('full_final');
            expect(within(title()).queryAllByTestId('you-clause')).toHaveLength(0);
        });
    });

    it('trims the brackets beside the shift\'s arrow so its gaps read as a word gap', () => {
        you('shift_resubscribed');
        // Half-width forms of the two brackets (OpenType `halt`), then a word-sized margin each side.
        const tight = Array.from(call().querySelectorAll('span')).filter((el) => el.className === "[font-feature-settings:'halt']");
        expect(tight.map((el) => el.textContent)).toEqual(['」', '「']);
        expect(within(call()).getByTestId('you-call-arrow')).toHaveClass('mx-3');
    });

    it('takes the plain title when a served field cannot be stated, and says so by code', () => {
        renderYou(withYou('full_final', { form_counts: [] }));
        expect(title().textContent).toBe('她這樣叫你。');
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'you', reason: 'no_count' });
        cleanup();
        renderYou(withYou('shift_resubscribed', { shift_month: 13 }));
        expect(title().textContent).toBe('她叫你「きみ」，也叫你「あなた」。\n你的暱稱，她也叫過。');
        expect(title().textContent).not.toMatch(/13/);
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('recap_play', { phase: 'data_fallback', key: 'you', reason: 'bad_month' });
    });
});
