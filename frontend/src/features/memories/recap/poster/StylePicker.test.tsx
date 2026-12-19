import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../../i18n';
import { StylePicker } from './StylePicker';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

describe('StylePicker', () => {
    it('lists the styles in order as a labelled group, the shown one pressed', async () => {
        const onChange = vi.fn();
        render(<StylePicker styles={['sentence', 'title_page', 'year_map', 'twelve_months']} value="title_page" onChange={onChange} />);
        const group = screen.getByRole('group', { name: 'スタイル' });
        const buttons = Array.from(group.querySelectorAll('button'));
        expect(buttons.map((b) => b.textContent)).toEqual(['ひとこと', '扉ページ', '一年の地図', '十二か月']);
        expect(screen.getByRole('button', { name: '扉ページ' })).toHaveAttribute('aria-pressed', 'true');
        await userEvent.click(screen.getByRole('button', { name: '一年の地図' }));
        expect(onChange).toHaveBeenCalledWith('year_map');
    });

    it('says nothing of a style not served, and is not drawn for one style', () => {
        const { container, rerender } = render(<StylePicker styles={['sentence', 'year_map']} value="sentence" onChange={() => {}} />);
        expect(screen.queryByRole('button', { name: '扉ページ' })).toBeNull();
        rerender(<StylePicker styles={['year_map']} value="year_map" onChange={() => {}} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('is held while saving', () => {
        render(<StylePicker styles={['sentence', 'year_map']} value="sentence" onChange={() => {}} disabledReason="保存しています…" />);
        expect(screen.getByRole('button', { name: '一年の地図' })).toHaveAttribute('aria-disabled', 'true');
    });
});
