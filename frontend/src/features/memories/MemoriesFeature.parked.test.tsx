import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../__tests__/mocks/server';
import { memoriesCapsuleEmpty } from '../../__tests__/mocks/handlers';
import i18n from '../../i18n';
import { MemoriesFeature, type MemoriesRoute } from './MemoriesFeature';
import { hubPayload } from './home/__fixtures__';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
// A stand-in page whose one button asks the router for the parked gacha page, as an old caller might.
vi.mock('./radio/RadioPage', () => ({
    RadioPage: ({ go }: { go: (next: MemoriesRoute) => void }) => (
        <button type="button" onClick={() => go({ page: 'gacha' })}>gacha</button>
    ),
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    server.use(
        ...memoriesCapsuleEmpty,
        http.get('/api/memories/:service/on-this-day', () => HttpResponse.json({ month_day: '01-01', years: [] })),
        http.get('/api/memories/:service/hub', () => HttpResponse.json(hubPayload())),
        http.get('/api/memories/:service/recap/years', () => HttpResponse.json({ years: [] })),
    );
});

// This pins the behaviour only: it would pass without the mapping in `go` too, because the stored
// route is always read through `openRoute`. The real guard is the stored route's `OpenRoute` type,
// which makes `tsc` refuse any write of the parked page.
describe('Memories router: a parked page asked for by go', () => {
    it('opens the hub, logs the skip and never the page', async () => {
        render(<MemoriesFeature service="hinatazaka46" initialRoute={{ page: 'radio' }} />);
        vi.mocked(clientLog).mockClear();
        await userEvent.click(screen.getByRole('button', { name: 'gacha' }));
        expect(await screen.findByTestId('memories-home')).toBeInTheDocument();
        expect(vi.mocked(clientLog)).toHaveBeenCalledWith('memories_skip', expect.objectContaining({ target: 'gacha', reason: 'page_parked' }));
        expect(vi.mocked(clientLog)).not.toHaveBeenCalledWith('memories_page', { target: 'gacha' });
    });
});
