import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clientLog } from '../../utils/clientLog';
import { fetchUsageStatus, USAGE_TIMEOUT_MS } from './usageApi';
import {
    answerInvite, deleteUsageNotes, INVITE_RETRY_MS, noteProblem, noteUse, readUsageStatus, resetUsageNotes, STATUS_RETRY_MS, turnUsageOff, turnUsageOn,
    useUsageStore,
} from './usageStore';
import { useFeatureUse } from './useFeatureUse';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));

const OFF = { available: true, on: false, invite: false, forget_waiting: false, unreadable: false };
const ON = { ...OFF, on: true };

/** The parts of a response the requests read. */
type Reply = Pick<Response, 'ok' | 'status' | 'json'>;
type Answer = Reply | Error | Promise<Reply>;
/** Answers by the last part of the address; a route without an answer is refused. */
let answers: Record<string, () => Answer>;
let sent: { route: string; body: unknown }[];

const json = (body: unknown, code = 200): Reply => ({ ok: code < 400, status: code, json: async () => body });
const to = (route: string) => sent.filter((call) => call.route === route).map((call) => call.body);
const status = () => useUsageStore.getState().status;
/** Lets every request that already has its answer run to its end. */
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

function gate() {
    let open!: (answer: Reply) => void;
    const answer = new Promise<Reply>((resolve) => { open = resolve; });
    return { answer, open };
}

beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 30, 12) });
    vi.mocked(clientLog).mockClear();
    answers = {};
    sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const route = url.replace('/api/usage-notes/', '');
        sent.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const answer = await answers[route]?.();
        if (answer instanceof Error) throw answer;
        return answer ?? json({}, 500);
    }));
    resetUsageNotes();
});

