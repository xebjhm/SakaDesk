import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { ReportIssueModal } from './ReportIssueModal';
import { clearDrafts } from './reportDraft';
import { REPORT_TIMEOUT_MS } from './reportApi';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
vi.mock('../../utils/download', () => ({ openDownloadUrl: vi.fn() }));
vi.mock('../../utils/openExternal', async (importActual) => {
    const actual = await importActual<typeof import('../../utils/openExternal')>();
    return { ...actual, openExternal: vi.fn(actual.openExternal) };
});
import { clientLog } from '../../utils/clientLog';
import { openDownloadUrl } from '../../utils/download';
import { openExternal } from '../../utils/openExternal';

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
    attachment: 'none',
    attachment_cause: null,
    omitted: 0,
};

type Answer = () => Response | Promise<Response>;
const json = (status: number, body: unknown): Answer => () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refused = (status: number, code: string) => json(status, { detail: 'Report preview refused', code });
const file: Answer = () => new Response(SHOWN, { status: 200 });

/** Answers each route with its own function; any other address fails the test's request. */
function serve(routes: { preview?: Answer; file?: Answer; send?: Answer }) {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url === '/api/report/preview' && routes.preview) return routes.preview();
        if (url === `/api/report/file/${ID}` && routes.file) return routes.file();
        if (url === '/api/report/send' && routes.send) return routes.send();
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
/** The targets of the held presses, in order. */
const blocked = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'control_blocked').map(([, fields]) => fields?.target);
const phases = () => vi.mocked(clientLog).mock.calls.filter(([event]) => event === 'report_flow').map(([, fields]) => fields);

const open = (props: Partial<React.ComponentProps<typeof ReportIssueModal>> = {}) =>
    render(<ReportIssueModal isOpen onClose={vi.fn()} {...props} />);

