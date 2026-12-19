import { describe, it, expect, beforeAll, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../../i18n';
import { RecapPreparing } from './RecapPreparing';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));

beforeAll(async () => { await i18n.changeLanguage('zh-TW'); });

describe('RecapPreparing', () => {
    it('says that photos are being chosen, in words on screen, from the reveal', () => {
        render(<RecapPreparing stage="shown" />);
        const label = screen.getByText('正在為這份回顧挑選照片…');
        expect(label).not.toHaveClass('sr-only');
        expect(screen.getByRole('status', { name: '正在為這份回顧挑選照片…' })).toBeInTheDocument();
        expect(screen.queryByText('挑選照片有時會多花幾秒，請稍等。')).toBeNull();
    });

    it('adds the slow line at slow, and the very-slow line with a way back at very slow', () => {
        const back = vi.fn();
        const { rerender } = render(<RecapPreparing stage="slow" onCancel={back} />);
        expect(screen.getByText('挑選照片有時會多花幾秒，請稍等。')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
        rerender(<RecapPreparing stage="verySlow" onCancel={back} />);
        expect(screen.getByText('還在挑選照片。可以在這裡等，或先返回，稍後再打開。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: '返回' }));
        expect(back).toHaveBeenCalledTimes(1);
    });
});
