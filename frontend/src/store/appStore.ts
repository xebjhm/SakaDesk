/**
 * Global application state store using Zustand with persistence.
 *
 * Manages:
 * - Selected services (user's subscribed idol groups)
 * - Active service and feature navigation
 * - Member favorites per service
 * - Blog selection mode preferences
 * - Conversation selection memory
 *
 * All state is persisted to the backend app-state store (via the `persisted`
 * layer) under the pref key 'sakadesk-app-state', so it survives a dev-server
 * port shift. Hydration is explicit (skipHydration: true) — see App.tsx's
 * startup effect, which calls useAppStore.persist.rehydrate() after the
 * backend prefs cache has been hydrated + migrated.
 *
 * @example
 * ```tsx
 * function ServiceSwitcher() {
 *   const { activeService, setActiveService, selectedServices } = useAppStore();
 *
 *   return (
 *     <div>
 *       {selectedServices.map(service => (
 *         <button
 *           key={service}
 *           onClick={() => setActiveService(service)}
 *           className={service === activeService ? 'active' : ''}
 *         >
 *           {service}
 *         </button>
 *       ))}
 *     </div>
 *   );
 * }
 * ```
 *
 * @module appStore
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { DEFAULT_SERVICE_ORDER } from '../data/services';
import { persisted } from '../core/persistence/persisted';
import type { RecentPost } from '../types';
import type { MemoriesRoute } from '../features/memories/MemoriesFeature';
import { forgetListSnapshots } from '../features/messages/listSnapshotStore';

/** Available feature tabs within a service. */
export type FeatureId = 'messages' | 'blogs' | 'news' | 'fanclub' | 'ai' | 'memories';

/** Blog filtering mode: show all members or only favorites. */
export type BlogSelectionMode = 'all' | 'favorite';

/**
 * Global application state interface.
 *
 * Organized into logical groups:
 * - Service selection and navigation
 * - Feature management
 * - User preferences (favorites, modes)
 * - UI state persistence (conversations)
 */
interface AppState {
    // ─── Service Selection ───────────────────────────────────────────────────

    /** List of service IDs the user has subscribed to (e.g., 'hinatazaka46'). */
    selectedServices: string[];
    /** Add a service to the user's subscription list. */
    addSelectedService: (serviceId: string) => void;
    /** Remove a service and switch active if needed. */
    removeSelectedService: (serviceId: string) => void;
    /** Replace the entire subscription list. */
    setSelectedServices: (services: string[]) => void;

    // ─── Active Navigation ───────────────────────────────────────────────────

    /** Currently active service ID being viewed. */
    activeService: string | null;
    /** Switch to viewing a different service. */
    setActiveService: (service: string) => void;

    // ─── Feature Selection ───────────────────────────────────────────────────

    /** Active feature tab per service (e.g., messages, blogs). */
    activeFeatures: Record<string, FeatureId>;
    /** Set active feature for a service. */
    setActiveFeature: (service: string, feature: FeatureId) => void;
    /** Get active feature for a service (defaults to 'messages'). */
    getActiveFeature: (service: string) => FeatureId;

    // ─── Blog View State ─────────────────────────────────────────────────────

    /** Counter that increments to trigger blog view reset. */
    blogViewResetCounter: number;
    /** Trigger a blog view reset (e.g., when clicking blog icon). */
    triggerBlogViewReset: () => void;

    // ─── Service Order ─────────────────────────────────────────────────────

    /** Global service display order (all service IDs). Reorderable via ServiceRail drag. */
    serviceOrder: string[];
    /** Replace the service display order. */
    setServiceOrder: (order: string[]) => void;
    /** Get the service display order (appends any missing services from defaults). */
    getServiceOrder: () => string[];

    // ─── Feature Order ───────────────────────────────────────────────────────

    /** Custom feature tab order per service (for drag reordering). */
    featureOrders: Record<string, FeatureId[]>;
    /** Set custom feature order for a service. */
    setFeatureOrder: (service: string, order: FeatureId[]) => void;
    /** Get feature order for a service (defaults to standard order). */
    getFeatureOrder: (service: string) => FeatureId[];

