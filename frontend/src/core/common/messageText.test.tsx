import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { MESSAGE_TEXT } from './messageText';
import { MemoryText } from '../../features/memories/shared/MemoryText';

describe('selectable message text', () => {
    it('index.css turns selection on for marked text only, for everyone', () => {
        const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf-8');
        const [attr] = Object.keys(MESSAGE_TEXT);
        expect(css).toMatch(new RegExp(`\\n  \\[${attr}\\] \\{\\s*user-select: text;\\s*\\}`));
        expect(css.match(/user-select: text/g)).toHaveLength(1);
    });

    it('her words in Memories are marked', () => {
        const { getByTestId } = render(<MemoryText text="おはよう🌸" nickname="ひな" />);
        expect(getByTestId('memory-text')).toHaveAttribute('data-message-text');
    });
});
