import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { X } from 'lucide-react';

vi.mock('../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { clientLog } from '../../utils/clientLog';
import { Button, IconButton } from './Button';
import { Pill } from './Pill';
import { Switch } from './Switch';

const blocked = () => vi.mocked(clientLog).mock.calls.filter(([e]) => e === 'control_blocked');

beforeEach(() => { vi.mocked(clientLog).mockClear(); });

describe('a press swallowed by a held control', () => {
    it('Button: a tagged press logs one control_blocked line, with its target code and why', async () => {
        const onClick = vi.fn();
        const { rerender } = render(<Button disabledReason="まだです" logTarget="poster_save" onClick={onClick}>保存</Button>);
        await userEvent.click(screen.getByRole('button', { name: '保存' }));
        expect(onClick).not.toHaveBeenCalled();
        expect(blocked()).toEqual([['control_blocked', { kind: 'button', reason: 'held', target: 'poster_save' }]]);
        rerender(<Button loading logTarget="poster_save" onClick={onClick}>保存</Button>);
        await userEvent.click(screen.getByRole('button', { name: '保存' }));
        expect(blocked()[1]).toEqual(['control_blocked', { kind: 'button', reason: 'loading', target: 'poster_save' }]);
        expect(blocked()).toHaveLength(2);
    });

    it('IconButton, Pill and Switch log theirs when tagged', async () => {
        render(
            <>
                <IconButton aria-label="閉じる" icon={<X />} disabledReason="まだです" logTarget="close_x" />
                <Pill disabledReason="まだです" logTarget="poster_layout_paper">紙</Pill>
                <Switch aria-label="通知" checked={false} onCheckedChange={() => {}} disabledReason="まだです" logTarget="notify_hide_content" />
            </>,
        );
        await userEvent.click(screen.getByRole('button', { name: '閉じる' }));
        await userEvent.click(screen.getByRole('button', { name: '紙' }));
        await userEvent.click(screen.getByRole('switch', { name: '通知' }));
        expect(blocked()).toEqual([
            ['control_blocked', { kind: 'icon_button', reason: 'held', target: 'close_x' }],
            ['control_blocked', { kind: 'pill', reason: 'held', target: 'poster_layout_paper' }],
            ['control_blocked', { kind: 'switch', reason: 'held', target: 'notify_hide_content' }],
        ]);
    });

    it('an untagged held press, a tag that is not a code, and a free press log nothing (the press is still swallowed)', async () => {
        const onClick = vi.fn();
        const onCheckedChange = vi.fn();
        render(
            <>
                <Button disabledReason="まだです" onClick={onClick}>保存</Button>
                <Button loading onClick={onClick}>待つ</Button>
                <IconButton aria-label="閉じる" icon={<X />} disabledReason="まだです" onClick={onClick} />
                <Pill disabledReason="まだです" logTarget="空野 ひかり" onClick={onClick}>紙</Pill>
                <Switch aria-label="通知" checked={false} onCheckedChange={onCheckedChange} disabledReason="まだです" />
                <Button logTarget="free_press">自由</Button>
            </>,
        );
        for (const name of ['保存', '待つ', '閉じる', '紙', '自由']) await userEvent.click(screen.getByRole('button', { name }));
        await userEvent.click(screen.getByRole('switch', { name: '通知' }));
        expect(onClick).not.toHaveBeenCalled();
        expect(onCheckedChange).not.toHaveBeenCalled();
        expect(blocked()).toEqual([]);
    });
});
