import {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type ReactNode,
  type Dispatch,
} from "react";
import {
  deriveRoomList,
  RoomListCtx,
  RoomListProvider,
  type RoomList,
} from "./office/room-list.tsx";
import { roomFilterOptions } from "./room-filter.ts";
import { selfTuckedRooms } from "./office/room-cycle.ts";
import {
  ordinaryRooms,
  type ServerMessage,
  type RoomWire,
} from "../shared/types.ts";
import type { UserView } from "./user-merge.ts";
import { connect, disconnect, socketGeneration } from "./ws.ts";
import { acknowledgeAttempts, acknowledgedSendIds } from "./log-view/outbox.ts";
import { apiFetch } from "./api.ts";
import { calledAgentId, noteCallFrame } from "./voice-call/active-call.ts";
import { type Features, PRODUCTION_FEATURES } from "../shared/features.ts";
import { anyRoomSounds } from "../shared/notif-rooms.ts";
import { createNotificationSound } from "./notification-sound.ts";
import { syncPanel } from "./elevator-panel-store.ts";
import { loadLastSavedView } from "./view-persistence.ts";
import { AsksClosedHere } from "./ask-closed.ts";
import {
  getUsername,
  readLegacyUserPrefs,
  clearLegacyUserPrefs,
  shouldNotifyRoom,
} from "./device-settings.ts";
import { type AppState, initialState, type Action } from "./store-state.ts";
import { reducer, LOG_REPLAY_FALLBACK_MS } from "./store-reducer.ts";
export {
  MAX_FLIGHTS,
  isWorkingState,
  initialState,
  type AskAutomateDraft,
  type MembersChatState,
  type MemberDmState,
  type AskResult,
  type AskAnswerError,
  type MessageFlight,
  type AppState,
  type LogStream,
  type Action,
} from "./store-state.ts";
export { reducer } from "./store-reducer.ts";

export type { SessionRead } from "./session-reads.ts";

// Exported so a static render can supply a seeded state. The app itself
// always goes through StoreProvider; nothing but tests should use this
// directly.
export const StateCtx = createContext<AppState>(initialState);
// Exported for the same reason: a test can observe what a view dispatches.
export const DispatchCtx = createContext<Dispatch<Action>>(() => {});

// The member's notification rooms, from the user record of this session.
function myNotifRooms(users: Map<string, UserView>): readonly string[] {
  const username = getUsername();
  return (
    (username ? users.get(username.toLowerCase()) : undefined)?.notifRooms ?? []
  );
}

