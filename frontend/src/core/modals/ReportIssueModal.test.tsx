import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { ReportIssueModal } from './ReportIssueModal';
import { clearDrafts } from './reportDraft';
import { REPORT_TIMEOUT_MS } from './reportApi';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../utils/download', () => ({ openDownloadUrl: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import { openDownloadUrl } from '../../utils/download';

const TYPED = '写真が出ません 🌸 C:\\Users\\森川';
const CONTACT = 'fan🌸@example.test';
const ID = 'kept_Id-1';
/** As the backend answers: the text scrubbed, the facts under its own names. */
const SHOWN = '写真が出ません 🌸 [home]\n\nkind: problem\narea: other\napp.version: 0.5.3\nlocale: en\n';
const PREVIEW = {
    id: ID,
    body: '{"schema":1,"text":"body-only-marker"}',
    text: SHOWN,
    can_send: false,
    github_url: 'https://github.com/example/issues/new?title=x',
};

type Answer = () => Response | Promise<Response>;
const json = (status: number, body: unknown): Answer => () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refused = (status: number, code: string) => json(status, { detail: 'Report preview refused', code });
const file: Answer = () => new Response(SHOWN, { status: 200 });

/** Answers each route with its own function; any other address fails the test's request. */
function serve(routes: { preview?: Answer; file?: Answer }) {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url === '/api/report/preview' && routes.preview) return routes.preview();
        if (url === `/api/report/file/${ID}` && routes.file) return routes.file();
        throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

const writeText = vi.fn<(text: string) => Promise<void>>();
const button = (name: string) => screen.getByRole('button', { name });
const textField = () => screen.getByRole('textbox', { name: 'What happened?' });
const contactField = () => screen.getByRole('textbox', { name: 'A way to reach you (optional)' });
const status = () => screen.getByRole('status');
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const phases = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'report_flow').map(([, fields]) => fields);

const open = (props: Partial<React.ComponentProps<typeof ReportIssueModal>> = {}) =>
    render(<ReportIssueModal isOpen onClose={vi.fn()} {...props} />);

/** Opens the dialog, writes and goes on to step two. */
async function openPreview() {
    const view = open();
    type(textField(), TYPED);
    await userEvent.click(button('Next'));
    await screen.findByRole('heading', { name: 'This is the report' });
    return view;
}

beforeAll(async () => { await i18n.changeLanguage('en'); });

beforeEach(() => {
    clearDrafts();
    vi.mocked(clientLog).mockClear();
    vi.mocked(openDownloadUrl).mockClear();
    writeText.mockReset().mockResolvedValue(undefined);
    // After user-event has set up its own clipboard stub, on the same navigator.
    userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.spyOn(window, 'open').mockImplementation(() => null);
});

afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
});

describe('ReportIssueModal, step one', () => {
    it('is a brand dialog with the bug icon, a problem about something else until told otherwise', () => {
        serve({});
        open();
        expect(screen.getByRole('dialog', { name: 'Tell us what happened' })).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByTestId('modal-header-icon')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'In your own words' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'A problem' })).toBeChecked();
        expect(screen.getByRole('combobox', { name: 'Where in the app?' })).toHaveValue('other');
        expect(textField()).toHaveAccessibleDescription("You don't need to include what a message says. 0 / 4,000");
        expect(contactField()).toHaveAccessibleDescription('You can leave this empty. If you fill it in, it is sent with the report, just as you typed it.');
    });

    it('asks for a text at the field, without a request', async () => {
        const fetchMock = serve({});
        open();
        type(textField(), ' \n ');
        await userEvent.click(button('Next'));
        expect(textField()).toBeInvalid();
        expect(textField()).toHaveFocus();
        expect(textField()).toHaveAccessibleDescription(/A few words here would help\./);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(phases()).toEqual([{ phase: 'preview_refused', reason: 'text_required' }]);
        type(textField(), 'あ');
        expect(textField()).toBeValid();
    });

    it('counts the limits in characters, so 4,000 emoji are asked for and 4,001 are not', async () => {
        const fetchMock = serve({ preview: json(200, PREVIEW) });
        open();
        type(textField(), '🌸'.repeat(4001));
        await userEvent.click(button('Next'));
        expect(textField()).toHaveAccessibleDescription(/a little longer than a report can hold/);
        expect(fetchMock).not.toHaveBeenCalled();
        type(textField(), '🌸'.repeat(4000));
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('a contact that is too long is said at its own field', async () => {
        const fetchMock = serve({});
        open();
        type(textField(), TYPED);
        type(contactField(), '花'.repeat(201));
        await userEvent.click(button('Next'));
        expect(contactField()).toBeInvalid();
        expect(contactField()).toHaveFocus();
        expect(contactField()).toHaveAccessibleDescription(/A shorter one would help\. You can leave this empty\./);
        expect(textField()).toBeValid();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks for the preview with what was chosen and typed, and the language on screen', async () => {
        await i18n.changeLanguage('zh-TW');
        const fetchMock = serve({ preview: json(200, PREVIEW) });
        open();
        await userEvent.click(screen.getByRole('radio', { name: '一個想法' }));
        await userEvent.selectOptions(screen.getByRole('combobox'), 'sign_in');
        type(screen.getByRole('textbox', { name: '希望能有什麼？' }), TYPED);
        type(screen.getByRole('textbox', { name: '聯絡方式（選填）' }), CONTACT);
        await userEvent.click(button('下一步'));
        await screen.findByTestId('report-preview');
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/report/preview');
        expect(init?.method).toBe('POST');
        expect(JSON.parse(init?.body as string)).toEqual({ kind: 'idea', area: 'sign_in', text: TYPED, contact: CONTACT, locale: 'zh-TW' });
    });
});

