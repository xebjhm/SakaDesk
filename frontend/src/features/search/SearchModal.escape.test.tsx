import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { createRef } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { SearchModal, type SearchModalHandle } from './SearchModal';

const MEMBERS = {
    members: [{ service: 'hinatazaka46', member_id: 1, member_name: '川瀬 琴音', member_ids: [1], blog_member_id: 1 }],
    services: [{ service: 'hinatazaka46', member_count: 3 }],
};
const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });

const field = () => screen.getByRole('textbox', { name: 'Filter by member or service...' });
const list = () => screen.queryByRole('group', { name: 'Filter by member or service...' });

/** Search open with a keyword typed, its filters shown and the member list open. */
async function openMemberList() {
    const ref = createRef<SearchModalHandle>();
    render(<SearchModal ref={ref} />);
    act(() => ref.current!.open());
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'また' } });
    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await userEvent.click(field());
    await waitFor(() => expect(list()).toBeInTheDocument());
}

describe('Escape inside search closes one layer at a time', () => {
    beforeAll(async () => { await i18n.changeLanguage('en'); });
    beforeEach(() => {
        Element.prototype.scrollIntoView = vi.fn();
        useAppStore.setState({ activeService: 'hinatazaka46', selectedServices: ['hinatazaka46'], selectedConversations: {}, targetMessageId: null });
        vi.stubGlobal('fetch', vi.fn((url: string) => json(url.startsWith('/api/search/members') ? MEMBERS : { results: [], total_count: 0, has_more: false, query: '', normalized_query: '' })));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('closes the member list first and keeps the keyword, then closes search', async () => {
        await openMemberList();
        await userEvent.keyboard('{Escape}');
        expect(list()).toBeNull();
        expect(screen.getByRole('combobox')).toHaveValue('また');
        expect(field()).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens the member list again on a click in the field that kept the focus', async () => {
        await openMemberList();
        await userEvent.keyboard('{Escape}');
        expect(field()).toHaveFocus();
        await userEvent.click(field());
        expect(list()).toBeInTheDocument();
    });

    it('returns to the field when the focus was on an item of the list', async () => {
        await openMemberList();
        await userEvent.tab();
        expect(list()).toContainElement(document.activeElement as HTMLElement);
        await userEvent.keyboard('{Escape}');
        expect(list()).toBeNull();
        expect(field()).toHaveFocus();
    });

    it('also closes the list when the focus has moved on in the dialog', async () => {
        await openMemberList();
        act(() => screen.getAllByRole('checkbox')[0].focus());
        await userEvent.keyboard('{Escape}');
        expect(list()).toBeNull();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getAllByRole('checkbox')[0]).toHaveFocus();
    });

    it('leaves Escape to the IME while it composes', async () => {
        await openMemberList();
        fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });
        fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 });
        expect(list()).toBeInTheDocument();
    });

    it('closes search at once when the list has nothing to show', async () => {
        await openMemberList();
        fireEvent.change(field(), { target: { value: 'zzz' } });
        expect(list()).toBeNull();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it.each([['type', 'Messages'], ['period', 'All time']])('closes only the %s menu', async (_kind, name) => {
        await openMemberList();
        await userEvent.click(screen.getByRole('button', { name }));
        expect(list()).toBeNull();
        expect(screen.getByRole('menu')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('closes a menu opened by keyboard over the list before the list', async () => {
        await openMemberList();
        act(() => screen.getByRole('button', { name: 'All time' }).focus());
        await userEvent.keyboard('{Enter}');
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(list()).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(list()).toBeNull();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
});
