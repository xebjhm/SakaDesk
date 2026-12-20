import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../utils/clientLog', () => ({ clientLog: vi.fn() }));

import i18n from '../i18n';
import { serviceThemes } from '../config/serviceThemes';
import { GROUP_IDS, SCALE_STEPS, groupRoles, groupTokens } from './tokens';
import { DesignPage } from './DesignPage';

beforeAll(async () => {
    await i18n.changeLanguage('en');
});

const groupLabel = (id: (typeof GROUP_IDS)[number]) => serviceThemes[id].name || id;

describe('DesignPage', () => {
    it('renders every section', () => {
        render(<DesignPage />);
        expect(screen.getByTestId('design-page')).toBeInTheDocument();
        for (const name of ['Design system', 'Colors', 'Radius', 'Shadow', 'Type', 'Motion', 'Loading states', 'Primitives', 'Rules', 'Memories paper']) {
            expect(screen.getByRole('heading', { name })).toBeInTheDocument();
        }
    });

    it('shows the info tip primitive with its note', () => {
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Info tip' })).toBeInTheDocument();
        const tip = screen.getByTestId('design-info-tip');
        expect(tip).toHaveAccessibleName('About this sample');
        expect(tip).toHaveAccessibleDescription(/how a figure is counted/);
        fireEvent.click(tip);
        expect(document.getElementById(tip.getAttribute('aria-describedby')!)!.closest('[data-info-tip]')).toHaveAttribute('data-state', 'open');
    });

    it('previews a 3-year postcard stack and its backs with sample data (dev only)', () => {
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Memories postcards (sample data)' })).toBeInTheDocument();
        const preview = screen.getByTestId('postcard-preview');
        const layers = preview.querySelectorAll('[data-testid="postcard-layer"]');
        expect([...layers].map((l) => l.getAttribute('data-year'))).toEqual(['2026', '2025', '2024']);
        const backs = preview.querySelectorAll('[data-testid="postcard-back"]');
        expect(backs).toHaveLength(3);
        expect(backs[0]).toHaveAttribute('aria-pressed', 'true');
    });

    it('previews the recap stage tokens: every ladder step, colour, background, radius and shadow', () => {
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Recap stage' })).toBeInTheDocument();
        const preview = screen.getByTestId('recap-stage-preview');
        for (const step of [11, 12, 13, 14, 15, 16, 18, 22, 25, 30, 34, 38, 42, 46, 60, 72, 84, 132, 170]) {
            expect(preview.querySelector(`.text-stage-${step}`), String(step)).not.toBeNull();
        }
        for (const cls of [
            'bg-recap-tint', 'bg-recap-heat-1', 'bg-recap-heat-2', 'bg-recap-heat-3', 'bg-recap-heat-4',
            'bg-recap-black', 'bg-recap-highlight', 'bg-recap-cell-line', 'bg-recap-on-dark-mid', 'bg-recap-on-dark', 'bg-recap-ink-faint', 'bg-recap-ink-mid', 'bg-recap-ink',
            'bg-recap-warm', 'bg-recap-you', 'bg-recap-day', 'bg-recap-night', 'bg-recap-letter',
            'bg-recap-scrim-corner', 'bg-recap-scrim-top', 'bg-recap-hatch', 'bg-recap-mark',
            'rounded-recap-bubble', 'rounded-recap-ask', 'rounded-recap-bar', 'rounded-recap-card',
            'shadow-recap-card', 'shadow-recap-print', 'shadow-recap-ask', 'shadow-recap-ring',
        ]) {
            expect(preview.querySelector(`.${cls}`), cls).not.toBeNull();
        }
    });

    it('previews no stage scrim the Tailwind config does not define', () => {
        const config = readFileSync(path.resolve(__dirname, '../../tailwind.config.js'), 'utf-8');
        render(<DesignPage />);
        const preview = screen.getByTestId('recap-stage-preview');
        const scrims = new Set<string>();
        for (const el of preview.querySelectorAll('[class*="bg-recap-scrim-"]')) {
            for (const cls of el.classList) if (cls.startsWith('bg-recap-scrim-')) scrims.add(cls);
        }
        expect([...scrims].sort()).toEqual(['bg-recap-scrim-corner', 'bg-recap-scrim-top']);
        for (const cls of scrims) expect(config, cls).toContain(`'${cls.slice(3)}':`);
    });

    it('shows the calendar weekend and holiday swatches and no Sunday decor swatch', () => {
        render(<DesignPage />);
        expect(screen.getByText('calendar.holiday')).toBeInTheDocument();
        expect(screen.getByText('calendar.saturday')).toBeInTheDocument();
        expect(screen.queryByText('decor.sunday')).not.toBeInTheDocument();
    });

    it('shows the Hinatazaka logo colour and action colour contrast', () => {
        render(<DesignPage />);
        expect(screen.getAllByText('White text 1.9:1').length).toBeGreaterThan(0);
        expect(screen.getAllByText('White text 3.0:1').length).toBeGreaterThan(0);
    });

    it.each(GROUP_IDS)('switching to %s applies its tokens', async (id) => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: groupLabel(id) }));
        expect(screen.getByRole('button', { name: groupLabel(id) })).toHaveAttribute('aria-pressed', 'true');
        expect(document.documentElement.style.getPropertyValue('--ds-group-badge')).toBe(groupRoles(id).action);
    });

    it('opens the sample modal', async () => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: 'Open modal' }));
        expect(await screen.findByRole('dialog', { name: 'Sample modal' })).toBeInTheDocument();
    });
});