    // ─── Member Favorites ────────────────────────────────────────────────────

    /** Favorite member IDs per service. */
    favorites: Record<string, string[]>;
    /** Toggle a member's favorite status. */
    toggleFavorite: (serviceId: string, memberId: string) => void;
    /** Get all favorite member IDs for a service. */
    getFavorites: (serviceId: string) => string[];
    /** Check if a member is favorited. */
    isFavorite: (serviceId: string, memberId: string) => boolean;

    // ─── Blog Selection Mode ─────────────────────────────────────────────────

    /** Blog filtering mode per service ('all' or 'favorite'). */
    blogSelectionModes: Record<string, BlogSelectionMode>;
    /** Set blog selection mode for a service. */
    setBlogSelectionMode: (serviceId: string, mode: BlogSelectionMode) => void;
    /** Get blog selection mode (defaults to 'all'). */
    getBlogSelectionMode: (serviceId: string) => BlogSelectionMode;

    // ─── Blog Recent Posts Cache ──────────────────────────────────────────
    /** Cached recent posts per service for instant display. */
    blogRecentPostsCache: Record<string, RecentPost[]>;
    /** Update cached recent posts for a service. */
    setBlogRecentPosts: (serviceId: string, posts: RecentPost[]) => void;
    /** Get cached recent posts for a service. */
    getBlogRecentPosts: (serviceId: string) => RecentPost[];

    // ─── Conversation Memory ─────────────────────────────────────────────────

    /** Last selected conversation per service (restored on return). */
    selectedConversations: Record<string, { path: string; name: string; isGroupChat: boolean } | null>;
    /** Remember the selected conversation for a service. */
    setSelectedConversation: (serviceId: string, conversation: { path: string; name: string; isGroupChat: boolean } | null) => void;
    /** Get the last selected conversation for a service. */
    getSelectedConversation: (serviceId: string) => { path: string; name: string; isGroupChat: boolean } | null;

    // ─── Search Navigation ────────────────────────────────────────────────────

    /** Counter bumped to trigger conversation navigation from search (non-persisted). */
    conversationNavCounter: number;
    /** Trigger programmatic navigation to a conversation (e.g., from search results). */
    triggerConversationNavigation: () => void;

    /**
     * The room (chat path) a jump opened to show an older message, until the chat has seen it
     * (non-persisted): the incoming call does not ring for the voice waiting there.
     */
    quietChatPath: string | null;
    setQuietChatPath: (path: string | null) => void;

    /** Target message ID to scroll to after navigation (non-persisted). */
    targetMessageId: number | null;
    /** Set the target message to scroll to. */
    setTargetMessageId: (id: number | null) => void;

    /** Target sent letter to scroll to after navigation (non-persisted); the letter's row, as `targetMessageId` is a message's. */
    targetLetterId: number | null;
    /** Set the sent letter to scroll to. */
    setTargetLetterId: (id: number | null) => void;

    // ─── Memories Deep Link ──────────────────────────────────────────────────

    /**
     * A Memories page to open (a notification click; non-persisted). `nonce` grows with every
     * link, so a second click to the same page is still a new link. Consumed by MemoriesFeature.
     */
    memoriesDeepLink: { service: string; route: MemoriesRoute; nonce: number } | null;
    /** Store a deep link, show the service's Memories feature and switch service when it differs. */
    openMemoriesAt: (service: string, route: MemoriesRoute) => void;
    /** Clear the deep link, only when it is still the one with this nonce. */
    clearMemoriesDeepLink: (nonce: number) => void;

    // ─── Blog Search Navigation ──────────────────────────────────────────────

    /** Target blog to open from search results (non-persisted). */
    targetBlog: { blogId: string; service: string; memberId: number; searchQuery: string; matchedTerms?: string[]; readingTerms?: string[] } | null;
    /** Set the target blog to open from search navigation. */
    setTargetBlog: (target: { blogId: string; service: string; memberId: number; searchQuery: string; matchedTerms?: string[]; readingTerms?: string[] } | null) => void;

    // ─── Fresh Service Prompt ────────────────────────────────────────────────

