// What the sign-in dialog says while the store of the sign-ins does not answer, and what follows
// a sign-in that was not stored. Every request is a stubbed fetch: no test reaches a real login.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import ja from '../../i18n/locales/ja.json';
import zhCN from '../../i18n/locales/zh-CN.json';
import zhTW from '../../i18n/locales/zh-TW.json';
import yue from '../../i18n/locales/yue.json';
import { LiveRegionHost } from '../../design/primitives';
import { getAnnouncement } from '../../design/primitives/announcer';
import { clientLog } from '../../utils/clientLog';
import { noteSignedOut, resetSignInRunOnly } from '../hooks/useStartupNotices';
import { LoginModal } from './LoginModal';
import { getLoginPhase, resetLoginLock } from './loginLock';
import { StartupNotice } from './StartupNotice';

vi.mock('../../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../../utils/clientLog')>()), clientLog: vi.fn() }));

/** The part of the auth context the dialog reads. */
interface AuthDouble {
    checkAuth: () => Promise<unknown>;
    getServiceExpiresAt: (service: string) => number | null;
    isStoreUnavailable: (service: string) => boolean;
}
// Null: no provider around the dialog.
const authMock = vi.hoisted(() => ({ value: null as null | AuthDouble }));
vi.mock('../context/AuthContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../context/AuthContext')>()),
    useOptionalAuth: () => authMock.value,
}));

/** An auth context whose store of sign-ins does not answer for the services `away` names. */
const auth = (away: (service: string) => boolean, more: Partial<AuthDouble> = {}): AuthDouble => ({
    checkAuth: async () => null,
    getServiceExpiresAt: () => null,
    isStoreUnavailable: away,
    ...more,
});

interface Call { url: string; init?: RequestInit; resolve: (r: Response) => void }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Holds `/api/auth/login` until the test answers; the cancel request answers at once with `cancelBody`. */
function stubFetch(cancelBody: unknown = { cancelled: true }) {
    const calls: Call[] = [];
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
        const url = String(input);
        calls.push({ url, init, resolve });
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        if (url.startsWith('/api/auth/login/cancel')) resolve(json(cancelBody));
    })));
    const logins = () => calls.filter((c) => c.url.startsWith('/api/auth/login?'));
    return { login: () => logins()[0], logins };
}

const SVC = 'hinatazaka46';
const OTHER = 'sakurazaka46';
const t = (key: string) => i18n.t(key);
const props = { featureId: 'messages' as const, onClose: vi.fn(), isFreshPrompt: false };
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
/** After an answer: its body is read and the dialog has rendered what it says. */
const settle = async () => { await flush(); await flush(); };
/** The 1.5 s the dialog waits before a sign-in's success path goes on. */
const goOn = () => act(async () => { await vi.advanceTimersByTimeAsync(1500); });
const loginButton = () => screen.getByRole('button', { name: new RegExp(`^(${t('common.login')}|${t('login.connecting')})$`) });
const cancelButton = () => screen.getByRole('button', { name: t('common.cancel') });
/** The line that sign-ins are stored. */
const storedLine = () => screen.queryByText(t('login.credentialsSaved'));
/** The sentence about the store, as the dialog shows it (the announcer's copy is a `status`). */
const storeSentence = () => screen.queryAllByText(t('login.storeUnavailable')).filter((el) => el.getAttribute('role') !== 'status')[0] ?? null;
const notice = () => screen.queryByTestId('startup-notice');
const noticeLogs = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'startup_notice');
/** The `login` breadcrumbs of the sign-ins themselves, in order. */
const loginLogs = () => vi.mocked(clientLog).mock.calls.filter(([event, fields]) => event === 'dialog_load' && fields?.surface === 'login');

/** Starts the sign-in of the dialog on screen and returns after its request was sent. */
async function startLogin() {
    act(() => { fireEvent.click(loginButton()); });
    await flush();
}

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(clientLog).mockClear();
    resetLoginLock();
    resetSignInRunOnly();
    authMock.value = null;
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // The dialog and the notice are still mounted here and follow both stores.
    act(() => {
        resetLoginLock();
        resetSignInRunOnly();
    });
});

