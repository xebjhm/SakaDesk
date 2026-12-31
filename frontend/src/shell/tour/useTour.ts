import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTargetRect } from '../../design/tour';
import type { SearchModalHandle } from '../../features/search/SearchModal';
import type { FeatureId } from '../../store/appStore';
import { clientLog } from '../../utils/clientLog';
import { TOUR_STEPS, findTarget, isChatLoading, isTargetFor, type TourStepId, type TourStepNeed } from './steps';
import { markTourSeen } from './tourMarks';
import { setTourShowing } from './tourShowing';

/** How long a step waits for its target to appear once what it needs was opened, or the open chat loaded. */
const TARGET_WAIT_MS = 600;
/** The longest wait for the Messages steps, while the open chat loads. */
const CHAT_WAIT_MS = 2000;
/** How often the target of the step on show is checked. */
const TARGET_CHECK_MS = 500;

export type TourTrigger = 'first_run' | 'invite' | 'replay';
export type TourEnd = 'finished' | 'skipped' | 'interrupted';

export interface TourEnv {
    search: SearchModalHandle;
    activeService: string | null;
    getFeature: () => FeatureId;
    /** Shows a feature of the active service through the store, never through the rail's click handler. */
    setFeature: (f: FeatureId) => void;
    /** Something more important than the tour is showing. */
    interrupted: boolean;
}

export interface TourStep {
    id: TourStepId;
    /** Null only for `welcome`. */
    target: HTMLElement | null;
    index: number;
    total: number;
}

/** The running tour. */
interface Run {
    /** Position in TOUR_STEPS of the step on show. */
    at: number;
    /** Positions left out for want of a target; they stay out for the rest of the run. */
    skipped: Set<number>;
    /** The next step waits for its target; the one on show stays until then. */
    waiting: boolean;
    /** The one wait after switching to Messages is over: its steps have their target or were left out. */
    messagesSettled: boolean;
    frame: number;
    searchOpened: boolean;
    /** What was showing before the tour switched to Messages. */
    before: { service: string; feature: FeatureId } | null;
}

/** Does what the step needs, and closes a search the tour opened when the step has no use for it. */
function prepare(run: Run, env: TourEnv, needs: TourStepNeed): void {
    if (needs === 'search') {
        if (!run.searchOpened) env.search.open({ filtersExpanded: true });
        run.searchOpened = true;
    } else if (run.searchOpened) {
        env.search.close();
        run.searchOpened = false;
    }
    if (needs === 'messages' && !run.before && env.activeService) {
        run.before = { service: env.activeService, feature: env.getFeature() };
        env.setFeature('messages');
    }
}

/** Closes the search the tour opened and, with `restoreView`, shows the feature from before it. */
function undo(run: Run, env: TourEnv, restoreView: boolean): void {
    if (run.searchOpened) env.search.close();
    // `setFeature` acts on the active service: another one keeps its own feature.
    if (restoreView && run.before && run.before.service === env.activeService) env.setFeature(run.before.feature);
}

/** Leaves the step at `at` out of the run and its count. */
function leaveOut(run: Run, at: number): void {
    run.skipped.add(at);
    clientLog('tour', { phase: 'step_skipped', target: TOUR_STEPS[at].id, reason: 'no_target' });
}

/**
 * Runs the feature tour: which step is on show, what it lights, and what each step opens and
 * undoes. A step whose target is not found within `TARGET_WAIT_MS`, or goes away while it is on
 * show, is left out for the rest of the run. The Messages steps share one wait, after the switch to
 * Messages: until all have a target, for `TARGET_WAIT_MS` at most, counted anew from the end of the
 * open chat's loading and never beyond `CHAT_WAIT_MS`; those without one are then left out together.
 * While a step waits (`waiting`), the one before it stays on show and only `skip` acts. `total` counts
 * every step not left out so far, so it never grows, and `index` is the step's place among them.
 *
 * The tour ends when it runs out of steps or is skipped (both mark it as seen), or when
 * `env.interrupted` turns true or `giveWay` is called (these do not). Every end closes the search it
 * opened, restores the feature that was showing (not `giveWay`: the user just asked for another view)
 * and gives the focus to the main content, unless something else has it. `isTourShowing` is true for
 * the whole run.
 */
