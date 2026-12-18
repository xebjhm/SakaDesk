/** Dev-only: one personal poster variant (`?view=design&personal=<variant>[&lang=…]`), no page chrome. */
import React, { useMemo } from 'react';
import { useTranslation } from '../../../../i18n';
import { groupScopeStyle } from '../../../../design/groupScope';
import { serviceGroupId } from '../../../../config/serviceGroup';
import { fitInput, fitPersonal } from './fitPersonal';
import { personalCopy } from './personalCopy';
import { PersonalPoster } from './PersonalPoster';
import { PERSONAL_VARIANTS, PERSONAL_VARIANT_SERVICE, type PersonalVariant } from './personalVariants';

export const PersonalGallery: React.FC<{ variant: PersonalVariant; serviceId: string }> = ({ variant, serviceId }) => {
    const { t, i18n } = useTranslation();
    const service = PERSONAL_VARIANT_SERVICE[variant] ?? serviceId;
    const data = useMemo(() => PERSONAL_VARIANTS[variant](), [variant]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const copy = useMemo(() => personalCopy(data, t, service), [data, t, service, i18n.language]);
    const fit = useMemo(() => fitPersonal(fitInput(copy)), [copy]);
    return (
        // Drawn in its own service's group scope (`together` is yodel's), as SlideGallery does.
        <div data-testid="recap-gallery-personal" data-personal-shot={variant} className="inline-block bg-sunken p-6" style={groupScopeStyle(serviceGroupId(service))}>
            <PersonalPoster data={data} copy={copy} fit={fit} serviceId={service} nickname="ゆき" />
        </div>
    );
};