    /** Service ID that was just added (non-persisted), triggers login prompt. */
    freshlyAddedService: string | null;
    /** Set the freshly added service (triggers login prompt in App.tsx). */
    setFreshlyAddedService: (service: string | null) => void;

    // ─── Initial Sync Tracking ─────────────────────────────────────────────

    /** Services currently undergoing their first sync after being added (non-persisted). */
    initialSyncServices: Record<string, true>;
    /** Mark a service as undergoing initial sync. */
    addInitialSyncService: (serviceId: string) => void;
    /** Remove a service from initial sync tracking. */
    removeInitialSyncService: (serviceId: string) => void;

    // ─── Golden Finger (Hidden Feature) ────────────────────────────────────
    /** Secret download mode activated via easter egg. */
    goldenFingerActive: boolean;
    /** Toggle golden finger mode. */
    setGoldenFingerActive: (active: boolean) => void;

    // ─── Translation ──────────────────────────────────────────────────────
    /** Target language for translations (defaults to UI language). */
    translationTargetLanguage: string | null;
    /** Set target language for translations. */
    setTranslationTargetLanguage: (lang: string | null) => void;
    /** Global translation toggle for messages. */
    translationGlobalMessages: boolean;
    /** Global translation toggle for blogs. */
    translationGlobalBlogs: boolean;
    /** Set global translation toggle for messages. */
    setTranslationGlobalMessages: (enabled: boolean) => void;
    /** Set global translation toggle for blogs. */
    setTranslationGlobalBlogs: (enabled: boolean) => void;

    // ─── Feature Toggles ──────────────────────────────────────────────────
    /** Top-level toggle: enable/disable the translation feature. */
    translationEnabled: boolean;
    /** Set the top-level translation feature toggle. */
    setTranslationEnabled: (enabled: boolean) => void;
    /** Top-level toggle: enable/disable the transcription feature. */
    transcriptionEnabled: boolean;
    /** Set the top-level transcription feature toggle. */
    setTranscriptionEnabled: (enabled: boolean) => void;
}

/** Default feature tab order when no custom order is set. */
const DEFAULT_FEATURE_ORDER: FeatureId[] = ['messages', 'blogs', 'news', 'fanclub', 'ai'];

// Backs the persist middleware with the backend-synced `persisted` prefs
// cache instead of localStorage, so the bundle survives a port shift (the
// backend db is keyed by machine, not by origin/port). `getPref`/`setPref`
// are synchronous reads/writes against a cache hydrated at startup — see
// core/persistence/persisted.ts. The whole serialized bundle is stored
// under one pref key (this store's persist `name`).
// Flipped true once the store has EXPLICITLY hydrated from the backend prefs
// cache (App.tsx calls useAppStore.persist.rehydrate() after the cache loads;
// set via onRehydrateStorage below). Until then, persist writes are suppressed.
let hasHydratedFromBackend = false;

// The last Memories deep-link nonce handed out; kept outside the store so a cleared link's
// nonce is never reused (a stale clear can then never drop a newer link).
let memoriesLinkNonce = 0;

type MemoriesDeepLink = AppState['memoriesDeepLink'];
/** The deep link, or null when its service is no longer selected (it could never be opened). */
const linkStillSelected = (link: MemoriesDeepLink, services: string[]): MemoriesDeepLink =>
    link && services.includes(link.service) ? link : null;

const backendStateStorage = {
    getItem: (name: string): string | null => persisted.getPref<string | null>(name, null),
    setItem: (name: string, value: string): void => {
        // Gate: do not persist before hydration. zustand's persist writes on EVERY
        // set(), including pre-hydration writes such as an auth-driven
        // setActiveService() that fires before the rehydrate chain finishes.
        // Persisting then would overwrite the stored bundle with partialized
        // defaults, and the debounced flush would PATCH those defaults into
        // app_state.db — silently resetting the user's services/favorites/etc.
        // (SD-FE-STATE-01, code review 2026-07-07).
        if (!hasHydratedFromBackend) return;
        persisted.setPref(name, value);
    },
    removeItem: (name: string): void => { persisted.setPref(name, null); },
};

