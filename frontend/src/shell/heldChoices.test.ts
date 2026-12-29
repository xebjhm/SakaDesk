import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DERIVED_PREF_KEYS } from '../core/persistence/persisted';
import { MILESTONES_PREF } from '../features/messages/milestones';
import { useAppStore } from '../store/appStore';
import { clientLog } from '../utils/clientLog';
import { FIRST_SYNC_PREF } from './firstSyncCelebration';
import { keepHeldChoices } from './heldChoices';

vi.mock('../utils/clientLog', async (orig) => ({ ...(await orig<typeof import('../utils/clientLog')>()), clientLog: vi.fn() }));

/** What loading the saved bundle does to the store. */
const load = () => useAppStore.setState({
    selectedServices: ['hinatazaka46', 'sakurazaka46'],
    activeService: 'hinatazaka46',
    translationEnabled: true,
    transcriptionEnabled: true,
    translationTargetLanguage: 'ja',
    blogSelectionModes: { hinatazaka46: 'favorite', sakurazaka46: 'favorite' },
});

/** The favourites of the saved bundle. */
const SAVED_FAVORITES = { hinatazaka46: ['架空 花🌸', '架空 海'], sakurazaka46: ['架空 星'] };
/** What loading a saved bundle that holds favourites does to the store. */
const loadWithFavorites = () => {
    load();
    useAppStore.setState({ favorites: SAVED_FAVORITES });
};

describe('keepHeldChoices', () => {
    beforeEach(() => {
        useAppStore.setState(useAppStore.getInitialState(), true);
        vi.mocked(clientLog).mockClear();
    });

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

    it('adds the favourites clicked meanwhile to the saved ones of their service, after them', () => {
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 空');
        useAppStore.getState().toggleFavorite('nogizaka46', '架空 月🌙');
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 風');
        const restore = keepHeldChoices();
        loadWithFavorites();
        restore();
        const { favorites } = useAppStore.getState();
        expect(favorites).toEqual({
            hinatazaka46: ['架空 花🌸', '架空 海', '架空 空', '架空 風'],
            sakurazaka46: ['架空 星'],
            nogizaka46: ['架空 月🌙'],
        });
        // A service without a click keeps the loaded list itself.
        expect(favorites.sakurazaka46).toBe(SAVED_FAVORITES.sakurazaka46);
    });

    it('adds a favourite that is saved already only once, and removes no saved one', () => {
        // Saved already; clicked because it did not look like a favourite while the read failed.
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 海');
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 空');
        // Clicked on and off again: not held.
        useAppStore.getState().toggleFavorite('sakurazaka46', '架空 星');
        useAppStore.getState().toggleFavorite('sakurazaka46', '架空 星');
        const restore = keepHeldChoices();
        loadWithFavorites();
        restore();
        expect(useAppStore.getState().favorites).toEqual({
            hinatazaka46: ['架空 花🌸', '架空 海', '架空 空'],
            sakurazaka46: ['架空 星'],
        });
    });

    it('leaves one breadcrumb with the number of favourites kept, and no id', () => {
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 海');
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 空');
        useAppStore.getState().toggleFavorite('nogizaka46', '架空 月🌙');
        const restore = keepHeldChoices();
        loadWithFavorites();
        restore();
        expect(vi.mocked(clientLog).mock.calls).toEqual([
            ['conv_hydrate_recovered', { kind: 'favorites', written: 2 }],
        ]);
    });

    it('writes and logs nothing when every clicked favourite is saved already', () => {
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 花🌸');
        const restore = keepHeldChoices();
        loadWithFavorites();
        const before = useAppStore.getState();
        restore();
        expect(useAppStore.getState()).toBe(before);
        expect(clientLog).not.toHaveBeenCalled();
    });

    it('writes and logs nothing when no saved bundle was loaded: the clicked ones are in the store', () => {
        useAppStore.getState().toggleFavorite('hinatazaka46', '架空 空');
        const restore = keepHeldChoices();
        const before = useAppStore.getState();
        restore();
        expect(useAppStore.getState()).toBe(before);
        expect(before.favorites).toEqual({ hinatazaka46: ['架空 空'] });
        expect(clientLog).not.toHaveBeenCalled();
    });
});

// persisted.ts cannot import these from the features (an import cycle), so it names them itself.
it('the derived preference keys are the ones their owners write', () => {
    expect([...DERIVED_PREF_KEYS].sort()).toEqual(
        [useAppStore.persist.getOptions().name, MILESTONES_PREF, FIRST_SYNC_PREF].sort(),
    );
});