/** Opens the dialog, writes and goes on to step two. */
async function openPreview(props?: Partial<React.ComponentProps<typeof ReportIssueModal>>) {
    const view = open(props);
    type(textField(), TYPED);
    await userEvent.click(button('Next'));
    await screen.findByTestId('report-preview');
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
        expect(screen.getByRole('dialog', { name: 'What would you like to tell us?' })).toHaveAttribute('data-scope', 'brand');
        expect(screen.getByTestId('modal-header-icon')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'In your own words' })).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'A problem' })).toBeChecked();
        expect(screen.getByRole('combobox', { name: 'Where in the app?' })).toHaveValue('other');
        expect(textField()).toHaveAccessibleDescription("You don't need to include what a message says. 0 / 4,000");
        expect(contactField()).toHaveAccessibleDescription('You can leave this empty. If you fill it in, it becomes part of the report, just as you typed it.');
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
        expect(textField()).toHaveAccessibleDescription(/This is longer than a report can hold/);
        expect(fetchMock).not.toHaveBeenCalled();
        type(textField(), '🌸'.repeat(4000));
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('counts what the limit counts: the text without the white space around it', () => {
        serve({});
        open();
        type(textField(), `\n ${'花'.repeat(4000)}\n\n`);
        expect(screen.getByText('4,000 / 4,000')).not.toHaveClass('text-semantic-danger');
        type(textField(), ` ${'花'.repeat(4001)} `);
        expect(screen.getByText('4,001 / 4,000')).toHaveClass('text-semantic-danger');
    });

    it('Cancel closes', async () => {
        serve({});
        const onClose = vi.fn();
        open({ onClose });
        expect(onClose).not.toHaveBeenCalled();
        await userEvent.click(button('Cancel'));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('holds the fields and Next while the preview is built, so that what is shown is what was typed', async () => {
        let answer!: (res: Response) => void;
        const fetchMock = serve({ preview: () => new Promise<Response>((resolve) => { answer = resolve; }) });
        open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        for (const field of [textField(), contactField(), screen.getByRole('combobox'), ...screen.getAllByRole('radio')]) expect(field).toBeDisabled();
        expect(status()).toHaveTextContent('Please wait...');
        expect(textField()).toHaveAccessibleDescription(/^Please wait\.\.\./);
        await userEvent.click(button('Next'));
        expect(clientLog).toHaveBeenCalledWith('control_blocked', { kind: 'button', reason: 'loading', target: 'report_next' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await act(async () => { answer(new Response(JSON.stringify({ detail: 'x', code: 'text_too_long' }), { status: 400 })); });
        await waitFor(() => expect(textField()).toBeEnabled());
        expect(textField()).toHaveFocus();
        expect(status()).toBeEmptyDOMElement();
    });

    it('asks in English when the language on screen is not one of the app\'s own', async () => {
        await i18n.changeLanguage('fr');
        const fetchMock = serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({ locale: 'en' });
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
        expect(JSON.parse(init?.body as string)).toEqual({ kind: 'idea', area: 'sign_in', text: TYPED, contact: CONTACT, attach: false, locale: 'zh-TW' });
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
        ['a request the backend could not read', refused(400, 'invalid_request'), 'invalid_request'],
        ['a code the backend does not have', refused(400, 'invalid_text'), 'bad_answer'],
        ['an unknown code', refused(500, 'Boom 森川'), 'bad_answer'],
        ['an answer that is not JSON', () => new Response('<html>', { status: 200 }), 'bad_answer'],
        ['an answer without the readable text', json(200, { ...PREVIEW, text: '' }), 'bad_answer'],
        ['an address for posting that is not on GitHub', json(200, { ...PREVIEW, github_url: 'https://github.com.evil.example/x' }), 'bad_answer'],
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
        expect(textField()).toHaveAccessibleDescription(/Shortening it should help\./);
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
        expect(screen.getByText('Nothing is sent from here. You can copy the report, save it as a file, or post it on GitHub.')).toBeInTheDocument();
        expect(screen.getByText('The app adds no message text, sign-in details, nickname or profile path.')).toBeInTheDocument();
        expect(phases()).toEqual([{ phase: 'preview_built' }]);
    });

    it('can be read without a mouse: the heading is described by the lines under it, the report is a named Tab stop', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        const heading = screen.getByRole('heading', { name: 'This is the report' });
        expect(heading).toHaveAccessibleDescription(/Nothing is sent from here\./);
        expect(heading).toHaveAccessibleDescription(/The app adds no message text/);
        const report = screen.getByRole('region', { name: 'This is the report' });
        expect(report).toBe(screen.getByTestId('report-preview'));
        expect(report).toHaveAttribute('tabindex', '0');
        expect(report).toHaveClass('select-text', 'focus-visible:ring-2');
        await userEvent.click(button('Post on GitHub instead'));
        const notice = screen.getByRole('heading', { name: 'Before you go to GitHub' });
        expect(notice).toHaveAccessibleDescription(/the report will be public\./);
        expect(notice).toHaveAccessibleDescription(/GitHub receives the report's text/);
    });

    it('says that the copy and the file hold the contact, when they do', async () => {
        serve({ preview: json(200, PREVIEW), file });
        open();
        type(textField(), TYPED);
        type(contactField(), CONTACT);
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent(/The report is copied\./));
        expect(status()).toHaveTextContent(/The report includes what you wrote as a way to reach you\./);
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent(/Please choose where to keep the file/));
        expect(status()).toHaveTextContent(/The report includes what you wrote as a way to reach you\./);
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
        await waitFor(() => expect(status()).toHaveTextContent(/^The report is copied\.$/));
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

    it('a clipboard that never answers ends as a failed copy after 5 s, and a late answer changes nothing', async () => {
        let finish!: () => void;
        writeText.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        vi.useFakeTimers();
        fireEvent.click(button('Copy the report'));
        await act(async () => { await vi.advanceTimersByTimeAsync(4_999); });
        expect(button('Back')).toHaveAttribute('aria-disabled', 'true');
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        const failed = /^The report could not be copied just now\. You can also save it as a file\.$/;
        expect(status()).toHaveTextContent(failed);
        for (const name of ['Back', 'Save as a file…', 'Post on GitHub instead']) expect(button(name)).not.toHaveAttribute('aria-disabled');
        expect(phases()).toContainEqual({ phase: 'copy_failed', reason: 'timeout' });
        await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
        expect(status()).toHaveTextContent(failed);
        expect(phases()).not.toContainEqual({ phase: 'copied' });
    });

    it('says nothing of a contact after a failed copy, nor of one of white space only', async () => {
        serve({ preview: json(200, PREVIEW) });
        writeText.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
        open();
        type(textField(), TYPED);
        type(contactField(), CONTACT);
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent(/^The report could not be copied just now\. You can also save it as a file\.$/));
        await userEvent.click(button('Back'));
        type(contactField(), ' \u3000 ');
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent(/^The report is copied\.$/));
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
        const fetchMock = serve({ preview: json(200, PREVIEW), file: json(404, { detail: 'Report preview not found', code: 'expired' }) });
        await openPreview();
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent('The prepared report is no longer kept. What you wrote is still here, so please press Next once more.'));
        expect(textField()).toHaveValue(TYPED);
        expect(screen.getByRole('heading', { name: 'In your own words' })).toHaveFocus();
        expect(openDownloadUrl).not.toHaveBeenCalled();
        expect(phases()).toContainEqual({ phase: 'preview_expired', reason: 'save' });
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(fetchMock.mock.calls.filter(([url]) => url === '/api/report/preview')).toHaveLength(2);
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

    it.each(['Copy the report', 'Save as a file…'])('%s on its way holds every other action, and each held press leaves its line', async (name) => {
        let finish!: () => void;
        const waiting = new Promise<void>((resolve) => { finish = resolve; });
        writeText.mockReturnValue(waiting);
        const fetchMock = serve({ preview: json(200, SENDABLE), file: async () => { await waiting; return file(); } });
        await openPreview();
        await userEvent.click(button(name));
        const before = fetchMock.mock.calls.length;
        const targets = { 'Post on GitHub instead': 'report_github', 'Save as a file…': 'report_save', 'Copy the report': 'report_copy', Back: 'report_back', Send: 'report_send' };
        for (const other of Object.keys(targets)) {
            if (other !== name) {
                expect(button(other)).toHaveAttribute('aria-disabled', 'true');
                expect(button(other)).toHaveAccessibleDescription('Please wait...');
            }
            await userEvent.click(button(other));
        }
        expect(blocked()).toEqual(Object.values(targets));
        expect(fetchMock).toHaveBeenCalledTimes(before);
        expect(writeText).toHaveBeenCalledTimes(name === 'Copy the report' ? 1 : 0);
        expect(screen.getByRole('heading', { name: 'This is what will be sent' })).toBeInTheDocument();
        await act(async () => { finish(); });
        await waitFor(() => expect(button('Send')).not.toHaveAttribute('aria-disabled'));
        expect(status()).toHaveTextContent(name === 'Copy the report' ? /^The report is copied\.$/ : /^Please choose where to keep the file/);
    });

    it('a dialog closed while the file is checked opens nothing', async () => {
        let answer!: (res: Response) => void;
        serve({ preview: json(200, PREVIEW), file: () => new Promise<Response>((resolve) => { answer = resolve; }) });
        const { unmount } = await openPreview();
        await userEvent.click(button('Save as a file…'));
        unmount();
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

    it('writing in one of the two drafts never touches the other, and sending one keeps the other', async () => {
        serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'sent', ref: 'R-7K2M' }) });
        const crashError = 'TypeError: boom';
        const crash = open({ crashError });
        type(textField(), 'TypeError: boom, 写真を開いたとき');
        crash.unmount();
        const menu = open();
        expect(textField()).toHaveValue('');
        type(textField(), TYPED);
        menu.unmount();
        const again = open({ crashError });
        expect(textField()).toHaveValue('TypeError: boom, 写真を開いたとき');
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Send'));
        await screen.findByTestId('report-ref');
        again.unmount();
        const after = open({ crashError });
        expect(textField()).toHaveValue(crashError);
        after.unmount();
        open();
        expect(textField()).toHaveValue(TYPED);
    });

    it('says of a crash report that the app filled in the error details, also before GitHub', async () => {
        serve({ preview: json(200, PREVIEW) });
        open({ crashError: 'TypeError: boom' });
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(screen.queryByText(/The app adds no message text/)).toBeNull();
        const added = 'The app put the error details into the text at the start.';
        expect(screen.getByText(added)).toBeInTheDocument();
        await userEvent.click(button('Post on GitHub instead'));
        expect(screen.getByText(added)).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Before you go to GitHub' })).toHaveAccessibleDescription(/The app put the error details into the text at the start\./);
    });
});

