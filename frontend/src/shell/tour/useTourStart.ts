import { useCallback, useEffect, useRef, useState } from 'react';
import { openDialogCount } from '../../design/dialog/dialogStack';
import { useAnyDialogOpen } from '../../design/dialog/useAnyDialogOpen';
import { persisted } from '../../core/persistence/persisted';
import { useUpdateNoticeDue } from '../../core/upgrade/upgradeStore';
import { useCallShowing } from '../../features/incomingCall/callShowing';
import { clientLog } from '../../utils/clientLog';
import {
    TOUR_INVITED_PREF, TOUR_PENDING_PREF, TOUR_SEEN_PREF, decideTourStart, markTourInvited, rearmKeyCards,
} from './tourMarks';
import type { TourTrigger } from './useTour';

/** Where the user asked to watch the tour again. */
export type ReplaySource = 'settings' | 'menu';

/** Why the invitation waits: the one to app usage notes is due and goes first, or it is not known yet whether it is. */
export type InviteWait = 'usage_unread' | 'usage_invite';

const mark = (key: string) => persisted.getPref<string | null>(key, null);

/**
 * When the feature tour starts: by itself for a pending first run, from the one-time invitation,
 * or because the user asks again.
 *
 * The first two are decided whenever `prefsLoaded`, `idle` or `inviteWaitsFor` changes. The tour
 * starts by itself at most once per launch, and neither happens after a replay. `inviteWaitsFor`
 * holds back the invitation only, not a start. The invitation is recorded as it appears and stays
 * until it is answered or the tour starts another way.
 *
 * `replay` arms the key cards again and starts the tour on the next frame with no dialog, call or
 * unfinished-update notice on screen. The caller closes its own dialog first. Before the prefs are loaded it does
 * nothing: a mark written then could replace a saved one.
 */
export function useTourStart({ prefsLoaded, idle, inviteWaitsFor, start }: {
    prefsLoaded: boolean;
    /** The main layout is showing with nothing in the way. */
    idle: boolean;
    inviteWaitsFor: InviteWait | null;
    start: (trigger: TourTrigger) => void;
}): {
    inviteShown: boolean;
    acceptInvite: () => void;
    declineInvite: () => void;
    replay: (from: ReplaySource) => void;
} {
    const [inviteShown, setInviteShown] = useState(false);
    const [replayFrom, setReplayFrom] = useState<ReplaySource | null>(null);
    // The tour started by itself, or was asked for, in this launch.
    const startedRef = useRef(false);
    // Each reason for waiting leaves one breadcrumb per launch.
    const waitsLogged = useRef(new Set<string>());
    const logWait = useCallback((fields: { phase: 'invite' | 'replay'; kind?: ReplaySource; reason: string }) => {
        if (waitsLogged.current.has(fields.reason)) return;
        waitsLogged.current.add(fields.reason);
        clientLog('tour', { ...fields, outcome: 'waiting' });
    }, []);
    const dialogOpen = useAnyDialogOpen();
    const callShowing = useCallShowing();
    const updateNotice = useUpdateNoticeDue();

    useEffect(() => {
        // A dialog that opened in this very render is on the stack already, but not yet in `idle`.
        const decision = decideTourStart({
            prefsLoaded,
            pendingAt: mark(TOUR_PENDING_PREF),
            seenAt: mark(TOUR_SEEN_PREF),
            invitedAt: mark(TOUR_INVITED_PREF),
            idle: idle && openDialogCount() === 0,
            startedThisLaunch: startedRef.current,
        });
        if (decision === 'start') {
            startedRef.current = true;
            setInviteShown(false);
            start('first_run');
        } else if (decision === 'invite' && !startedRef.current) {
            if (inviteWaitsFor) {
                logWait({ phase: 'invite', reason: inviteWaitsFor });
                return;
            }
            markTourInvited();
            setInviteShown(true);
            clientLog('tour', { phase: 'invite', outcome: 'shown' });
        }
    }, [prefsLoaded, idle, inviteWaitsFor, start, logWait]);

    const acceptInvite = useCallback(() => {
        clientLog('tour', { phase: 'invite', outcome: 'accepted' });
        setInviteShown(false);
        start('invite');
    }, [start]);

    const declineInvite = useCallback(() => {
        clientLog('tour', { phase: 'invite', outcome: 'declined' });
        setInviteShown(false);
    }, []);

    const replay = useCallback((from: ReplaySource) => {
        if (!prefsLoaded) {
            clientLog('tour', { phase: 'replay', kind: from, reason: 'prefs_not_loaded' });
            return;
        }
        clientLog('tour', { phase: 'replay', kind: from });
        startedRef.current = true;
        setInviteShown(false);
        rearmKeyCards();
        setReplayFrom(from);
    }, [prefsLoaded]);

    useEffect(() => {
        if (!replayFrom) return;
        // Read from the stack: the dialog the user asked from may have closed in this very render.
        const reason = openDialogCount() > 0 ? 'dialog_open' : callShowing ? 'call_showing' : updateNotice ? 'update_notice' : null;
        if (reason) {
            logWait({ phase: 'replay', kind: replayFrom, reason });
            return;
        }
        const frame = requestAnimationFrame(() => {
            // One that opened since runs this effect again when it closes.
            if (openDialogCount() > 0) return;
            setReplayFrom(null);
            start('replay');
        });
        return () => cancelAnimationFrame(frame);
    }, [replayFrom, dialogOpen, callShowing, updateNotice, start, logWait]);

    return { inviteShown, acceptInvite, declineInvite, replay };
}
