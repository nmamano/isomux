// One room's scene (task 6edb6b07): the walls, floor, props, desks, agents
// and member ghosts of a room, or the Lobby's scene, inside the scene box.
// The room view (OfficeView) and the office overview's small rooms both draw
// it; the room view keeps the chrome and every effect (the room turn, the
// floor move, the saved office shape, the viewport, the swipe, the dialogs).
// Interaction comes in as props: a scene given none of them does nothing on
// a click, and only the room view's scene ("room") writes to the server.
import { useState, type Ref } from "react";
import { LOBBY_ROOM_ID, ordinaryRooms } from "../../shared/types.ts";
import type { AgentInfo } from "../../shared/types.ts";
import type { TurnSide } from "./room-turn.ts";
import { useContext, useMemo } from "react";
import { SceneDecorationContext } from "./scene-decoration.tsx";
import { useAppState, useFeatures, useRoomList, useTheme } from "../store.tsx";
import { Floor, WallDoors, Walls, type WallInbox } from "./Floor.tsx";
import { RoomProps } from "./RoomProps.tsx";
import { useCurrentHomeLook, useRoomSkinVars } from "./skins/index.tsx";
import { homeJoins } from "./skins/home/HomeSpot.tsx";
import { GroundShadows } from "./GroundShadows.tsx";
import {
  Seasonal,
  deskTopItems,
  seasonalDesk,
  useSeasonalItems,
} from "./Seasonal.tsx";
import { DeskUnit } from "./DeskUnit.tsx";
import { EmptySlot } from "./EmptySlot.tsx";
import { DeskPlaceholder } from "./DeskPlaceholder.tsx";
import type { OfficeShapeDesk } from "../office-shape.ts";
import { GhostBody, GhostTag } from "./Ghost.tsx";
import {
  useGhostTransitions,
  LEFT_DOOR_COORD,
  RIGHT_DOOR_COORD,
} from "./useGhostTransitions.ts";
import { SCENE_W, SCENE_H } from "./grid.ts";
import { MessageFlights } from "./MessageFlights.tsx";
import { frontAnchors } from "./message-flight.ts";
import { LobbyScene } from "./lobby/index.ts";
import { ReceptionistFigure } from "./ReceptionistFigure.tsx";
import { crownHolder, employeeOfTheMinute } from "./lobby/employee.ts";
import { apiFetch } from "../api.ts";
import type {
  MoveAgentReq,
  SwapDesksReq,
} from "../../shared/contract-shapes.ts";
import { getRoomCounts } from "../components/MobileHeader.tsx";
import { useI18n } from "../i18n.tsx";
import {
  DESK_COUNT,
  BACK_ROOM_SEATS,
  isBackSeat,
  isValidDesk,
  hasBackRoom,
  roomIsFull as deskRoomIsFull,
} from "../../shared/desks.ts";
import { TrapDoor, type BackRoomAttention } from "./TrapDoor.tsx";
import { askCounts, openAsks } from "../asks-sync.ts";
import { inDefaultTaskList } from "../../shared/task-board.ts";

// Pixel size of a single ghost (width). ~50% of the agent character
// (52×68) so it reads as "small floating watcher" against the desks.
// Height scales proportionally inside the SVG viewBox.
const GHOST_SIZE = 40;

// A wall door while the office state loads: a name bar, no control.
const LOADING_DOOR = { label: "", loading: true };

