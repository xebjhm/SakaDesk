import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react'
import { Layout } from '../core/layout'
import { LandingPage } from '../pages/LandingPage'
import { Spinner } from '../design/primitives'
import { useTranslation } from '../i18n'
import { DiagnosticsModal, ReportIssueModal, AboutModal } from '../core/modals'
import { ErrorBoundary } from '../core/common'
import { MessagesFeature } from '../features/messages'
import { useAppStore } from '../store/appStore'
import { useShallow } from 'zustand/react/shallow'
import type { FeatureId } from '../store/appStore'
import { serviceIdToGroupId } from '../config/colors'
import { applyGroupTokens } from '../design/applyTokens'
import type { GroupId } from '../design/tokens'
import { isFeaturePaid, SERVICE_FEATURES } from '../config/features'
import { SearchModal, useGlobalSearchShortcut } from '../features/search'
import type { SearchModalHandle } from '../features/search'
import { persisted } from '../core/persistence/persisted'
import { applyStartupLanguage } from './language'
import { openChatFromToast } from './openChat'
import { openMemoriesFromToast } from './openMemories'
import { clientLog } from '../utils/clientLog'
import { markVoiceHeard } from './markVoiceHeard'
import { useOshiMirror } from './useOshiMirror'

import { useAuth } from './hooks/useAuth'
import { useSync } from './hooks/useSync'
import { useFirstSyncGate } from './hooks/useFirstSyncGate'
import { firstSyncRunOf, firstSyncScreen } from './firstSyncScreen'
import { useSyncProgressStore } from './syncProgressStore'
import { useFirstSyncStart } from './hooks/useFirstSyncStart'
import { useFirstSyncActions } from './hooks/useFirstSyncActions'
import { needsSignIn, useAddedServices } from './hooks/useAddedServices'
import { useBackendSyncWatcher } from './hooks/useBackendSyncWatcher'
import { useSettings } from './hooks/useSettings'
import { useCtrlWheelZoom, uiZoomOf } from './uiZoom'
import { LiveSyncModal, SetupWizard, SettingsModal, LoginModal, TosDialog, EntryBackdrop, FolderMissingScreen, FirstSyncToast, SettingsErrorToast } from './components'
import { BrandScope } from '../design/brandScope'
import { setupFolderErrorKey } from './outputFolder'
import { getLoginPhase } from './components/loginLock'
import { SkipLink } from './components/SkipLink'
import { ConfirmDialog } from './components/ConfirmDialog'
import { getServiceDisplayName } from '../data/services'
import { StartupNotice } from './components/StartupNotice'
import { UsageInvite } from './components/UsageInvite'
import { keepHeldChoices } from './heldChoices'
import { readUsageStatus, usageInviteDue, useUsageStore } from '../core/usage/usageStore'
import { useOpenDialogCount } from '../design/dialog/useAnyDialogOpen'
import { useCallShowing } from '../features/incomingCall/callShowing'
import { useUpdateNoticeDue } from '../core/upgrade/upgradeStore'
import { Tour } from './tour/Tour'
import { TourInvite } from './tour/TourInvite'
import { markTourPending } from './tour/tourMarks'
import { useTour } from './tour/useTour'
import { useTourStart } from './tour/useTourStart'
import { MessageTextMenuHost } from '../features/messages/components/MessageTextMenuHost'