/**
 * Zustand store hook for global application state.
 *
 * State is persisted to the backend app-state store and restored explicitly
 * via `useAppStore.persist.rehydrate()` during App.tsx's startup effect (see
 * skipHydration above). Use selectors for optimal re-render performance.
 *
 * @example
 * ```tsx
 * // Good: Select only what you need
 * const activeService = useAppStore(state => state.activeService);
 *
 * // Avoid: Selecting entire store causes re-renders on any change
 * const store = useAppStore();
 * ```
 */
export const useAppStore = create<AppState>()(
    persist(
        (set, get) => ({
            // Selected services
            selectedServices: [],
            addSelectedService: (serviceId) =>
                set((state) => ({
                    selectedServices: state.selectedServices.includes(serviceId)
                        ? state.selectedServices
                        : [...state.selectedServices, serviceId],
                })),
            removeSelectedService: (serviceId) =>
                set((state) => {
                    // The removed service's rooms must not reappear as list snapshots (W3).
                    forgetListSnapshots();
                    const newSelected = state.selectedServices.filter((id) => id !== serviceId);
                    // If removing the active service, switch to first remaining or null
                    const newActiveService =
                        state.activeService === serviceId
                            ? newSelected[0] || null
                            : state.activeService;
                    return {
                        selectedServices: newSelected,
                        activeService: newActiveService,
                        memoriesDeepLink: linkStillSelected(state.memoriesDeepLink, newSelected),
                    };
                }),
            setSelectedServices: (services) =>
                set((state) => ({
                    selectedServices: services,
                    memoriesDeepLink: linkStillSelected(state.memoriesDeepLink, services),
                })),

            activeService: null,
            setActiveService: (service) => set({ activeService: service }),

            activeFeatures: {},
            setActiveFeature: (service, feature) =>
                set((state) => ({
                    activeFeatures: { ...state.activeFeatures, [service]: feature },
                })),
            getActiveFeature: (service) => get().activeFeatures[service] || 'messages',

            blogViewResetCounter: 0,
            triggerBlogViewReset: () =>
                set((state) => ({ blogViewResetCounter: state.blogViewResetCounter + 1 })),

            serviceOrder: DEFAULT_SERVICE_ORDER,
            setServiceOrder: (order) => set({ serviceOrder: order }),
            getServiceOrder: () => {
                const stored = get().serviceOrder;
                // Append any services missing from the stored order
                const missing = DEFAULT_SERVICE_ORDER.filter((id) => !stored.includes(id));
                return missing.length > 0 ? [...stored, ...missing] : stored;
            },

            featureOrders: {},
            setFeatureOrder: (service, order) =>
                set((state) => ({
                    featureOrders: { ...state.featureOrders, [service]: order },
                })),
            getFeatureOrder: (service) => get().featureOrders[service] || DEFAULT_FEATURE_ORDER,

            favorites: {},
            toggleFavorite: (serviceId, memberId) =>
                set((state) => {
                    const current = state.favorites[serviceId] || [];
                    const newFavorites = current.includes(memberId)
                        ? current.filter((id) => id !== memberId)
                        : [...current, memberId];
                    return {
                        favorites: { ...state.favorites, [serviceId]: newFavorites },
                    };
                }),
            getFavorites: (serviceId) => get().favorites[serviceId] || [],
            isFavorite: (serviceId, memberId) =>
                (get().favorites[serviceId] || []).includes(memberId),

            blogSelectionModes: {},
            setBlogSelectionMode: (serviceId, mode) =>
                set((state) => ({
                    blogSelectionModes: { ...state.blogSelectionModes, [serviceId]: mode },
                })),
            getBlogSelectionMode: (serviceId) => get().blogSelectionModes[serviceId] || 'all',

            blogRecentPostsCache: {},
            setBlogRecentPosts: (serviceId, posts) =>
                set((state) => ({
                    blogRecentPostsCache: { ...state.blogRecentPostsCache, [serviceId]: posts },
                })),
            getBlogRecentPosts: (serviceId) => get().blogRecentPostsCache[serviceId] || [],

            selectedConversations: {},
            setSelectedConversation: (serviceId, conversation) =>
                set((state) => ({
                    selectedConversations: { ...state.selectedConversations, [serviceId]: conversation },
                })),
            getSelectedConversation: (serviceId) => get().selectedConversations[serviceId] || null,

            conversationNavCounter: 0,
            triggerConversationNavigation: () =>
                set((state) => ({ conversationNavCounter: state.conversationNavCounter + 1 })),

            quietChatPath: null,
            setQuietChatPath: (path) => set({ quietChatPath: path }),

            targetMessageId: null,
            setTargetMessageId: (id) => set({ targetMessageId: id }),

            targetLetterId: null,
            setTargetLetterId: (id) => set({ targetLetterId: id }),

            memoriesDeepLink: null,
            openMemoriesAt: (service, route) => {
                memoriesLinkNonce += 1;
                const nonce = memoriesLinkNonce;
                set({ memoriesDeepLink: { service, route, nonce } });
                get().setActiveFeature(service, 'memories');
                if (get().activeService !== service) get().setActiveService(service);
            },
            clearMemoriesDeepLink: (nonce) => {
                if (get().memoriesDeepLink?.nonce === nonce) set({ memoriesDeepLink: null });
            },

            targetBlog: null,
            setTargetBlog: (target) => set({ targetBlog: target }),

            freshlyAddedService: null,
            setFreshlyAddedService: (service) => set({ freshlyAddedService: service }),

            initialSyncServices: {},
            addInitialSyncService: (serviceId) =>
                set((state) => ({
                    initialSyncServices: { ...state.initialSyncServices, [serviceId]: true },
                })),
            removeInitialSyncService: (serviceId) =>
                set((state) => {
                    const { [serviceId]: _, ...rest } = state.initialSyncServices;
                    return { initialSyncServices: rest };
                }),

            goldenFingerActive: false,
            setGoldenFingerActive: (active) => set({ goldenFingerActive: active }),

            translationTargetLanguage: null,
            setTranslationTargetLanguage: (lang) => set({ translationTargetLanguage: lang }),
            translationGlobalMessages: false,
            setTranslationGlobalMessages: (enabled) => set({ translationGlobalMessages: enabled }),
            translationGlobalBlogs: false,
            setTranslationGlobalBlogs: (enabled) => set({ translationGlobalBlogs: enabled }),

            translationEnabled: false,
            setTranslationEnabled: (enabled) => set({ translationEnabled: enabled }),
            transcriptionEnabled: true,
            setTranscriptionEnabled: (enabled) => set({ transcriptionEnabled: enabled }),
        }),
        {
            // The backend reads this bundle at state.selectedServices
            // (backend/services/memories/notify_scheduler.py); keep that path stable.
            // Pinned by src/store/appStore.persistence.test.ts.
            name: 'sakadesk-app-state',
            version: 4,
            storage: createJSONStorage(() => backendStateStorage),
            // The backend prefs cache isn't populated until App.tsx's startup
            // effect hydrates it, so we must NOT auto-hydrate at import time
            // (that would read an empty cache and lock in defaults). App.tsx
            // calls useAppStore.persist.rehydrate() explicitly once hydration
            // + migration have completed.
            skipHydration: true,
            // Open the persistence gate only after an explicit rehydrate() has
            // populated the store from the backend — see backendStateStorage.setItem.
            onRehydrateStorage: () => () => {
                hasHydratedFromBackend = true;
            },
            partialize: (state) => ({
                selectedServices: state.selectedServices,
                activeService: state.activeService,
                activeFeatures: state.activeFeatures,
                serviceOrder: state.serviceOrder,
                featureOrders: state.featureOrders,
                favorites: state.favorites,
                blogSelectionModes: state.blogSelectionModes,
                blogRecentPostsCache: state.blogRecentPostsCache,
                selectedConversations: state.selectedConversations,
                goldenFingerActive: state.goldenFingerActive,
                translationTargetLanguage: state.translationTargetLanguage,
                translationGlobalMessages: state.translationGlobalMessages,
                translationGlobalBlogs: state.translationGlobalBlogs,
                translationEnabled: state.translationEnabled,
                transcriptionEnabled: state.transcriptionEnabled,
            }),
        }
    )
);