export function useTour(env: TourEnv): {
    active: boolean;
    start: (trigger: TourTrigger) => void;
    step: TourStep | null;
    /** The next step waits for its target. */
    waiting: boolean;
    next: () => void;
    back: () => void;
    skip: () => void;
    /** Ends a running tour for a view the user asked for meanwhile, which stays on show. */
    giveWay: () => void;
} {
    const [step, setStep] = useState<TourStep | null>(null);
    const [waiting, setWaiting] = useState(false);
    const runRef = useRef<Run | null>(null);
    const envRef = useRef(env);
    useLayoutEffect(() => { envRef.current = env; });

    const end = useCallback((outcome: TourEnd, restoreView = true) => {
        const run = runRef.current;
        if (!run) return;
        runRef.current = null;
        cancelAnimationFrame(run.frame);
        clientLog('tour', { phase: 'end', outcome, target: TOUR_STEPS[run.at].id });
        if (outcome !== 'interrupted') markTourSeen();
        undo(run, envRef.current, restoreView);
        // After the feature is back: a chat that only the tour showed must not count as opened now.
        setTourShowing(false);
        setWaiting(false);
        setStep(null);
    }, []);

    /** Shows the step at `at`, or the nearest one in direction `by` that has a target. */
    const enter = useCallback((run: Run, at: number, by: 1 | -1) => {
        const show = (target: HTMLElement | null) => {
            run.at = at;
            run.waiting = false;
            setWaiting(false);
            const index = at - [...run.skipped].filter((i) => i < at).length;
            clientLog('tour', { phase: 'step', target: TOUR_STEPS[at].id, index });
            setStep({ id: TOUR_STEPS[at].id, target, index, total: TOUR_STEPS.length - run.skipped.size });
        };
        if (at >= TOUR_STEPS.length) {
            end('finished');
            return;
        }
        if (run.skipped.has(at)) {
            enter(run, at + by, by);
            return;
        }
        const { id, needs } = TOUR_STEPS[at];
        run.waiting = true;
        prepare(run, envRef.current, needs);
        if (id === 'welcome') {
            show(null);
            return;
        }
        // The Messages steps are looked for together, once; any other step alone, each time.
        const together = needs === 'messages';
        const wanted = together
            ? TOUR_STEPS.flatMap((s, i) => (s.needs === 'messages' && !run.skipped.has(i) ? [i] : []))
            : [at];
        const since = performance.now();
        let limit = together && run.messagesSettled ? 0 : TARGET_WAIT_MS;
        const look = () => {
            const waited = performance.now() - since;
            if (together && !run.messagesSettled && isChatLoading()) limit = Math.min(waited + TARGET_WAIT_MS, CHAT_WAIT_MS);
            if (waited < limit && wanted.some((i) => !findTarget(TOUR_STEPS[i].id))) {
                setWaiting(true);
                run.frame = requestAnimationFrame(look);
                return;
            }
            if (together && !run.messagesSettled) {
                run.messagesSettled = true;
                for (const i of wanted) if (!findTarget(TOUR_STEPS[i].id)) leaveOut(run, i);
            } else if (!findTarget(id)) {
                leaveOut(run, at);
            }
            const target = findTarget(id);
            if (target) show(target);
            else enter(run, at + by, by);
        };
        look();
    }, [end]);

    const start = useCallback((trigger: TourTrigger) => {
        if (runRef.current) return;
        const run: Run = { at: 0, skipped: new Set(), waiting: false, messagesSettled: false, frame: 0, searchOpened: false, before: null };
        runRef.current = run;
        setTourShowing(true);
        clientLog('tour', { phase: 'start', kind: trigger });
        enter(run, 0, 1);
    }, [enter]);

    const next = useCallback(() => {
        const run = runRef.current;
        if (run && !run.waiting) enter(run, run.at + 1, 1);
    }, [enter]);
    // `welcome` always shows, so going back ends there at the latest.
    const back = useCallback(() => {
        const run = runRef.current;
        if (run && !run.waiting && run.at > 0) enter(run, run.at - 1, -1);
    }, [enter]);
    const skip = useCallback(() => end('skipped'), [end]);
    const giveWay = useCallback(() => end('interrupted', false), [end]);

    // The target may go away while its step is on show (a chat that unloads, a group removed).
    const rect = useTargetRect(step?.target ?? null);
    useEffect(() => {
        if (!step?.target) return;
        const { id, target } = step;
        const check = () => {
            const run = runRef.current;
            // The run may have moved on already, before this step's render was replaced.
            if (!run || run.waiting || TOUR_STEPS[run.at].id !== id || isTargetFor(id, target)) return;
            const redrawn = findTarget(id);
            if (redrawn) {
                setStep({ ...step, target: redrawn });
                return;
            }
            leaveOut(run, run.at);
            enter(run, run.at + 1, 1);
        };
        check();
        const timer = setInterval(check, TARGET_CHECK_MS);
        return () => clearInterval(timer);
    }, [step, rect, enter]);

    const { interrupted } = env;
    useEffect(() => {
        if (interrupted) end('interrupted');
    }, [interrupted, end]);

    // Once the card and the search dialog are gone: until then the page behind them may be inert.
    const active = step !== null;
    const wasActive = useRef(false);
    useLayoutEffect(() => {
        const ended = wasActive.current && !active;
        wasActive.current = active;
        if (!ended) return;
        // What interrupted the tour may have taken the focus already.
        if (document.activeElement && document.activeElement !== document.body) return;
        document.getElementById('sd-main')?.focus({ preventScroll: true });
    }, [active]);

    useEffect(() => () => {
        if (!runRef.current) return;
        cancelAnimationFrame(runRef.current.frame);
        runRef.current = null;
        setTourShowing(false);
    }, []);

    return { active, start, step, waiting, next, back, skip, giveWay };
}