it('never logs what was typed, shown or kept, through every action', async () => {
    let answer = json(200, { outcome: 'later' });
    serve({ preview: json(200, SENDABLE), file, send: () => answer() });
    open();
    type(textField(), TYPED);
    type(contactField(), CONTACT);
    await userEvent.click(button('Next'));
    await screen.findByTestId('report-preview');
    await userEvent.click(button('Copy the report'));
    await waitFor(() => expect(status()).toHaveTextContent(/The report is copied\./));
    await userEvent.click(button('Save as a file…'));
    await waitFor(() => expect(openDownloadUrl).toHaveBeenCalled());
    await userEvent.click(button('Send'));
    await screen.findByRole('button', { name: 'Try again' });
    expect(window.open).not.toHaveBeenCalled();
    await userEvent.click(button('Post on GitHub instead'));
    await userEvent.click(button('Continue to GitHub'));
    expect(window.open).toHaveBeenCalledTimes(1);
    answer = json(200, { outcome: 'sent', ref: 'R-7K2M' });
    await userEvent.click(button('Try again'));
    await screen.findByTestId('report-ref');
    expect(phases()).toEqual([
        { phase: 'preview_built' }, { phase: 'copied' }, { phase: 'save_opened' }, { phase: 'not_sent', reason: 'later' },
        { phase: 'github_notice' }, { phase: 'github_opened' }, { phase: 'sent' },
    ]);
    const logged = JSON.stringify(vi.mocked(clientLog).mock.calls);
    for (const secret of ['写真', '森川', 'example', ID, 'https', '7K2M', String(TYPED.length)]) expect(logged).not.toContain(secret);
});

const SENDABLE = { ...PREVIEW, can_send: true };
const NOT_SENT = 'It may not have gone through just now. What you wrote is still here.';
const RECALLED = 'The report you sent earlier may not have gone through. What you wrote is still here.';
const PENDING = 'The report you sent a moment ago is still on its way.';
const WAY_OUT = 'It seems this report cannot be sent from here. You can still copy it, save it as a file, or post it on GitHub.';
const threeWays = () => ['Copy the report', 'Save as a file…', 'Post on GitHub instead'].map(button);