describe('ReportIssueModal, a refused preview', () => {
    const nothingToTake = () => {
        expect(screen.queryByTestId('report-preview')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Copy the report' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Save as a file…' })).toBeNull();
        expect(writeText).not.toHaveBeenCalled();
        expect(openDownloadUrl).not.toHaveBeenCalled();
    };

    it.each<[string, Answer, string]>([
        ['redaction unavailable', refused(503, 'redaction_unavailable'), 'redaction_unavailable'],
        ['a refusal that is not the person\'s doing', refused(400, 'invalid_area'), 'invalid_area'],
        ['an unknown code', refused(500, 'Boom 森川'), 'bad_answer'],
        ['an answer that is not JSON', () => new Response('<html>', { status: 200 }), 'bad_answer'],
        ['an answer without the readable text', json(200, { ...PREVIEW, text: '' }), 'bad_answer'],
        ['no connection', () => Promise.reject(new TypeError('Failed to fetch')), 'unreachable'],
    ])('%s: one line without a cause, the text kept, nothing to take', async (_name, preview, reason) => {
        serve({ preview });
        open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        await waitFor(() => expect(status()).toHaveTextContent('The report could not be prepared this time. What you wrote is still here.'));
        expect(textField()).toHaveValue(TYPED);
        expect(textField()).toBeValid();
        expect(screen.queryByText(/shorten/i)).toBeNull();
        nothingToTake();
        expect(phases()).toEqual([{ phase: 'preview_refused', reason }]);
    });

    it.each([[400, 'text_too_long'], [413, 'too_large']])('%s %s: says at the field that a shorter text should help', async (code, reason) => {
        serve({ preview: refused(code, reason) });
        open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        await waitFor(() => expect(textField()).toBeInvalid());
        expect(textField()).toHaveFocus();
        expect(textField()).toHaveAccessibleDescription(/Shortening it a little should help\./);
        expect(textField()).toHaveValue(TYPED);
        expect(status()).toBeEmptyDOMElement();
        nothingToTake();
        expect(phases()).toEqual([{ phase: 'preview_refused', reason }]);
    });

    it('an answer that never comes is given up', async () => {
        vi.useFakeTimers();
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }));
        vi.stubGlobal('fetch', fetchMock);
        open();
        type(textField(), TYPED);
        fireEvent.click(button('Next'));
        await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_TIMEOUT_MS); });
        expect(status()).toHaveTextContent('could not be prepared this time');
        expect(phases()).toEqual([{ phase: 'preview_refused', reason: 'timeout' }]);
    });
});

