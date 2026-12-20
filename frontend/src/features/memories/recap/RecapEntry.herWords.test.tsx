import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { RecapEntry } from './RecapEntry';
import { overviewFixture, recapCase, withSlide } from './__fixtures__/v8';
import type { RecapPayload } from './api';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

// The real slide registry: her first words are drawn by the real `FirstWords` slide (HerText).
const NAME = new RegExp(overviewFixture().members[0].name);

/** A recap whose only slide is her first words, `text` as she wrote it. */
function firstWordsOnly(text: string): RecapPayload {
    const recap = withSlide(recapCase('full_final'), 'first_words', { text });
    return { ...recap, slides: recap.slides.filter((s) => s.key === 'first_words') };
}

function serve(recap: RecapPayload) {
    server.use(
        http.get('/api/memories/:service/recap/:year/members', ({ params }) => HttpResponse.json({ ...overviewFixture(), year: Number(params.year) })),
        http.get('/api/memories/:service/recap/:year', () => HttpResponse.json(recap)),
    );
}

describe('a real slide in English with no nickname set', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    afterAll(async () => { await i18n.changeLanguage('ja'); });

    it.each([
        ['the half-width placeholder', 'あけましておめでとう🎍%%%、今年もよろしくね！'],
        ['the full-width placeholder', 'あけましておめでとう🎍％％％、今年もよろしくね！'],
    ])('her first words draw 「あなた」 for %s', async (_case, text) => {
        serve(firstWordsOnly(text));
        render(<RecapEntry service="hinatazaka46" year={2025} nickname="" onBack={() => {}} />);
        // Her recap opens from the member list, as the fan opens it.
        await userEvent.click(await screen.findByRole('button', { name: NAME }));
        const her = await screen.findByTestId('memory-text');
        expect(her).toHaveAttribute('lang', 'ja');
        expect(her).toHaveTextContent('あけましておめでとう🎍あなた、今年もよろしくね！');
        // The span that stands where her placeholder was.
        const standIns = her.querySelectorAll('[data-fan-nickname]');
        expect(standIns).toHaveLength(1);
        expect(standIns[0]).toHaveTextContent('あなた');
        expect(her).not.toHaveTextContent('you');
    });
});