describe('DesignPage colour system', () => {
    it('shows the selected group scale with the logo step marked', async () => {
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Scale' })).toBeInTheDocument();
        for (const step of SCALE_STEPS) {
            expect(screen.getAllByText(groupTokens.hinatazaka.scale[step]).length).toBeGreaterThan(0);
        }
        expect(screen.getByText('Logo color')).toBeInTheDocument();
    });

    it('lists the role map', () => {
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Roles' })).toBeInTheDocument();
        for (const role of ['action', 'strong', 'subtle', 'subtleBorder', 'linkUnderline', 'highlight']) {
            expect(screen.getAllByText(role).length).toBeGreaterThan(0);
        }
    });
});

describe('DesignPage language', () => {
    afterEach(async () => {
        window.history.replaceState(null, '', '/');
        await i18n.changeLanguage('en');
    });

    it('switches the UI language from the language pills', async () => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: '繁體中文' }));
        expect(await screen.findByRole('heading', { name: '設計系統' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '繁體中文' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('honours ?lang= in the URL', async () => {
        window.history.replaceState(null, '', '/?view=design&lang=zh-TW');
        render(<DesignPage />);
        expect(await screen.findByRole('heading', { name: '設計系統' })).toBeInTheDocument();
    });

    it('ignores an unsupported ?lang=', async () => {
        window.history.replaceState(null, '', '/?view=design&lang=xx');
        render(<DesignPage />);
        expect(screen.getByRole('heading', { name: 'Design system' })).toBeInTheDocument();
    });

    it('keeps the menu demo behind its trigger: no focus grab, Escape still closes the Modal demo', async () => {
        render(<DesignPage />);
        expect(screen.queryByRole('menu')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: 'Open modal' }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens the menu demo from its trigger and returns focus on Escape', async () => {
        render(<DesignPage />);
        const trigger = screen.getByRole('button', { name: 'Open menu' });
        await userEvent.click(trigger);
        expect(screen.getByRole('menu').querySelector('[role^="menuitem"]')).toHaveFocus();
        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).toBeNull();
        expect(trigger).toHaveFocus();
    });
});

describe('DesignPage v2', () => {
    it('switching to the brand context wraps the page in a brand scope', async () => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: /SakaDesk brand/ }));
        expect(document.querySelector('[data-scope="brand"]')).not.toBeNull();
    });
    it('scopes the sample dialog to the brand context', async () => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: /SakaDesk brand/ }));
        await userEvent.click(screen.getByRole('button', { name: 'Open modal' }));
        expect(await screen.findByRole('dialog')).toHaveAttribute('data-scope', 'brand');
    });
    it('leaves the sample dialog unscoped in a group context', async () => {
        render(<DesignPage />);
        await userEvent.click(screen.getByRole('button', { name: 'Open modal' }));
        expect(await screen.findByRole('dialog')).not.toHaveAttribute('data-scope');
    });
    it('shows the v2 sections', () => {
        render(<DesignPage />);
        for (const name of ['Brand', 'Semantic colours', 'Buttons', 'Expression tiers', 'Brand moments']) {
            expect(screen.getByRole('heading', { name })).toBeInTheDocument();
        }
    });
    it('renders every button variant and a disabled button with its reason', () => {
        render(<DesignPage />);
        expect(screen.getAllByRole('button', { name: /^primary$/ }).length).toBeGreaterThan(0);
        expect(screen.getAllByRole('button', { name: /^tonal$/ }).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: /disabled/ })).toHaveAccessibleDescription('Choose a group first');
    });
    it('shows a held pill and a held switch, each with its reason', () => {
        render(<DesignPage />);
        const pill = screen.getByRole('button', { name: 'Disabled' });
        expect(pill).toHaveAttribute('aria-disabled', 'true');
        expect(pill).toHaveAccessibleDescription('Choose a group first');
        const held = screen.getByRole('switch', { name: 'Disabled' });
        expect(held).toHaveAttribute('aria-disabled', 'true');
        expect(held).toHaveAccessibleDescription('Choose a group first');
    });
});

