import React, { useId } from 'react';
import { cn } from '../../utils/classnames';
import { joinIds } from './joinIds';

/** The field look shared by Input and Select (level 3: pill); a multi-line field overrides its height and corners. */
export const FIELD_CLASS = cn(
    'h-10 w-full rounded-pill bg-sunken px-4 text-body text-primary placeholder:text-muted',
    'transition-shadow duration-fast ease-standard',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
    'disabled:opacity-50',
);

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
    ({ className, type = 'text', ...rest }, ref) => <input ref={ref} type={type} className={cn(FIELD_CLASS, className)} {...rest} />,
);
Input.displayName = 'Input';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
    ({ className, ...rest }, ref) => <select ref={ref} className={cn(FIELD_CLASS, 'pr-8', className)} {...rest} />,
);
Select.displayName = 'Select';

export interface TextareaProps extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'defaultValue' | 'children'> {
    /** Translated: the visible label, and the field's accessible name. */
    label: string;
    /** The text (controlled only: the count reads it). */
    value: string;
    /** Translated: a quiet line under the field. */
    hint?: string;
    /** Translated: what is wrong. Marks the field invalid and shows the line under it. */
    error?: string;
    /**
     * Turns the character count on (`12 / 4,000`), counted in code points, as Python's `len` does.
     * It never cuts or blocks the text (`maxLength` would, and counts an emoji as two): past the
     * limit the count turns to the danger text, and the caller says so with `error`.
     */
    countMax?: number;
    /** The part of `value` that the limit measures, when that is not all of it (a form that trims). */
    countedText?: string;
}

/**
 * A multi-line text field with its label, hint, error and optional character count, in the look
 * of `Input` with the `md` corners of a box. The lines under it describe the field, after a
 * caller's own `aria-describedby`: error, hint, count. None is a live region: a form that refuses
 * a submit moves focus to the field, which reads them. `className` and the ref go to the
 * `textarea`. The clear border takes the danger colour on an error, and is the field's edge in
 * forced colours, where its fill is gone.
 */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
    ({ label, value, hint, error, countMax, countedText = value, id, rows = 6, className, ...rest }, ref) => {
        const ownId = useId();
        const fieldId = id ?? ownId;
        const used = countMax === undefined ? 0 : Array.from(countedText).length;
        const over = countMax !== undefined && used > countMax;
        return (
            <div className="flex flex-col gap-1">
                <label htmlFor={fieldId} className="text-small font-semibold text-secondary">{label}</label>
                <textarea
                    {...rest}
                    ref={ref}
                    id={fieldId}
                    value={value}
                    rows={rows}
                    aria-invalid={error ? true : rest['aria-invalid']}
                    aria-describedby={joinIds(
                        rest['aria-describedby'],
                        error && `${fieldId}-error`,
                        hint && `${fieldId}-hint`,
                        countMax !== undefined && `${fieldId}-count`,
                    )}
                    className={cn(FIELD_CLASS, 'h-auto resize-y rounded-md border border-transparent py-3', error && 'border-semantic-danger', className)}
                />
                {error && <p id={`${fieldId}-error`} className="text-small text-semantic-danger">{error}</p>}
                {(hint || countMax !== undefined) && (
                    <div className="flex items-baseline justify-between gap-3 text-caption text-muted">
                        {hint && <span id={`${fieldId}-hint`}>{hint}</span>}
                        {countMax !== undefined && (
                            <span id={`${fieldId}-count`} className={cn('ml-auto shrink-0 tabular-nums', over && 'font-semibold text-semantic-danger')}>
                                {`${used.toLocaleString('en-US')} / ${countMax.toLocaleString('en-US')}`}
                            </span>
                        )}
                    </div>
                )}
            </div>
        );
    },
);
Textarea.displayName = 'Textarea';
