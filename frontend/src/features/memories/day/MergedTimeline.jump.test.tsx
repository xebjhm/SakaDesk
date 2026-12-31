import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import i18n from '../../../i18n';
import { server } from '../../../__tests__/mocks/server';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../../shell/openChat', () => ({ openChat: vi.fn() }));
import { clientLog } from '../../../utils/clientLog';
import { openChat } from '../../../shell/openChat';
import { MergedTimeline } from './MergedTimeline';
import { dayPeople } from './people';
import { dayMessage, dayPayload, SORANO, UMIBE, UMIBE_PATH } from './__fixtures__';
import { MEMBER_PATH } from '../__fixtures__/memories';
import type { DayMessage } from '../types';

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.mocked(clientLog).mockClear();
    vi.mocked(openChat).mockClear();
    server.use(
        http.get('/api/app-state/translations', () => HttpResponse.json({})),
        http.patch('/api/app-state/translations', () => HttpResponse.json({})),
        http.get('/api/transcription/:service/:id', () => new HttpResponse(null, { status: 404 })),
    );
});

const peopleOf = (messages: DayMessage[]) => new Map(dayPeople([SORANO, UMIBE], messages).map((p) => [p.key, p]));
const jumps = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'memories_jump');

describe('MergedTimeline row jump', () => {
    it('every row, whatever its kind, opens her chat at that message', async () => {
        const messages = [
            ...dayPayload().messages,
            dayMessage(SORANO, { id: 4, ts: '2024-09-14T13:00:00Z', type: 'voice', text: null, media_file: 'messages/34/voice/4.m4a', media_url: null }),
            dayMessage(SORANO, { id: 5, ts: '2024-09-14T13:20:00Z', type: 'video', text: null, media_file: 'messages/34/video/5.mp4', media_url: null }),
        ];
        render(<MergedTimeline messages={messages} people={peopleOf(messages)} service="hinatazaka46" />);
        const rows = screen.getAllByTestId('day-merged-row');
        expect(rows).toHaveLength(5);
        for (const row of rows) expect(within(row).getByRole('button', { name: 'View in chat' })).toBeInTheDocument();

        // The picture row (her room, her name).
        await userEvent.click(within(rows[1]).getByRole('button', { name: 'View in chat' }));
        expect(openChat).toHaveBeenLastCalledWith({ service: 'hinatazaka46', path: UMIBE_PATH, name: '海辺 しずく', is_group_chat: false, quiet: true, message_id: 2 });
        // The voice row.
        await userEvent.click(within(rows[3]).getByRole('button', { name: 'View in chat' }));
        expect(openChat).toHaveBeenLastCalledWith({ service: 'hinatazaka46', path: MEMBER_PATH, name: '空野 ひかり', is_group_chat: false, quiet: true, message_id: 4 });
        expect(jumps()).toEqual([
            ['memories_jump', { target: 'day', has_target: true }],
            ['memories_jump', { target: 'day', has_target: true }],
        ]);
    });

    it('logs the view it was given and tells the dialog around it', async () => {
        const { messages } = dayPayload();
        const onJump = vi.fn();
        render(<MergedTimeline messages={messages} people={peopleOf(messages)} service="hinatazaka46" from="binder" onJump={onJump} />);
        await userEvent.click(within(screen.getAllByTestId('day-merged-row')[0]).getByRole('button', { name: 'View in chat' }));
        expect(openChat).toHaveBeenCalledWith(expect.objectContaining({ message_id: 1 }));
        expect(jumps()).toEqual([['memories_jump', { target: 'binder', has_target: true }]]);
        expect(onJump).toHaveBeenCalledTimes(1);
    });

    it('the viewer link logs the same view and tells the dialog too', async () => {
        const { messages } = dayPayload();
        const onJump = vi.fn();
        render(<MergedTimeline messages={messages} people={peopleOf(messages)} service="hinatazaka46" from="day24" onJump={onJump} />);
        await userEvent.click(screen.getByAltText('Attachment'));
        const viewer = await screen.findByRole('dialog');
        await userEvent.click(within(viewer).getByRole('button', { name: 'View in chat' }));
        expect(openChat).toHaveBeenCalledWith(expect.objectContaining({ path: UMIBE_PATH, message_id: 2 }));
        expect(jumps()).toEqual([['memories_jump', { target: 'day24', has_target: true }]]);
        expect(onJump).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