describe('ReportIssueModal, Send', () => {
    it('is nowhere while the backend cannot send', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
        expect(screen.getByRole('heading', { name: 'This is the report' })).toBeInTheDocument();
        expect(screen.queryByText(/It reaches the developer/)).toBeNull();
        threeWays();
    });

    it('is the one primary action when it can, under the sentence that says where the report goes', async () => {
        serve({ preview: json(200, SENDABLE) });
        await openPreview();
        expect(screen.getByRole('heading', { name: 'This is what will be sent' })).toBeInTheDocument();
        expect(screen.getByText('Only what you see here is sent. It reaches the developer and is not published.')).toBeInTheDocument();
        expect(screen.queryByText(/Nothing is sent from here/)).toBeNull();
        expect(button('Send')).toHaveClass('bg-accent-gradient');
        for (const way of threeWays()) expect(way).not.toHaveClass('bg-accent-gradient');
    });

    it('sent: posts the kept id once, thanks, shows the reference, leaves only Close and forgets the draft', async () => {
        const fetchMock = serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'sent', ref: 'R-7K2M' }) });
        const { unmount } = await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent('Thank you. It has reached us.'));
        const sends = fetchMock.mock.calls.filter(([url]) => url === '/api/report/send');
        expect(sends).toHaveLength(1);
        expect(JSON.parse(sends[0][1]?.body as string)).toEqual({ id: ID });
        expect(screen.getByRole('heading', { name: 'The report was sent' })).toHaveFocus();
        expect(screen.getByTestId('report-ref')).toHaveTextContent(/^R-7K2M$/);
        expect(screen.getByTestId('report-ref')).toHaveClass('select-text');
        expect(screen.queryByTestId('report-preview')).toBeNull();
        // The header's and the footer's.
        expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Close', 'Close']);
        expect(phases()).toEqual([{ phase: 'preview_built' }, { phase: 'sent' }]);
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toMatch(/7K2M|7k2m/);
        unmount();
        open();
        expect(textField()).toHaveValue('');
    });

    it('later: keeps the report and the three ways, and tries the same one again', async () => {
        let answer = json(200, { outcome: 'later' });
        const fetchMock = serve({ preview: json(200, SENDABLE), send: () => answer() });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(NOT_SENT));
        expect(screen.getByTestId('report-preview').textContent).toBe(SHOWN);
        threeWays();
        expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
        expect(phases()).toContainEqual({ phase: 'not_sent', reason: 'later' });
        answer = json(200, { outcome: 'sent', ref: 'R-7K2M' });
        await userEvent.click(button('Try again'));
        await waitFor(() => expect(status()).toHaveTextContent('Thank you. It has reached us.'));
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/report/preview', '/api/report/send', '/api/report/send']);
    });

    it.each<[string, Answer, string]>([
        ['no connection', () => Promise.reject(new TypeError('Failed to fetch')), 'unreachable'],
        ['an error', json(500, { outcome: 'sent', ref: 'R-7K2M' }), 'bad_answer'],
        ['an unknown outcome', json(200, { outcome: '森川' }), 'bad_answer'],
    ])('%s from the app itself is never thanked for, and can be tried again', async (_name, send, reason) => {
        serve({ preview: json(200, SENDABLE), send });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(NOT_SENT));
        expect(button('Try again')).toBeInTheDocument();
        expect(screen.queryByText(/It has reached us/)).toBeNull();
        expect(phases()).toContainEqual({ phase: 'not_sent', reason });
    });

    it('way_out: says so, takes Send away and leaves the three ways', async () => {
        serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'way_out' }) });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(WAY_OUT));
        expect(screen.queryByRole('button', { name: /^(Send|Try again)$/ })).toBeNull();
        expect(screen.queryByText(/It reaches the developer/)).toBeNull();
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveFocus();
        threeWays();
        expect(phases()).toContainEqual({ phase: 'not_sent', reason: 'way_out' });
        await userEvent.click(button('Back'));
        expect(textField()).toHaveValue(TYPED);
    });

    it('way_out: its sentence stays beside other results and through the notice, and Copy is the primary action', async () => {
        serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'way_out' }) });
        await openPreview();
        expect(button('Copy the report')).not.toHaveClass('bg-accent-gradient');
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(WAY_OUT));
        expect(button('Copy the report')).toHaveClass('bg-accent-gradient');
        await userEvent.click(button('Copy the report'));
        await waitFor(() => expect(status()).toHaveTextContent('The report is copied.'));
        expect(status()).toHaveTextContent(WAY_OUT);
        await userEvent.click(button('Post on GitHub instead'));
        await userEvent.click(button('Cancel'));
        expect(status()).toHaveTextContent(WAY_OUT);
    });

    it('later: its sentence stays beside other results and through the notice, until the next try', async () => {
        let answer: Answer = json(200, { outcome: 'later' });
        serve({ preview: json(200, SENDABLE), file, send: () => answer() });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(NOT_SENT));
        await userEvent.click(button('Save as a file…'));
        await waitFor(() => expect(status()).toHaveTextContent('Please choose where to keep the file'));
        expect(status()).toHaveTextContent(NOT_SENT);
        await userEvent.click(button('Post on GitHub instead'));
        await userEvent.click(button('Continue to GitHub'));
        expect(status()).toHaveTextContent('The page should open in your browser.');
        expect(status()).toHaveTextContent(NOT_SENT);
        answer = () => new Promise<Response>(() => {});
        await userEvent.click(button('Try again'));
        expect(status()).toHaveTextContent(/^Sending the report…$/);
    });

    it('sent without a reference is not taken for an arrival', async () => {
        serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'sent' }) });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent(WAY_OUT));
        expect(screen.queryByText(/It has reached us/)).toBeNull();
        expect(phases()).toContainEqual({ phase: 'not_sent', reason: 'way_out' });
    });

    it.each<[string, string, Answer]>([
        ['Try again', 'later', json(200, { outcome: 'later' })],
        ['Try again', 'unanswered', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['Save as a file…', 'later', json(200, { outcome: 'later' })],
        ['Save as a file…', 'unanswered', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('%s: expired after a try that was %s says that the earlier one may have arrived', async (action, _name, first) => {
        let answer = first;
        serve({ preview: json(200, SENDABLE), file: json(404, { code: 'expired' }), send: () => answer() });
        await openPreview();
        await userEvent.click(button('Send'));
        await screen.findByRole('button', { name: 'Try again' });
        answer = json(200, { outcome: 'expired' });
        await userEvent.click(button(action));
        await waitFor(() => expect(status()).toHaveTextContent(/^The prepared report is no longer kept, and the earlier try may already have gone through\. What you wrote is still here\.$/));
        expect(textField()).toHaveValue(TYPED);
    });

    it('expired: back to step one with the text as typed', async () => {
        serve({ preview: json(200, SENDABLE), send: json(200, { outcome: 'expired' }) });
        await openPreview();
        await userEvent.click(button('Send'));
        await waitFor(() => expect(status()).toHaveTextContent('The prepared report is no longer kept. What you wrote is still here, so please press Next once more.'));
        expect(textField()).toHaveValue(TYPED);
        expect(phases()).toContainEqual({ phase: 'preview_expired', reason: 'send' });
    });

    it('on its way: says so, and neither a second press nor another action gets through', async () => {
        let answer!: (res: Response) => void;
        const fetchMock = serve({ preview: json(200, SENDABLE), send: () => new Promise<Response>((resolve) => { answer = resolve; }) });
        await openPreview();
        await userEvent.click(button('Send'));
        expect(status()).toHaveTextContent('Sending the report…');
        expect(button('Send')).toHaveAttribute('aria-busy', 'true');
        await userEvent.click(button('Send'));
        for (const held of [button('Back'), ...threeWays()]) {
            expect(held).toHaveAttribute('aria-disabled', 'true');
            await userEvent.click(held);
        }
        expect(fetchMock.mock.calls.filter(([url]) => url === '/api/report/send')).toHaveLength(1);
        expect(writeText).not.toHaveBeenCalled();
        expect(screen.getByTestId('report-preview')).toBeInTheDocument();
        await act(async () => { answer(new Response(JSON.stringify({ outcome: 'later' }), { status: 200 })); });
        await waitFor(() => expect(status()).toHaveTextContent(NOT_SENT));
        expect(button('Back')).not.toHaveAttribute('aria-disabled');
    });
});

describe('ReportIssueModal, closed while a send is on its way', () => {
    /** Opens, sends and closes; the returned function answers the send. */
    async function sendAndClose(props?: Partial<React.ComponentProps<typeof ReportIssueModal>>) {
        let answer!: (res: Response) => void;
        serve({ preview: json(200, SENDABLE), send: () => new Promise<Response>((resolve) => { answer = resolve; }) });
        const { unmount } = await openPreview(props);
        await userEvent.click(button('Send'));
        unmount();
        expect(phases()).toContainEqual({ phase: 'send_dropped' });
        return (body: unknown) => act(async () => { answer(new Response(JSON.stringify(body), { status: 200 })); });
    }

    it('arrived: the next opening shows the reference once, and the draft is forgotten', async () => {
        const answer = await sendAndClose();
        await answer({ outcome: 'sent', ref: 'R-7K2M' });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'sent' }));
        const { unmount } = open();
        expect(screen.getByRole('heading', { name: 'The report was sent' })).toHaveFocus();
        expect(screen.getByTestId('report-ref')).toHaveTextContent(/^R-7K2M$/);
        expect(status()).toHaveTextContent('Thank you. It has reached us.');
        expect(phases()).toContainEqual({ phase: 'send_recalled', reason: 'sent' });
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('7K2M');
        unmount();
        open();
        expect(textField()).toHaveValue('');
        expect(status()).toBeEmptyDOMElement();
    });

    it.each([['later'], ['way_out'], ['expired']])('ended as %s: the next opening says once that it may not have gone through', async (outcome) => {
        const answer = await sendAndClose();
        await answer({ outcome });
        await waitFor(() => expect(phases()).toHaveLength(3));
        const { unmount } = open();
        expect(status().textContent).toBe(RECALLED);
        expect(textField()).toHaveValue(TYPED);
        expect(phases()).toContainEqual({ phase: 'send_recalled', reason: 'unknown' });
        unmount();
        open();
        expect(status()).toBeEmptyDOMElement();
        expect(textField()).toHaveValue(TYPED);
    });

    it('opened again before the answer: says it is on its way, holds nothing, then shows the reference beside the new text, once', async () => {
        const answer = await sendAndClose();
        const reopened = open();
        expect(status().textContent).toBe(PENDING);
        expect(phases()).toContainEqual({ phase: 'send_recalled', reason: 'pending' });
        expect(button('Next')).not.toHaveAttribute('aria-disabled');
        type(textField(), '別のこと 🌸');
        await answer({ outcome: 'sent', ref: 'R-7K2M' });
        await waitFor(() => expect(screen.getByTestId('report-earlier-ref')).toHaveTextContent(/^R-7K2M$/));
        expect(status()).toHaveTextContent(/^Thank you\. It has reached us\. Reference R-7K2M$/);
        expect(textField()).toHaveValue('別のこと 🌸');
        expect(phases()).toContainEqual({ phase: 'send_recalled', reason: 'sent' });
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toContain('7K2M');
        reopened.unmount();
        open();
        expect(status()).toBeEmptyDOMElement();
        expect(textField()).toHaveValue('別のこと 🌸');
    });

    it('opened again before the answer, which is no arrival: says so in the place of the line, once', async () => {
        const answer = await sendAndClose();
        const reopened = open();
        await answer({ outcome: 'later' });
        await waitFor(() => expect(status().textContent).toBe(RECALLED));
        expect(phases()).toContainEqual({ phase: 'send_recalled', reason: 'unknown' });
        reopened.unmount();
        open();
        expect(status()).toBeEmptyDOMElement();
        expect(textField()).toHaveValue(TYPED);
    });

    it('opened again and closed before the answer: the next opening tells the end', async () => {
        const answer = await sendAndClose();
        open().unmount();
        await answer({ outcome: 'later' });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'not_sent', reason: 'later' }));
        open();
        expect(status().textContent).toBe(RECALLED);
    });

    it('keeps an arrival nobody has seen when a second send left behind fails', async () => {
        const answers: ((res: Response) => void)[] = [];
        serve({ preview: json(200, SENDABLE), send: () => new Promise<Response>((resolve) => { answers.push(resolve); }) });
        const end = (at: number, body: unknown) => act(async () => { answers[at](new Response(JSON.stringify(body), { status: 200 })); });
        for (const text of [TYPED, '別のこと 🌸']) {
            const { unmount } = open();
            type(textField(), text);
            await userEvent.click(button('Next'));
            await screen.findByTestId('report-preview');
            await userEvent.click(button('Send'));
            unmount();
        }
        await end(0, { outcome: 'sent', ref: 'R-7K2M' });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'sent' }));
        await end(1, { outcome: 'later' });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'not_sent', reason: 'later' }));
        const told = open();
        expect(screen.getByTestId('report-ref')).toHaveTextContent('R-7K2M');
        told.unmount();
        open();
        expect(textField()).toHaveValue('別のこと 🌸');
    });

    it('is told at the same entry point only', async () => {
        const crashError = 'TypeError: boom';
        const answer = await sendAndClose({ crashError });
        await answer({ outcome: 'sent', ref: 'R-7K2M' });
        await waitFor(() => expect(phases()).toContainEqual({ phase: 'sent' }));
        const menu = open();
        expect(screen.queryByTestId('report-ref')).toBeNull();
        expect(status()).toBeEmptyDOMElement();
        menu.unmount();
        open({ crashError });
        expect(screen.getByTestId('report-ref')).toHaveTextContent('R-7K2M');
    });
});