export function StoreProvider({
  children,
  ride = false,
}: {
  children: ReactNode;
  // This load is an elevator ride (holdArrivingPanel): it opens on the lobby.
  ride?: boolean;
}) {
  const { llmConnected } = useFeatures();
  const [state, dispatch] = useReducer(reducer, initialState, (s) => {
    // The first frame draws the view the restore will open (App.tsx), so
    // nothing switches when the state arrives. The member is not known yet:
    // the guess reads whoever saved last in this browser. On the first visit
    // of a member with one room, it switches from the Lobby to their room.
    const last = llmConnected ? loadLastSavedView() : null;
    return {
      ...s,
      rideArrival: ride,
      lobbyOpen: ride || (llmConnected && (last === null || last.lobby)),
    };
  });

  // The asks closed and not opened again (ui/ask-closed.ts). It never
  // changes identity, so the connect effect still runs once.
  const [closedAsks] = useState(() => new Set<string>());
  // Every way an ask comes back to the store opens it here too: the push of
  // a taken-back answer's reopen (task de3b773c), or the list a reconnect
  // loads when that push was missed. Before the reducer, as the add is.
  const storeDispatch = useCallback(
    (action: Action) => {
      if (
        action.type === "ask_upserted" ||
        action.type === "others_ask_upserted"
      )
        closedAsks.delete(action.entry.id);
      if (action.type === "asks_loaded" || action.type === "others_asks_loaded")
        for (const entry of action.entries) closedAsks.delete(entry.id);
      dispatch(action);
    },
    [closedAsks],
  );

  useEffect(() => {
    let legacyMigrated = false;
    const onMessage = (msg: ServerMessage) => {
      // Before the dispatch: a held answer flushed as its card unmounts
      // must see that the ask closed.
      if (msg.type === "ask_removed") closedAsks.add(msg.id);
      noteCallFrame(msg);
      // In the same task as the dispatch, so React renders both in one
      // commit: the Sending row goes as the message shows.
      acknowledgeAttempts(acknowledgedSendIds(msg));
      // A full_state carries the socket it came on (W1, task 9ebe887d).
      storeDispatch(
        msg.type === "full_state"
          ? { ...msg, socketGen: socketGeneration() }
          : (msg as Action),
      );
      if (msg.type === "full_state") dispatch({ type: "connected" });
      if (msg.type === "full_state" || msg.type === "floors_updated")
        syncPanel(msg.floors ?? []);
      // Once both session_context and users_list have arrived, mirror any
      // legacy localStorage notifRooms pref into the user record - but only
      // if the server hasn't recorded a value yet. The session cookie is
      // authoritative for the username; we don't try to coerce the device's
      // old localStorage name onto the session. (Legacy defaultRoom prefs are
      // no longer migrated - the Default Room setting was removed.)
      if (msg.type === "session_context" && !legacyMigrated) {
        const legacy = readLegacyUserPrefs();
        // One-shot localStorage->server migration of legacy view prefs (the
        // former claim_user). A PRESENT value goes to its self-only view.*
        // route; an absent/empty value is "nothing to migrate" (no request),
        // never a clear-to-[], so a reload with no legacy keys can't wipe
        // server-side prefs. Fire-and-forget; the server clamps to the
        // caller's accessible rooms.
        const hasLegacy = legacy.notifRooms.length > 0;
        if (legacy.notifRooms.length > 0) {
          apiFetch("PUT", "/api/me/view/notif-rooms", {
            notifRooms: legacy.notifRooms,
          }).catch(() => {});
        }
        if (hasLegacy) {
          clearLegacyUserPrefs();
        }
        // Keep localStorage's name aligned to the session so other UI bits
        // that still read getUsername() agree with the cookie identity.
        try {
          localStorage.setItem("isomux-username", msg.context.username);
        } catch {}
        legacyMigrated = true;
      }
    };
    connect(onMessage, (isConnected: boolean) => {
      if (!isConnected) dispatch({ type: "disconnected" });
    });
    // An unmounted tree takes no frame (a later test file can still emit).
    return () => disconnect(onMessage);
  }, [closedAsks, storeDispatch]);

  // Nothing normally closes a replay window here - the server's
  // `log_replay_complete` does, straight through the reducer. This is only the
  // fallback for a server too old to send it (see LOG_REPLAY_FALLBACK_MS).
  // Deps are the boolean and the window id, not `state.logsReplay` itself: the
  // object is replaced on every buffered entry, which would restart the clock.
  const replaying = state.logsReplay !== null;
  const replaySeq = state.logsReplay?.seq ?? 0;
  useEffect(() => {
    if (!replaying) return;
    const id = setTimeout(
      () => dispatch({ type: "log_replay_complete" }),
      LOG_REPLAY_FALLBACK_MS,
    );
    return () => clearTimeout(id);
  }, [replaying, replaySeq]);

  // session_expired: the per-message WS recheck found the session revoked or
  // expired. Reload the page so the next navigation goes through the auth
  // gate and lands the user on the login / bootstrap-invite page.
  useEffect(() => {
    if (!state.sessionExpired) return;
    const id = setTimeout(() => window.location.reload(), 800);
    return () => clearTimeout(id);
  }, [state.sessionExpired]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function handleResize() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        dispatch({ type: "set_mobile", isMobile: window.innerWidth < 768 });
      }, 150);
    }
    window.addEventListener("resize", handleResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  // Sound notification when tab is hidden and any agent finishes work, gated
  // by the user's per-room notification preference (server-stored).
  const [sound] = useState(createNotificationSound);
  // A click primes the sound only once a room can sound: on iOS an
  // AudioContext pauses audio from other apps.
  const soundOn = useRef(false);
  useEffect(() => {
    soundOn.current = anyRoomSounds(myNotifRooms(state.users));
  }, [state.users]);
  useEffect(() => {
    const onClick = () => {
      if (soundOn.current) sound.prime();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [sound]);
  const prevSoundTriggerSeq = useRef(0);
  useEffect(() => {
    if (
      state.soundTrigger.seq > prevSoundTriggerSeq.current &&
      document.hidden &&
      // On a call, the agent says its answer.
      state.soundTrigger.agentId !== calledAgentId() &&
      // The lobby never sounds (shared/notif-rooms.ts).
      shouldNotifyRoom(state.soundTrigger.roomId, myNotifRooms(state.users))
    ) {
      sound.play();
    }
    prevSoundTriggerSeq.current = state.soundTrigger.seq;
  }, [state.soundTrigger, state.users, sound]);

  return (
    <StateCtx.Provider value={state}>
      <DispatchCtx.Provider value={storeDispatch}>
        <AsksClosedHere.Provider value={closedAsks}>
          <RoomListProvider
            allRooms={state.rooms}
            users={state.users}
            selfId={state.sessionContext?.userId ?? null}
            currentRoomId={state.currentRoomId}
            lobbyOpen={state.lobbyOpen}
          >
            {children}
          </RoomListProvider>
        </AsksClosedHere.Provider>
      </DispatchCtx.Provider>
    </StateCtx.Provider>
  );
}

export function useAppState() {
  return useContext(StateCtx);
}

// The member's room list (ui/office/room-list.tsx). A tree with no
// StoreProvider (a fixed-state fixture) has no writes in flight: it gets the
// same list from the state alone, and a write only sends.
const sendOnly = (_value: string[], send: () => Promise<unknown>) => {
  send().catch(() => {});
};
export function useRoomList(): RoomList {
  const provided = useContext(RoomListCtx);
  const state = useContext(StateCtx);
  const selfId = state.sessionContext?.userId ?? null;
  const fallback = useMemo<RoomList | null>(
    () =>
      provided
        ? null
        : {
            ...deriveRoomList(
              ordinaryRooms(state.rooms),
              selfTuckedRooms(state.users.values(), selfId),
              null,
              null,
              state.currentRoomId,
              state.lobbyOpen,
            ),
            writeOrder: sendOnly,
            writeTucked: sendOnly,
          },
    [
      provided,
      state.rooms,
      state.users,
      selfId,
      state.currentRoomId,
      state.lobbyOpen,
    ],
  );
  return provided ?? fallback!;
}

// Every room this viewer can name: their rooms in their own order, then the
// rooms an office owner hid from their view.
export function useEveryRoom(): RoomWire[] {
  const { rooms, allRooms } = useContext(StateCtx);
  return useMemo(() => roomFilterOptions(rooms, allRooms), [rooms, allRooms]);
}

export function useDispatch() {
  return useContext(DispatchCtx);
}

// The theme lives in its own file; its readers import it from here.
export {
  ThemeProvider,
  useFollowMemberTheme,
  useTheme,
} from "./theme-provider.tsx";

// Feature flags context - production defaults, demo overrides
const FeaturesCtx = createContext<Features>(PRODUCTION_FEATURES);

export function FeaturesProvider({
  features,
  children,
}: {
  features: Features;
  children: ReactNode;
}) {
  return (
    <FeaturesCtx.Provider value={features}>{children}</FeaturesCtx.Provider>
  );
}

export function useFeatures() {
  return useContext(FeaturesCtx);
}