afterEach(() => {
    resetUsageNotes();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('what was used', () => {
    it('is sent once a week for each value while notes are on', async () => {
        answers.status = () => json(ON);
        await readUsageStatus();
        noteUse('blogs');
        noteUse('blogs');
        noteProblem('page_crash');
        noteProblem('page_crash');
        expect(to('use')).toEqual([{ feature: 'blogs' }, { problem: 'page_crash' }]);
        // The app can run for weeks in the tray: the next week is said again.
        vi.setSystemTime(Date.UTC(2027, 0, 4));
        noteUse('blogs');
        expect(to('use')).toHaveLength(3);
    });

    it.each([['off', OFF], ['not available', { ...ON, available: false }]])('is not sent while notes are %s', async (_name, answer) => {
        answers.status = () => json(answer);
        noteUse('chats');
        await readUsageStatus();
        noteUse('blogs');
        noteProblem('page_crash');
        expect(to('use')).toEqual([]);
        // And what was used then is not sent after turning on.
        answers.switch = () => json(ON);
        await turnUsageOn(1);
        expect(to('use')).toEqual([]);
    });

    it('waits for the first status', async () => {
        answers.status = () => json(ON);
        noteUse('chats');
        noteUse('chats');
        expect(sent).toEqual([]);
        await readUsageStatus();
        expect(to('use')).toEqual([{ feature: 'chats' }]);
    });

    it('is not sent in a later week than it was used in', async () => {
        answers.status = () => json(ON);
        noteUse('chats');
        vi.setSystemTime(Date.UTC(2027, 0, 4));
        noteUse('blogs');
        await readUsageStatus();
        expect(to('use')).toEqual([{ feature: 'blogs' }]);
    });

    it('is noted when notes are turned on over it, and in a new week when the window gets the focus', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        const { unmount } = renderHook(() => useFeatureUse('chats'));
        expect(to('use')).toEqual([]);
        answers.switch = () => json(ON);
        await act(async () => { await turnUsageOn(1); });
        expect(to('use')).toEqual([{ feature: 'chats' }]);
        vi.setSystemTime(Date.UTC(2027, 0, 4));
        window.dispatchEvent(new Event('focus'));
        expect(to('use')).toHaveLength(2);
        unmount();
        vi.setSystemTime(Date.UTC(2027, 0, 11));
        window.dispatchEvent(new Event('focus'));
        expect(to('use')).toHaveLength(2);
    });

    it('is sent again after turning off and on, as the backend starts over', async () => {
        answers.status = () => json(ON);
        await readUsageStatus();
        noteUse('search');
        answers.switch = () => json(OFF);
        await turnUsageOff();
        answers.switch = () => json(ON);
        await turnUsageOn(1);
        noteUse('search');
        expect(to('use')).toHaveLength(2);
    });

    it('ignores a failure', async () => {
        answers.status = () => json(ON);
        answers.use = () => new TypeError('offline');
        await readUsageStatus();
        expect(() => noteUse('recap')).not.toThrow();
        await settle();
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('is noted when a feature opens and when the window shows it again, not while it is hidden', async () => {
        answers.status = () => json(ON);
        await readUsageStatus();
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const { rerender, unmount } = renderHook(({ feature }: { feature: 'chats' | 'blogs' | null }) => useFeatureUse(feature), {
            initialProps: { feature: 'chats' as 'chats' | 'blogs' | null },
        });
        expect(to('use')).toEqual([]);
        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        expect(to('use')).toEqual([{ feature: 'chats' }]);
        rerender({ feature: null });
        rerender({ feature: 'blogs' });
        expect(to('use')).toEqual([{ feature: 'chats' }, { feature: 'blogs' }]);
        unmount();
        vi.setSystemTime(Date.UTC(2027, 0, 5));
        document.dispatchEvent(new Event('visibilitychange'));
        expect(to('use')).toHaveLength(2);
    });
});

describe('the status', () => {
    it('is asked for once while a read runs', async () => {
        answers.status = () => json(OFF);
        await Promise.all([readUsageStatus(), readUsageStatus()]);
        expect(to('status')).toHaveLength(1);
        expect(status()).toEqual({ available: true, on: false, invite: false, forgetWaiting: false, unreadable: false });
    });

    it.each([
        ['a refusal', () => json({}, 500)],
        ['no connection', () => new TypeError('offline')],
        ['a body that is not a status', () => json({ available: 'yes' })],
        ['a body that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('not JSON'); } })],
    ] as [string, () => Answer][])('keeps what is known after %s', async (_name, answer) => {
        answers.status = () => json(ON);
        await readUsageStatus();
        answers.status = answer;
        await readUsageStatus();
        expect(status()?.on).toBe(true);
        expect(vi.mocked(clientLog).mock.calls.map(([event]) => event)).toEqual(['poll_failed']);
    });

    it('gives an unanswered request up', async () => {
        vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })));
        const result = fetchUsageStatus();
        await vi.advanceTimersByTimeAsync(USAGE_TIMEOUT_MS);
        await expect(result).resolves.toEqual({ outcome: 'failed', reason: 'timeout' });
    });

    it('a read that a change overtakes does not undo it', async () => {
        const read = gate();
        answers.status = () => read.answer;
        const reading = readUsageStatus();
        answers.switch = () => json(ON);
        await turnUsageOn(1);
        read.open(json(OFF));
        await reading;
        expect(status()?.on).toBe(true);
    });

    it('sends the next change only after the one before is answered, then reads the status again', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        const first = gate();
        answers.switch = () => first.answer;
        answers.delete = () => json({ ...OFF, forget_waiting: true });
        answers.status = () => json({ ...OFF, forget_waiting: true });
        const older = turnUsageOn(1);
        const newer = deleteUsageNotes();
        await settle();
        expect(sent.map((call) => call.route)).toEqual(['status', 'switch']);
        first.open(json(ON));
        await expect(older).resolves.toBe('superseded');
        await expect(newer).resolves.toBe('ok');
        await settle();
        expect(sent.map((call) => call.route)).toEqual(['status', 'switch', 'delete', 'status']);
        expect(status()).toMatchObject({ on: false, forgetWaiting: true });
    });

    it('a failed change does not hold up the next one', async () => {
        answers.status = () => json(ON);
        await readUsageStatus();
        answers.switch = () => new TypeError('offline');
        answers.delete = () => json(OFF);
        answers.status = () => json(OFF);
        const results = Promise.all([turnUsageOff(), deleteUsageNotes()]);
        await expect(results).resolves.toEqual(['unreachable', 'ok']);
        await settle();
        expect(status()?.on).toBe(false);
        expect(to('status')).toHaveLength(2);
    });

    it('shows a change that was made although its answer never came', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        const change = turnUsageOn(1);
        answers.status = () => json(ON);
        await vi.advanceTimersByTimeAsync(USAGE_TIMEOUT_MS);
        await expect(change).resolves.toBe('timeout');
        await settle();
        expect(status()?.on).toBe(true);
        // What the page shows was read while it was off.
        expect(useUsageStore.getState().revision).toBe(1);
    });

    it('raises the revision after a change without an answer, also when the status is the same', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        answers.delete = () => new TypeError('offline');
        await expect(deleteUsageNotes()).resolves.toBe('unreachable');
        await settle();
        expect(to('status')).toHaveLength(2);
        expect(useUsageStore.getState().revision).toBe(1);
        await readUsageStatus();
        expect(useUsageStore.getState().revision).toBe(1);
    });

    it('a change that ends in an exception does not hold up the next one', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        answers.switch = () => json(ON);
        answers.delete = () => json(OFF);
        const stop = useUsageStore.subscribe(() => { stop(); throw new Error('listener'); });
        const first = expect(turnUsageOn(1)).rejects.toThrow('listener');
        const second = deleteUsageNotes();
        await first;
        await expect(second).resolves.toBe('ok');
        expect(status()?.on).toBe(false);
    });

    it('is asked for again after a failed first read, and what was used meanwhile is sent then', async () => {
        noteUse('chats');
        await readUsageStatus();
        expect(status()).toBeNull();
        answers.status = () => json(ON);
        await vi.advanceTimersByTimeAsync(STATUS_RETRY_MS[0]);
        await settle();
        expect(to('status')).toHaveLength(2);
        expect(to('use')).toEqual([{ feature: 'chats' }]);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(to('status')).toHaveLength(2);
    });

    it('is given up after a few failed first reads, with one breadcrumb', async () => {
        await readUsageStatus();
        for (const delay of STATUS_RETRY_MS) {
            await vi.advanceTimersByTimeAsync(delay);
            await settle();
        }
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(to('status')).toHaveLength(STATUS_RETRY_MS.length + 1);
        const gaveUp = vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'poll_gave_up');
        expect(gaveUp).toEqual([['poll_gave_up', { key: 'usage_status', count: STATUS_RETRY_MS.length }]]);
    });

    it('a change that fails changes nothing and reads the status again', async () => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        answers.switch = () => json({}, 503);
        await expect(turnUsageOn(1)).resolves.toBe('failed');
        await settle();
        expect(status()?.on).toBe(false);
        expect(to('status')).toHaveLength(2);
        expect(useUsageStore.getState().revision).toBe(0);
    });

    it.each([[{ detail: 'unavailable' }], [{ code: 'unavailable' }]])('turns unavailable with 409 %o', async (body) => {
        answers.status = () => json(OFF);
        await readUsageStatus();
        answers.switch = () => json(body, 409);
        await expect(turnUsageOn(1)).resolves.toBe('unavailable');
        expect(status()).toMatchObject({ available: false, on: false });
    });
});

