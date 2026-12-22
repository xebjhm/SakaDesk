/**
 * The poster style picker (posters spec §3.1): one pill per served style, in the served order,
 * as a labelled group; not drawn when one style is served. Held (`disabledReason`) while a save
 * runs or Watch again waits for the latest write.
 * The selected pill carries the group colour (state); its label reads like the page's layout group.
 */
import React, { useId } from 'react';
import { useTranslation } from '../../../../i18n';
import { Pill } from '../../../../design/primitives';
import type { RecapPosterStyle } from '../api';

const LABEL: Record<RecapPosterStyle, string> = {
    sentence: 'recap.poster.style.sentence',
    title_page: 'recap.poster.style.titlePage',
    year_map: 'recap.poster.style.yearMap',
    twelve_months: 'recap.poster.style.twelveMonths',
};

export const StylePicker: React.FC<{
    styles: readonly RecapPosterStyle[];
    value: RecapPosterStyle;
    onChange: (style: RecapPosterStyle) => void;
    disabledReason?: string;
}> = ({ styles, value, onChange, disabledReason }) => {
    const { t } = useTranslation();
    const labelId = useId();
    if (styles.length < 2) return null;
    return (
        <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2">
            <span id={labelId} className="text-small font-semibold text-primary">{t('recap.poster.styleLabel')}</span>
            <div className="flex flex-wrap gap-2">
                {styles.map((s) => (
                    <Pill key={s} selected={s === value} disabledReason={disabledReason} logTarget="poster_style" onClick={() => onChange(s)}>
                        {t(LABEL[s])}
                    </Pill>
                ))}
            </div>
        </div>
    );
};