describe('what the sign-in dialog says about storing the sign-in', () => {
    const answering: Array<[string, () => AuthDouble | null]> = [
        ['the store answers', () => auth(() => false)],
        ['there is no auth provider', () => null],
    ];
    it.each(answering)('when %s: the line that sign-ins are stored, and no word about the store', (_name, context) => {
        authMock.value = context();
        const announced = getAnnouncement().seq;
        render(<LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />);
        expect(storedLine()).toHaveClass('text-caption', 'text-muted');
        expect(storeSentence()).toBeNull();
        expect(getAnnouncement().seq).toBe(announced);
    });

    it('while the store does not answer: says so above the buttons, and leaves the other line out with nothing in its place', () => {
        authMock.value = auth((service) => service === SVC);
        render(<LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />);
        const dialog = screen.getByRole('dialog', { name: t('login.loginRequired') });
        const sentence = within(dialog).getByText(t('login.storeUnavailable'));
        expect(sentence.tagName).toBe('P');
        expect(sentence).toHaveClass('text-body', 'text-secondary');
        expect(sentence.compareDocumentPosition(loginButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(storedLine()).toBeNull();
        expect(dialog.querySelector('p.text-caption')).toBeNull();
    });

    it('hands that sentence to the polite announcer, whose region is inside the dialog', () => {
        authMock.value = auth(() => true);
        const announced = getAnnouncement().seq;
        render(<><LiveRegionHost /><LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} /></>);
        expect(getAnnouncement()).toMatchObject({ message: t('login.storeUnavailable'), seq: announced + 1 });
        advance(100);
        const regions = within(screen.getByRole('dialog')).getAllByRole('status').filter((el) => el.classList.contains('sr-only'));
        expect(regions).toHaveLength(1);
        expect(regions[0]).toHaveAttribute('aria-live', 'polite');
        expect(regions[0]).toHaveTextContent(t('login.storeUnavailable'));
        expect(storeSentence()).not.toBeNull();
    });

    it('announces it too when the store stops answering while the dialog is open', () => {
        let away = false;
        authMock.value = auth(() => away);
        const dialog = () => <LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />;
        const { rerender } = render(dialog());
        const announced = getAnnouncement().seq;
        away = true;
        rerender(dialog());
        expect(storeSentence()).not.toBeNull();
        expect(getAnnouncement()).toMatchObject({ message: t('login.storeUnavailable'), seq: announced + 1 });
    });

    it('after an answer with stored: false: leaves the line out at once, with nothing in its place', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        render(<LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />);
        expect(storedLine()).not.toBeNull();
        await startLogin();
        net.login().resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        expect(getLoginPhase()).toBe('finishing');
        expect(storedLine()).toBeNull();
        expect(storeSentence()).toBeNull();
        expect(screen.getByRole('dialog').querySelector('p.text-caption')).toBeNull();
    });

    it('a new service starts clean', () => {
        authMock.value = auth((service) => service === SVC);
        const { rerender } = render(<LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />);
        expect(storeSentence()).not.toBeNull();
        expect(storedLine()).toBeNull();
        rerender(<LoginModal serviceId={OTHER} {...props} onSuccess={vi.fn()} />);
        expect(storeSentence()).toBeNull();
        expect(storedLine()).not.toBeNull();
    });

    it('once the store answers again for the same service: the sentence goes, the other line stays out', () => {
        let away = true;
        authMock.value = auth(() => away);
        const dialog = () => <LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />;
        const { rerender } = render(dialog());
        away = false;
        rerender(dialog());
        expect(storeSentence()).toBeNull();
        expect(storedLine()).toBeNull();
    });
});

