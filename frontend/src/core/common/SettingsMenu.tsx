// frontend/src/core/common/SettingsMenu.tsx
import React, { useState, useRef } from 'react';
import { Settings, Bug, Compass, Info } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { IconButton, Menu, MenuItem, MenuSeparator } from '../../design/primitives';

interface SettingsMenuProps {
    onOpenSettings: () => void;
    onReportIssue: () => void;
    onOpenAbout: () => void;
    onStartTour: () => void;
}

export const SettingsMenu: React.FC<SettingsMenuProps> = ({
    onOpenSettings,
    onReportIssue,
    onOpenAbout,
    onStartTour,
}) => {
    const { t } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const close = () => setIsOpen(false);
    const run = (action: () => void) => { close(); action(); };

    return (
        <div className="relative">
            <IconButton
                ref={triggerRef}
                data-tour="settings"
                variant="soft"
                shape="circle"
                className="h-11 w-11"
                aria-label={t('common.settings')}
                title={t('common.settings')}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                icon={<Settings className="h-5 w-5" />}
                onClick={() => setIsOpen((o) => !o)}
            />
            {isOpen && (
                <Menu
                    aria-label={t('common.settings')}
                    onClose={close}
                    returnFocusRef={triggerRef}
                    ignoreRefs={[triggerRef]}
                    className="absolute bottom-0 left-full ml-2 w-48"
                >
                    <MenuItem icon={<Settings className="h-4 w-4" />} onClick={() => run(onOpenSettings)}>{t('common.settings')}</MenuItem>
                    <MenuItem icon={<Bug className="h-4 w-4" />} onClick={() => run(onReportIssue)}>{t('reportFlow.menu')}</MenuItem>
                    <MenuItem icon={<Compass className="h-4 w-4" />} onClick={() => run(onStartTour)}>{t('tour.menu')}</MenuItem>
                    <MenuSeparator />
                    <MenuItem icon={<Info className="h-4 w-4" />} onClick={() => run(onOpenAbout)}>{t('common.about')}</MenuItem>
                </Menu>
            )}
        </div>
    );
};