describe('ReportIssueModal, Post on GitHub instead', () => {
    it('is quiet, and first says what will happen', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(button('Post on GitHub instead')).toHaveAttribute('data-ghost-button');
        await userEvent.click(button('Post on GitHub instead'));
        expect(window.open).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { name: 'Before you go to GitHub' })).toHaveFocus();
        expect(screen.getByText('This opens GitHub in your browser. Posting there needs a free account, and the report will be public.')).toBeInTheDocument();
        expect(screen.getByText(/What you wrote as a way to reach you is not included\./)).toBeInTheDocument();
        expect(phases()).toContainEqual({ phase: 'github_notice' });
    });

    it('Cancel returns to the report without opening anything', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        await userEvent.click(button('Post on GitHub instead'));
        await userEvent.click(button('Cancel'));
        expect(screen.getByTestId('report-preview').textContent).toBe(SHOWN);
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveFocus();
        expect(window.open).not.toHaveBeenCalled();
        expect(phases()).toEqual([{ phase: 'preview_built' }, { phase: 'github_notice' }, { phase: 'back' }]);
    });

    it('Continue opens the backend\'s address untouched, copies nothing and logs no address', async () => {
        const address = "https://github.com/example/issues/new?title=%E5%86%99%E7%9C%9F%20%F0%9F%8C%B8&body=a%0A%0Aapp.version%3A%201";
        serve({ preview: json(200, { ...PREVIEW, github_url: address }) });
        await openPreview();
        await userEvent.click(button('Post on GitHub instead'));
        await userEvent.click(button('Continue to GitHub'));
        expect(vi.mocked(window.open).mock.calls).toEqual([[address, '_blank', 'noopener,noreferrer']]);
        expect(writeText).not.toHaveBeenCalled();
        expect(status()).toHaveTextContent('The page should open in your browser. Nothing is posted until you do so there.');
        expect(screen.getByTestId('report-preview')).toBeInTheDocument();
        expect(phases()).toEqual([{ phase: 'preview_built' }, { phase: 'github_notice' }, { phase: 'github_opened' }]);
        expect(clientLog).toHaveBeenCalledWith('external_link', { surface: 'report', outcome: 'opened' });
        expect(JSON.stringify(vi.mocked(clientLog).mock.calls)).not.toMatch(/https|title=/);
    });

    it('a page the app refuses to open is said on step two, with the report still there', async () => {
        vi.mocked(openExternal).mockReturnValueOnce('blocked');
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        await userEvent.click(button('Post on GitHub instead'));
        await userEvent.click(button('Continue to GitHub'));
        expect(status()).toHaveTextContent('The page could not be opened from here. You can still copy the report or save it as a file.');
        expect(screen.getByTestId('report-preview').textContent).toBe(SHOWN);
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveFocus();
        expect(phases()).toEqual([{ phase: 'preview_built' }, { phase: 'github_notice' }, { phase: 'github_blocked' }]);
    });
});