describe('the notice after a sign-in', () => {
    it('stored: false raises the line when the success path goes on, with the two breadcrumbs', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const onSuccess = vi.fn();
        render(<><LoginModal serviceId={SVC} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        net.login().resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        expect(notice()).toBeNull();
        await goOn();
        expect(onSuccess).toHaveBeenCalledOnce();
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok', reason: 'not_stored' });
        expect(noticeLogs()).toEqual([['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }]]);
        expect(getLoginPhase()).toBe('idle');
    });

    const storedAnswers: Array<[string, () => Response]> = [
        ['stored: true', () => json({ status: 'ok', service: SVC, stored: true })],
        ['an answer without the field', () => json({ status: 'ok', service: SVC })],
        ['an answer with no body', () => new Response(null, { status: 200 })],
    ];
    it.each(storedAnswers)('none after %s, and the line that sign-ins are stored stays', async (_name, answer) => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const onSuccess = vi.fn();
        render(<><LoginModal serviceId={SVC} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        net.login().resolve(answer());
        await settle();
        expect(storedLine()).not.toBeNull();
        await goOn();
        expect(onSuccess).toHaveBeenCalledOnce();
        expect(notice()).toBeNull();
        expect(storedLine()).not.toBeNull();
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok' });
        expect(noticeLogs()).toEqual([]);
    });

    const noSignIn: Array<[string, () => Response]> = [
        ['failed', () => new Response(null, { status: 500 })],
        ['was cancelled by the backend', () => json({ detail: 'login_cancelled' }, 409)],
    ];
    it.each(noSignIn)('none after a sign-in that %s while the store does not answer', async (_name, answer) => {
        authMock.value = auth(() => true);
        const net = stubFetch();
        render(<><LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} /><StartupNotice /></>);
        await startLogin();
        net.login().resolve(answer());
        await settle();
        await goOn();
        expect(getLoginPhase()).toBe('idle');
        expect(notice()).toBeNull();
        expect(storeSentence()).not.toBeNull();
        expect(clientLog).not.toHaveBeenCalledWith('dialog_load', expect.objectContaining({ reason: 'not_stored' }));
    });

    it('a cancel that finds the sign-in completed has no answer: it goes by the store as the sign-in started', async () => {
        stubFetch({ cancelled: false });
        let away = true;
        // As the auth context does: a status that reads signed in ends the state.
        const checkAuth = vi.fn(async () => {
            away = false;
            return { [SVC]: { authenticated: true, expires_at: 2_000_000_000 } };
        });
        authMock.value = auth(() => away, { checkAuth });
        const onClose = vi.fn();
        const onSuccess = vi.fn();
        render(<><LoginModal serviceId={SVC} {...props} onClose={onClose} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        act(() => { fireEvent.click(cancelButton()); });
        await settle();
        expect(checkAuth).toHaveBeenCalledOnce();
        expect(getLoginPhase()).toBe('finishing');
        expect(storeSentence()).toBeNull();
        expect(storedLine()).toBeNull();
        await goOn();
        expect(onSuccess).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok', reason: 'not_stored' });
    });

    it('the same cancel with the store answering raises nothing', async () => {
        stubFetch({ cancelled: false });
        authMock.value = auth(() => false, {
            checkAuth: async () => ({ [SVC]: { authenticated: true, expires_at: 2_000_000_000 } }),
        });
        const onSuccess = vi.fn();
        render(<><LoginModal serviceId={SVC} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        act(() => { fireEvent.click(cancelButton()); });
        await settle();
        await goOn();
        expect(onSuccess).toHaveBeenCalledOnce();
        expect(notice()).toBeNull();
        expect(storedLine()).not.toBeNull();
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'ok' });
    });

    it('is raised for a sign-in the dialog no longer shows', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const onSuccess = vi.fn();
        const { rerender } = render(<><LoginModal serviceId={SVC} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        rerender(<><LoginModal serviceId={OTHER} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        net.login().resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        await goOn();
        expect(onSuccess).not.toHaveBeenCalled();
        expect(clientLog).toHaveBeenCalledWith('dialog_load', { surface: 'login', outcome: 'skipped', reason: 'not_stored' });
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));
        expect(storedLine()).toBeNull();
    });

    it('a stored sign-in the dialog no longer shows is skipped with no reason, and raises nothing', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const onSuccess = vi.fn();
        const { rerender } = render(<><LoginModal serviceId={SVC} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        await startLogin();
        rerender(<><LoginModal serviceId={OTHER} {...props} onSuccess={onSuccess} /><StartupNotice /></>);
        net.login().resolve(json({ status: 'ok', service: SVC, stored: true }));
        await settle();
        await goOn();
        expect(onSuccess).not.toHaveBeenCalled();
        expect(loginLogs()).toEqual([['dialog_load', { surface: 'login', outcome: 'skipped' }]]);
        expect(notice()).toBeNull();
        expect(storedLine()).not.toBeNull();
    });

    it('a later stored sign-in of the same service takes the line away, and a later dialog says again that sign-ins are stored', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const onSuccess = vi.fn();
        const page = (service: string) => <><LoginModal serviceId={service} {...props} onSuccess={onSuccess} /><StartupNotice /></>;
        const { rerender } = render(page(SVC));
        await startLogin();
        net.logins()[0].resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        await goOn();
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));

        await startLogin();
        net.logins()[1].resolve(json({ status: 'ok', service: SVC, stored: true }));
        await settle();
        // It goes as it came: when the success path goes on.
        expect(notice()).not.toBeNull();
        await goOn();
        expect(onSuccess).toHaveBeenCalledTimes(2);
        expect(notice()).toBeNull();
        expect(noticeLogs()).toEqual([
            ['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }],
            ['startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' }],
        ]);
        expect(loginLogs()).toEqual([
            ['dialog_load', { surface: 'login', outcome: 'ok', reason: 'not_stored' }],
            ['dialog_load', { surface: 'login', outcome: 'ok' }],
        ]);
        // This dialog saw the service's sign-in not stored: its own line stays out until the service changes.
        expect(storedLine()).toBeNull();
        rerender(page(OTHER));
        expect(storedLine()).not.toBeNull();
    });

    it('a stored sign-in the dialog no longer shows takes its service off the record all the same', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const page = (service: string) => <><LoginModal serviceId={service} {...props} onSuccess={vi.fn()} /><StartupNotice /></>;
        const { rerender } = render(page(SVC));
        await startLogin();
        net.logins()[0].resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        await goOn();
        expect(notice()).not.toBeNull();

        await startLogin();
        rerender(page(OTHER));
        expect(storedLine()).toBeNull();
        net.logins()[1].resolve(json({ status: 'ok', service: SVC, stored: true }));
        await settle();
        await goOn();
        expect(loginLogs()).toEqual([
            ['dialog_load', { surface: 'login', outcome: 'ok', reason: 'not_stored' }],
            ['dialog_load', { surface: 'login', outcome: 'skipped' }],
        ]);
        expect(notice()).toBeNull();
        expect(storedLine()).not.toBeNull();
    });

    it('while another service is still on record, a stored sign-in leaves the line and the dialogs as they are', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const page = (service: string) => <><LoginModal serviceId={service} {...props} onSuccess={vi.fn()} /><StartupNotice /></>;
        const { rerender } = render(page(SVC));
        const signIn = async (index: number, service: string, stored: boolean) => {
            await startLogin();
            net.logins()[index].resolve(json({ status: 'ok', service, stored }));
            await settle();
            await goOn();
        };
        await signIn(0, SVC, false);
        rerender(page(OTHER));
        await signIn(1, OTHER, false);
        rerender(page(SVC));
        await signIn(2, SVC, true);
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));
        expect(noticeLogs()).toEqual([['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }]]);
        expect(storedLine()).toBeNull();
    });

    it('while a sign-in that was not stored is on record, no sign-in dialog says that sign-ins are stored', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const first = render(<LoginModal serviceId={SVC} {...props} onSuccess={vi.fn()} />);
        await startLogin();
        net.login().resolve(json({ status: 'ok', service: SVC, stored: false }));
        await settle();
        await goOn();
        first.unmount();
        render(<LoginModal serviceId={OTHER} {...props} onSuccess={vi.fn()} />);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(storedLine()).toBeNull();
        expect(storeSentence()).toBeNull();
    });
});

