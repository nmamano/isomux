// The office overview (task 6edb6b07): every room the member can open as one
// isometric building around the Lobby, each drawn with its real scene,
// scaled down. Nearer rooms cover the rooms behind them; two rooms share one
// thick wall. A click or tap on a room flies into it and opens it. Messages
// between agents in two rooms arc between them. Wheel, pinch and drag zoom
// and pan the building.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { isBackSeat } from "../../../shared/desks.ts";
import { LOBBY_ROOM_ID, type AgentInfo } from "../../../shared/types.ts";
import {
  isWorkingState,
  useAppState,
  useDispatch,
  useFeatures,
  useRoomList,
} from "../../store.tsx";
import { useI18n } from "../../i18n.tsx";
import { isTouchPrimary } from "../../touch-primary.ts";
import { looksLikeMouseWheel } from "../useViewport.ts";
import { Courier } from "./Courier.tsx";
import { crossRoomFlights } from "./flights.ts";
import { overviewRoomOrder, placeBuilding, type Cell } from "./layout.ts";
import { MINI_BOX, MINI_FRAME, MiniRoom } from "./MiniRoom.tsx";
import { FLOOR_BACK_Y, WALL_TOP_Y } from "../grid.ts";
import { useRecordingRedactor } from "../../recording-mode.ts";

type Pt = { x: number; y: number };

/** A box in the overview's own pixels (its top-left corner is 0, 0). */
export interface ViewBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OfficeOverviewProps {
  /** The room view's scene box as the member saw it at the open (the
   *  camera's start), or null (no camera). */
  startBox: ViewBox | null;
  /** The room view's scene box at rest: where a fly-in lands. */
  restBox: ViewBox | null;
  /** The room or the Lobby (LOBBY_ROOM_ID) the overview opened from. */
  fromRoomId: string | null;
  /** Where App's number keys reach the overview. */
  controlsRef?: RefObject<OverviewControls | null>;
}

export interface OverviewControls {
  /** Flies into place n (1 is the Lobby, then the rooms in the overview's
   *  order); false when there is no such place. */
  openPlace: (n: number) => boolean;
  /** Flies back into the room the overview opened over (Esc, the building
   *  tab); false when there is none or the camera already flies, and the
   *  caller closes the overview at once. */
  close: () => boolean;
}

/** The camera: pulling back at the open, still, or flying into a room it
 *  opens when it lands. */
type Camera =
  { kind: "opening" } | { kind: "idle" } | { kind: "flying"; roomId: string };

// A small room's floor corners in its box (MINI_BOX): the scene box sits at
// 50% / 64% at scale 0.9, and the floor's corners are back 475,140, sides
// 0,377.5 and 950,377.5, front 475,615 in scene px (ui/office/grid.ts).
const FLOOR = {
  back: { x: 450, y: 297.4 },
  left: { x: 22.5, y: 511.1 },
  right: { x: 877.5, y: 511.1 },
  front: { x: 450, y: 724.9 },
};
// The scene's floor side corners sit this far down its box (grid.ts).
const SCENE_FLOOR_Y = 377.5 / 700;
// The scene walls' top at the back corner, box px: the walls show whole.
const WALL_TOP = FLOOR.back.y - (FLOOR_BACK_Y - WALL_TOP_Y) * MINI_FRAME.scale;
const HALF_DX = FLOOR.right.x - FLOOR.back.x;
const HALF_DY = FLOOR.front.y - FLOOR.right.y;
// A wall, and so the gap between two rooms, in room sides.
const WALL_T = 0.07;
// The plate reaches this far past the rooms, in room sides.
const MARGIN = WALL_T + 0.02;
// The plate's base, box px.
const BASE = 70;
// The top of the plate and of the walls.
const PLATE_TOP = "#9c9384";
// Room above the top room for its plaque, screen px.
const NAME_PAD = 46;
const CAMERA_MS = 520;
const CAMERA_EASE = "cubic-bezier(.4,0,.2,1)";
// The pull back waits at its start for two frames in a row this close, at
// most HOLD_MAX_MS. PARK_MS only has to be longer than any wait.
const CALM_FRAME_MS = 100;
const HOLD_MAX_MS = 1000;
const PARK_MS = 60_000;
const FLIGHT_MS = 2600;
const MAX_ZOOM = 4;
// A drag past this many px is a pan, not a click.
const DRAG_PX = 4;

