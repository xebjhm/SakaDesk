import React from 'react';

interface SectionHeadingProps {
    title: React.ReactNode;
    caption?: React.ReactNode;
    /** 2 by default; 3 under a page whose h2 is a person's name (the memoir's shelves). */
    level?: 2 | 3;
    /** `ja` for a title in her language (the binder's shelf names). */
    lang?: string;
    /** The heading's id (a section's `aria-labelledby`, e.g. `binder-shelf-<key>`). */
    id?: string;
    /** The caption's test id (the binder keeps `binder-shelf-subtitle`). */
    captionTestId?: string;
}

/** A semibold serif section title with a small caption and a hairline rule after it (DESIGN_SYSTEM "Memories paper"). */
export const SectionHeading: React.FC<SectionHeadingProps> = ({ title, caption, level = 2, lang, id, captionTestId }) => {
    const Tag = level === 2 ? 'h2' : 'h3';
    return (
        <div className="flex items-baseline gap-3">
            <Tag id={id} lang={lang} className="shrink-0 font-display text-heading font-semibold text-primary">{title}</Tag>
            {caption && <p data-testid={captionTestId} className="shrink-0 text-small text-secondary">{caption}</p>}
            <span aria-hidden="true" data-testid="section-rule" className="min-w-4 flex-1 self-center border-t border-memories-paper" />
        </div>
    );
};
