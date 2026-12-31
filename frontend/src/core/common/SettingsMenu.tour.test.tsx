import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { SettingsMenu } from './SettingsMenu';

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('SettingsMenu feature tour', () => {
    it('sits between Report and About, calls onStartTour and closes the menu', async () => {
        const onStartTour = vi.fn();
        render(<SettingsMenu onOpenSettings={vi.fn()} onReportIssue={vi.fn()} onOpenAbout={vi.fn()} onStartTour={onStartTour} />);
        await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
        expect(screen.getAllByRole('menuitem').map((item) => item.textContent))
            .toEqual(['Settings', 'Report a problem or idea', 'Feature tour', 'About']);
        await userEvent.click(screen.getByRole('menuitem', { name: 'Feature tour' }));
        expect(onStartTour).toHaveBeenCalledOnce();
        expect(screen.queryByRole('menu')).toBeNull();
    });
});