// The run-wide flag beside the record: the record follows who is signed in, the flag whether a
// sign-in was stored since one was not. `noteSignedOut` is what the auth provider calls for an
// ended session and the group rail for a removed service.
describe('after a sign-in of this run that was not stored, until one is stored', () => {
    const SHOWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'shown' }];
    const WITHDRAWN = ['startup_notice', { kind: 'sign_in_run_only', phase: 'withdrawn' }];
    type Net = ReturnType<typeof stubFetch>;
    /** The notice, and the sign-in dialog for `service` (none for null: a dialog rendered after that is a new one). */
    const page = (service: string | null) => (
        <>{service !== null && <LoginModal serviceId={service} {...props} onSuccess={vi.fn()} />}<StartupNotice /></>
    );
    /** Signs in with the dialog on screen, answered as `stored`, up to where the success path has gone on. */
    const signIn = async (net: Net, index: number, service: string, stored: boolean) => {
        await startLogin();
        net.logins()[index].resolve(json({ status: 'ok', service, stored }));
        await settle();
        await goOn();
    };

    it('a dialog opened once that service is no longer signed in still leaves the stored line out, until a sign-in of any service is stored', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const { rerender } = render(page(SVC));
        await signIn(net, 0, SVC, false);
        expect(notice()).toHaveTextContent(t('login.keptForThisRun'));
        // Its session ends: the record empties and the notice goes, as before.
        rerender(page(null));
        act(() => noteSignedOut(SVC));
        expect(notice()).toBeNull();
        expect(noticeLogs()).toEqual([SHOWN, WITHDRAWN]);

        // A dialog opened now, for that service or for another: no stored line, nothing in its place.
        rerender(page(SVC));
        const dialog = screen.getByRole('dialog');
        expect(storedLine()).toBeNull();
        expect(storeSentence()).toBeNull();
        expect(dialog.querySelector('p.text-caption')).toBeNull();
        rerender(page(null));
        rerender(page(OTHER));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(storedLine()).toBeNull();

        // The other service's sign-in is stored: the store takes sign-ins again, and the line is back.
        await signIn(net, 1, OTHER, true);
        expect(storedLine()).not.toBeNull();
        rerender(page(null));
        rerender(page(SVC));
        expect(storedLine()).not.toBeNull();
        // The notice followed the record alone.
        expect(notice()).toBeNull();
        expect(noticeLogs()).toEqual([SHOWN, WITHDRAWN]);
    });

    it('a dismissed notice and a removed service do not bring the stored line back', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const { rerender } = render(page(SVC));
        await signIn(net, 0, SVC, false);
        rerender(page(null));
        act(() => { fireEvent.click(screen.getByRole('button', { name: t('common.dismiss') })); });
        expect(notice()).toBeNull();
        // The service is removed: nothing is on record any more.
        act(() => noteSignedOut(SVC));
        rerender(page(OTHER));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(storedLine()).toBeNull();
        expect(notice()).toBeNull();
        expect(noticeLogs()).toEqual([SHOWN]);
    });

    it('with no sign-in refused in the run, the stored line shows as before, also once that service is no longer signed in', async () => {
        authMock.value = auth(() => false);
        const net = stubFetch();
        const { rerender } = render(page(SVC));
        await signIn(net, 0, SVC, true);
        expect(storedLine()).not.toBeNull();
        rerender(page(null));
        act(() => noteSignedOut(SVC));
        rerender(page(SVC));
        expect(storedLine()).not.toBeNull();
        rerender(page(null));
        rerender(page(OTHER));
        expect(storedLine()).not.toBeNull();
        expect(notice()).toBeNull();
        expect(noticeLogs()).toEqual([]);
    });
});

