import { describe, it, expect, beforeEach } from 'vitest';
import { DERIVED_PREF_KEYS } from '../core/persistence/persisted';
import { MILESTONES_PREF } from '../features/messages/milestones';
import { useAppStore } from '../store/appStore';
import { FIRST_SYNC_PREF } from './firstSyncCelebration';
import { keepHeldChoices } from './heldChoices';

/** What loading the saved bundle does to the store. */
const load = () => useAppStore.setState({
    selectedServices: ['hinatazaka46', 'sakurazaka46'],
    activeService: 'hinatazaka46',
    translationEnabled: true,
    transcriptionEnabled: true,
    translationTargetLanguage: 'ja',
    blogSelectionModes: { hinatazaka46: 'favorite', sakurazaka46: 'favorite' },
});

describe('keepHeldChoices', () => {
    beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true));

    it('puts back what the user changed; untouched values keep the saved ones', () => {
        useAppStore.getState().setTranscriptionEnabled(false);
        useAppStore.getState().setBlogSelectionMode('hinatazaka46', 'all');
        const restore = keepHeldChoices();
        load();
        restore();
        const state = useAppStore.getState();
        expect(state.transcriptionEnabled).toBe(false);
        expect(state.translationEnabled).toBe(true);
        expect(state.translationTargetLanguage).toBe('ja');
        expect(state.blogSelectionModes).toEqual({ hinatazaka46: 'all', sakurazaka46: 'favorite' });
    });

    it('adds a group picked meanwhile to the saved groups, and leaves the open group alone', () => {
        useAppStore.getState().setSelectedServices(['nogizaka46', 'sakurazaka46']);
        useAppStore.getState().setActiveService('nogizaka46');
        const restore = keepHeldChoices();
        load();
        restore();
        expect(useAppStore.getState().selectedServices).toEqual(['hinatazaka46', 'sakurazaka46', 'nogizaka46']);
        expect(useAppStore.getState().activeService).toBe('hinatazaka46');
    });

    it('writes nothing when nothing was changed', () => {
        const restore = keepHeldChoices();
        load();
        const before = useAppStore.getState();
        restore();
        expect(useAppStore.getState()).toBe(before);
    });
});

// persisted.ts cannot import these from the features (an import cycle), so it names them itself.
it('the derived preference keys are the ones their owners write', () => {
    expect([...DERIVED_PREF_KEYS].sort()).toEqual(
        [useAppStore.persist.getOptions().name, MILESTONES_PREF, FIRST_SYNC_PREF].sort(),
    );
});
