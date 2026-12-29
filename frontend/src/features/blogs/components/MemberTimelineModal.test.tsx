import { describe, it, expect, vi, beforeAll } from 'vitest';
import { clientLog } from '../../../utils/clientLog';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../../i18n';
import { MemberTimelineModal } from './MemberTimelineModal';
import type { BlogMeta } from '../../../types';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('en'); });

const now = new Date();
const blog = (id: string, monthsAgo: number, title: string): BlogMeta => ({
    id, title, member_id: '9901', member_name: '春野 ひなた', thumbnail: null, cached: false,
    published_at: new Date(now.getFullYear(), now.getMonth() - monthsAgo, 5, 9).toISOString(),
} as unknown as BlogMeta);
const blogs = [blog('1', 0, '今日の日記 🌸'), blog('2', 6, '昔の日記')];

function renderModal() {
    const props = {
        isOpen: true, onClose: vi.fn(), member: { id: '9901', name: '春野 ひなた' }, blogs,
        loading: false, error: null, onSelectBlog: vi.fn(), onRetry: vi.fn(), onOpenPhotoGallery: vi.fn(),
    };
    render(<MemberTimelineModal {...(props as React.ComponentProps<typeof MemberTimelineModal>)} />);
    return props;
}

describe('MemberTimelineModal', () => {
    it('shows recent months open and older ones closed; a month header toggles', () => {
        renderModal();
        expect(screen.getByText('今日の日記 🌸')).toBeInTheDocument();
        expect(screen.queryByText('昔の日記')).toBeNull();
        const headers = screen.getAllByRole('button').filter((b) => b.textContent?.includes('1 post'));
        fireEvent.click(headers[headers.length - 1]);
        expect(screen.getByText('昔の日記')).toBeInTheDocument();
    });

    it('selects a post and opens the album', () => {
        const p = renderModal();
        fireEvent.click(screen.getByText('今日の日記 🌸'));
        expect(p.onSelectBlog).toHaveBeenCalledWith(blogs[0]);
        fireEvent.click(screen.getByRole('button', { name: 'Photo Album' }));
        expect(p.onOpenPhotoGallery).toHaveBeenCalled();
    });

    it('draws the Photo Album button on the accent wash in the accent text, hovering to the subtle tint', () => {
        renderModal();
        const button = screen.getByRole('button', { name: 'Photo Album' });
        expect(button).toHaveClass('bg-accent-wash', 'text-accent-strong', 'hover:bg-accent-subtle');
        expect(button).not.toHaveClass('text-secondary', 'text-primary');
    });

    it('keeps the plain white header with the member name in the accent text and a muted count', () => {
        renderModal();
        expect(screen.getByTestId('modal-header').className).not.toContain('bg-expressive-header');
        expect(screen.queryByTestId('modal-header-bar')).toBeNull();
        expect(screen.getByRole('heading', { level: 2 })).toHaveClass('text-accent-strong');
        const count = screen.getByText('2 posts');
        expect(count).toHaveClass('text-muted');
        expect(count).not.toHaveClass('opacity-80');
    });

    it('draws the Photo Album button as a pill', () => {
        renderModal();
        expect(screen.getByRole('button', { name: 'Photo Album' })).toHaveClass('rounded-pill');
    });

    it('draws the month disclosure disc in the light logo colour when open and neutral when closed', () => {
        renderModal();
        const [openDisc, closedDisc] = screen.getAllByTestId('month-disc');
        expect(openDisc).toHaveClass('bg-accent-logo', 'text-inverse');
        expect(openDisc.className).not.toMatch(/(^| )bg-accent( |$)/);
        expect(closedDisc).toHaveClass('bg-sunken', 'text-secondary');
    });

    it('breadcrumbs a broken row thumbnail', () => {
        const withThumb = [{ ...blogs[0], thumbnail: '/broken.jpg' }] as unknown as BlogMeta[];
        const props = {
            isOpen: true, onClose: vi.fn(), member: { id: '9901', name: '春野 ひなた' }, blogs: withThumb,
            loading: false, error: null, onSelectBlog: vi.fn(), onRetry: vi.fn(), onOpenPhotoGallery: vi.fn(),
        };
        const { baseElement } = render(<MemberTimelineModal {...(props as React.ComponentProps<typeof MemberTimelineModal>)} />);
        fireEvent.error(baseElement.querySelector('img')!);
        expect(clientLog).toHaveBeenCalledWith('blog_fallback', { target: 'timeline_thumb', reason: 'image_error' });
    });

    it('closes on Escape', () => {
        const p = renderModal();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(p.onClose).toHaveBeenCalled();
    });

    it('is a dialog named by the member, months are disclosure buttons', () => {
        renderModal();
        expect(screen.getByRole('dialog', { name: /春野/ })).toBeInTheDocument();
        const open = screen.getAllByRole('button', { expanded: true });
        expect(open.length).toBeGreaterThan(0);
    });

    it('shows the expanded month in the accent, rows hover in accent-subtle and marks titles as Japanese', () => {
        renderModal();
        const month = screen.getAllByRole('button', { expanded: true })[0];
        expect(month.querySelector('.text-accent-strong')).not.toBeNull();
        expect(month.querySelector('.bg-accent-logo')).not.toBeNull();
        const row = screen.getByRole('button', { name: /今日の日記/ });
        expect(row).toHaveClass('hover:bg-accent-subtle', 'focus-visible:ring-accent');
        expect(screen.getByText('今日の日記 🌸')).toHaveAttribute('lang', 'ja');
    });

    it('is never taller than the space the backdrop leaves', () => {
        renderModal();
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveClass('max-h-[min(85vh,100%)]');
        expect(dialog).not.toHaveClass('max-h-full');
    });

    it('titles the dialog with the Japanese member name', () => {
        renderModal();
        const heading = screen.getByRole('heading', { name: /春野/ });
        expect(heading.querySelector('[lang="ja"]')).not.toBeNull();
    });
});

describe('MemberTimelineModal error text (BLOG-18)', () => {
    it('shows a translated sentence, never the raw error', () => {
        render(<MemberTimelineModal isOpen onClose={vi.fn()} member={{ id: '9901', name: '春野 ひなた' }} blogs={[]}
            loading={false} error="Failed to fetch blog list: 500" onSelectBlog={vi.fn()} onRetry={vi.fn()} />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent(i18n.t('blogs.feedLoadFailed'));
        expect(alert).not.toHaveTextContent('Failed to fetch');
    });
});