/** HTML drop zone positioned over an SVG door - SVG elements are unreliable drag-and-drop targets */
// With no handlers (the office state is loading), it holds its place and
// takes no pointer (task ea29a8e2).
function DoorDropZone({
  side,
  onDrop,
  onDragOverChange,
  onClick,
}: {
  side: "left" | "right";
} & (
  | {
      onDrop: (deskIndex: number) => boolean;
      onDragOverChange: (over: boolean) => void;
      onClick: () => void;
    }
  | { onDrop?: never; onDragOverChange?: never; onClick?: never }
)) {
  const [reject, setReject] = useState(false);
  // Pixel positions within the 950×700 scene container, derived from the SVG door transforms
  const style: React.CSSProperties =
    side === "left"
      ? {
          position: "absolute",
          left: 0,
          top: 225,
          width: 85,
          height: 155,
          zIndex: 200,
        }
      : {
          position: "absolute",
          right: 0,
          top: 225,
          width: 85,
          height: 155,
          zIndex: 200,
        };
  if (!onClick || !onDrop || !onDragOverChange)
    return (
      <div
        data-no-pan
        data-door-drop={side}
        style={{ ...style, pointerEvents: "none" }}
      />
    );
  return (
    <div
      data-no-pan
      data-door-drop={side}
      style={{
        ...style,
        cursor: "pointer",
        background: reject ? "rgba(255,60,60,0.08)" : "transparent",
      }}
      onClick={onClick}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDragEnter={() => onDragOverChange(true)}
      onDragLeave={() => onDragOverChange(false)}
      onDrop={(e) => {
        e.preventDefault();
        onDragOverChange(false);
        const src = parseInt(e.dataTransfer.getData("text/plain"), 10);
        if (!isNaN(src)) {
          const ok = onDrop(src);
          if (!ok) {
            setReject(true);
            setTimeout(() => setReject(false), 400);
          }
        }
      }}
    />
  );
}

export interface RoomSceneProps {
  /** The scene box's place and static scale (sceneFrame). */
  frame: { top: string; scale: number };
  /** "room" marks the box data-floor-scene (the room view); "mini" marks it
   *  data-mini-scene with the room's id (an overview room), so no room-view
   *  code measures it. */
  marker: "room" | "mini";
  boxRef?: Ref<HTMLDivElement>;
  /** Wraps a click handler (the room view drops clicks that end a pan). */
  wrapClick?: <A extends unknown[]>(
    fn: (...args: A) => void,
  ) => (...args: A) => void;
  /** The desks this device last drew, while the office state loads. */
  loadingDesks?: readonly OfficeShapeDesk[];
  inbox?: WallInbox;
  onDoor?: (side: TurnSide, roomId: string) => void;
  onOpenLobby?: () => void;
  onOpenRoom?: (roomId: string) => void;
  onOpenAgent?: (agentId: string) => void;
  onOpenBackRoom?: () => void;
  onSpawn?: (desk: number) => void;
  onContextMenu?: (x: number, y: number, agent: AgentInfo) => void;
  onOpenUser?: (userId: string) => void;
  onOpenRoomSettings?: () => void;
  onOpenApps?: () => void;
  onOpenTasks?: () => void;
  onOpenCronjobs?: () => void;
  onOpenElevator?: () => void;
  onNewRoom?: () => void;
  onMoveGhost?: (spotId: string) => void;
}

const sameClick = <A extends unknown[]>(fn: (...args: A) => void) => fn;

