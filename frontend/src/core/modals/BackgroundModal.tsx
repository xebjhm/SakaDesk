import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Upload, Trash2, Palette, Image } from 'lucide-react';
import { cn } from '../../utils/classnames';
import { Modal, Button } from '../../design/primitives';
import type { BaseModalProps } from '../../types/modal';
import type { BackgroundSettings } from '../../types';
import { DEFAULT_BACKGROUND, loadBackgroundSettings, saveBackgroundSettings } from '../../utils';
import { UI_CONSTANTS } from '../../config/uiConstants';
import { useTranslation } from '../../i18n';
import { persisted } from '../persistence/persisted';
import { logDialogLoad } from '../../design/dialog/dialogLog';
import { clientLog } from '../../utils/clientLog';

/** The opacity slider saves once it has been still for this long (ms): the settings hold the whole image. */
const OPACITY_SAVE_DELAY_MS = 400;

/** The browser refuses a request that must outlive the page when its body is larger than this (bytes). */
const KEEPALIVE_MAX_BYTES = 64 * 1024;

interface BackgroundModalProps extends BaseModalProps {
    conversationPath: string;
    onSettingsChange: (settings: BackgroundSettings) => void;
}

export const BackgroundModal: React.FC<BackgroundModalProps> = ({
    isOpen,
    onClose,
    conversationPath,
    onSettingsChange,
}) => {
    const { t } = useTranslation();

    const [settings, setSettings] = useState<BackgroundSettings>(DEFAULT_BACKGROUND);
    const [preview, setPreview] = useState<string | null>(null);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // The upload whose failed write may still be told: a later choice, another room or closing ends it.
    const uploadIdRef = useRef(0);

    // A rejected upload's message belongs to that visit: clear it when the dialog closes.
    useEffect(() => {
        if (!isOpen) setUploadError(null);
        return () => { uploadIdRef.current += 1; };
    }, [isOpen, conversationPath]);

    // Load settings from localStorage on open
    useEffect(() => {
        if (isOpen && conversationPath) {
            const loaded = loadBackgroundSettings(conversationPath);
            setSettings(loaded);
            setPreview(loaded.imageData || null);
        }
    }, [isOpen, conversationPath]);

    // An opacity change not saved yet, with the room it belongs to.
    const pendingSaveRef = useRef<{ path: string; settings: BackgroundSettings } | null>(null);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dropPendingSave = useCallback(() => {
        if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        pendingSaveRef.current = null;
    }, []);
    const flushPendingSave = useCallback(() => {
        const pending = pendingSaveRef.current;
        dropPendingSave();
        if (pending) void saveBackgroundSettings(pending.path, pending.settings);
    }, [dropPendingSave]);
    // Closing, a room change and unmounting save at once (cleanups run before the load effect reads).
    useEffect(() => flushPendingSave, [isOpen, conversationPath, flushPendingSave]);
    // Closing the app within the delay: hand the waiting value to a request that outlives the page.
    useEffect(() => {
        const onPageHide = () => {
            const pending = pendingSaveRef.current;
            if (!pending) return;
            dropPendingSave();
            const patch = { value: JSON.stringify(pending.settings) };
            const size = new Blob([JSON.stringify(patch)]).size;
            if (size > KEEPALIVE_MAX_BYTES) {
                // The settings hold a large picture: only a plain request is left, and closing may cut it off.
                clientLog('conv_write_failed', { kind: 'background', phase: 'hide', reason: 'too_large', size });
                void saveBackgroundSettings(pending.path, pending.settings);
                return;
            }
            persisted.setConvBeacon(`bg_settings_${pending.path}`, patch);
        };
        window.addEventListener('pagehide', onPageHide);
        return () => window.removeEventListener('pagehide', onPageHide);
    }, [dropPendingSave]);

    /** Shows and saves `newSettings`; resolves to whether they were stored. */
    const persistSettings = (newSettings: BackgroundSettings): Promise<boolean> => {
        // This save replaces the waiting one of the same room.
        if (pendingSaveRef.current?.path === conversationPath) dropPendingSave();
        setSettings(newSettings);
        const stored = saveBackgroundSettings(conversationPath, newSettings);
        onSettingsChange(newSettings);
        return stored;
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        setUploadError(null);
        const file = e.target.files?.[0];
        // Picking the same file again must fire a change too (trying again after a failure).
        e.target.value = '';
        if (!file) {
            logDialogLoad('background_upload', 'cancelled'); // the picker was dismissed
            return;
        }

        // Check file size
        if (file.size > UI_CONSTANTS.limits.maxImageSizeBytes) {
            setUploadError(t('background.imageTooLarge'));
            logDialogLoad('background_upload', 'skipped', undefined, 'too_large');
            return;
        }

        // Check file type
        if (!file.type.startsWith('image/')) {
            setUploadError(t('background.selectImageFile'));
            logDialogLoad('background_upload', 'skipped', undefined, 'not_image');
            return;
        }

        const uploadId = ++uploadIdRef.current;
        const reader = new FileReader();
        reader.onerror = () => {
            setUploadError(t('background.uploadFailed'));
            logDialogLoad('background_upload', 'error');
        };
        reader.onload = async () => {
            const base64 = reader.result as string;
            setPreview(base64);
            const stored = await persistSettings({
                ...settings,
                type: 'image',
                imageData: base64,
            });
            if (stored === false) {
                logDialogLoad('background_upload', 'error', undefined, 'not_stored');
                if (uploadId === uploadIdRef.current) setUploadError(t('background.uploadFailed'));
            } else {
                logDialogLoad('background_upload', 'ok');
            }
        };
        reader.readAsDataURL(file);
    };

    const handleColorSelect = (color: string) => {
        uploadIdRef.current += 1;
        void persistSettings({
            ...settings,
            type: 'color',
            color,
            imageData: undefined,
        });
        setPreview(null);
    };

    const handleOpacityChange = (opacity: number) => {
        // The preview and the chat follow every step; the save waits until the slider rests.
        const newSettings = { ...settings, opacity };
        setSettings(newSettings);
        onSettingsChange(newSettings);
        dropPendingSave();
        pendingSaveRef.current = { path: conversationPath, settings: newSettings };
        saveTimerRef.current = setTimeout(flushPendingSave, OPACITY_SAVE_DELAY_MS);
    };

    const handleReset = () => {
        uploadIdRef.current += 1;
        dropPendingSave();
        setSettings(DEFAULT_BACKGROUND);
        setPreview(null);
        persisted.setConv(`bg_settings_${conversationPath}`, { value: null });
        onSettingsChange(DEFAULT_BACKGROUND);
    };

    return (
        <Modal
            isOpen={isOpen}
            onClose={onClose}
            title={t('background.title')}
            icon={<Palette />}
            closeLabel={t('common.close')}
            logId="background"
            className="max-w-md"
            bodyClassName="flex flex-col gap-6"
            footer={
                <>
                    <Button variant="ghost" className="mr-auto" onClick={handleReset}>
                        <Trash2 className="h-4 w-4" />
                        {t('background.resetToDefault')}
                    </Button>
                    <Button variant="primary" onClick={onClose}>{t('common.done')}</Button>
                </>
            }
        >
            {/* Preview: the user's chosen colour or image is data (spec decision 26). */}
            <div
                data-testid="background-preview"
                className="relative flex h-32 w-full items-center justify-center overflow-hidden rounded-card shadow-card"
            >
                {/* The fill carries the opacity setting; the label sits above it so it is never dimmed. */}
                <div
                    data-testid="background-preview-fill"
                    className="absolute inset-0"
                    style={{
                        backgroundColor: settings.type === 'color' ? settings.color : DEFAULT_BACKGROUND.color,
                        backgroundImage: preview ? `url(${preview})` : 'none',
                        backgroundSize: 'cover',
                        backgroundPosition: 'center',
                        opacity: settings.opacity / 100,
                    }}
                />
                {!preview && settings.type === 'default' && <span className="relative text-small text-secondary">{t('common.preview')}</span>}
            </div>

            <section className="flex flex-col gap-2">
                <h3 className="flex items-center gap-2 text-small font-semibold text-secondary">
                    <Image className="h-4 w-4" />
                    {t('background.customImage')}
                </h3>
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
                <Button variant="secondary" className="border-2 border-dashed" onClick={() => fileInputRef.current?.click()}>
                    <Upload className="h-4 w-4" />
                    {t('background.uploadImage')}
                </Button>
                <p className="text-caption text-muted">{t('background.uploadHint')}</p>
                {uploadError && <p role="alert" className="text-small text-status-danger">{uploadError}</p>}
            </section>

            <section className="flex flex-col gap-2">
                <h3 className="flex items-center gap-2 text-small font-semibold text-secondary">
                    <Palette className="h-4 w-4" />
                    {t('background.solidColor')}
                </h3>
                <div className="flex flex-wrap gap-2">
                    {UI_CONSTANTS.backgroundPresets.map((color) => {
                        const isSelected = settings.type === 'color' && settings.color === color;
                        return (
                            <button
                                key={color}
                                type="button"
                                onClick={() => handleColorSelect(color)}
                                aria-pressed={isSelected}
                                title={color}
                                className={cn(
                                    'h-10 w-10 rounded-card shadow-pill transition-shadow duration-fast ease-standard',
                                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                                    isSelected && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
                                )}
                                style={{ backgroundColor: color }}
                            />
                        );
                    })}
                </div>
            </section>

            <section className="flex flex-col gap-2">
                <label htmlFor="bg-opacity" className="text-small font-semibold text-secondary">
                    {t('background.opacity', { value: settings.opacity })}
                </label>
                <input
                    id="bg-opacity"
                    type="range"
                    min="20"
                    max="100"
                    value={settings.opacity}
                    onChange={(e) => handleOpacityChange(Number(e.target.value))}
                    className="w-full cursor-pointer accent-accent"
                />
                <div className="flex justify-between text-caption text-muted">
                    <span>20%</span>
                    <span>100%</span>
                </div>
            </section>
        </Modal>
    );
};
