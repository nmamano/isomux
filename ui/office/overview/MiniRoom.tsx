// One small room of the office overview (task 6edb6b07): the room's real
// scene (RoomScene) under a state override, frozen (the miniature feature
// flag) and not interactive. It re-renders only when its own inputs
// (miniRoomInputs) change: other state (logs, asks, other rooms) does not
// reach the scene.
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LOBBY_ROOM_ID } from "../../../shared/types.ts";
import {
  FeaturesProvider,
  StateCtx,
  useAppState,
  useFeatures,
  type AppState,
} from "../../store.tsx";
import { RoomScene } from "../RoomScene.tsx";
import { miniRoomInputs, sameMiniInputs } from "./mini-inputs.ts";

/** The box a small room draws in, before the overview's scale: the room
 *  view's embed frame on a computer. */
export const MINI_BOX = { w: 900, h: 760 } as const;
export const MINI_FRAME = { top: "64%", scale: 0.9 } as const;

/** The state a small room's scene reads: the room current, on a computer. */
function sceneState(state: AppState, roomId: string): AppState {
  const lobby = roomId === LOBBY_ROOM_ID;
  return {
    ...state,
    currentRoomId: lobby ? state.currentRoomId : roomId,
    lobbyOpen: lobby,
    isMobile: false,
  };
}

const MiniScene = memo(function MiniScene({ value }: { value: AppState }) {
  const features = useFeatures();
  const mini = useMemo(
    () => ({ ...features, embed: true, miniature: true }),
    [features],
  );
  return (
    <StateCtx.Provider value={value}>
      <FeaturesProvider features={mini}>
        <RoomScene frame={MINI_FRAME} marker="mini" />
      </FeaturesProvider>
    </StateCtx.Provider>
  );
});

export function MiniRoom({ roomId }: { roomId: string }) {
  const state = useAppState();
  const inputs = miniRoomInputs(state, roomId);
  // Render-phase derived state: the scene's state is taken again only when
  // the room's inputs change, so the memo above holds otherwise.
  const [held, setHeld] = useState(() => ({
    roomId,
    inputs,
    value: sceneState(state, roomId),
  }));
  let shown = held;
  if (held.roomId !== roomId || !sameMiniInputs(held.inputs, inputs)) {
    shown = { roomId, inputs, value: sceneState(state, roomId) };
    setHeld(shown);
  }
  // The scene's SVG animations (SMIL: monitors, plants, characters) stand
  // still too: CSS cannot stop them. A new render may add an SVG.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const svg of box.current?.querySelectorAll("svg") ?? [])
      if (typeof svg.pauseAnimations === "function") svg.pauseAnimations();
  });
  return (
    <div
      ref={box}
      style={{
        position: "relative",
        width: MINI_BOX.w,
        height: MINI_BOX.h,
      }}
    >
      <MiniScene value={shown.value} />
    </div>
  );
}
