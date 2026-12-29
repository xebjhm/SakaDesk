import { useAppStore } from '../store/appStore';
import { clientLog } from '../utils/clientLog';

type State = ReturnType<typeof useAppStore.getState>;

/** Choices that are one value. */
const SINGLE = [
    'serviceOrder', 'translationTargetLanguage', 'translationGlobalMessages', 'translationGlobalBlogs',
    'translationEnabled', 'transcriptionEnabled', 'goldenFingerActive',
] as const satisfies readonly (keyof State)[];
/** Choices with one value per service. */
const PER_SERVICE = ['featureOrders', 'blogSelectionModes'] as const satisfies readonly (keyof State)[];

/**
 * The saved favourites with the held ones added. Per service, each held id that the saved list
 * lacks goes after the saved ones; the saved ids keep their place and none is removed. `kept`
 * is the number of ids added.
 */
function addHeldFavorites(
    saved: State['favorites'], held: State['favorites'],
): { favorites: State['favorites']; kept: number } {
    const favorites = { ...saved };
    let kept = 0;
    for (const [service, ids] of Object.entries(held)) {
        const have = saved[service] ?? [];
        const extra = ids.filter((id) => !have.includes(id));
        if (extra.length === 0) continue;
        favorites[service] = [...have, ...extra];
        kept += extra.length;
    }
    return { favorites, kept };
}

/**
 * Call right before the store loads the saved bundle after a failed first read. Remembers what
 * the user chose meanwhile (a value that differs from the app's default) and returns a function
 * that puts it back over the loaded state; everything untouched keeps the saved value. Groups
 * picked and favourites clicked meanwhile are added to the saved ones, never replace them: no
 * saved favourite is removed, and one that is saved already is not added again. Favourites added
 * this way leave one `conv_hydrate_recovered` breadcrumb (`kind: 'favorites'`, `written`: how
 * many; never an id). Navigation and caches are not covered: there the saved value wins.
 */
export function keepHeldChoices(): () => void {
    const now = useAppStore.getState();
    const defaults = useAppStore.getInitialState();
    const singles = SINGLE.filter((key) => now[key] !== defaults[key]);
    const perService = PER_SERVICE.filter((key) => Object.keys(now[key]).length > 0);
    const picked = now.selectedServices;
    return () => {
        const loaded = useAppStore.getState();
        const added = picked.filter((service) => !loaded.selectedServices.includes(service));
        const { favorites, kept } = addHeldFavorites(loaded.favorites, now.favorites);
        if (singles.length + perService.length + added.length + kept === 0) return;
        useAppStore.setState({
            ...Object.fromEntries(singles.map((key) => [key, now[key]])),
            ...Object.fromEntries(perService.map((key) => [key, { ...loaded[key], ...now[key] }])),
            ...(added.length > 0 ? { selectedServices: [...loaded.selectedServices, ...added] } : {}),
            ...(kept > 0 ? { favorites } : {}),
        });
        if (kept > 0) clientLog('conv_hydrate_recovered', { kind: 'favorites', written: kept });
    };
}
