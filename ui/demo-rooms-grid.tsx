// The landing's six-room hero, /demo?embed&rooms=<name>,<name>: one demo that
// draws several rooms in a grid, so a ghost that leaves one room turns up in
// another. The grid's sizes are shares of the width, as in the page around it,
// so the page's still picture and the live rooms line up at every width.
import { memo, useLayoutEffect, useMemo, useState } from "react";
import { FeaturesProvider, StateCtx, useAppState } from "./store.tsx";
import { HERO_FEATURES } from "./demo-hero.tsx";
import { RoomScene } from "./office/RoomScene.tsx";
import { CSS, OFFICE_PAGE_CSS } from "./styles.ts";

// A room draws in this box, then scales to its tile.
const BOX = { w: 1000, h: 750 } as const;
// The room fills the box: its walls and its front corner touch the edges.
const FRAME = { top: "62.1%", scale: 1.015 } as const;
// The gap and the padding, by the number of columns, in shares of the width.
const GAP = { 2: 8 / 390, 3: 8 / 1440 } as const;

const Tile = memo(function Tile({
  roomId,
  width,
}: {
  roomId: string;
  width: number;
}) {
  const state = useAppState();
  const value = useMemo(
    () => ({
      ...state,
      currentRoomId: roomId,
      lobbyOpen: false,
      isMobile: false,
      // No agent starts to sweat while the page is open.
      workingSince: new Map<string, number>(),
    }),
    [state, roomId],
  );
  return (
    <div
      data-grid-room={roomId}
      style={{
        width,
        height: (width * BOX.h) / BOX.w,
        overflow: "hidden",
        contain: "strict",
      }}
    >
      <div
        style={{
          position: "relative",
          width: BOX.w,
          height: BOX.h,
          transform: `scale(${width / BOX.w})`,
          transformOrigin: "0 0",
        }}
      >
        <StateCtx.Provider value={value}>
          <FeaturesProvider features={HERO_FEATURES}>
            <RoomScene frame={FRAME} marker="mini" />
          </FeaturesProvider>
        </StateCtx.Provider>
      </div>
    </div>
  );
});

export function DemoRoomsGrid({ names }: { names: readonly string[] }) {
  const { rooms } = useAppState();
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setWidth(document.documentElement.clientWidth);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  // The number of rooms picks the grid, never the width: the page's still
  // picture has one grid at each width.
  const cols = names.length > 4 ? 3 : 2;
  const gap = GAP[cols] * width;
  const tile = (width - gap * (cols + 1)) / cols;
  const shown = names.flatMap((name) => {
    const room = rooms.find((r) => r.name === name);
    return room ? [room.id] : [];
  });
  return (
    <>
      <style>{CSS + OFFICE_PAGE_CSS}</style>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, ${tile}px)`,
          gap,
          padding: gap,
        }}
      >
        {width > 0 &&
          shown.map((id) => <Tile key={id} roomId={id} width={tile} />)}
      </div>
    </>
  );
}
