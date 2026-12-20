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
    it('Button: one control_blocked line per press, with its target code and why', async () => {
        const onClick = vi.fn();
        const { rerender } = render(<Button disabledReason="まだです" logTarget="poster_save" onClick={onClick}>保存</Button>);
        await userEvent.click(screen.getByRole('button', { name: '保存' }));
        expect(onClick).not.toHaveBeenCalled();
        expect(blocked()).toEqual([['control_blocked', { kind: 'button', reason: 'held', target: 'poster_save' }]]);
        rerender(<Button loading onClick={onClick}>保存</Button>);
        await userEvent.click(screen.getByRole('button', { name: '保存' }));
        expect(blocked()[1]).toEqual(['control_blocked', { kind: 'button', reason: 'loading', target: 'unknown' }]);
    });

    it('IconButton, Pill and Switch log theirs too; a free press logs nothing', async () => {
        render(
            <>
                <IconButton aria-label="閉じる" icon={<X />} disabledReason="まだです" />
                <Pill disabledReason="まだです">紙</Pill>
                <Switch aria-label="通知" checked={false} onCheckedChange={() => {}} disabledReason="まだです" logTarget="notify_new_message" />
                <Button>自由</Button>
            </>,
        );
        await userEvent.click(screen.getByRole('button', { name: '閉じる' }));
        await userEvent.click(screen.getByRole('button', { name: '紙' }));
        await userEvent.click(screen.getByRole('switch', { name: '通知' }));
        await userEvent.click(screen.getByRole('button', { name: '自由' }));
        expect(blocked()).toEqual([
            ['control_blocked', { kind: 'icon_button', reason: 'held', target: 'unknown' }],
            ['control_blocked', { kind: 'pill', reason: 'held', target: 'unknown' }],
            ['control_blocked', { kind: 'switch', reason: 'held', target: 'notify_new_message' }],
        ]);
    });
});