function reducedMotion(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** The name, cut at a character and ended with "…" when it is wider
 *  than max px. */
function fitName(
  name: string,
  size: number,
  max: number,
  measure: (text: string, size: number) => number,
): string {
  if (measure(name, size) <= max) return name;
  const chars = Array.from(name);
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const cut = `${chars.slice(0, mid).join("").trimEnd()}…`;
    if (measure(cut, size) <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join("").trimEnd()}…`;
}

const plaqueFamily = () =>
  getComputedStyle(document.documentElement)
    .getPropertyValue("--font-ui")
    .trim() || "sans-serif";

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** A measure of room names in the plaque's font. It reads the font once
 *  and keeps each width: the overview renders on every store change. */
function plaqueMeasure(): (text: string, size: number) => number {
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  const ctx = measureCtx;
  if (!ctx) return (text, size) => text.length * size * 0.56;
  const family = plaqueFamily();
  const widths = new Map<string, number>();
  return (text, size) => {
    const key = `${size}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      ctx.font = `650 ${size}px ${family}`;
      w = ctx.measureText(text).width;
      widths.set(key, w);
    }
    return w;
  };
}

/** The room outline: both back walls up to `top`, and the floor. */
function outline(top: number): Pt[] {
  const h = FLOOR.back.y - top;
  return [
    { x: FLOOR.left.x, y: FLOOR.left.y - h },
    { x: FLOOR.back.x, y: top },
    { x: FLOOR.right.x, y: FLOOR.right.y - h },
    FLOOR.right,
    FLOOR.front,
    FLOOR.left,
  ];
}

const poly = (pts: Pt[]) => pts.map((q) => `${q.x},${q.y}`).join(" ");

interface Placed {
  id: string;
  name: string;
  agents: AgentInfo[];
  cell: Cell;
  /** The box's top-left, box px from the grid's top-left. */
  at: Pt;
}

interface View {
  z: number;
  x: number;
  y: number;
}