describe('the answer to the invitation', () => {
    it('is sent once, however often it is given', async () => {
        answers.invite = () => json(OFF);
        answerInvite();
        answerInvite();
        await settle();
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(to('invite')).toEqual([{ answer: 'later' }]);
    });

    it('is tried again after a failure, and given up with one breadcrumb', async () => {
        answerInvite();
        for (const delay of INVITE_RETRY_MS) await vi.advanceTimersByTimeAsync(delay);
        await settle();
        expect(to('invite')).toHaveLength(INVITE_RETRY_MS.length + 1);
        expect(clientLog).toHaveBeenCalledWith('poll_gave_up', { key: 'usage_invite', count: INVITE_RETRY_MS.length });
    });
});

describe('a reset cuts off what is in flight', () => {
    const fresh = { status: null, inviteAnswered: false, revision: 0 };

    it.each([['ok', json(ON)], ['failed', json({}, 500)]])('a change (%s) and the one queued behind it', async (_name, late) => {
        const answer = gate();
        answers.switch = () => answer.answer;
        const changes = Promise.all([turnUsageOn(1), deleteUsageNotes()]);
        await settle();
        resetUsageNotes();
        answer.open(late);
        await expect(changes).resolves.toEqual(['superseded', 'superseded']);
        await settle();
        expect(sent.map((call) => call.route)).toEqual(['switch']);
        expect(useUsageStore.getState()).toEqual(fresh);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([['ok', json(ON)], ['failed', json({}, 500)]])('a status read (%s)', async (_name, late) => {
        const answer = gate();
        answers.status = () => answer.answer;
        const read = readUsageStatus();
        resetUsageNotes();
        answer.open(late);
        await read;
        expect(useUsageStore.getState()).toEqual(fresh);
        expect(clientLog).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('the answer to the invitation', async () => {
        const answer = gate();
        answers.invite = () => answer.answer;
        answerInvite();
        await settle();
        resetUsageNotes();
        answer.open(json({}, 500));
        await settle();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(to('invite')).toHaveLength(1);
        expect(useUsageStore.getState()).toEqual(fresh);
    });
});