function App() {
    const { t } = useTranslation()
    const {
        activeService,
        setActiveService,
        selectedServices,
        setSelectedServices,
        setActiveFeature,
    } = useAppStore(useShallow((s) => ({
        activeService: s.activeService,
        setActiveService: s.setActiveService,
        selectedServices: s.selectedServices,
        setSelectedServices: s.setSelectedServices,
        setActiveFeature: s.setActiveFeature,
    })));

    // Auth hook
    const {
        isAuthenticated,
        authCheckComplete,
        authStatus,
        setAuthError,
        connectedServices,
        signedInServices,
        markServiceDisconnected,
        isServiceConnected,
        isServiceDisconnected,
        isServiceRenewing,
        isStoreUnavailable,
        checkAuth,
        signOutService,
    } = useAuth();

    // Settings hook
    const {
        appSettings,
        setAppSettings,
        outputDirInput,
        settingsErrorKey,
        clearSettingsError,
        clearFolderErrors,
        showSettingsModal,
        setShowSettingsModal,
        showSetupWizard,
        setShowSetupWizard,
        setupBlogFullBackup,
        setSetupBlogFullBackup,
        saveSettings,
        handleSelectFolder,
        changeOutputFolder,
        folderErrorKey,
        openSettingsModal,
        settingsReadFailed,
        readSettingsAgain,
    } = useSettings(isAuthenticated);

    // App usage notes: whether there is anything to show about them, at start and when Settings opens.
    const [usageAsked, setUsageAsked] = useState(false); // the first read has ended, answered or not
    useEffect(() => { void readUsageStatus().finally(() => setUsageAsked(true)); }, []);
    const usageDue = useUsageStore(usageInviteDue);
    useEffect(() => { if (showSettingsModal) void readUsageStatus(); }, [showSettingsModal]);
    const [openPrivacyTab, setOpenPrivacyTab] = useState(false);
    const seeUsageNote = useCallback(() => {
        setOpenPrivacyTab(true);
        openSettingsModal();
    }, [openSettingsModal]);

    // Ctrl + mouse wheel steps the interface zoom setting (the window's only zoom).
    useCtrlWheelZoom(uiZoomOf(appSettings?.ui_zoom), (zoom) => saveSettings({ ui_zoom: zoom }));

    // First-sync gate: a signed-in group whose first sync is not complete never shows the main view.
    const gate = useFirstSyncGate({
        authCheckComplete,
        isConfigured: appSettings ? !!appSettings.is_configured : null,
        outputDir: appSettings?.output_dir ?? null,
        // Not only the connected ones: a group stays locked while its token is renewed and while it
        // waits for a new login.
        connectedServices: signedInServices,
    });
    const { refresh: refreshGate } = gate;

    // Sync hook - now syncs ALL connected services independently
    const {
        showSyncModal,
        setShowSyncModal,
        syncVersion,
        startSync,
        verifyAndFix,
        cancelSync,
        retrySync,
        startSequentialSync,
        sequentialSyncInfo,
        followedSequence,
        resumeChecked,
        sessionExpiredService,
        clearSessionExpired,
        isPolling,
        followSync,
        lastHandledRunId,
    } = useSync({
        isAuthenticated,
        appSettings,
        connectedServices,
        gatedServices: gate.services,
        // Undecided, or no folder to save to: no group is synced in the background yet.
        holdAutomaticStarts: gate.state === 'checking' || gate.state === 'folder_missing' ? gate.state : null,
        setAuthError,
        setIsAuthenticated: () => {},
        onSyncComplete: () => {
            // Refresh profile on sync complete
            if (activeService) {
                fetch(`/api/profile?service=${encodeURIComponent(activeService)}`)
                    .then(res => res.json())
                    .then(data => {
                        if (data.nickname) {
                            setAppSettings(prev => {
                                if (!prev) return prev;
                                return {
                                    ...prev,
                                    user_nicknames: { ...(prev.user_nicknames || {}), [activeService]: data.nickname },
                                };
                            });
                        }
                    })
                    .catch(console.error);
            }
        },
        onFolderMissing: () => void refreshGate(),
        // Rooms may be owed after it. A run that completed is read through `syncVersion` (below).
        onRunFailed: () => void refreshGate(),
        markServiceDisconnected,
    });

    // Follow syncs the backend scheduler / tray started on its own, including ones
    // that finished (or failed) while nobody was watching.
    useBackendSyncWatcher({
        services: isAuthenticated ? connectedServices : [],
        isPolling,
        follow: followSync,
        lastHandledRunId,
    })

    // Track active feature per service for disconnected-service detection
    const activeFeatures = useAppStore(s => s.activeFeatures);
    const currentFeature = activeService ? activeFeatures[activeService] ?? 'messages' : null;

    // Initial sync tracking — services currently undergoing their first sync
    const initialSyncServices = useAppStore(s => s.initialSyncServices);

    // One sign-in dialog per lost login. It is asked for by a sync that ended with an expired
    // session (sessionExpiredService), by "Sync now" on a service without a usable sign-in, by the
    // desktop toast, and by the effect below (a paid feature other than Messages is open on a
    // service whose login is lost). All feed loginPromptService.
    const [disconnectedLoginService, setDisconnectedLoginService] = useState<string | null>(null);
    // The service whose dialog the user closed. It is not asked for again until they leave the view
    // and come back, start a sync themselves, or the login works and is lost again.
    const [closedLoginPrompt, setClosedLoginPrompt] = useState<string | null>(null);
    const loginPromptService = (sessionExpiredService !== closedLoginPrompt ? sessionExpiredService : null)
        ?? disconnectedLoginService;
    // The service whose dialog asks for its first sign-in: nothing expired there.
    const [firstSignInService, setFirstSignInService] = useState<string | null>(null);
    const clearLoginPrompt = useCallback((service: string, signedIn: boolean) => {
        // Passing the reconnected service activates a cooldown: a sync started right after the
        // login that still reads the old session does not ask again.
        clearSessionExpired(signedIn ? service : undefined);
        setDisconnectedLoginService(current => (current === service ? null : current));
        setFirstSignInService(current => (current === service ? null : current));
    }, [clearSessionExpired]);

    const activeConnected = activeService !== null && isServiceConnected(activeService);
    const activeDisconnected = activeService !== null && isServiceDisconnected(activeService);
    const currentView = activeService ? `${activeService}|${currentFeature}` : null;
    const lastViewRef = useRef<string | null>(null);

    useEffect(() => {
        const viewChanged = lastViewRef.current !== currentView;
        lastViewRef.current = currentView;
        if (viewChanged || activeConnected) setClosedLoginPrompt(null);
        if (!activeService || !activeDisconnected) return;
        if (!currentFeature || !isFeaturePaid(currentFeature as FeatureId)) return;
        // Messages already on disk stay readable without a login: only a sync asks for one.
        if (currentFeature === 'messages') return;
        if (!viewChanged && closedLoginPrompt === activeService) return;
        if (sessionExpiredService) return;
        if (disconnectedLoginService) return; // Already showing
        setDisconnectedLoginService(activeService);
    }, [currentView, activeConnected, activeDisconnected]);

    // A sync that was still running when the user closed the dialog reports the same lost login.
    useEffect(() => {
        if (sessionExpiredService && sessionExpiredService === closedLoginPrompt) clearSessionExpired();
    }, [sessionExpiredService, closedLoginPrompt, clearSessionExpired]);

    // The login came back while its dialog was open (the backend renewed it, or another dialog
    // signed in): close it. A dialog opened for a service that still reads connected (the desktop
    // toast knows first) stays, and so does one with a login in the browser, which Cancel needs.
    const promptedServiceConnected = loginPromptService !== null && isServiceConnected(loginPromptService);
    const promptSeenLostRef = useRef<string | null>(null);
    useEffect(() => {
        if (!loginPromptService || !promptedServiceConnected) {
            promptSeenLostRef.current = loginPromptService;
            return;
        }
        if (promptSeenLostRef.current !== loginPromptService || getLoginPhase() === 'connecting') return;
        clearLoginPrompt(loginPromptService, false);
    }, [loginPromptService, promptedServiceConnected, clearLoginPrompt]);

    // ── First-Launch Login Carousel ──────────────────────────────────
    // On first launch, after LandingPage completes, we step through each
    // selected service that supports messages and show a login prompt.
    // Zero network activity until the carousel + setup wizard are done.
    const [loginCarousel, setLoginCarousel] = useState<string[] | null>(null);
    const [loginCarouselIndex, setLoginCarouselIndex] = useState(0);

    const advanceLoginCarousel = useCallback(() => {
        if (!loginCarousel) return;
        const nextIndex = loginCarouselIndex + 1;
        if (nextIndex >= loginCarousel.length) {
            // Carousel done — if setup wizard needs to show, it's already pending
            setLoginCarousel(null);
            setLoginCarouselIndex(0);
        } else {
            setLoginCarouselIndex(nextIndex);
        }
    }, [loginCarousel, loginCarouselIndex]);

    // UI state
    const [showDiagnostics, setShowDiagnostics] = useState(false);
    const [showReportModal, setShowReportModal] = useState(false);
    const [crashError, setCrashError] = useState<string | undefined>();
    const [showAboutModal, setShowAboutModal] = useState(false);
    const [showFirstSyncToast, setShowFirstSyncToast] = useState(false);
    const hideFirstSyncToast = useCallback(() => setShowFirstSyncToast(false), []);

    // Search modal
    const searchModalRef = useRef<SearchModalHandle>(null);
    const openSearch = useCallback(() => searchModalRef.current?.open(), []);

    // ToS acceptance state - check persisted app-state on mount
    const [tosAccepted, setTosAccepted] = useState(() => {
        return persisted.getPref('tos_accepted_at', null) !== null;
    });

    // Group design tokens on the document: the active group's once ToS is accepted and a group is
    // chosen, the `default` group before that. Its accent roles equal the brand; the entry screens
    // set brand scope on themselves (R-d), so no screen reads its group roles.
    const tokenGroup: GroupId = tosAccepted && selectedServices.length > 0 && activeService
        ? serviceIdToGroupId(activeService)
        : 'default';
    useEffect(() => {
        applyGroupTokens(tokenGroup);
    }, [tokenGroup]);

    // Backend-backed prefs hydration — loads the app-state prefs cache before
    // the gated UI renders. Fetch errors never reject (see persisted.ts), so this
    // can never break startup even if the endpoint is unavailable. When the prefs
    // read fails, the first render proceeds with default state that is NOT the
    // user's saved state: persisted.ts holds every prefs write, the store is not
    // rehydrated (its persistence gate stays closed), nothing is migrated or
    // mirrored, and the read is retried until it succeeds (persisted.retryPrefs,
    // cancelled on unmount). A later success then applies the saved values, except
    // what the user changed meanwhile (persisted.ts, heldChoices.ts). A
    // failing conversation-cache load retries with backoff first, delaying the
    // first render by at most the sum of CONV_HYDRATE_RETRY_DELAYS_MS plus the
    // request times. If every try fails, the first render proceeds with the cache
    // not ready and persisted.ts keeps retrying in the background
    // (CONV_BACKGROUND_RETRY_DELAYS_MS, then every CONV_BACKGROUND_RETRY_MAX_MS),
    // notifying persisted.onConversationsReady listeners once it loads.
    const [prefsHydrated, setPrefsHydrated] = useState(false);
    // True once the saved prefs were read and applied (prefsHydrated only opens the first render).
    const [prefsLoaded, setPrefsLoaded] = useState(false);
    useEffect(() => {
        let cancelled = false;
        let cancelRetry: (() => void) | null = null;
        let conversations: Promise<void> = Promise.resolve();
        // Set when a retry read the prefs; the first render waits for it if it is still pending.
        let recovered: Promise<void> | null = null;

        // Runs once the saved prefs are in the cache. After a recovery the store may hold choices
        // the user made while the read was failing; they are put back over the saved bundle.
        const applyPrefs = async (recovering = false) => {
            await persisted.migrateOnce().catch(() => {/* defensive: never block startup */});
            // Re-evaluate ToS acceptance now that the prefs cache is
            // hydrated + migrated. The initial useState read (above) ran
            // against an EMPTY cache at mount — an upgrading user who
            // already accepted has their acceptance in the backend, not in
            // the synchronous mount-time cache, so without this they would
            // be bounced back to the ToS gate on every launch.
            setTosAccepted(persisted.getPref('tos_accepted_at', null) !== null);
            // Apply language now that hydration + migration have run, so the first
            // gated render is in the right language (the single ordered decision lives
            // in language.ts).
            await applyStartupLanguage();
            // Load the app-state bundle (selected services, favorites, etc.)
            // from the backend now that the prefs cache is hydrated. Storage
            // was skipped at import time (skipHydration: true) because the
            // cache is empty until this point. Defensive: a rehydrate failure
            // must not block startup (store just keeps its default state).
            const restoreChoices = recovering ? keepHeldChoices() : null;
            await useAppStore.persist.rehydrate()?.catch(() => {/* defensive: never block startup */});
            restoreChoices?.();
            setPrefsLoaded(true);
        };

        // A new user can pick groups while the read fails, but the store's writes were gated then
        // and the backend has no bundle to restore: write the current one now, once.
        const saveNewUserChoices = () => {
            const { name } = useAppStore.persist.getOptions();
            if (!name || persisted.getPref(name, null) !== null) return;
            if (useAppStore.getState().selectedServices.length > 0) useAppStore.setState({});
        };

        const start = async () => {
            const loaded = await persisted.hydratePrefs();
            if (!loaded && !cancelled) {
                cancelRetry = persisted.retryPrefs(() => { recovered = conversations.then(() => applyPrefs(true)).then(saveNewUserChoices); });
            }
            conversations = persisted.hydrateConversations().catch(() => {/* defensive: never block startup */});
            await conversations;
            if (loaded) await applyPrefs();
            else {
                if (!recovered) await applyStartupLanguage();
                if (recovered) {
                    // Recovered meanwhile: the persisted language wins over a late settings answer.
                    await recovered;
                    await applyStartupLanguage();
                }
            }
        };
        start().finally(() => setPrefsHydrated(true));
        return () => {
            cancelled = true;
            cancelRetry?.();
        };
    }, []);

    // Groups added while the app runs: their sign-in state, and the prompt to connect one.
    const { connectPromptService, closeConnectPrompt, checkAfterSave, isSignInChecked } =
        useAddedServices({ ready: prefsHydrated, prefsLoaded, checkAuth });

    /** Opens the sign-in dialog of a service; `expired`: it had a sign-in before. */
    const askSignIn = useCallback((service: string, expired: boolean) => {
        setClosedLoginPrompt(null);
        setFirstSignInService(expired ? null : service);
        setDisconnectedLoginService(service);
    }, []);
    // "Connect account" in the empty member list.
    const signInActive = useCallback(() => {
        const service = useAppStore.getState().activeService;
        if (service) askSignIn(service, isServiceDisconnected(service));
    }, [askSignIn, isServiceDisconnected]);
    // Unknown while no status has been read, while the stored sign-in cannot be read, and for a group
    // just added until the status covers it: before that it reads as not signed in whatever is stored.
    let activeSignedIn: boolean | undefined;
    if (activeService && authStatus && !isStoreUnavailable(activeService)) {
        if (signedInServices.includes(activeService) && !activeDisconnected) activeSignedIn = true;
        // A lost session is known to be lost, whether or not the group was covered since it was added.
        else if (activeDisconnected || isSignInChecked(activeService)) activeSignedIn = false;
    }

    // A sync the user starts may ask to sign in again, also after they closed that dialog. On a
    // service that reads neither connected nor renewing, the status is read again first: without a
    // usable sign-in, or while the stored one cannot be read for a while, the dialog opens instead of
    // a sync that can only fail. An unknown status syncs.
    const syncNow = useCallback(async () => {
        setClosedLoginPrompt(null);
        const service = useAppStore.getState().activeService;
        if (service && !isServiceConnected(service) && !isServiceRenewing(service)) {
            const statuses = await checkAfterSave();
            if (statuses && (needsSignIn(statuses[service]) || statuses[service]?.store_unavailable)) {
                askSignIn(service, isServiceDisconnected(service) || statuses[service]?.session_expired === true);
                return;
            }
        }
        await startSync(false, service ?? undefined);
    }, [startSync, isServiceConnected, isServiceRenewing, isServiceDisconnected, checkAfterSave, askSignIn]);

    // Mirror the oshi list to backend settings, only once the saved state has
    // loaded (never overwrite the backend with the empty startup map).
    useOshiMirror(prefsLoaded);

    // SD-FE-STATE-03: flush any pending debounced prefs writes when the window
    // is being hidden/closed. pywebview tears down the JS context on close, so a
    // change made within the 300ms debounce (a settings toggle, ToS acceptance,
    // conversation selection) would otherwise never reach app_state.db.
    // `pagehide` fires on close; `visibilitychange`→hidden covers minimize/hide
    // paths where pagehide may not fire. flushNow() uses a keepalive request.
    useEffect(() => {
        const flush = () => persisted.flushNow();
        const onVisibility = () => { if (document.visibilityState === 'hidden') flush(); };
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('pagehide', flush);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);

    // Desktop "log in again" toast click: show that service and its login dialog.
    // The disconnected-service LoginModal only renders when no session-expired
    // modal and no onboarding step is up. Refuse (false) when onboarding or another
    // service's session-expired modal would hide it, rather than report a dialog the
    // user never sees; that service's own session-expired modal already asks to log in.
    const openLoginStateRef = useRef({ sessionExpiredService, onboarding: false });
    // A chat or Memories toast is refused behind the first-sync and missing-folder screens too. While
    // the gate is still deciding, the view it chose shows as soon as the app opens.
    const mainViewHeldRef = useRef(false);
    useLayoutEffect(() => {
        const onboarding = loginCarousel !== null || showSetupWizard;
        openLoginStateRef.current = { sessionExpiredService, onboarding };
        mainViewHeldRef.current = onboarding || gate.state === 'locked' || gate.state === 'folder_missing';
    });
    useEffect(() => {
        window.__sakadeskOpenLogin = (service: string) => {
            if (!useAppStore.getState().selectedServices.includes(service)) {
                clientLog('notify_open_login', { delivered: false, reason: 'unknown_service' });
                return false;
            }
            const { sessionExpiredService: expired, onboarding } = openLoginStateRef.current;
            if (onboarding) {
                clientLog('notify_open_login', { delivered: false, reason: 'onboarding', service });
                return false;
            }
            if (expired && expired !== service) {
                clientLog('notify_open_login', { delivered: false, reason: 'session_expired_modal', service });
                return false;
            }
            useAppStore.getState().setActiveService(service);
            setDisconnectedLoginService(service);
            clientLog('notify_open_login', { delivered: true, service });
            return true;
        };
        return () => { delete window.__sakadeskOpenLogin; };
    }, []);

    // Desktop popup answered a voice: the main window (sole writer) marks it heard.
    useEffect(() => {
        window.__sakadeskMarkVoiceHeard = markVoiceHeard;
        return () => { delete window.__sakadeskMarkVoiceHeard; };
    }, []);

    // ── First-sync gate ──────────────────────────────────────────────
    const isOnboarding = loginCarousel !== null || showSetupWizard;
    // The first-sync screen: shown for as long as a group is locked, whatever `showSyncModal` says.
    const firstSyncLocked = gate.state === 'locked' && !isOnboarding;
    // Settings that could not be read keep the gate `checking` with no end. The main view shows
    // then (Settings offers the re-read), until the first decision after they have been read.
    const settingsUnreadRef = useRef(false);
    if (settingsReadFailed) settingsUnreadRef.current = true;
    else if (gate.state !== 'checking') settingsUnreadRef.current = false;
    const gateOpen = gate.state === 'open' || (gate.state === 'checking' && settingsUnreadRef.current);
    const showMainView = !isOnboarding && gateOpen && !showSyncModal;
    // The shortcut listens on the whole document: over an entry or sync screen it opens nothing.
    useGlobalSearchShortcut(useCallback(() => { if (showMainView) openSearch(); }, [showMainView, openSearch]));

    const { allowStart, retry: startFirstSyncAgain, ran: firstSyncRan } = useFirstSyncStart({
        gate,
        connectedServices,
        // Nor behind the terms or the landing screen.
        held: !tosAccepted || selectedServices.length === 0 || isOnboarding || !resumeChecked,
        followedSequence,
        start: startSequentialSync,
    });
    // How each locked group's own run stands. Its kind only: a progress tick does not render App.
    const firstSyncRuns = useSyncProgressStore(useShallow((s) => gate.services.map((service) => firstSyncRunOf(s.byService[service]))));
    const firstSyncBusy = followedSequence !== null || firstSyncRuns.includes('running');
    // A run ended: the status may have changed. A followed sequence also ends without a new
    // `syncVersion` (it failed, was refused or was lost), e.g. because the folder is gone.
    useEffect(() => {
        if (syncVersion > 0) void refreshGate();
    }, [syncVersion, refreshGate]);
    const wasBusyRef = useRef(false);
    // False from the start of a run of a locked group until the status has been read after its end:
    // until then the sync screen does not know whether the run completed the first sync.
    const [runChecked, setRunChecked] = useState(true);
    useEffect(() => {
        const ended = wasBusyRef.current && !firstSyncBusy;
        wasBusyRef.current = firstSyncBusy;
        if (firstSyncBusy) setRunChecked(false);
        if (!ended) return;
        let current = true;
        void refreshGate().then(() => { if (current) setRunChecked(true); });
        return () => { current = false; };
    }, [firstSyncBusy, refreshGate]);
    // The group on show and its state: the text, the main button and the group of "sign in again"
    // and "sign out" all come from this.
    const screen = firstSyncLocked ? firstSyncScreen({
        groups: gate.services.map((service, i) => ({
            service,
            connection: isServiceConnected(service) ? 'connected' as const : isServiceDisconnected(service) ? 'lost' as const : 'pending' as const,
            ran: firstSyncRan.includes(service),
            run: firstSyncRuns[i],
        })),
        followed: followedSequence && { current: sequentialSyncInfo?.currentService ?? null },
        activeService,
        checked: runChecked,
    }) : null;
    // Without its folder there is nothing a sync could show: the missing-folder screen takes over. A
    // save that failed there is told there, so no toast of it is left over once the folder is back.
    const folderMissingShown = gate.state === 'folder_missing' && !isOnboarding;
    useEffect(() => {
        if (gate.state !== 'folder_missing') return;
        setShowSyncModal(false);
        return clearFolderErrors;
    }, [gate.state, setShowSyncModal, clearFolderErrors]);

    const firstSyncActions = useFirstSyncActions({
        lockedServices: firstSyncLocked ? gate.services : [],
        folderMissing: folderMissingShown,
        service: screen?.service ?? null,
        // "Try again" shows only for a group that is connected. One that can not start after all is
        // read again: the screen then waits for it or asks for a login, and it starts by itself once
        // it connects.
        retry: () => { if (!startFirstSyncAgain()) void checkAuth(); },
        signIn: (service) => askSignIn(service, true),
        report: () => setShowReportModal(true),
        signOut: async (service) => {
            const others = gate.services.filter(other => other !== service);
            // Nothing more is saved for a group that is signed out. A sequence can only be stopped as
            // a whole, so the other groups in it start again after it.
            if (followedSequence) {
                others.forEach(allowStart);
                await cancelSync();
            } else if (isPolling(service)) {
                await cancelSync(service);
            }
            // While the gate is locked its screen stays all the same; once it opens, no dialog of the
            // stopped sync is left over.
            if (others.length === 0) setShowSyncModal(false);
            return signOutService(service);
        },
    });
    const { signOutQuestion } = firstSyncActions;

    // What happens after every successful sign-in. The prompt closes before the status is read.
    const [signedIn, setSignedIn] = useState<{ service: string; added: boolean } | null>(null);
    const handleLoginSuccess = async (service: string): Promise<void> => {
        const added = service === connectPromptService;
        allowStart(service);
        const statuses = await checkAuth();
        if (service === loginPromptService) clearLoginPrompt(service, true);
        if (added) closeConnectPrompt();
        await refreshGate();
        if (!statuses?.[service]?.authenticated) {
            // The gate does not know this sign-in, so its first sync may still be pending: start
            // nothing. The status is read again, and the gate or the start-up sync goes on then.
            clientLog('sync_start_skipped', { reason: 'sign_in_unread' });
            return;
        }
        setSignedIn({ service, added });
    };
    // Its second half, in an effect: here `gate` holds the decision made after that sign-in.
    // A group the gate holds is started by it, and a first-launch step starts nothing.
    // Each sign-in is handled once, by its identity. The effect sets no state and does not depend
    // on `startSync`, which is a new function on every render: it could run again and again.
    const startSyncRef = useRef(startSync);
    useEffect(() => { startSyncRef.current = startSync; }, [startSync]);
    const handledSignInRef = useRef<typeof signedIn>(null);
    useEffect(() => {
        if (!signedIn || handledSignInRef.current === signedIn || gate.state === 'checking') return;
        handledSignInRef.current = signedIn;
        const { service, added } = signedIn;
        if (isOnboarding || gate.state === 'folder_missing' || gate.services.includes(service)) return;
        if (added) useAppStore.getState().addInitialSyncService(service);
        void startSyncRef.current(false, service);
    }, [signedIn, gate, isOnboarding]);

    // The setup wizard was completed in this launch.
    const [setupCompleted, setSetupCompleted] = useState(false);
    // The gate opens: the groups whose first sync completed open on Messages, and the one of the
    // setup is celebrated. A group that left because it was removed completed nothing.
    const gatePassRef = useRef<{ locked: string[]; completed: string[]; celebrated: boolean }>({ locked: [], completed: [], celebrated: false });
    useEffect(() => {
        const pass = gatePassRef.current;
        for (const service of pass.locked) {
            if (!gate.services.includes(service) && signedInServices.includes(service)) pass.completed.push(service);
        }
        pass.locked = gate.services;
        if (gate.state !== 'open' || pass.completed.length === 0) return;
        for (const service of pass.completed) setActiveFeature(service, 'messages');
        pass.completed = [];
        if (setupCompleted && !pass.celebrated) {
            pass.celebrated = true;
            setShowFirstSyncToast(true);
            clientLog('celebration', { target: 'first_sync', outcome: 'shown' });
        }
    }, [gate, signedInServices, setupCompleted, setActiveFeature]);

    // ── Feature tour ─────────────────────────────────────────────────
    const openDialogs = useOpenDialogCount();
    const callShowing = useCallShowing();
    const updateNotice = useUpdateNoticeDue();
    const tourSearch = useMemo<SearchModalHandle>(() => ({
        open: (opts) => searchModalRef.current?.open(opts),
        close: () => searchModalRef.current?.close(),
        get isOpen() { return searchModalRef.current?.isOpen ?? false; },
    }), []);
    const tour = useTour({
        search: tourSearch,
        activeService,
        getFeature: () => (activeService && useAppStore.getState().activeFeatures[activeService]) || 'messages',
        setFeature: (feature) => { if (activeService) setActiveFeature(activeService, feature); },
        // The search dialog is the tour's own (nothing else can open it while the tour runs); any other counts.
        interrupted: isOnboarding || !gateOpen || showSyncModal || callShowing || updateNotice || openDialogs > (tourSearch.isOpen ? 1 : 0),
    });
    // Desktop toast click: the pywebview host calls window.__sakadeskOpenChat(target). The chat it
    // opens (here) or the Memories page (below) stays on show: a running tour ends without going
    // back to the feature from before it, but only when the view was opened.
    const { giveWay } = tour;
    useEffect(() => {
        window.__sakadeskOpenChat = (target) => {
            const opened = openChatFromToast(target, () => mainViewHeldRef.current);
            if (opened) giveWay();
            return opened;
        };
        return () => { delete window.__sakadeskOpenChat; };
    }, [giveWay]);

    // Desktop Memories toast click: open Memories at the toast's page. Refused while
    // the first-run screens hide the main view, like the chat toast.
    useEffect(() => {
        window.__sakadeskOpenMemories = (payload: unknown) => {
            const opened = openMemoriesFromToast(payload, () => mainViewHeldRef.current);
            if (opened) giveWay();
            return opened;
        };
        return () => { delete window.__sakadeskOpenMemories; };
    }, [giveWay]);

    // After the setup the tour waits to start. Its mark is written once the saved prefs are
    // loaded, and before useTourStart (below) reads the marks.
    useEffect(() => {
        if (setupCompleted && prefsLoaded) markTourPending();
    }, [setupCompleted, prefsLoaded]);
    // False while an entry screen shows instead of the main view (the early returns below), and
    // until the settings are read: the setup wizard may still come.
    const mainViewReady = authCheckComplete && prefsHydrated && tosAccepted && selectedServices.length > 0 && appSettings !== null;
    const { inviteShown, acceptInvite, declineInvite, replay } = useTourStart({
        prefsLoaded,
        idle: mainViewReady && showMainView && !showFirstSyncToast && !!activeService
            && openDialogs === 0 && !callShowing && !updateNotice && settingsErrorKey === null,
        // One invitation at a time: the one to app usage notes goes first.
        inviteWaitsFor: usageDue ? 'usage_invite' : usageAsked ? null : 'usage_unread',
        start: tour.start,
    });

    // === RENDER ===

    // Show loading while auth check is in progress or prefs are hydrating.
    // This MUST precede the ToS gate: `tosAccepted` is only meaningful once the
    // prefs cache is hydrated (a returning/upgrading user's acceptance lives in
    // the backend, not the empty mount-time cache). Gating on ToS before
    // hydration would bounce those users back into the dialog.
    const bootScreen = (
        <BrandScope className="flex h-screen items-center justify-center bg-window">
            {/* The Spinner is the status (named by its label, shown under reduced motion). */}
            <span data-testid="boot-screen">
                <Spinner size="md" label={t('common.loading')} labelVisibility="auto" />
            </span>
        </BrandScope>
    );
    if (!authCheckComplete || !prefsHydrated) return bootScreen;

    // Show ToS dialog on first launch (blocks all other content until accepted)
    if (!tosAccepted) {
        return (
            <>
                <EntryBackdrop />
                <TosDialog onAccept={() => setTosAccepted(true)} />
            </>
        );
    }

    // Show LandingPage if no services selected (new user or all services removed)
    if (selectedServices.length === 0) {
        return (
            <LandingPage
                onComplete={(services) => {
                    setSelectedServices(services);
                    setActiveService(services[0]);
                    // Default to blogs (free) for services that support it
                    for (const svc of services) {
                        if (SERVICE_FEATURES[svc]?.includes('blogs')) {
                            setActiveFeature(svc, 'blogs');
                        }
                    }
                    // Start login carousel for services that support messages, except those already
                    // signed in: a login would replace a working one. These steps come only once, so
                    // they include a group whose stored sign-in cannot be read.
                    const messageServices = services.filter(svc => SERVICE_FEATURES[svc]?.includes('messages')
                        && !isServiceConnected(svc) && (!isServiceRenewing(svc) || isStoreUnavailable(svc)));
                    if (messageServices.length > 0) {
                        setLoginCarousel(messageServices);
                        setLoginCarouselIndex(0);
                    }
                }}
            />
        );
    }

    // The first-sync gate has not decided yet (the first-launch steps do not wait for it).
    if (!isOnboarding && gate.state === 'checking' && !gateOpen) return bootScreen;

    const handleSetupComplete = async () => {
        if (!outputDirInput.trim()) return;
        // Both choices in one save: nothing is left to store after the first sync.
        const success = await saveSettings({
            output_dir: outputDirInput.trim(),
            blogs_full_backup: setupBlogFullBackup,
        }, {
            // The backend starts the backup after the first sync, so the two do not share the
            // bandwidth. Without a sign-in no sync comes, so it starts now.
            postBlogBackup: signedInServices.length === 0,
        });
        if (!success) {
            // The wizard stays; the reason shows by its folder field (the toast waits for the dialogs to close).
            clientLog('setup_save_failed', { reason: 'save_refused' });
            return;
        }
        setShowSetupWizard(false);
        setSetupCompleted(true);
        // The gate starts the first sync of the groups it locks.
        await refreshGate();
    };

    // Login carousel is active — show LoginModal for current service
    const loginCarouselService = loginCarousel?.[loginCarouselIndex] ?? null;

    return (
        <div className="flex h-screen flex-col overflow-hidden bg-window font-sans">
            {/* The layout (and with it <main id="sd-main">) renders only when none of these hold back. */}
            {showMainView && activeService && <SkipLink targetId="sd-main" />}

            <div className="flex flex-1 overflow-hidden">
                {/* First launch (login carousel, setup), the first-sync gate and blocking syncs: the brand orbs behind the dialogs (spec §9). The layout is hidden meanwhile. */}
                {(isOnboarding || showSyncModal || gate.state === 'locked' || gate.state === 'folder_missing') && <EntryBackdrop />}
                {/* Sync Modal — pass sequentialSyncInfo for multi-service progress. While the gate is locked it stays, with the ways forward of `gate` in place of Cancel and Done. */}
                {(firstSyncLocked || (showSyncModal && gate.state !== 'folder_missing')) && (
                    <LiveSyncModal
                        sequentialSyncInfo={sequentialSyncInfo}
                        screen={screen}
                        signInPending={screen !== null && !isServiceConnected(screen.service)}
                        onClose={firstSyncLocked ? undefined : () => setShowSyncModal(false)}
                        onCancel={firstSyncLocked ? undefined : () => cancelSync()}
                        onRetry={firstSyncLocked ? firstSyncActions.onRetry : () => void retrySync()}
                        gate={firstSyncLocked ? firstSyncActions : undefined}
                    />
                )}
                {folderMissingShown && (
                    <FolderMissingScreen
                        folder={appSettings?.output_dir ?? ''}
                        errorKey={setupFolderErrorKey(folderErrorKey, settingsErrorKey)}
                        onRetry={() => {
                            clearFolderErrors();
                            return refreshGate();
                        }}
                        onChangeFolder={changeOutputFolder}
                        onReport={firstSyncActions.onReport}
                        quit={firstSyncActions.quit}
                        onQuit={firstSyncActions.onQuit}
                    />
                )}
                {signOutQuestion && (
                    <ConfirmDialog
                        open
                        scope="brand"
                        title={t('sync.gate.signOutTitle', { group: getServiceDisplayName(signOutQuestion.service) })}
                        message={t(signOutQuestion.failed ? 'sync.gate.signOutFailed' : 'sync.gate.signOutConfirm')}
                        alert={signOutQuestion.failed}
                        confirmLabel={t(signOutQuestion.failed ? 'common.retry' : 'sync.gate.signOut')}
                        busy={signOutQuestion.busy}
                        onConfirm={signOutQuestion.onConfirm}
                        onCancel={signOutQuestion.onCancel}
                    />
                )}

                {/* Login Carousel (first-launch only) — shown BEFORE SetupWizard */}
                {loginCarouselService && (
                    <LoginModal
                        serviceId={loginCarouselService}
                        featureId="messages"
                        onClose={advanceLoginCarousel}
                        onSuccess={async () => {
                            await handleLoginSuccess(loginCarouselService);
                            advanceLoginCarousel();
                        }}
                        onReport={() => setShowReportModal(true)}
                        isFreshPrompt={true}
                        step={{ current: loginCarouselIndex + 1, total: loginCarousel?.length ?? 1 }}
                    />
                )}

                {/* Setup Wizard (First Time) — shown after login carousel completes */}
                {showSetupWizard && !loginCarousel && (
                    <SetupWizard
                        outputDirInput={outputDirInput}
                        setupBlogFullBackup={setupBlogFullBackup}
                        setSetupBlogFullBackup={setSetupBlogFullBackup}
                        onSelectFolder={handleSelectFolder}
                        onComplete={handleSetupComplete}
                        isValid={!!outputDirInput.trim()}
                        signedIn={signedInServices.length > 0}
                        folderErrorKey={setupFolderErrorKey(folderErrorKey, settingsErrorKey)}
                        onReport={() => setShowReportModal(true)}
                    />
                )}

                <DiagnosticsModal
                    isOpen={showDiagnostics}
                    onClose={() => setShowDiagnostics(false)}
                />

                <AboutModal
                    isOpen={showAboutModal}
                    onClose={() => setShowAboutModal(false)}
                    onOpenDiagnostics={() => setShowDiagnostics(true)}
                />

                <ReportIssueModal
                    isOpen={showReportModal}
                    onClose={() => {
                        setShowReportModal(false);
                        setCrashError(undefined);
                    }}
                    crashError={crashError}
                />

                <SettingsErrorToast
                    errorKey={settingsErrorKey}
                    onReport={() => setShowReportModal(true)}
                    onClose={clearSettingsError}
                />
                {showFirstSyncToast && <FirstSyncToast onDone={hideFirstSyncToast} />}

                {/* Settings Modal — opens without settings too: it then says they could not be read */}
                {showSettingsModal && (
                    <SettingsModal
                        appSettings={appSettings}
                        readFailed={settingsReadFailed}
                        onReadAgain={readSettingsAgain}
                        outputDirInput={outputDirInput}
                        onSelectFolder={handleSelectFolder}
                        folderErrorKey={folderErrorKey}
                        onSaveSettings={saveSettings}
                        onClose={() => {
                            setShowSettingsModal(false);
                            setOpenPrivacyTab(false);
                        }}
                        initialTab={openPrivacyTab ? 'privacy' : undefined}
                        activeService={activeService ?? ''}
                        onVerifyAndFix={(service) => {
                            setClosedLoginPrompt(null);
                            verifyAndFix(service);
                        }}
                        onDeepResync={(service) => {
                            setClosedLoginPrompt(null);
                            startSync(true, service, true);
                        }}
                        onReplayTour={() => replay('settings')}
                    />
                )}

                {/* "Sign in again" (or for the first time): one dialog, whoever asked for it */}
                {loginPromptService && !isOnboarding && (
                    <LoginModal
                        serviceId={loginPromptService}
                        featureId="messages"
                        onClose={() => {
                            setClosedLoginPrompt(loginPromptService);
                            clearLoginPrompt(loginPromptService, false);
                        }}
                        onSuccess={() => handleLoginSuccess(loginPromptService)}
                        isDisconnected={loginPromptService !== firstSignInService}
                        onReport={() => setShowReportModal(true)}
                    />
                )}

                {/* Fresh Service Login Prompt — gentle prompt after adding a service that has no usable sign-in (outside onboarding) */}
                {connectPromptService && !loginPromptService && !isOnboarding && (
                    <LoginModal
                        serviceId={connectPromptService}
                        featureId="messages"
                        onClose={closeConnectPrompt}
                        onSuccess={() => handleLoginSuccess(connectPromptService)}
                        onReport={() => setShowReportModal(true)}
                        isFreshPrompt={true}
                    />
                )}

                {/* Search Modal */}
                <SearchModal
                    ref={searchModalRef}
                    userNicknames={appSettings?.user_nicknames}
                    blogBackupEnabled={appSettings?.blogs_full_backup}
                    onOpenSettings={openSettingsModal}
                />

                {/* Main 3-zone layout — hidden during onboarding, a first sync and blocking syncs to show clean background */}
                {showMainView && (
                    <Layout
                        onAddService={() => {/* AddServiceModal will be triggered from ServiceRail */}}
                        onOpenSettings={openSettingsModal}
                        onReportIssue={() => setShowReportModal(true)}
                        onOpenAbout={() => setShowAboutModal(true)}
                        onStartTour={() => replay('menu')}
                        onOpenSearch={openSearch}
                        initialSyncServices={initialSyncServices}
                        blogBackupEnabled={appSettings?.blogs_full_backup}
                        userNicknames={appSettings?.user_nicknames}
                        messagesContent={
                            <MessagesFeature
                                appSettings={appSettings}
                                syncVersion={syncVersion}
                                onSyncNow={syncNow}
                                signInUnreadable={!!activeService && isStoreUnavailable(activeService)}
                                signedIn={activeSignedIn}
                                onSignIn={signInActive}
                                roomsOwed={activeService ? gate.leftOutRooms[activeService] : undefined}
                            />
                        }
                    />
                )}
                {showMainView && <UsageInvite onSee={seeUsageNote} held={settingsErrorKey !== null || tour.active || inviteShown} />}
                {showMainView && inviteShown && <TourInvite onAccept={acceptInvite} onDecline={declineInvite} held={settingsErrorKey !== null || updateNotice} />}
                <Tour tour={tour} />
                {/* The one copy of message text: its right-click menu and its toast. */}
                <MessageTextMenuHost />
            </div>
        </div>
    )
}

function AppWithErrorBoundary() {
    const [crashError, setCrashError] = useState<string | undefined>();
    const [showReportAfterCrash, setShowReportAfterCrash] = useState(false);

    const handleReportIssue = (error: string) => {
        setCrashError(error);
        setShowReportAfterCrash(true);
    };

    return (
        <>
            <ErrorBoundary onReportIssue={handleReportIssue}>
                <App />
                <StartupNotice />
            </ErrorBoundary>
            {showReportAfterCrash && (
                <ReportIssueModal
                    isOpen={showReportAfterCrash}
                    onClose={() => {
                        setShowReportAfterCrash(false);
                        setCrashError(undefined);
                    }}
                    crashError={crashError}
                />
            )}
        </>
    );
}

export default AppWithErrorBoundary
