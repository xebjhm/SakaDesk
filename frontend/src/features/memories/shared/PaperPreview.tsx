import React from 'react';
import { Figure, Skeleton } from '../../../design/primitives';
import { useTranslation } from '../../../i18n';
import { MemberPane } from './MemberPane';
import { MonthHeading } from './MonthHeading';
import { PageHeader } from './PageHeader';
import { PaperGround } from './PaperGround';
import { PaperTile } from './PaperTile';
import { PhotoCard } from './PhotoCard';
import { SectionHeading } from './SectionHeading';
import { TextTabs } from './TextTabs';

const noop = () => {};

/**
 * The Memories paper pieces on the design page (dev only, invented data): the ground with its wash,
 * the page header, the headings, three of the four figure sizes (`lg`, `md`, `sm`; and the night
 * ink), tiles, photo cards,
 * text tabs and the rail member pane. DESIGN_SYSTEM "Memories paper".
 */
export const PaperPreview: React.FC = () => {
    const { t } = useTranslation();
    const [tab, setTab] = React.useState('binder');
    const phrase = t('memories.home.countAlbum', { count: 14227 });
    return (
        <PaperGround data-testid="paper-preview" className="flex flex-col gap-4 rounded-card p-4">
            <PageHeader service="hinatazaka46" title={t('memories.album.title')} onBack={noop} />
            <SectionHeading title={t('memories.memoir.title')} caption={t('memories.album.title')} />
            <MonthHeading month="2026-11" count={412} />
            <div className="flex flex-wrap items-end gap-6">
                <Figure value={14227} phrase={phrase} size="lg" />
                <Figure value={14227} phrase={phrase} size="md" />
                <Figure value={14227} phrase={phrase} size="sm" />
                <div className="rounded-card bg-memories-night p-3">
                    <Figure value={14227} phrase={phrase} size="sm" tone="night" />
                </div>
            </div>
            <div className="flex flex-wrap gap-4">
                <PaperTile className="p-4 text-body text-primary">{t('memories.memoir.title')}</PaperTile>
                <PaperTile locked className="p-4 text-body text-secondary">{t('memories.memoir.title')}</PaperTile>
                <PhotoCard index={0}><Skeleton shape="block" className="h-24 w-20" /></PhotoCard>
                <PhotoCard index={1}><Skeleton shape="block" className="h-24 w-20" /></PhotoCard>
            </div>
            <TextTabs
                label={t('memories.memoir.title')}
                tabs={[{ id: 'binder', label: t('memories.memoir.tabBinder') }, { id: 'timeline', label: t('memories.memoir.tabTimeline') }]}
                selected={tab}
                onSelect={setTab}
            />
            <MemberPane
                variant="rail"
                className="w-60"
                items={[
                    { key: 'a', name: '空野 ひかり', oshi: true, trailing: '35 / 43' },
                    { key: 'b', name: '海辺 しずく', trailing: '12 / 43' },
                ]}
                selectedKey="a"
                onSelect={noop}
            />
        </PaperGround>
    );
};