describe('ReportIssueModal, the diagnostics', () => {
    const DIAGNOSED = `${SHOWN}\nDiagnostics\n\nThis PC and sync\nmachine.os: Windows 11\n\nRecent errors\n(none)\n\nActivity trail\n  sync  started\n\nLast crash\n(none)\n`;
    const ATTACHED = { ...PREVIEW, text: DIAGNOSED, attachment: 'attached' };
    const WHAT_IS_ADDED = 'The diagnostics hold details about this PC, the sync state, recent errors, the last crash record and SakaDesk\'s recent activity. Sign-in details, message text, your nickname and your folder paths are taken out first. Names of members and groups can remain.';
    const NOTHING_ADDED = /The app adds no message text/;
    const SETTINGS_LINE = 'The settings could not be read earlier. After you close that notice or save the output folder again, go back and press Next to try once more.';
    const NO_ATTACHMENT = 'The diagnostics are not posted on GitHub.';
    const attachBox = () => screen.getByRole('checkbox', { name: 'Attach diagnostics' });
    const kind = (name: string) => screen.getByRole('radio', { name });

    it('attach is ticked for a problem and cleared for an idea, and a manual change is kept', async () => {
        serve({ preview: json(200, PREVIEW) });
        const first = open();
        expect(attachBox()).toBeChecked();
        expect(attachBox()).toHaveAccessibleDescription(/You will see all of it on the next step\.$/);
        await userEvent.click(kind('An idea'));
        expect(attachBox()).not.toBeChecked();
        await userEvent.click(attachBox());
        expect(attachBox()).toBeChecked();
        await userEvent.click(kind('A problem'));
        expect(attachBox()).toBeChecked();
        await userEvent.click(attachBox());
        type(textField(), TYPED);
        await userEvent.click(kind('A problem'));
        expect(attachBox()).not.toBeChecked();
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        await userEvent.click(button('Back'));
        expect(attachBox()).not.toBeChecked();
        first.unmount();
        open();
        expect(attachBox()).not.toBeChecked();
    });

    it('the preview request carries attach', async () => {
        const fetchMock = serve({ preview: json(200, PREVIEW) });
        await openPreview();
        await userEvent.click(button('Back'));
        await userEvent.click(attachBox());
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init?.body as string).attach)).toEqual([true, false]);
    });

    it('the choice is held while the preview is built', async () => {
        serve({ preview: () => new Promise<Response>(() => {}) });
        open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        expect(attachBox()).toBeDisabled();
        expect(attachBox()).toHaveAccessibleDescription(/^Please wait\.\.\./);
    });

    it("step two says the diagnostics are attached and shows the backend's text unchanged", async () => {
        serve({ preview: json(200, ATTACHED) });
        await openPreview();
        expect(screen.getByTestId('report-preview').textContent).toBe(DIAGNOSED);
        expect(screen.getByText('Diagnostics are attached. All of it is shown below.')).toBeInTheDocument();
        expect(screen.getByText(WHAT_IS_ADDED)).toBeInTheDocument();
        expect(screen.queryByText(NOTHING_ADDED)).toBeNull();
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveAccessibleDescription(/Diagnostics are attached\./);
    });

    it.each([
        [1, 'Diagnostics are attached. 1 older line was left out to keep the report small.'],
        [1234, 'Diagnostics are attached. 1,234 older lines were left out to keep the report small.'],
    ])('step two says how many lines were left out: %s', async (omitted, line) => {
        serve({ preview: json(200, { ...ATTACHED, omitted }) });
        await openPreview();
        expect(screen.getByText(line)).toBeInTheDocument();
        expect(screen.queryByText(/All of it is shown below/)).toBeNull();
    });

    it('when the attachment is unavailable the person is told and can still send', async () => {
        const fetchMock = serve({ preview: json(200, { ...SENDABLE, attachment: 'unavailable', attachment_cause: 'scrub_failed' }), send: json(200, { outcome: 'sent', ref: 'R-7K2M' }) });
        await openPreview();
        expect(screen.getByText('The diagnostics could not be prepared safely this time, so they are left out. The rest of the report is not affected.')).toBeInTheDocument();
        expect(screen.getByText(NOTHING_ADDED)).toBeInTheDocument();
        expect(screen.queryByText(WHAT_IS_ADDED)).toBeNull();
        expect(screen.queryByText(NO_ATTACHMENT)).toBeNull();
        expect(screen.queryByText(SETTINGS_LINE)).toBeNull();
        for (const name of ['Send', 'Copy the report', 'Save as a file…']) {
            expect(button(name)).toBeEnabled();
            expect(button(name)).not.toHaveAttribute('aria-disabled');
        }
        await userEvent.click(button('Send'));
        await screen.findByTestId('report-ref');
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/report/preview', '/api/report/send']);
    });

    it('when the settings are the cause, the person is also told what may help', async () => {
        serve({ preview: json(200, { ...PREVIEW, attachment: 'unavailable', attachment_cause: 'settings_unusable' }) });
        await openPreview();
        const line = screen.getByText(/^The diagnostics could not be prepared safely this time/);
        expect(line.nextElementSibling).toHaveTextContent(SETTINGS_LINE);
        expect(screen.getByRole('heading', { name: 'This is the report' })).toHaveAccessibleDescription(/press Next to try once more\./);
    });

    it('the GitHub line says the diagnostics are not posted', async () => {
        serve({ preview: json(200, ATTACHED) });
        await openPreview();
        expect(screen.getByText(NO_ATTACHMENT)).toBeInTheDocument();
        expect(button('Post on GitHub instead')).toHaveAccessibleDescription(NO_ATTACHMENT);
    });

    it('a report without them says nothing of them', async () => {
        serve({ preview: json(200, PREVIEW) });
        await openPreview();
        expect(screen.queryByText(/diagnostics/i)).toBeNull();
        expect(button('Post on GitHub instead')).not.toHaveAttribute('aria-describedby');
    });

    it('a crash report with them says both what the app wrote and what they hold', async () => {
        serve({ preview: json(200, ATTACHED) });
        open({ crashError: 'TypeError: boom' });
        expect(attachBox()).toBeChecked();
        await userEvent.click(button('Next'));
        await screen.findByTestId('report-preview');
        expect(screen.getByText('The app put the error details into the text at the start.')).toBeInTheDocument();
        expect(screen.getByText(WHAT_IS_ADDED)).toBeInTheDocument();
        expect(screen.queryByText(NOTHING_ADDED)).toBeNull();
    });

    it.each([
        ['an unknown state', { attachment: 'partly' }],
        ['no state', { attachment: undefined }],
        ['no count', { omitted: undefined }],
        ['a cause that is no code', { attachment_cause: 7 }],
        ['no word about the cause', { attachment_cause: undefined }],
    ])('an answer with %s is not shown', async (_name, part) => {
        serve({ preview: json(200, { ...ATTACHED, ...part }) });
        open();
        type(textField(), TYPED);
        await userEvent.click(button('Next'));
        await waitFor(() => expect(status()).toHaveTextContent('The report could not be prepared this time.'));
        expect(screen.queryByTestId('report-preview')).toBeNull();
        expect(phases()).toEqual([{ phase: 'preview_refused', reason: 'bad_answer' }]);
    });
});
