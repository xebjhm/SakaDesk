import { useAppStore } from '../store/appStore';

type State = ReturnType<typeof useAppStore.getState>;

/** Choices that are one value. */
const SINGLE = [
    'serviceOrder', 'translationTargetLanguage', 'translationGlobalMessages', 'translationGlobalBlogs',
    'translationEnabled', 'transcriptionEnabled', 'goldenFingerActive',
] as const satisfies readonly (keyof State)[];
/** Choices with one value per service. */
const PER_SERVICE = ['featureOrders', 'blogSelectionModes'] as const satisfies readonly (keyof State)[];

/**
 * Call right before the store loads the saved bundle after a failed first read. Remembers what
 * the user chose meanwhile (a value that differs from the app's default) and returns a function
 * that puts it back over the loaded state; everything untouched keeps the saved value. Groups
 * picked meanwhile are added to the saved ones, never replace them. Navigation, caches and the
 * favourites are not covered: there the saved value wins.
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
        if (singles.length + perService.length + added.length === 0) return;
        useAppStore.setState({
            ...Object.fromEntries(singles.map((key) => [key, now[key]])),
            ...Object.fromEntries(perService.map((key) => [key, { ...loaded[key], ...now[key] }])),
            ...(added.length > 0 ? { selectedServices: [...loaded.selectedServices, ...added] } : {}),
        });
    };
}