export function RoomScene({
  frame,
  marker,
  boxRef,
  wrapClick = sameClick,
  loadingDesks = [],
  inbox,
  onDoor,
  onOpenLobby,
  onOpenRoom,
  onOpenAgent,
  onOpenBackRoom,
  onSpawn,
  onContextMenu,
  onOpenUser,
  onOpenRoomSettings,
  onOpenApps,
  onOpenTasks,
  onOpenCronjobs,
  onOpenElevator,
  onNewRoom,
  onMoveGhost,
}: RoomSceneProps) {
  const {
    agents,
    needsAttention,
    stateChangedAt,
    workingSince,
    office,
    tasks,
    currentRoomId,
    rooms: allRooms,
    presences,
    sessionContext,
    lobbyOpen,
    asks,
    answeredAsks,
    hasReceivedInitialState,
  } = useAppState();
  // Only the room view's scene writes to the server (desk swaps, drops).
  const live = marker === "room";
  const { miniature } = useFeatures();
  const askCountByAgent = useMemo(
    () => askCounts(openAsks(asks, answeredAsks)),
    [asks, answeredAsks],
  );
  const rooms = useMemo(() => ordinaryRooms(allRooms), [allRooms]);
  // The doors, their drop zones and the ghosts walk the room tabs, the tab
  // bar's own list (task 8070f62b); lookups by id use the full list.
  const { tabs } = useRoomList();
  // Employee of the Minute for the lobby plaque: the last agent to act,
  // office-wide, with a hold so a streaming agent's restamps do not swap the
  // face every second (ui/office/lobby/employee.ts).
  // The receptionist stands in the lobby next to the plaque; the plaque is
  // for the coworkers at the front desks; a busy back room would hold it.
  const leader = employeeOfTheMinute(
    agents.filter((a) => a.roomId !== "lobby" && !isBackSeat(a.desk)),
    stateChangedAt,
    rooms.map((r) => r.id),
  );
  const receptionist = agents.find((a) => a.roomId === "lobby");
  const leaderAt = leader ? (stateChangedAt.get(leader.id) ?? 0) : 0;
  // Render-phase derived state, the pattern GhostBody uses: the render that
  // sees a new holder records it and React re-renders once with it.
  const [held, setHeld] = useState<{ id: string; at: number } | null>(null);
  const nextHolder = crownHolder(
    held,
    leader ? { id: leader.id, at: leaderAt } : null,
  );
  if (nextHolder !== (held?.id ?? null)) {
    setHeld(
      nextHolder
        ? { id: nextHolder, at: stateChangedAt.get(nextHolder) ?? 0 }
        : null,
    );
  }
  const starAgent = held ? agents.find((a) => a.id === held.id) : undefined;
  const lobbyStar = starAgent
    ? { name: starAgent.name, outfit: starAgent.outfit }
    : null;
  // Index of the selected room among the tabs. Drives positional door nav
  // (prev/next neighbour); -1 when nothing is selected.
  const currentRoomIndex = tabs.findIndex((r) => r.id === currentRoomId);
  const openReceptionist = () => {
    if (receptionist) onOpenAgent?.(receptionist.id);
  };
  const { mode, cycleTheme } = useTheme();
  const decorateScene = useContext(SceneDecorationContext);
  const seasonalItems = useSeasonalItems();
  const { t } = useI18n();
  // The current room's skin, as theme-variable overrides for the scene
  // box below. The scene already paints its floor and its walls from
  // these, so a skin repaints them with no branch in the drawing; the tab bar,
  // the HUD and the panels sit outside that box and never see them.
  const skinVars = useRoomSkinVars();
  const homeLook = useCurrentHomeLook();
  const newRoomDoor = onNewRoom
    ? { label: t("office.newRoom.door"), onClick: onNewRoom }
    : null;
  const currentHasBackRoom = hasBackRoom(
    rooms.find((r) => r.id === currentRoomId),
  );
  // Until the office state arrives, the room scene draws what does not
  // depend on it, and placeholders of the desks this device last drew
  // (task ea29a8e2); nothing in it acts.
  const loading = !hasReceivedInitialState;
  const roomAgents = agents.filter((a) => a.roomId === currentRoomId);
  // The back room is drawn on its own screen; the front view shows only the
  // desks (task 5b503e32).
  const frontAgents = roomAgents.filter((a) => !isBackSeat(a.desk));
  const backAgents = roomAgents.filter((a) => isBackSeat(a.desk));
  // The filled places, which a home look's shared furniture joins.
  const frontDesks = new Set(frontAgents.map((a) => a.desk));
  const backCounts = getRoomCounts(backAgents);
  const seasonDesk = decorateScene
    ? seasonalDesk(
        seasonalItems,
        roomAgents.filter((a) => isValidDesk(a.desk)).map((a) => a.desk),
      )
    : null;
  const backAttention: BackRoomAttention = {
    agents: backAgents.length,
    working: backCounts.working,
    asking: backAgents.filter((a) => a.pendingPrompt != null).length,
    error: backCounts.error,
  };
  // A room takes no more agents when its front, and its back room where it
  // has one, are full: a door refuses such a room at once.
  const roomIsFull = (roomId: string) =>
    deskRoomIsFull(
      rooms.find((r) => r.id === roomId),
      agents.filter((x) => x.roomId === roomId).map((x) => x.desk),
    );
  // Final ghost placement list - natural desk / lobby positions, plus
  // door-slide overrides for ghosts whose presence just crossed into / out
  // of the room. The hook owns all per-ghost coordinate state; the scene
  // just renders the result.
  const {
    placements: ghostPlacements,
    leftDoorUses,
    rightDoorUses,
  } = useGhostTransitions(
    presences,
    roomAgents,
    lobbyOpen ? LOBBY_ROOM_ID : currentRoomId,
    tabs,
    sessionContext?.connectionId ?? null,
    LEFT_DOOR_COORD,
    RIGHT_DOOR_COORD,
  );
  const [leftDoorDragOver, setLeftDoorDragOver] = useState(false);
  const [rightDoorDragOver, setRightDoorDragOver] = useState(false);
  const [leftDoorReject, setLeftDoorReject] = useState(false);
  const [rightDoorReject, setRightDoorReject] = useState(false);

  return (
    <div
      ref={boxRef}
      {...(marker === "room"
        ? { "data-floor-scene": "" }
        : {
            "data-mini-scene": lobbyOpen
              ? LOBBY_ROOM_ID
              : (currentRoomId ?? ""),
          })}
      style={{
        // Custom properties are legal in an inline style but absent
        // from CSSProperties, the same cast Ghost.tsx makes.
        ...(skinVars as React.CSSProperties),
        position: "absolute",
        left: "50%",
        top: frame.top,
        transform: `translate(-50%, -50%) scale(${frame.scale})`,
        transformOrigin: "center center",
        width: SCENE_W,
        height: SCENE_H,
      }}
    >
      {lobbyOpen ? (
        <LobbyScene
          ownConnectionId={sessionContext?.connectionId ?? null}
          presences={presences}
          onMoveGhost={
            onMoveGhost &&
            sessionContext &&
            presences.some(
              (p) =>
                p.connectionId === sessionContext.connectionId &&
                p.currentRoomId === LOBBY_ROOM_ID,
            )
              ? onMoveGhost
              : undefined
          }
          onOpenUser={onOpenUser}
          rooms={rooms.map((r) => ({ id: r.id, name: r.name }))}
          officeName={office.name}
          star={lobbyStar}
          mode={mode}
          layout="nilo"
          jukebox
          starJar
          receptionist={
            receptionist
              ? {
                  node: (
                    <ReceptionistFigure
                      agent={receptionist}
                      needsAttention={needsAttention.has(receptionist.id)}
                      onClick={wrapClick(openReceptionist)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onContextMenu?.(e.clientX, e.clientY, receptionist);
                      }}
                    />
                  ),
                  button: {
                    name: receptionist.name,
                    onOpen: openReceptionist,
                  },
                }
              : undefined
          }
          loading={!hasReceivedInitialState}
          rightDoor={
            // While loading, the door to the first room is drawn
            // with no name yet.
            !hasReceivedInitialState
              ? { label: "" }
              : tabs[0]
                ? {
                    label: tabs[0].name,
                    onClick: onOpenRoom
                      ? () => onOpenRoom(tabs[0].id)
                      : undefined,
                  }
                : newRoomDoor
          }
          onToggleTheme={live ? cycleTheme : undefined}
          onOpenApps={onOpenApps}
          onOpenCronjobs={onOpenCronjobs}
          onOpenElevator={onOpenElevator}
        />
      ) : (
        <>
          <Walls
            onToggleTheme={live ? cycleTheme : undefined}
            onOpenSettings={onOpenRoomSettings}
            onOpenApps={onOpenApps}
            onOpenTasks={onOpenTasks}
            onOpenCronjobs={onOpenCronjobs}
            inbox={inbox}
            taskCount={tasks.filter(inDefaultTaskList).length}
          />
          {decorateScene && (
            <Floor desk8Cable={roomAgents.some((a) => a.desk === 7)} />
          )}
          {decorateScene && <GroundShadows />}
          <WallDoors
            leftDoor={
              // While loading, both doors are drawn with no name
              // and no control: the rooms beside are not known.
              loading
                ? LOADING_DOOR
                : currentRoomIndex > 0
                  ? {
                      label:
                        tabs[currentRoomIndex - 1]?.name ??
                        t("common.roomFallback", {
                          number: currentRoomIndex,
                        }),
                      onClick: () =>
                        onDoor?.("left", tabs[currentRoomIndex - 1].id),
                      dragOver: leftDoorDragOver,
                      reject: leftDoorReject,
                      passCount: leftDoorUses,
                    }
                  : currentRoomIndex === 0
                    ? {
                        label: t("common.lobby"),
                        passCount: leftDoorUses,
                        onClick: onOpenLobby,
                      }
                    : null
            }
            rightDoor={
              loading
                ? LOADING_DOOR
                : currentRoomIndex >= 0 && currentRoomIndex < tabs.length - 1
                  ? {
                      label:
                        tabs[currentRoomIndex + 1]?.name ??
                        t("common.roomFallback", {
                          number: currentRoomIndex + 2,
                        }),
                      onClick: () =>
                        onDoor?.("right", tabs[currentRoomIndex + 1].id),
                      dragOver: rightDoorDragOver,
                      reject: rightDoorReject,
                      passCount: rightDoorUses,
                    }
                  : currentRoomIndex === tabs.length - 1
                    ? newRoomDoor
                    : null
            }
          />
          <RoomProps />
          {decorateScene && <Seasonal items={seasonalItems} />}
          {live && loading && (
            <>
              <DoorDropZone side="left" />
              <DoorDropZone side="right" />
            </>
          )}
          {live && !loading && currentRoomIndex > 0 && (
            <DoorDropZone
              side="left"
              onClick={wrapClick(() =>
                onDoor?.("left", tabs[currentRoomIndex - 1].id),
              )}
              onDragOverChange={(over) => setLeftDoorDragOver(over)}
              onDrop={(deskIndex) => {
                const a = roomAgents.find((a) => a.desk === deskIndex);
                if (!a) {
                  setLeftDoorReject(true);
                  setTimeout(() => setLeftDoorReject(false), 400);
                  return false;
                }
                const targetRoomId = tabs[currentRoomIndex - 1]?.id;
                if (!targetRoomId || roomIsFull(targetRoomId)) {
                  setLeftDoorReject(true);
                  setTimeout(() => setLeftDoorReject(false), 400);
                  return false;
                }
                apiFetch("POST", `/api/agents/${a.id}/move`, {
                  targetRoomId,
                } satisfies MoveAgentReq).catch(() => {});
                return true;
              }}
            />
          )}
          {live &&
            !loading &&
            currentRoomIndex >= 0 &&
            currentRoomIndex < tabs.length - 1 && (
              <DoorDropZone
                side="right"
                onClick={wrapClick(() =>
                  onDoor?.("right", tabs[currentRoomIndex + 1].id),
                )}
                onDragOverChange={(over) => setRightDoorDragOver(over)}
                onDrop={(deskIndex) => {
                  const a = roomAgents.find((a) => a.desk === deskIndex);
                  if (!a) {
                    setRightDoorReject(true);
                    setTimeout(() => setRightDoorReject(false), 400);
                    return false;
                  }
                  const targetRoomId = tabs[currentRoomIndex + 1]?.id;
                  if (!targetRoomId || roomIsFull(targetRoomId)) {
                    setRightDoorReject(true);
                    setTimeout(() => setRightDoorReject(false), 400);
                    return false;
                  }
                  apiFetch("POST", `/api/agents/${a.id}/move`, {
                    targetRoomId,
                  } satisfies MoveAgentReq).catch(() => {});
                  return true;
                }}
              />
            )}
          {/* Every room but the lobby; while loading, drawn with
                        nothing to open. */}
          {(loading || currentHasBackRoom) && (
            <TrapDoor
              loading={loading}
              attention={backAttention}
              backFull={backAgents.length >= BACK_ROOM_SEATS}
              onOpen={() => onOpenBackRoom?.()}
              onDropDesk={(desk) => {
                if (!live) return;
                const a = frontAgents.find((x) => x.desk === desk);
                if (!a || !currentRoomId) return;
                apiFetch("POST", `/api/agents/${a.id}/move`, {
                  targetRoomId: currentRoomId,
                  desk: null,
                } satisfies MoveAgentReq).catch(() => {});
              }}
            />
          )}
          {Array.from({ length: DESK_COUNT }, (_, i) => {
            if (loading) {
              const desk = loadingDesks.find((d) => d.desk === i);
              return desk ? (
                <DeskPlaceholder key={`loading-${i}`} desk={desk} />
              ) : (
                <EmptySlot key={`empty-${i}`} deskIndex={i} />
              );
            }
            const agent = roomAgents.find((a) => a.desk === i);
            if (agent) {
              return (
                <DeskUnit
                  key={agent.id}
                  agent={agent}
                  onClick={wrapClick(() => onOpenAgent?.(agent.id))}
                  // A long press held during a pinch opens no menu.
                  onContextMenu={wrapClick((e: React.MouseEvent) =>
                    onContextMenu?.(e.clientX, e.clientY, agent),
                  )}
                  needsAttention={needsAttention.has(agent.id)}
                  askCount={askCountByAgent.get(agent.id)}
                  onSwap={(a, b) => {
                    const rid = currentRoomId;
                    if (live && rid)
                      apiFetch("POST", `/api/rooms/${rid}/swap-desks`, {
                        deskA: a,
                        deskB: b,
                      } satisfies SwapDesksReq).catch(() => {});
                  }}
                  stateChangedAt={stateChangedAt.get(agent.id)}
                  workingSince={workingSince.get(agent.id)}
                  seasonal={
                    agent.desk === seasonDesk
                      ? deskTopItems(seasonalItems)
                      : undefined
                  }
                  look={homeLook}
                  joins={homeJoins(agent.desk, frontDesks)}
                />
              );
            }
            return (
              <EmptySlot
                key={`empty-${i}`}
                deskIndex={i}
                onClick={onSpawn ? wrapClick(() => onSpawn(i)) : undefined}
                onSwap={(a, b) => {
                  const rid = currentRoomId;
                  if (live && rid)
                    apiFetch("POST", `/api/rooms/${rid}/swap-desks`, {
                      deskA: a,
                      deskB: b,
                    } satisfies SwapDesksReq).catch(() => {});
                }}
              />
            );
          })}
          {/* Agent-to-agent sends: above every desk (z <= 80) and
                        member ghost (200), under the desk tags (z >= 10010). */}
          {!loading && !miniature && (
            <MessageFlights
              anchors={frontAnchors(frontAgents, homeLook)}
              zIndex={8000}
            />
          )}
          {/* Live-avatars: floating ghost per active presence whose
                currentRoomId matches the viewer's currentRoomId. Rendered
                last (and with high z-index) so they sit above desks,
                walls, and props per Q20 in the design memo. */}
          {/* Two layers, two stable per-connection keys per layer. The
                body and tag layers are independent React siblings, each
                iterating placements in connectionId order. Body/tag never
                interleave in the DOM, so a new arrival's body insertion
                can't shift an existing ghost's tag (or vice versa). Combined
                with the connectionId-sorted output from useGhostTransitions,
                no existing ghost's DOM node moves when an unrelated anchor
                changes - which keeps CSS transitions intact and prevents
                browsers from re-attach-restarting any inline animations. */}
          {ghostPlacements.map((p) => (
            <GhostBody
              key={p.presence.connectionId}
              left={p.left}
              top={p.top}
              size={GHOST_SIZE}
              variant={p.presence.avatarVariant}
              color={p.presence.avatarColor}
              username={p.presence.username}
              device={p.presence.device}
              userId={p.presence.userId}
              dimmed={p.dimmed}
              onClick={onOpenUser}
            />
          ))}
          {ghostPlacements.map((p) => (
            <GhostTag
              key={p.presence.connectionId}
              left={p.left}
              top={p.top}
              size={GHOST_SIZE}
              variant={p.presence.avatarVariant}
              color={p.presence.avatarColor}
              username={p.presence.username}
              device={p.presence.device}
              userId={p.presence.userId}
              dimmed={p.dimmed}
              onClick={onOpenUser}
              hidden={miniature === true}
            />
          ))}
        </>
      )}
    </div>
  );
}
