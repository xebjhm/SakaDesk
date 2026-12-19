import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../__tests__/mocks/server';
import i18n from '../../../i18n';
import { MemberList } from './MemberList';

const PATH = '日向坂46/messages/66 森川 つむぎ/120 森川 つむぎ';
const groups = [
    {
        id: '66', name: '森川 つむぎ', service: 'hinatazaka46', dir_name: '66 森川 つむぎ',
        group_path: '日向坂46/messages/66 森川 つむぎ', member_count: 1, is_group_chat: false,
        is_active: true, server_unread_count: 120,
        members: [{ id: '120', name: '森川 つむぎ', path: PATH }],
    },
    {
        id: '70', name: '卒業 メンバー', service: 'hinatazaka46', dir_name: '70 卒業 メンバー',
        group_path: '日向坂46/messages/70 卒業 メンバー', member_count: 1, is_group_chat: false,
        is_active: false, is_graduated: true, server_unread_count: 0,
        members: [{ id: '130', name: '卒業 メンバー', path: '日向坂46/messages/70 卒業 メンバー/130 卒業 メンバー' }],
    },
];

beforeAll(async () => { await i18n.changeLanguage('en'); });

function serve() {
    server.use(
        http.get('/api/content/groups', () => HttpResponse.json({ groups, last_sync: {} })),
        http.post('/api/content/unread_counts', () => HttpResponse.json({ [PATH]: 120 })),
    );
}

describe('MemberList (D2a)', () => {
    it('marks member names as Japanese content and colours the selected one', async () => {
        serve();
        render(<MemberList activeService="hinatazaka46" selectedGroupDir={PATH} onSelectGroup={vi.fn()} />);
        const cell = await screen.findByRole('button', { name: /森川 つむぎ/ });
        const name = cell.querySelector('[lang="ja"]');
        expect(name).not.toBeNull();
        expect(name).toHaveClass('font-semibold', 'text-accent-strong');
    });

    it('selects with an accent ring, a white gap and the accent halo, and caps the badge at 99+', async () => {
        serve();
        render(<MemberList activeService="hinatazaka46" selectedGroupDir={PATH} onSelectGroup={vi.fn()} />);
        expect((await screen.findByText('99+')).parentElement).toHaveClass('bg-accent');
        const cell = screen.getByRole('button', { name: /森川 つむぎ/ });
        const avatar = cell.querySelector('.ring-2')!;
        expect(avatar).toHaveClass('ring-2', 'ring-accent', 'ring-offset-2', 'shadow-accent-halo');
    });

    it('announces each member once: the avatar is decorative beside the visible name', async () => {
        serve();
        render(<MemberList activeService="hinatazaka46" onSelectGroup={vi.fn()} />);
        const cell = await screen.findByRole('button', { name: /森川 つむぎ/ });
        // The name is spoken once (the avatar adds nothing); the unread badge may follow it.
        expect(cell).not.toHaveAccessibleName(/森川 つむぎ.*森川 つむぎ/);
        expect(screen.queryByRole('img', { name: /森川/ })).toBeNull();
    });

    it('uses sticky pill headings and a floating sync pill, with no divider lines or own gradient', async () => {
        serve();
        const onSyncNow = vi.fn();
        const { container } = render(<MemberList activeService="hinatazaka46" onSelectGroup={vi.fn()} onSyncNow={onSyncNow} />);
        const online = await screen.findByRole('heading', { name: 'Online' });
        expect(online).toHaveClass('rounded-pill', 'shadow-pill');
        expect(online.parentElement).toHaveClass('sticky');
        expect(screen.getByRole('heading', { name: 'Graduated' })).toBeInTheDocument();
        fireEvent.click(screen.getByTitle('Sync now'));
        expect(onSyncNow).toHaveBeenCalledOnce();
        expect(container.innerHTML).not.toMatch(/border-t|border-b/);
        expect(container.querySelector('[style*="gradient"]')).toBeNull();
    });
});
