import { createRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Switch } from './Switch';
import { Input, Select, Textarea } from './Field';

describe('Switch', () => {
    it('is a named switch that reports the next value', async () => {
        const onCheckedChange = vi.fn();
        render(<Switch checked={false} onCheckedChange={onCheckedChange} aria-label="着信 📞" />);
        const sw = screen.getByRole('switch', { name: '着信 📞' });
        expect(sw).toHaveAttribute('aria-checked', 'false');
        expect(sw).toHaveClass('bg-control-off');
        await userEvent.click(sw);
        expect(onCheckedChange).toHaveBeenCalledWith(true);
    });

    it('is the group action colour when on, and can be disabled', () => {
        render(<Switch checked onCheckedChange={vi.fn()} aria-label="a" disabled />);
        const sw = screen.getByRole('switch', { name: 'a' });
        expect(sw).toHaveClass('bg-accent');
        expect(sw).toBeDisabled();
    });
});

describe('Switch behaviour', () => {
    it('toggles off, with the keyboard, and not when disabled', async () => {
        const onCheckedChange = vi.fn();
        const { rerender } = render(<Switch checked onCheckedChange={onCheckedChange} aria-label="s" />);
        await userEvent.click(screen.getByRole('switch'));
        expect(onCheckedChange).toHaveBeenLastCalledWith(false);
        screen.getByRole('switch').focus();
        await userEvent.keyboard(' ');
        expect(onCheckedChange).toHaveBeenCalledTimes(2);
        rerender(<Switch checked onCheckedChange={onCheckedChange} aria-label="s" disabled />);
        await userEvent.click(screen.getByRole('switch'));
        expect(onCheckedChange).toHaveBeenCalledTimes(2);
    });

    it('forwards its ref, does not let a caller onClick replace the toggle, and keeps a visible ring offset', async () => {
        const ref = createRef<HTMLButtonElement>();
        const onCheckedChange = vi.fn();
        const stray = vi.fn();
        // @ts-expect-error onClick is not part of the Switch props
        render(<Switch ref={ref} checked onCheckedChange={onCheckedChange} aria-label="s" onClick={stray} />);
        expect(ref.current).toBe(screen.getByRole('switch'));
        await userEvent.click(screen.getByRole('switch'));
        expect(onCheckedChange).toHaveBeenCalledWith(false);
        expect(stray).not.toHaveBeenCalled();
        expect(screen.getByRole('switch')).toHaveClass('focus-visible:ring-offset-2', 'focus-visible:ring-offset-surface');
    });

    it('disabledReason holds the switch: aria-disabled, focusable, the change ignored, the reason as title and description', async () => {
        const onCheckedChange = vi.fn();
        render(<Switch checked onCheckedChange={onCheckedChange} aria-label="Blur" disabledReason="Saving the image" />);
        const sw = screen.getByRole('switch', { name: 'Blur' });
        expect(sw).toHaveAttribute('aria-disabled', 'true');
        expect(sw).not.toBeDisabled();
        expect(sw).toHaveAttribute('aria-checked', 'true');
        expect(sw).toHaveAttribute('title', 'Saving the image');
        expect(sw).toHaveAccessibleDescription('Saving the image');
        expect(sw).toHaveClass('aria-disabled:opacity-50');
        await userEvent.click(sw);
        sw.focus();
        await userEvent.keyboard(' ');
        expect(onCheckedChange).not.toHaveBeenCalled();
        expect(sw).toHaveFocus();
    });

    it('a caller\'s own aria-disabled and description pass through when there is no reason', () => {
        render(
            <>
                <Switch checked={false} onCheckedChange={vi.fn()} aria-label="Sound" aria-disabled aria-describedby="why" />
                <p id="why">Turn notifications on first</p>
            </>,
        );
        const sw = screen.getByRole('switch', { name: 'Sound' });
        expect(sw).toHaveAttribute('aria-disabled', 'true');
        expect(sw).toHaveAccessibleDescription('Turn notifications on first');
        expect(sw).not.toHaveAttribute('title');
    });

    it('reasonId: a reason the page already shows describes the switch once, from that line', () => {
        render(
            <>
                <p id="held-line">Turn notifications on first</p>
                <Switch checked onCheckedChange={vi.fn()} aria-label="Sound" aria-describedby="desc" disabledReason="Turn notifications on first" reasonId="held-line" />
                <p id="desc">Plays a sound</p>
            </>,
        );
        const sw = screen.getByRole('switch', { name: 'Sound' });
        expect(sw).toHaveAttribute('aria-disabled', 'true');
        expect(sw).toHaveAttribute('title', 'Turn notifications on first');
        expect(sw).toHaveAttribute('aria-describedby', 'desc held-line');
        expect(sw).toHaveAccessibleDescription('Plays a sound Turn notifications on first');
        expect(sw.querySelector('.sr-only')).toBeNull();
    });

    it('reasonId is ignored while the switch is not held', () => {
        render(<Switch checked onCheckedChange={vi.fn()} aria-label="Sound" reasonId="held-line" />);
        expect(screen.getByRole('switch', { name: 'Sound' })).not.toHaveAttribute('aria-describedby');
    });

    it('a reason wins over a caller\'s native disabled: the held switch stays focusable', () => {
        render(<Switch checked onCheckedChange={vi.fn()} aria-label="Blur" disabled disabledReason="Saving the image" />);
        const sw = screen.getByRole('switch', { name: 'Blur' });
        expect(sw).not.toBeDisabled();
        expect(sw).toHaveAttribute('aria-disabled', 'true');
        sw.focus();
        expect(sw).toHaveFocus();
    });
});