describe('ReportIssueModal, step two', () => {
    it('shows the report exactly as the backend rendered it, and moves focus to the heading', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(screen.getByTestId('report-preview').textContent).toBe(SHOWN);
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveFocus();
        // What was typed is not on screen: only what came back is.
        expect(document.body).not.toHaveTextContent('森川');
        expect(document.body).not.toHaveTextContent('body-only-marker');
        expect(screen.getByText('Nothing is sent from here. You can copy the report or save it as a file.')).toBeInTheDocument();
        expect(screen.getByText('The app adds no message text, sign-in details, nickname or profile path.')).toBeInTheDocument();
        expect(phases()).toEqual([{ phase: 'preview_built' }]);
    });

    it('Back returns to step one with everything kept, and the next preview is a new one', async () => {
        const fetchMock = serve({ preview: json(200, PREVIEW) });
        open();
        await userEvent.click(screen.getByRole('radio', { name: 'A problem' }));
        await userEvent.selectOptions(screen.getByRole('combobox'), 'blogs');
        type(textField(), TYPED);
        type(contactField(), CONTACT);
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Back'));
        expect(screen.getByRole('heading', { name: 'In your own words' })).toHaveFocus();
        expect(screen.queryByTestId('report-preview')).toBeNull();
        expect(screen.getByRole('combobox')).toHaveValue('blogs');
        expect(textField()).toHaveValue(TYPED);
        expect(contactField()).toHaveValue(CONTACT);
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('copies the shown text on a press only, and says so', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(writeText).not.toHaveBeenCalled();
        expect(status()).toBeEmptyDOMElement();
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent('The report is copied.'));
        expect(writeText.mock.calls).toEqual([[SHOWN]]);
        await userEvent.click(button('Back'));
        expect(status()).toBeEmptyDOMElement();
        await userEvent.click(button('Cancel'));
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(phases()).toEqual([{ phase: 'preview_built' }, { phase: 'copied' }, { phase: 'back' }]);
    });

    it('says when it could not copy', async () => {
        serve({ preview: json(200, PREVIEW) });
        writeText.mockRejectedValue(new DOMException('森川', 'NotAllowedError'));
        await openPreview();
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent('The report could not be copied just now. You can also save it as a file.'));
        expect(phases()).toContainEqual({ phase: 'copy_failed' });
    });

    it('saves through the kept report\'s own address', async () => {
        const fetchMock = serve({ preview: json(200, PREVIEW), file });
        await openPreview();
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent('Please choose where to keep the file'));
        expect(vi.mocked(openDownloadUrl).mock.calls).toEqual([[`/api/report/file/${ID}`]]);
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/report/preview', `/api/report/file/${ID}`]);
        expect(phases()).toContainEqual({ phase: 'save_opened' });
    });

    it('an expired report goes back to step one with the text as typed, and says so', async () => {
        serve({ preview: json(200, PREVIEW), file: json(404, { detail: 'Report preview not found', code: 'expired' }) });
        await openPreview();
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent('The prepared report is no longer kept. What you wrote is still here, so please press Next once more.'));
        expect(textField()).toHaveValue(TYPED);
        expect(screen.getByRole('heading', { name: 'In your own words' })).toHaveFocus();
        expect(openDownloadUrl).not.toHaveBeenCalled();
        expect(phases()).toContainEqual({ phase: 'preview_expired', reason: 'save' });
    });

    it('a file that cannot be read stays on step two and says so', async () => {
        serve({ preview: json(200, PREVIEW), file: json(500, {}) });
        await openPreview();
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent('The file could not be prepared just now. You can also copy the report.'));
        expect(screen.getByTestId('report-preview')).toBeInTheDocument();
        expect(openDownloadUrl).not.toHaveBeenCalled();
        expect(phases()).toContainEqual({ phase: 'save_failed', reason: 'bad_answer' });
    });

    it('a save that answers after Back opens nothing, and does not hold step one', async () => {
        let answer!: (res: Response) => void;
        serve({ preview: json(200, PREVIEW), file: () => new Promise<Response>((resolve) => { answer = resolve; }) });
        await openPreview();
        await userEvent.click(button('Save as a file…'));
        await userEvent.click(button('Back'));
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await act(async () => { answer(new Response(SHOWN, { status: 200 })); });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'dropped', reason: 'save' }));
        expect(openDownloadUrl).not.toHaveBeenCalled();
    });
});

describe('ReportIssueModal, what is kept', () => {
    it('keeps the text and the contact over close and reopen, and starts at step one again', async () => {
        serve({ preview: json(200, PREVIEW) });
        const onClose = vi.fn();
        const { rerender, unmount } = render(<ReportIssueModal isOpen onClose={onClose} />);
        type(textField(), TYPED);
        type(contactField(), CONTACT);
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Copy the report'));
        rerender(<ReportIssueModal isOpen={false} onClose={onClose} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        rerender(<ReportIssueModal isOpen onClose={onClose} />);
        expect(textField()).toHaveValue(TYPED);
        expect(contactField()).toHaveValue(CONTACT);
        unmount();
        open();
        expect(textField()).toHaveValue(TYPED);
    });

    it('a dialog closed while the preview is made ignores the answer', async () => {
        const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }));
        vi.stubGlobal('fetch', fetchMock);
        const { unmount } = open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        unmount();
        await waitFor(() => expect(phases()).toEqual([{ phase: 'dropped', reason: 'preview' }]));
    });

    it('a crash report starts from the crash text, and leaves the other draft alone', () => {
        serve({});
        const menu = open();
        type(textField(), TYPED);
        menu.unmount();
        const crash = open({ crashError: 'TypeError: boom' });
        expect(textField()).toHaveValue('TypeError: boom');
        crash.unmount();
        open();
        expect(textField()).toHaveValue(TYPED);
    });

    it('does not say the app added nothing to a crash report', async () => {
        serve({ preview: json(200, PREVIEW) });
        open({ crashError: 'TypeError: boom' });
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(screen.queryByText(/The app adds no message text/)).toBeNull();
    });
});

it('never logs what was typed, shown or kept, and opens no window', async () => {
    serve({ preview: json(200, PREVIEW), file });
    open();
    type(textField(), TYPED);
    type(contactField(), CONTACT);
    await userEvent.click(button('Next'));
    await screen.findByTestId('report-preview');
    await userEvent.click(button('Copy the report'));
    await userEvent.click(button('Save as a file…'));
    await waitFor(() => expect(openDownloadUrl).toHaveBeenCalled());
    const logged = JSON.stringify(vi.mocked(clientLog).mock.calls);
    for (const secret of ['写真', '森川', 'example.test', ID, 'github', String(TYPED.length)]) expect(logged).not.toContain(secret);
    expect(window.open).not.toHaveBeenCalled();
});