describe('the two sentences in the five languages', () => {
    const locales: Record<string, { login: Record<string, string> }> = { en, ja, 'zh-TW': zhTW, 'zh-CN': zhCN, yue };

    const sentences: Array<[string, string, string]> = [
        ['en', 'SakaDesk can\'t reach the place where it keeps sign-ins right now. You can sign in, or wait a little and try once more.',
            'You\'re signed in for now. The next time you open SakaDesk, you may be asked again.'],
        ['ja', 'ログイン情報の保存先を、いまは読み取れないようです。ログインするか、少し時間をおいてからお試しください。',
            'いまはログインできています。次に SakaDesk を開いたとき、もう一度お願いすることがあるかもしれません。'],
        ['zh-TW', '目前讀不到存放登入資料的地方。可以直接登入，或稍等一下再試一次。',
            '目前已登入。下次開啟 SakaDesk 時，可能會再請你登入一次。'],
        ['zh-CN', '目前读不到存放登录信息的地方。可以直接登录，或稍等一会儿再试一次。',
            '目前已登录。下次打开 SakaDesk 时，可能会再请你登录一次。'],
        ['yue', '而家讀唔到擺登入資料嘅地方。可以直接登入，或者等一陣再試。',
            '而家已經登入咗。下次開 SakaDesk 嗰陣，可能會再請你登入一次。'],
    ];
    it.each(sentences)('%s', (code, storeUnavailable, keptForThisRun) => {
        expect(locales[code].login.storeUnavailable).toBe(storeUnavailable);
        expect(locales[code].login.keptForThisRun).toBe(keptForThisRun);
    });
});