describe('Input and Select', () => {
    it('share the pill field look and the group focus ring', () => {
        render(
            <>
                <Input aria-label="フォルダ" defaultValue="C:\\データ" />
                <Select aria-label="言語"><option>日本語</option></Select>
            </>,
        );
        for (const el of [screen.getByRole('textbox', { name: 'フォルダ' }), screen.getByRole('combobox', { name: '言語' })]) {
            expect(el).toHaveClass('rounded-pill', 'bg-sunken', 'focus-visible:ring-accent');
        }
    });

    it('forward their refs', () => {
        const i = createRef<HTMLInputElement>();
        const sel = createRef<HTMLSelectElement>();
        render(<><Input ref={i} aria-label="a" /><Select ref={sel} aria-label="b"><option>x</option></Select></>);
        expect(i.current).toBeInstanceOf(HTMLInputElement);
        expect(sel.current).toBeInstanceOf(HTMLSelectElement);
    });
});

describe('Textarea', () => {
    /** The field as a form holds it: the text in state. */
    const Held = ({ start = '', ...rest }: { start?: string } & Partial<React.ComponentPropsWithoutRef<typeof Textarea>>) => {
        const [text, setText] = useState(start);
        return <Textarea label="何がありましたか" {...rest} value={text} onChange={(e) => setText(e.target.value)} />;
    };

    it('has the field look with box corners, and its label as its name', async () => {
        render(<Held />);
        const field = screen.getByRole('textbox', { name: '何がありましたか' });
        expect(field.tagName).toBe('TEXTAREA');
        expect(field).toHaveClass('w-full', 'bg-sunken', 'text-body', 'rounded-md', 'h-auto', 'focus-visible:ring-2', 'focus-visible:ring-accent');
        // The single-line height and pill corners must not survive the merge.
        expect(field).not.toHaveClass('h-10');
        expect(field).not.toHaveClass('rounded-pill');
        await userEvent.click(screen.getByText('何がありましたか'));
        expect(field).toHaveFocus();
    });

    it('takes several lines of CJK and emoji', async () => {
        render(<Held />);
        const field = screen.getByRole('textbox');
        // Emoji are pasted: user-event types one UTF-16 unit at a time.
        await userEvent.click(field);
        await userEvent.paste('写真が出ません 🌸');
        await userEvent.keyboard('{Enter}圖片看不到');
        expect(field).toHaveValue('写真が出ません 🌸\n圖片看不到');
    });

    it('is described by a caller\'s own line, then the error, the hint and the count', () => {
        render(
            <>
                <p id="own">Own line.</p>
                <Textarea label="a" value="花🌸" onChange={vi.fn()} aria-describedby="own" error="書いてください。" hint="Hint." countMax={4000} />
            </>,
        );
        const field = screen.getByRole('textbox', { name: 'a' });
        expect(field).toHaveAccessibleDescription('Own line. 書いてください。 Hint. 2 / 4,000');
    });

    it('an error marks the field; without one it has no mark and no empty line', () => {
        const { rerender } = render(<Textarea label="a" value="" onChange={vi.fn()} error="Please write something." />);
        const field = screen.getByRole('textbox');
        expect(field).toBeInvalid();
        expect(field).toHaveClass('border-semantic-danger');
        expect(field).not.toHaveClass('border-transparent');
        expect(screen.getByText('Please write something.')).toHaveClass('text-semantic-danger');
        rerender(<Textarea label="a" value="" onChange={vi.fn()} />);
        expect(field).toBeValid();
        // Drawn in forced colours, where the fill that shapes the field is gone.
        expect(field).toHaveClass('border', 'border-transparent');
        expect(field).not.toHaveAttribute('aria-describedby');
        expect(screen.queryByText('Please write something.')).toBeNull();
    });

    it('counts code points only when asked, and never cuts a text past the limit', async () => {
        const { unmount } = render(<Held start="abc" />);
        expect(screen.queryByText(/\//)).toBeNull();
        unmount();

        render(<Held start="花🌸" countMax={3} />);
        const field = screen.getByRole('textbox');
        await userEvent.click(field);
        await userEvent.paste('🌸');
        expect(screen.getByText('3 / 3')).not.toHaveClass('text-semantic-danger');
        await userEvent.type(field, '咲');
        expect(field).toHaveValue('花🌸🌸咲');
        expect(screen.getByText('4 / 3')).toHaveClass('text-semantic-danger');
    });

    it('counts the part a caller names instead of the whole text', () => {
        const { rerender } = render(<Textarea label="a" value={' 花🌸 \n'} onChange={vi.fn()} countMax={3} />);
        expect(screen.getByText('5 / 3')).toHaveClass('text-semantic-danger');
        rerender(<Textarea label="a" value={' 花🌸 \n'} onChange={vi.fn()} countMax={3} countedText="花🌸" />);
        expect(screen.getByText('2 / 3')).not.toHaveClass('text-semantic-danger');
        expect(screen.getByRole('textbox')).toHaveValue(' 花🌸 \n');
    });

    it('can be disabled, and passes its ref, id, rows and class to the field', async () => {
        const ref = createRef<HTMLTextAreaElement>();
        const onChange = vi.fn();
        render(<Textarea ref={ref} label="a" value="" onChange={onChange} id="what" rows={9} className="mt-2" disabled />);
        const field = screen.getByRole('textbox');
        expect(ref.current).toBe(field);
        expect(field).toHaveAttribute('id', 'what');
        expect(field).toHaveAttribute('rows', '9');
        expect(field).toHaveClass('mt-2', 'disabled:opacity-50');
        expect(field).toBeDisabled();
        await userEvent.type(field, 'x');
        expect(onChange).not.toHaveBeenCalled();
    });
});