describe('DesignPage loading states', () => {
    afterEach(() => vi.useRealTimers());

    it('previews every StatusBlock kind and the progress bars', () => {
        render(<DesignPage />);
        const section = screen.getByRole('heading', { name: 'Loading states' }).closest('section') as HTMLElement;
        expect(section).toHaveTextContent('Still loading…');
        expect(section).toHaveTextContent('This is taking longer than usual. Thanks for waiting.');
        expect(section).toHaveTextContent("Couldn't load this");
        expect(section).toHaveTextContent('This is taking too long');
        expect(section.querySelector('[role="progressbar"][aria-valuenow="40"]')).not.toBeNull();
    });

    it('plays a live wait through every stage', () => {
        vi.useFakeTimers();
        render(<DesignPage />);
        const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
        fireEvent.click(screen.getByRole('button', { name: 'Play a wait' }));
        const stage = () => screen.getByTestId('live-wait').getAttribute('data-stage');
        advance(199);
        expect(stage()).toBe('hidden');
        advance(1);
        expect(stage()).toBe('shown');
        advance(2800);
        expect(stage()).toBe('slow');
        advance(7000);
        expect(stage()).toBe('verySlow');
        advance(2000);
        expect(screen.queryByTestId('live-wait')).not.toBeInTheDocument();
    });
});

describe('DesignPage recap slide gallery (dev only)', () => {
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('has the gallery index: a link per registered slide of each case, and no stage', () => {
        render(<DesignPage />);
        const section = screen.getByTestId('recap-gallery');
        expect(section).toHaveAttribute('id', 'recap-gallery');
        expect(screen.getByRole('heading', { name: 'Recap slides (contract fixture)' })).toBeInTheDocument();
        expect(section).not.toHaveTextContent('No recap slide is registered yet.');
        expect(section.querySelector('a[data-recap-shot="standard-cover"]')).not.toBeNull();
        expect(section.querySelector('a[data-recap-shot="standard-first_words"]')).not.toBeNull();
        // A case with no slides has no row.
        expect(section.querySelector('a[data-case="tier_none"]')).toBeNull();
        // The named variants follow the fixture cases.
        expect(section.querySelector('[data-gallery-case="v-cover-no-photo"][data-variant="true"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="recap-gallery-layer"]')).toBeNull();
    });

    it('shows a gallery page, without the design page, for ?recap= and ?recap=&slide=', () => {
        window.history.replaceState(null, '', '/?view=design&recap=standard&slide=no_such_slide');
        const { unmount } = render(<DesignPage />);
        expect(screen.queryByTestId('design-page')).toBeNull();
        // No slide has this key, so the page names what it could not find.
        expect(screen.getByTestId('recap-gallery-missing')).toHaveTextContent('standard / no_such_slide');
        unmount();
        window.history.replaceState(null, '', '/?view=design&recap=standard');
        const page = render(<DesignPage />);
        expect(screen.queryByTestId('design-page')).toBeNull();
        expect(page.container.querySelector('[data-slide-key="cover"]')).not.toBeNull();
        expect(page.container.querySelector('[data-slide-key="first_words"]')).not.toBeNull();
        page.unmount();
        window.history.replaceState(null, '', '/?view=design&recap=standard&slide=cover');
        const one = render(<DesignPage />);
        expect(one.container.querySelectorAll('[data-testid="slide-frame"]')).toHaveLength(1);
        expect(one.container.querySelector('[data-slide-key="cover"]')).not.toBeNull();
    });

    it('shows one opening slide, without the design page, for ?recapOpening=', () => {
        window.history.replaceState(null, '', '/?view=design&recapOpening=o1_stars&roster=3');
        render(<DesignPage />);
        expect(screen.queryByTestId('design-page')).toBeNull();
        expect(screen.getByTestId('recap-gallery-single')).toHaveAttribute('data-recap-shot', 'opening-o1_stars');
        window.history.replaceState(null, '', '/');
    });
});
