import React from 'react';
import { cn } from '../../../utils/classnames';

interface TextTabsProps {
    /** The group's accessible name. */
    label: string;
    tabs: readonly { id: string; label: string }[];
    /** The pressed tab; null presses none. */
    selected: string | null;
    onSelect: (id: string) => void;
}

/**
 * Serif text tabs (DESIGN_SYSTEM "Memories paper"): toggle buttons (`aria-pressed`) in a labelled
 * group, the pressed one semibold and underlined in the accent (state). High Contrast marks `[aria-pressed="true"]`.
 */
export const TextTabs: React.FC<TextTabsProps> = ({ label, tabs, selected, onSelect }) => (
    <div role="group" aria-label={label} className="flex items-end gap-6 border-b border-memories-paper">
        {tabs.map((tab) => {
            const on = tab.id === selected;
            return (
                <button
                    key={tab.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect(tab.id)}
                    className={cn(
                        '-mb-px border-b-2 pb-2 font-display text-title transition-colors duration-fast ease-standard',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                        on ? 'border-accent font-semibold text-primary' : 'border-transparent text-secondary hover:text-primary',
                    )}
                >
                    {tab.label}
                </button>
            );
        })}
    </div>
);
