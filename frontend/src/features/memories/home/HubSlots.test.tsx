import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../../i18n';

vi.mock('../../../utils/clientLog', () => ({ clientLog: vi.fn() }));
import { resurfaceItem } from '../capsule/__fixtures__';
import { HubSlots } from './HubSlots';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

describe('HubSlots', () => {
    it('renders nothing for a null capsule slot', () => {
        const { container } = render(<HubSlots service="hinatazaka46" go={vi.fn()} capsule={null} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('keeps the card it wraps in place', () => {
        const { getByText } = render(
            <HubSlots service="hinatazaka46" go={vi.fn()} capsule={null}><p>card</p></HubSlots>,
        );
        expect(getByText('card')).toBeInTheDocument();
    });

    it('draws the resurfaced note below the card; the same-time line is the page header\'s now', () => {
        render(
            <HubSlots service="hinatazaka46" go={vi.fn()} capsule={resurfaceItem()}>
                <p data-testid="otd-card">card</p>
            </HubSlots>,
        );
        const card = screen.getByTestId('otd-card');
        const note = screen.getByTestId('capsule-resurface');
        expect(card.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(note).toHaveTextContent('1年前のあなたが書いたメモ');
        expect(screen.queryByTestId('memories-same-time')).toBeNull();
    });
});