export function OfficeOverview({
  startBox,
  restBox,
  fromRoomId,
  controlsRef,
}: OfficeOverviewProps) {
  const dispatch = useDispatch();
  const { agents, needsAttention, flights } = useAppState();
  const list = useRoomList();
  const { t } = useI18n();
  const { overviewFirst, embed } = useFeatures();
  const [textWidth, setTextWidth] = useState(plaqueMeasure);
  // A load at the overview measures the names before the font is there:
  // measure again with it.
  useEffect(() => {
    const font = `650 12px ${plaqueFamily()}`;
    if (!document.fonts || document.fonts.check(font)) return;
    let gone = false;
    void document.fonts.load(font).then(
      () => {
        if (!gone) setTextWidth(() => plaqueMeasure());
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, []);
  const redact = useRecordingRedactor();
  const lobbyName = t("common.lobby");
  const rooms = useMemo(
    () => overviewRoomOrder({ tabs: list.tabs, rooms: list.rooms }),
    [list.tabs, list.rooms],
  );
  const plan = useMemo(() => placeBuilding(rooms.length), [rooms.length]);

  // The overview's size. happy-dom lays nothing out: a computer's window.
  const rootRef = useRef<HTMLDivElement>(null);
  // measured: the layout below has the real size (the camera's start
  // needs it).
  const [size, setSize] = useState({ w: 0, h: 0, measured: false });
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () =>
      setSize({ w: el.clientWidth, h: el.clientHeight, measured: true });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = size.w || 1280;
  const height = size.h || 800;

  // The building: each room's box on the grid, by cell.
  const sx = HALF_DX * (1 + WALL_T);
  const sy = HALF_DY * (1 + WALL_T);
  const cellAt = ([i, j]: Cell): Pt => ({ x: (i - j) * sx, y: (i + j) * sy });
  const xs = plan.plate.map((c) => cellAt(c).x);
  const minX = Math.min(...xs);
  const gridW = Math.max(...xs) - minX + MINI_BOX.w;
  const gridH = Math.max(...plan.plate.map((c) => cellAt(c).y)) + MINI_BOX.h;
  const front = (roomId: string) =>
    agents
      .filter(
        (a) =>
          a.roomId === roomId &&
          (roomId === LOBBY_ROOM_ID || !isBackSeat(a.desk)),
      )
      .sort((a, b) => a.desk - b.desk);
  const placed: Placed[] = [
    {
      id: LOBBY_ROOM_ID,
      name: lobbyName,
      agents: front(LOBBY_ROOM_ID),
      cell: plan.lobby,
      at: { x: cellAt(plan.lobby).x - minX, y: cellAt(plan.lobby).y },
    },
    ...rooms.map((r, n) => ({
      id: r.id,
      name: r.name,
      agents: front(r.id),
      cell: plan.cells[n],
      at: { x: cellAt(plan.cells[n]).x - minX, y: cellAt(plan.cells[n]).y },
    })),
  ];
  const byId = new Map(placed.map((p) => [p.id, p]));
  // Back to front, so nearer rooms cover the rooms behind them.
  const ordered = [...placed].sort(
    (a, b) => a.cell[0] + a.cell[1] - (b.cell[0] + b.cell[1]),
  );

  // The scale that fits the building, its plate and its base.
  const top = WALL_TOP;
  const extraX = 2 * MARGIN * HALF_DX;
  const extraY = 2 * MARGIN * HALF_DY + BASE;
  // A phone crops the outer corners a little, as the room view crops its
  // wall ends there. The demo opens here, so it shows the whole building.
  const phone = width < 640;
  const crop = phone && !overviewFirst ? 1.22 : 1;
  const scale = Math.min(
    (width * crop) / (gridW + 2 * extraX),
    (height - NAME_PAD) / (gridH - top + 30 + extraY),
  );
  // Names shrink with the building on a small screen.
  // The landing's hero keeps them large, with the name alone.
  const hero = embed && overviewFirst === true;
  const ls = Math.max(hero ? 1 : 0.62, Math.min(1, scale / 0.3));
  const shownH = (gridH - top + 30 + extraY) * scale + NAME_PAD;
  const ox = (width - gridW * scale) / 2;
  // The demo's whole building is small on a phone: it stands near the top.
  const above = phone && overviewFirst && !embed ? 0.25 : 0.5;
  const oy = Math.max(0, (height - shownH) * above) + NAME_PAD;
  const tx = (x: number) => ox + x * scale;
  const ty = (y: number) => oy + (y - top) * scale;
  const center = (p: Placed): Pt => ({
    x: tx(p.at.x + FLOOR.back.x),
    y: ty(p.at.y + (FLOOR.back.y + FLOOR.front.y) / 2),
  });
  // A point of the floor grid on screen, (u, v) in room sides from the back
  // corner of cell (0, 0); z lifts it by box px.
  const sp = 1 + WALL_T;
  const P = (u: number, v: number, z = 0): Pt => ({
    x: tx(FLOOR.back.x - minX + (u - v) * HALF_DX),
    y: ty(FLOOR.back.y + (u + v) * HALF_DY - z),
  });

  // The member's zoom and pan, on the layer inside the camera. Kept in a ref
  // and written to the style: a drag does not re-render the building.
  const camRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const view = useRef<View>({ z: 1, x: 0, y: 0 });
  const applyView = () => {
    const v = view.current;
    v.z = Math.max(1, Math.min(MAX_ZOOM, v.z));
    v.x = Math.max(width * (1 - v.z), Math.min(0, v.x));
    v.y = Math.max(height * (1 - v.z), Math.min(0, v.y));
    if (viewRef.current)
      viewRef.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
  };
  const zoomAt = (cx: number, cy: number, factor: number) => {
    const v = view.current;
    const z = Math.max(1, Math.min(MAX_ZOOM, v.z * factor));
    v.x = cx - (z / v.z) * (cx - v.x);
    v.y = cy - (z / v.z) * (cy - v.y);
    v.z = z;
    applyView();
  };

  // The camera: the transform that puts a room exactly where the room view
  // draws it (its floor on the room view's floor, through the member's zoom
  // and pan); none shows the whole building.
  const roomCamera = (id: string, box: ViewBox | null): string | null => {
    const p = byId.get(id);
    if (!p || !box || box.width <= 0) return null;
    const v = view.current;
    const mx = v.z * tx(p.at.x + FLOOR.left.x) + v.x;
    const my = v.z * ty(p.at.y + FLOOR.left.y) + v.y;
    const lx = box.left;
    const ly = box.top + SCENE_FLOOR_Y * box.height;
    const kk = box.width / ((FLOOR.right.x - FLOOR.left.x) * scale * v.z);
    return `translate(${lx - kk * mx}px, ${ly - kk * my}px) scale(${kk})`;
  };

  // Open: start on the room the member came from, then pull back. Names
  // show only while the camera is idle. A click flies into a room, then
  // opens it. The thick walls are not in the room view: they fade in with
  // the pull back and out with the flight (data-walls on the root).
  // The browser's layers must be the same before and after the move: a layer
  // made at its end starts empty, and the building blinks. So the camera,
  // the walls and the plaques keep will-change, and each room has an opaque
  // background (without one, Chrome splits a room at its texts during the
  // move, on a 1x screen). The camera's is opacity, not transform: under
  // transform, Chrome does not draw the layers again at the new scale, and
  // the rooms stay jagged at rest and blurry when zoomed in. Under opacity
  // it keeps the old picture until the sharp one is drawn.
  // The pull back waits until the building is painted: WebKit counts the
  // time of the first paint as part of the move, and a slow phone would see
  // only its end. The wait is a running animation parked at the start, not
  // a paused one: WebKit makes the layers outside the screen only when the
  // animation runs, and their paint must fall in the wait too.
  const [camera, setCamera] = useState<Camera>({ kind: "opening" });
  const opened = () =>
    setCamera((c) => (c.kind === "opening" ? { kind: "idle" } : c));
  const stopPullBack = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!size.measured) return;
    const el = camRef.current;
    const start = fromRoomId ? roomCamera(fromRoomId, startBox) : null;
    if (!el || !start || reducedMotion()) {
      opened();
      return;
    }
    const root = rootRef.current;
    if (root) root.dataset.walls = "none";
    const move = el.animate(
      [
        { transform: start, offset: 0 },
        {
          transform: start,
          offset: PARK_MS / (PARK_MS + CAMERA_MS),
          easing: CAMERA_EASE,
        },
        { transform: "none", offset: 1 },
      ],
      { duration: PARK_MS + CAMERA_MS },
    );
    let first: number | null = null;
    let last = 0;
    let calm = 0;
    const onFrame = (now: number) => {
      first ??= now;
      calm = now > first && now - last < CALM_FRAME_MS ? calm + 1 : 0;
      last = now;
      if (calm < 2 && now - first < HOLD_MAX_MS) {
        frame = requestAnimationFrame(onFrame);
        return;
      }
      move.currentTime = PARK_MS;
      if (root) delete root.dataset.walls;
    };
    let frame = requestAnimationFrame(onFrame);
    const stop = () => {
      cancelAnimationFrame(frame);
      move.cancel();
      stopPullBack.current = null;
    };
    move.onfinish = () => {
      stop();
      // Still off after a page hidden for longer than the park.
      if (root) delete root.dataset.walls;
      opened();
    };
    stopPullBack.current = stop;
    return stop;
    // Once per open, on the measured layout: the overview mounts on each
    // open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.measured]);

  // Clicks during the flight do nothing; an unmount (Esc, a tab) cancels
  // the open. The ref only clears the flight's timer.
  const flight = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (flight.current) clearTimeout(flight.current);
    },
    [],
  );
  const roomIds = useRef(new Set<string>());
  useEffect(() => {
    roomIds.current = new Set(placed.map((p) => p.id));
  });
  const open = (id: string) => {
    if (id === LOBBY_ROOM_ID) dispatch({ type: "set_lobby_open", open: true });
    else dispatch({ type: "set_current_room", roomId: id });
  };
  const go = (id: string) => {
    if (camera.kind === "flying") return;
    if (reducedMotion()) {
      open(id);
      return;
    }
    setCamera({ kind: "flying", roomId: id });
    const el = camRef.current;
    const end = roomCamera(id, restBox);
    if (el && end) {
      // A click before the pull back ends: the flight starts where the
      // camera is now.
      if (stopPullBack.current) {
        const at = getComputedStyle(el).transform;
        stopPullBack.current();
        el.style.transition = "none";
        el.style.transform = at;
        void el.getBoundingClientRect();
      }
      el.style.transition = `transform ${CAMERA_MS}ms ${CAMERA_EASE}`;
      el.style.transform = end;
      if (rootRef.current) rootRef.current.dataset.walls = "out";
    }
    flight.current = setTimeout(() => {
      flight.current = null;
      // A room deleted during the flight opens nothing: the building shows
      // again.
      if (roomIds.current.has(id)) {
        open(id);
        return;
      }
      setCamera({ kind: "idle" });
      if (el) el.style.transform = "none";
      if (rootRef.current) delete rootRef.current.dataset.walls;
    }, CAMERA_MS);
  };

  // Pan and zoom: a drag pans, two fingers pinch, the wheel zooms (a mouse
  // wheel or a trackpad pinch) or pans (a trackpad scroll). A drag past a
  // few px is no click on a room.
  const dragged = useRef(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const pointers = new Map<number, Pt>();
    let last: { mid: Pt; dist: number } | null = null;
    let downAt: Pt | null = null;
    const local = (e: { clientX: number; clientY: number }): Pt => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const shape = () => {
      const pts = [...pointers.values()];
      const mid =
        pts.length > 1
          ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }
          : pts[0];
      const dist =
        pts.length > 1
          ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
          : 0;
      return { mid, dist };
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) {
        dragged.current = false;
        downAt = local(e);
      }
      last = shape();
    };
    const onMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId)) return;
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (
        downAt &&
        !dragged.current &&
        Math.hypot(p.x - downAt.x, p.y - downAt.y) < DRAG_PX
      )
        return;
      dragged.current = true;
      const now = shape();
      if (last) {
        const v = view.current;
        v.x += now.mid.x - last.mid.x;
        v.y += now.mid.y - last.mid.y;
        if (now.dist > 0 && last.dist > 0)
          zoomAt(now.mid.x, now.mid.y, now.dist / last.dist);
        else applyView();
      }
      last = now;
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      last = pointers.size > 0 ? shape() : null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const p = local(e);
      if (e.ctrlKey) zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.01));
      else if (looksLikeMouseWheel(e))
        zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.002));
      else {
        view.current.x -= e.deltaX;
        view.current.y -= e.deltaY;
        applyView();
      }
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      el.removeEventListener("wheel", onWheel);
    };
    // The handlers read the layout through applyView and zoomAt, which a
    // resize changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height]);
  const click = (id: string) => {
    if (dragged.current) return;
    go(id);
  };
  // Each render: go reads this render's camera.
  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = {
      openPlace: (n) => {
        const place = placed[n - 1];
        if (!place) return false;
        go(place.id);
        return true;
      },
      close: () => {
        if (camera.kind === "flying" || !fromRoomId || !byId.has(fromRoomId))
          return false;
        go(fromRoomId);
        return true;
      },
    };
    return () => {
      controlsRef.current = null;
    };
  });

  const onKey = (id: string) => (e: ReactKeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    go(id);
  };

  // Envelopes: the store's flights between two drawn rooms, from the open
  // on (a flight already in the store is not replayed), none with reduced
  // motion.
  const [before] = useState(() => new Set(flights.map((f) => f.id)));
  const [landed, setLanded] = useState<ReadonlySet<number | string>>(
    () => new Set(),
  );
  const [still] = useState(reducedMotion);
  const drawnIds = useMemo(
    () => new Set([LOBBY_ROOM_ID, ...rooms.map((r) => r.id)]),
    [rooms],
  );
  const airborne = still
    ? []
    : crossRoomFlights(flights, agents, drawnIds).filter(
        (f) => !before.has(f.key as number) && !landed.has(f.key),
      );

  // Plaques: the room's name on its back corner, which no other room
  // covers, then a green dot and the count of front agents at work (none
  // shows nothing), and the attention badge.
  const lh = 19 * ls;
  const plaques = ordered.map((p) => {
    const at = {
      x: tx(p.at.x + FLOOR.back.x),
      // The plaque's top on the wall top at the room's back corner.
      y: ty(p.at.y + top) + lh,
    };
    const asking = p.agents.filter((a) => needsAttention.has(a.id)).length;
    const fs = 11.5 * ls;
    const working = hero
      ? 0
      : p.agents.filter((a) => isWorkingState(a.state)).length;
    const countW = working > 0 ? textWidth(String(working), fs) : 0;
    const workW = working > 0 ? 6 * ls + 5.2 * ls + 3.5 * ls + countW : 0;
    const badge = asking > 0 ? 7 * ls + 1 : 0;
    // Two rooms side by side have their plaques 2·sx apart, so a plaque
    // with its badge stays inside that width: a long name ends in "…".
    // The room's hit target keeps the full name.
    const nameMax = 2 * sx * scale - 6 - 2 * badge - workW - 18 * ls;
    // Fit the shown name: Recording mode swaps words only after the commit,
    // and a cut inside a hidden word would leave a piece it no longer
    // matches. The layer then finds nothing to swap here, since a stand-in
    // never holds a word (recordingWordsProblem).
    const shownName = redact ? redact(p.name) : p.name;
    const name = fitName(shownName, fs, nameMax, textWidth);
    const textW = textWidth(name, fs);
    const lw = textW + workW + 18 * ls;
    // A phone crops the building's outer corners: the plaque stays on
    // screen, with the attention badge on its right edge.
    at.x = Math.max(lw / 2 + 4, Math.min(width - lw / 2 - badge - 4, at.x));
    return { p, at, fs, working, asking, badge, name, textW, lw };
  });
  // A plaque the screen edge moved pushes its neighbours on the same row
  // aside, so no plaque covers another.
  const rows = new Map<number, typeof plaques>();
  for (const q of plaques) {
    const row = q.p.cell[0] + q.p.cell[1];
    rows.set(row, [...(rows.get(row) ?? []), q]);
  }
  for (const row of rows.values()) {
    row.sort((a, b) => a.at.x - b.at.x);
    for (let k = row.length - 2; k >= 0; k--) {
      const [q, next] = [row[k], row[k + 1]];
      const right = next.at.x - next.lw / 2 - 4 - q.badge - q.lw / 2;
      q.at.x = Math.max(q.lw / 2 + 4, Math.min(q.at.x, right));
    }
    for (let k = 1; k < row.length; k++) {
      const [prev, q] = [row[k - 1], row[k]];
      const left = prev.at.x + prev.lw / 2 + prev.badge + 4 + q.lw / 2;
      q.at.x = Math.max(q.at.x, left);
    }
  }
  const labels: ReactNode[] = plaques.map((q) => {
    const { p, at, fs, working, asking, name, textW, lw } = q;
    return (
      <g
        key={p.id}
        data-overview-plaque={p.id}
        transform={`translate(${at.x} ${at.y})`}
        onClick={() => click(p.id)}
        style={{ cursor: "pointer" }}
      >
        <rect
          x={-lw / 2 + 1}
          y={-lh + 2}
          width={lw}
          height={lh}
          rx={4 * ls}
          fill="rgba(0,0,0,0.28)"
        />
        <rect
          x={-lw / 2}
          y={-lh}
          width={lw}
          height={lh}
          rx={4 * ls}
          fill="#fbf7ef"
          stroke="#8f8576"
          strokeWidth={1}
        />
        <text
          x={-lw / 2 + 9 * ls}
          y={-lh / 2}
          dy={fs * 0.36}
          fontSize={fs}
          fontWeight={650}
          fill="#3b352d"
          fontFamily="var(--font-ui)"
        >
          {name}
        </text>
        {working > 0 && (
          <g data-overview-working={working}>
            <circle
              cx={-lw / 2 + 9 * ls + textW + 6 * ls + 2.6 * ls}
              cy={-lh / 2}
              r={2.6 * ls}
              fill="var(--green)"
            />
            <text
              x={-lw / 2 + 9 * ls + textW + 6 * ls + 5.2 * ls + 3.5 * ls}
              y={-lh / 2}
              dy={fs * 0.36}
              fontSize={fs}
              fontWeight={650}
              fill="#3b352d"
              fontFamily="var(--font-ui)"
            >
              {working}
            </text>
          </g>
        )}
        {asking > 0 && (
          <g
            data-overview-attention=""
            transform={`translate(${lw / 2} ${-lh})`}
          >
            <circle
              r={7 * ls}
              fill="var(--orange)"
              stroke="#fbf7ef"
              strokeWidth={1.5}
            />
            <text
              textAnchor="middle"
              dy={3.2 * ls}
              fontSize={9 * ls}
              fontWeight={700}
              fill="#fff"
            >
              {asking}
            </text>
          </g>
        )}
      </g>
    );
  });

  // The floor plate: a square under each taken cell with its half of the
  // wall round it, its front sides where no room stands in front, and a
  // blurred shadow on the ground.
  const m = MARGIN;
  const taken = new Set(plan.plate.map(([i, j]) => `${i},${j}`));
  const squares = plan.plate.map(([i, j]) => ({
    i,
    j,
    a: i * sp - m,
    b: i * sp + 1 + m,
    c: j * sp - m,
    d: j * sp + 1 + m,
  }));
  const plate: ReactNode[] = [
    <g key="shadow" filter="url(#ov-ground)" opacity={0.55}>
      {squares.map((q, n) => (
        <polygon
          key={n}
          points={poly([
            P(q.a + 0.05, q.c + 0.05, -BASE - 10),
            P(q.b + 0.12, q.c + 0.05, -BASE - 10),
            P(q.b + 0.12, q.d + 0.12, -BASE - 10),
            P(q.a + 0.05, q.d + 0.12, -BASE - 10),
          ])}
          fill="#000"
        />
      ))}
    </g>,
  ];
  for (const q of squares) {
    if (!taken.has(`${q.i},${q.j + 1}`))
      plate.push(
        <polygon
          key={`sl${q.i},${q.j}`}
          points={poly([
            P(q.a, q.d),
            P(q.b, q.d),
            P(q.b, q.d, -BASE),
            P(q.a, q.d, -BASE),
          ])}
          fill="#6e6457"
        />,
      );
    if (!taken.has(`${q.i + 1},${q.j}`))
      plate.push(
        <polygon
          key={`sr${q.i},${q.j}`}
          points={poly([
            P(q.b, q.c),
            P(q.b, q.d),
            P(q.b, q.d, -BASE),
            P(q.b, q.c, -BASE),
          ])}
          fill="#8a7f70"
        />,
      );
  }
  for (const q of squares)
    plate.push(
      <polygon
        key={`pl${q.i},${q.j}`}
        points={poly([P(q.a, q.c), P(q.b, q.c), P(q.b, q.d), P(q.a, q.d)])}
        fill={PLATE_TOP}
        stroke={PLATE_TOP}
        strokeWidth={1}
      />,
    );

  // A room's two back walls, thick: the cap and the two end faces, from
  // the room's own wall top outward, so a wall covers only the room behind
  // it. The plate's greys.
  const wallH = FLOOR.back.y - top;
  const thickWalls = ([i, j]: Cell): ReactNode => {
    const u0 = i * sp;
    const v0 = j * sp;
    const tw = WALL_T;
    const L = P(u0, v0 + 1, wallH);
    const B = P(u0, v0, wallH);
    const R = P(u0 + 1, v0, wallH);
    const Lo = P(u0 - tw, v0 + 1, wallH);
    const Bo = P(u0 - tw, v0 - tw, wallH);
    const Ro = P(u0 + 1, v0 - tw, wallH);
    return (
      <g data-overview-wall="">
        <polygon
          points={poly([L, Lo, P(u0 - tw, v0 + 1), P(u0, v0 + 1)])}
          fill="#6e6457"
        />
        <polygon
          points={poly([R, Ro, P(u0 + 1, v0 - tw), P(u0 + 1, v0)])}
          fill="#8a7f70"
        />
        <polygon
          points={poly([L, B, R, Ro, Bo, Lo])}
          fill={PLATE_TOP}
          stroke={PLATE_TOP}
          strokeWidth={1}
        />
      </g>
    );
  };

  const hull = outline(top);
  const hullAt = (p: Placed) =>
    hull.map((q) => `${tx(p.at.x + q.x)},${ty(p.at.y + q.y)}`).join(" ");
  // A place's number: 1 is the Lobby, then the rooms (as openPlace).
  const placeOf = new Map(placed.map((p, n) => [p.id, n + 1]));
  // The hover outline: a room's outline lights while its hit target is
  // hovered or focused. It paints in the room's own layer, so the rooms in
  // front cover it.
  const outlineCss = placed
    .map((_, n) => {
      const hit = `[data-overview-hit="${n + 1}"]`;
      return `[data-camera="idle"]:has(${hit}:hover, ${hit}:focus-visible) [data-overview-outline="${n + 1}"] { stroke: var(--accent); stroke-width: 3; }`;
    })
    .join("\n");
  const layer = {
    position: "absolute",
    inset: 0,
    overflow: "visible",
  } as const;
  const envelope = Math.max(0.45, Math.min(0.7, width / 1700));
  return (
    <div
      ref={rootRef}
      data-office-overview=""
      data-camera={camera.kind}
      role="region"
      aria-label={t("office.overview.label")}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 40,
        background: "var(--bg-base)",
        overflow: "hidden",
        touchAction: "none",
      }}
    >
      <style>{`
        [data-office-overview] [data-mini-scene],
        [data-office-overview] [data-mini-scene] * {
          animation: none !important;
          transition: none !important;
        }
        .ov-hit { fill: transparent; stroke: none; cursor: pointer; outline: none; }
        .ov-outline { fill: none; stroke: none; pointer-events: none; }
        [data-overview-wall] { will-change: opacity; transition: opacity ${CAMERA_MS}ms ${CAMERA_EASE}; }
        [data-walls] [data-overview-wall] { opacity: 0; }
        [data-walls="none"] [data-overview-wall] { transition: none; }
        ${outlineCss}
      `}</style>
      <div
        ref={camRef}
        style={{
          position: "absolute",
          inset: 0,
          transformOrigin: "0 0",
          willChange: "opacity",
        }}
      >
        <div
          ref={viewRef}
          style={{ position: "absolute", inset: 0, transformOrigin: "0 0" }}
        >
          <svg width={width} height={height} style={layer}>
            <defs>
              <filter
                id="ov-ground"
                x="-20%"
                y="-20%"
                width="140%"
                height="140%"
              >
                <feGaussianBlur stdDeviation={Math.max(4, 40 * scale)} />
              </filter>
            </defs>
            {plate}
          </svg>
          {ordered.map((p) => (
            <div key={p.id} style={{ ...layer, pointerEvents: "none" }}>
              <div
                inert
                style={{
                  position: "absolute",
                  left: tx(p.at.x),
                  top: ty(p.at.y),
                  width: MINI_BOX.w,
                  height: MINI_BOX.h,
                  transform: `scale(${scale})`,
                  transformOrigin: "0 0",
                  overflow: "hidden",
                  background: PLATE_TOP,
                  // Each small room paints on its own: a change in one does
                  // not repaint the others.
                  contain: "strict",
                  clipPath: `polygon(${hull.map((q) => `${q.x}px ${q.y}px`).join(",")})`,
                }}
              >
                <MiniRoom roomId={p.id} />
              </div>
              <svg width={width} height={height} style={layer}>
                {thickWalls(p.cell)}
                <polygon
                  className="ov-outline"
                  data-overview-outline={placeOf.get(p.id)}
                  points={hullAt(p)}
                />
              </svg>
            </div>
          ))}
          <svg width={width} height={height} style={layer}>
            {ordered.map((p) => (
              <polygon
                key={p.id}
                className="ov-hit"
                data-overview-room={p.id}
                data-overview-hit={placeOf.get(p.id)}
                role="button"
                tabIndex={0}
                aria-label={p.name}
                onClick={() => click(p.id)}
                onKeyDown={onKey(p.id)}
                points={hullAt(p)}
              >
                <title>{p.name}</title>
              </polygon>
            ))}
            <g
              style={{
                willChange: "opacity",
                opacity: camera.kind === "idle" ? 1 : 0,
                transition: camera.kind === "idle" ? "opacity 200ms" : "none",
              }}
            >
              {labels}
            </g>
            {airborne.map((f) => {
              const a = byId.get(f.from);
              const b = byId.get(f.to);
              if (!a || !b) return null;
              const p = center(a);
              const q = center(b);
              const lift = 50 + Math.hypot(q.x - p.x, q.y - p.y) * 0.3;
              const d = `M${p.x} ${p.y} Q${(p.x + q.x) / 2} ${Math.min(p.y, q.y) - lift} ${q.x} ${q.y}`;
              return (
                <Courier
                  key={f.key}
                  d={d}
                  ms={FLIGHT_MS}
                  onDone={() => setLanded((s) => new Set(s).add(f.key))}
                >
                  <g transform={`scale(${envelope})`}>
                    <rect
                      x={-13}
                      y={-9}
                      width={26}
                      height={18}
                      rx={3}
                      fill="#ffd166"
                      stroke="#b7791f"
                      strokeWidth={2}
                    />
                    <path
                      d="M-12 -7.5 L0 1 L12 -7.5"
                      fill="none"
                      stroke="#b7791f"
                      strokeWidth={2}
                      strokeLinejoin="round"
                    />
                  </g>
                </Courier>
              );
            })}
          </svg>
        </div>
      </div>
      {overviewFirst && !embed && (
        <div
          data-overview-hint=""
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            // Just under the building, or over its base on a low screen.
            top: Math.min(height - 60, oy - NAME_PAD + shownH + 12),
            display: "flex",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: camera.kind === "idle" ? 1 : 0,
            transition: camera.kind === "idle" ? "opacity 200ms" : "none",
          }}
        >
          <span
            style={{
              padding: "8px 16px",
              borderRadius: 999,
              background: "var(--accent)",
              color: "var(--bg-base)",
              fontSize: 14,
              fontWeight: 600,
              boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
            }}
          >
            {isTouchPrimary()
              ? t("demo.overview.tap")
              : t("demo.overview.click")}
          </span>
        </div>
      )}
    </div>
  );
}
