import { send } from "../ws.ts";
import { LOBBY_ROOM_ID, ordinaryRooms } from "../../shared/types.ts";
import {
  useMemo,
  useState,
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import {
  beginRoomTurn,
  cancelRoomTurn,
  finishRoomTurn,
  type TurnSide,
} from "./room-turn.ts";
import {
  beginFloorMove,
  cancelFloorMove,
  finishFloorMove,
  type FloorDir,
} from "./floor-move.ts";
import { useAppState, useDispatch, useTheme, useFeatures } from "../store.tsx";
import { useInboxCounts, useInboxNavAction } from "../inbox.ts";
import type { WallInbox } from "./Floor.tsx";
import { NewRoomDialog } from "./NewRoomDialog.tsx";
import { ElevatorDialog } from "../components/ElevatorDialog.tsx";
import { RoomTabBar } from "./RoomTabBar.tsx";
import { RoomScene } from "./RoomScene.tsx";
import {
  OfficeOverview,
  type OverviewControls,
  type ViewBox,
} from "./overview/OfficeOverview.tsx";
import { useOfficeShapeWriter } from "./office-shape-writer.ts";
import { getOfficeShape } from "../device-settings.ts";
import { OFFICE_SHAPE_DEFAULT } from "../office-shape.ts";
import { sceneFrame } from "./grid.ts";
import { MembersChatButton } from "../members-chat/MembersChatButton.tsx";
import { SidebarUnreadDot } from "../members-chat/SidebarUnreadDot.tsx";
import { apiFetch } from "../api.ts";
import type { MoveAgentReq } from "../../shared/contract-shapes.ts";
import { SunIcon, MoonIcon } from "../components/ThemeIcons.tsx";
import {
  BarCountsHold,
  MobileHeader,
  getRoomCounts,
} from "../components/MobileHeader.tsx";
import { NavActions, type NavAction } from "../components/NavActions.tsx";
import {
  TasksIcon,
  ClockIcon,
  AppsIcon,
  SkillsIcon,
  PlugIcon,
  SettingsIcon,
  SidebarIcon,
} from "../components/NavIcons.tsx";
import { OFFICE_BAR_TWINS } from "../chat-sidebar.ts";
import { useTwinFade } from "../hooks/useTwinFade.ts";
import { useSwipeLeftRight } from "../hooks/useSwipeLeftRight.ts";
import { useI18n } from "../i18n.tsx";
import { useViewport } from "./useViewport.ts";
import { ZoomControls } from "./ZoomControls.tsx";
import type { AgentInfo } from "../../shared/types.ts";
import { DESK_COUNT, isBackSeat, hasBackRoom } from "../../shared/desks.ts";
import { Vignette } from "./Vignette.tsx";
import { BackRoomScreen } from "./back-room/BackRoomScreen.tsx";
import {
  buildCommitNotice,
  restartNotice,
  securityUpdateDue,
} from "../../shared/update-notice.ts";
import { askCounts, openAsks } from "../asks-sync.ts";
import {
  OfficeInstallNotice,
  useInstallMode,
} from "../components/OfficeInstallNotice.tsx";
import { InstallIcon } from "../components/install-icons.tsx";
import {
  openOfficeInstallSteps,
  promptInstall,
  readInstallEnv,
} from "../app-install.ts";
import { useCan, useCreatesRooms } from "../hooks/useCan.ts";

export interface ViewportControls {
  resetView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

interface OfficeViewProps {
  onSpawn: (deskIndex: number) => void;
  onContextMenu: (x: number, y: number, agent: AgentInfo) => void;
  /** Opens the current room's back room screen (the trap door). */
  onOpenBackRoom?: () => void;
  /** True while the current room's back room screen shows in place of the
   *  front scene. */
  backRoomOpen?: boolean;
  onCloseBackRoom?: () => void;
  /** Opens the spawn dialog for a back room seat. */
  onSpawnBack?: () => void;
  // The single settings door in the bar.
  onOpenSettings: () => void;
  // Click on a ghost: open user settings preopened to that user. Distinct
  // from `onOpenUserSettings` (which opens to the current user / the
  // generic flow). Optional so other consumers of OfficeView aren't
  // forced to thread a handler they don't need.
  onOpenUserSettingsForUser?: (userId: string) => void;
  // The vent on the wall opens the settings page at the current room's row
  // (Nil, 2026-09-14), falling back to the office's own row when no room
  // handler is threaded.
  onEditOfficePrompt: () => void;
  onEditRoomSettings?: (roomId: string) => void;
  onOpenThemePicker: () => void;
  onOpenTasks: () => void;
  onOpenCronjobs: () => void;
  onOpenApps: () => void;
  // Absent where there is no Skills page to open (test fixtures).
  onOpenSkills?: () => void;
  // Absent in fixtures that render the office without the Inbox.
  onOpenInbox?: () => void;
  // Absent in fixtures that render the office without the Integrations page.
  onOpenIntegrations?: () => void;
  onOpenUpdate: () => void;
  // Settings > New device, from Install as app in another app's browser.
  onOpenNewDevice?: () => void;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  viewportControlsRef?: React.RefObject<ViewportControls | null>;
  /** The office overview's controls, while it shows (its number keys,
   *  Escape and the building tab). */
  overviewControlsRef?: React.RefObject<OverviewControls | null>;
  /** The overview opened at a load of /overview: it shows with no
   *  pull-back from the room. */
  overviewAtBoot?: boolean;
  // The desktop sidebar (ui/components/ChatSidebar.tsx) is open beside the
  // office: the bar leaves out the buttons the sidebar repeats.
  sidebarOpen?: boolean;
  // Given while the sidebar is hidden on a desktop: the bar's button that
  // shows it again. On a phone: the bar's button that opens the drawer.
  onShowSidebar?: () => void;
  // The phone's chat button in every room: that room's chat (or, without
  // room chats, a 1:1 chat), full screen. Absent when the member has no
  // human chat to open.
  onOpenChat?: () => void;
}

export function OfficeView({
  onSpawn,
  onContextMenu,
  onOpenBackRoom,
  backRoomOpen,
  onCloseBackRoom,
  onSpawnBack,
  onOpenSettings,
  onOpenUserSettingsForUser,
  onEditOfficePrompt,
  onEditRoomSettings,
  onOpenThemePicker,
  onOpenTasks,
  onOpenCronjobs,
  onOpenApps,
  onOpenSkills,
  onOpenInbox,
  onOpenIntegrations,
  onOpenUpdate,
  onOpenNewDevice,
  onSwipeLeft,
  onSwipeRight,
  viewportControlsRef,
  overviewControlsRef,
  overviewAtBoot = false,
  sidebarOpen = false,
  onShowSidebar,
  onOpenChat,
}: OfficeViewProps) {
  const {
    agents,
    needsAttention,
    currentRoomId,
    rooms: allRooms,
    isMobile,
    updateAvailable,
    updateInfo,
    lobbyOpen,
    overviewOpen,
    asks,
    answeredAsks,
    hasReceivedInitialState,
    asksLoaded,
    sessionContext,
  } = useAppState();
  // An available update wins the pill: it restarts the office too, and the
  // Updates pane it opens also shows a due restart of the server.
  const restart = restartNotice(updateInfo, sessionContext?.role);
  const security = securityUpdateDue(updateInfo);
  const askCountByAgent = useMemo(
    () => askCounts(openAsks(asks, answeredAsks)),
    [asks, answeredAsks],
  );
  const inboxAction = useInboxNavAction(onOpenInbox);
  const inboxCounts = useInboxCounts();
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const closeNewRoom = useCallback(() => setNewRoomOpen(false), []);
  const [elevatorOpen, setElevatorOpen] = useState(false);
  const closeElevator = useCallback(() => setElevatorOpen(false), []);
  const rooms = useMemo(() => ordinaryRooms(allRooms), [allRooms]);
  const dispatch = useDispatch();
  // A wall door between two rooms turns the room; tabs and the lobby doors
  // switch with no animation.
  const contentEl = useRef<HTMLDivElement | null>(null);
  const doorGo = (side: TurnSide, roomId: string) => {
    beginRoomTurn(contentEl.current, side, roomId);
    dispatch({ type: "set_current_room", roomId });
  };
  useLayoutEffect(() => {
    finishRoomTurn(lobbyOpen ? null : currentRoomId);
  }, [currentRoomId, lobbyOpen]);
  useEffect(() => cancelRoomTurn, []);
  const { mode } = useTheme();
  const { embed, overviewFirst } = useFeatures();
  // A room's Inbox tray holds a letter per open ask and opens the Inbox as
  // the bar entry does. In embed the bar is hidden, so the tray does not
  // open the Inbox.
  const wallInbox: WallInbox | undefined = inboxAction
    ? {
        asks: inboxCounts.asks,
        title: inboxAction.title,
        onOpen: embed ? undefined : inboxAction.onClick,
      }
    : undefined;
  const i18n = useI18n();
  const { t } = i18n;
  const createsRooms = useCreatesRooms();
  // The scene box's place and static scale, shared with the back room.
  const frame = sceneFrame(embed, isMobile);
  // layoutKey changes whenever the centered-scene static transform changes, so
  // useViewport re-measures pan-clamp bounds (ResizeObserver alone won't catch
  // transform-only updates).
  const layoutKey = `${frame.top}|${frame.scale}`;
  const viewport = useViewport(layoutKey, !embed, {
    fitWidth: !isMobile,
    // A zoom out past the room's smallest zoom opens the office overview.
    onZoomPastFloor: embed
      ? undefined
      : () => dispatch({ type: "set_overview_open", open: true }),
  });
  // Cede one-finger swipes to pan once the user zooms in (iOS-gallery pattern).
  const swipeRef = useSwipeLeftRight(
    onSwipeLeft ?? (() => {}),
    onSwipeRight ?? (() => {}),
    isMobile,
    () => !viewport.isZoomedIn(),
  );
  const attachContainer = useCallback(
    (node: HTMLDivElement | null) => {
      swipeRef(node);
      viewport.setContainer(node);
    },
    // viewport.setContainer is stable across renders by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [swipeRef, viewport.setContainer],
  );

  // The lobby has no back screen.
  const currentHasBackRoom = hasBackRoom(
    rooms.find((r) => r.id === currentRoomId),
  );
  const showBackRoom =
    !!backRoomOpen &&
    !lobbyOpen &&
    !overviewOpen &&
    !!currentRoomId &&
    currentHasBackRoom;
  // The office overview shows over the room view, which stays mounted and
  // hidden under it: the camera measures where it drew the room.
  const overviewShows = overviewOpen && (!embed || overviewFirst === true);
  // Until the office state arrives, the room scene draws what does not
  // depend on it, and placeholders of the desks this device last drew
  // (task ea29a8e2); nothing in it acts. Written back on a page hide.
  const loading = !hasReceivedInitialState;
  const [heldShape] = useState(() => getOfficeShape() ?? OFFICE_SHAPE_DEFAULT);
  const loadingDesks = heldShape.desks;
  // The bar's counts wait for full_state; the phone menu's dot also for the
  // asks (task 73b5c130).
  const countsHold = loading ? heldShape.counts : null;
  const dotHold = loading || !asksLoaded ? heldShape.dot : null;
  const rootEl = useRef<HTMLDivElement | null>(null);
  useOfficeShapeWriter(rootEl, {
    ready: hasReceivedInitialState,
    asksLoaded,
    // The front room's desks are in view: not the lobby, not the back room,
    // not the office overview.
    desksInView: !lobbyOpen && !showBackRoom && !overviewOpen,
  });
  // The trap door and the ladder move between the floors; other ways to the
  // back room and out of it switch with no animation.
  const floorEl = useRef<HTMLDivElement | null>(null);
  const floorGo = (dir: FloorDir, go?: () => void) => {
    beginFloorMove(floorEl.current, dir, currentRoomId ?? null);
    go?.();
  };
  const floorRoomId = lobbyOpen ? null : (currentRoomId ?? null);
  useLayoutEffect(() => {
    finishFloorMove(floorRoomId, showBackRoom);
  }, [floorRoomId, showBackRoom]);
  useEffect(() => cancelFloorMove, []);
  // Expose viewport controls to parent for keyboard shortcuts (0, +, -). Skip
  // in embed mode - the zoom UI is hidden there, and the keyboard parity
  // should match. The back room screen registers its own view; under the
  // office overview the keys do nothing.
  useEffect(() => {
    if (!viewportControlsRef || embed || showBackRoom || overviewShows) {
      return;
    }
    viewportControlsRef.current = {
      resetView: viewport.resetView,
      zoomIn: viewport.zoomIn,
      zoomOut: viewport.zoomOut,
    };
    return () => {
      viewportControlsRef.current = null;
    };
  }, [
    viewportControlsRef,
    embed,
    showBackRoom,
    overviewShows,
    viewport.resetView,
    viewport.zoomIn,
    viewport.zoomOut,
  ]);
  // Whether the front room view showed last in this mount. The overview's
  // open pulls back from the room only then: not after a page or chat over
  // it closes (the office view mounts again), nor from the back room.
  const frontRoomShown = useRef(false);
  useLayoutEffect(() => {
    if (!overviewShows) frontRoomShown.current = !showBackRoom;
  });
  // The office overview's camera: where the room view drew the room when the
  // overview opened (its start; none skips the pull-back), and at rest (where
  // a fly-in lands). The room view goes to rest under the overview, so it
  // shows at rest when the overview closes.
  const [overviewBoxes, setOverviewBoxes] = useState<{
    start: ViewBox | null;
    rest: ViewBox | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (!overviewShows) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- measured layout
      setOverviewBoxes(null);
      return;
    }
    const host = floorEl.current?.getBoundingClientRect();
    const box = (): ViewBox | null => {
      const r = contentEl.current?.getBoundingClientRect();
      return host && r
        ? {
            left: r.left - host.left,
            top: r.top - host.top,
            width: r.width,
            height: r.height,
          }
        : null;
    };
    const start = frontRoomShown.current && !overviewAtBoot ? box() : null;
    viewport.resetView(false);
    setOverviewBoxes({ start, rest: box() });
    // viewport.resetView is a stable callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewShows]);

  const roomAgents = agents.filter((a) => a.roomId === currentRoomId);
  // The back room is drawn on its own screen; the front view shows only the
  // desks (task 5b503e32).
  const frontAgents = roomAgents.filter((a) => !isBackSeat(a.desk));
  const backAgents = roomAgents.filter((a) => isBackSeat(a.desk));
  const backCounts = getRoomCounts(backAgents);
  // Where a back agent dropped on the ladder goes: the first free front desk.
  const firstFreeFrontDesk =
    Array.from({ length: DESK_COUNT }, (_, d) => d).find(
      (d) => !frontAgents.some((a) => a.desk === d),
    ) ?? null;
  // The back room's screen counts its own agents. The front counts its own
  // agents too, except that working also takes the back room's (task 0cd2807f).
  const frontCounts = getRoomCounts(frontAgents);
  const counts = showBackRoom
    ? backCounts
    : { ...frontCounts, working: frontCounts.working + backCounts.working };

  const install = useInstallMode();
  // A member with a permission pack sees only the pages of its areas.
  const canTasks = useCan("tasks", "read");
  const canAutomations = useCan("schedules", "read");
  const canWebhooks = useCan("webhooks", "read");
  const canApps = useCan("apps", "read");
  const canSkills = useCan("skills", "read");
  const officeActions: NavAction[] = [
    ...(canTasks
      ? [
          {
            id: "tasks",
            icon: TasksIcon,
            label: t("common.tasks"),
            title: t("nav.tasksShortcut"),
            onClick: onOpenTasks,
          },
        ]
      : []),
    ...(inboxAction ? [inboxAction] : []),
    ...(canAutomations || canWebhooks
      ? [
          {
            id: "cronjobs",
            icon: ClockIcon,
            label: t("common.automations"),
            title: t("common.automations"),
            onClick: onOpenCronjobs,
          },
        ]
      : []),
    ...(canApps
      ? [
          {
            id: "apps",
            icon: AppsIcon,
            label: t("common.apps"),
            title: t("nav.appsShortcut"),
            onClick: onOpenApps,
          },
        ]
      : []),
    ...(onOpenSkills && canSkills
      ? [
          {
            id: "skills",
            icon: SkillsIcon,
            label: t("common.skills"),
            onClick: onOpenSkills,
          },
        ]
      : []),
    ...(onOpenIntegrations
      ? [
          {
            id: "integrations",
            icon: PlugIcon,
            label: t("common.integrations"),
            onClick: onOpenIntegrations,
          },
        ]
      : []),
    // The phone's permanent Install as app; on a computer, even in a narrow
    // window, it sits only in Settings > This device.
    ...(isMobile && install && readInstallEnv().handheld
      ? [
          {
            id: "install",
            icon: <InstallIcon />,
            label: t("appWidget.install"),
            onClick:
              install === "prompt"
                ? () => void promptInstall()
                : openOfficeInstallSteps,
          },
        ]
      : []),
    // One gear for every setting. The office, room, user and device buttons
    // that used to sit here are sidebar rows on the settings page now, and the
    // vent on the wall opens the same page.
    {
      id: "settings",
      icon: SettingsIcon,
      label: t("common.settings"),
      onClick: onOpenSettings,
      title: t("nav.settingsShortcut"),
    },
    {
      id: "theme",
      icon: mode === "dark" ? <MoonIcon size={15} /> : <SunIcon size={15} />,
      label: t("common.theme"),
      onClick: onOpenThemePicker,
      title: t("common.changeTheme"),
    },
  ];

  const officeBarActions = useTwinFade(
    sidebarOpen,
    officeActions,
    OFFICE_BAR_TWINS,
  );

  return (
    <div
      ref={rootEl}
      style={{
        height: isMobile
          ? "calc(100dvh - var(--banner-h, 0px))"
          : "calc(100vh - var(--banner-h, 0px))",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "var(--bg-base)",
        color: "var(--text-primary)",
      }}
    >
      {newRoomOpen && <NewRoomDialog onClose={closeNewRoom} />}
      {elevatorOpen && <ElevatorDialog onClose={closeElevator} />}
      {/* Top HUD bar */}
      {embed ? null : isMobile ? (
        <MobileHeader
          counts={counts}
          countsHold={countsHold}
          dotHold={dotHold}
          actions={officeActions}
          updateAvailable={updateAvailable}
          security={security}
          restart={restart}
          onOpenUpdate={onOpenUpdate}
          onShowSidebar={onShowSidebar}
        />
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 20px",
            height: 44,
            background: "var(--bg-hud)",
            backdropFilter: "blur(16px)",
            borderBottom: "1px solid var(--border-subtle)",
            flexShrink: 0,
            zIndex: 500,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {onShowSidebar && (
              <button
                type="button"
                data-show-sidebar=""
                className="nav-action-fade-in"
                onClick={onShowSidebar}
                title={t("sidebar.show")}
                aria-label={t("sidebar.show")}
                style={{
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  padding: 5,
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--btn-surface)",
                  color: "var(--text-dim)",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                {SidebarIcon}
                <SidebarUnreadDot />
              </button>
            )}
            {countsHold !== null && countsHold > 0 ? (
              <BarCountsHold width={countsHold} />
            ) : (
              <div data-bar-counts="" style={{ display: "flex", gap: 12 }}>
                {(
                  [
                    {
                      k: "working",
                      // The sidebar's header counts the whole office's.
                      n: sidebarOpen ? 0 : counts.working,
                      c: "var(--green-text)",
                      l: "office.status.working",
                    },
                    {
                      k: "error",
                      n: counts.error,
                      c: "var(--red-text)",
                      l: "office.status.error",
                    },
                  ] as const
                )
                  .filter((s) => s.n > 0)
                  .map((s) => (
                    <div
                      key={s.k}
                      data-bar-count={s.k}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 10,
                        fontWeight: 600,
                        color: s.c,
                        fontFamily: "var(--font-ui)",
                        letterSpacing: "0.02em",
                      }}
                    >
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: "50%",
                          background: s.c,
                          boxShadow: `0 0 6px ${s.c}`,
                        }}
                      />
                      {s.n} {t(s.l)}
                    </div>
                  ))}
              </div>
            )}
            {(updateAvailable || restart) && (
              <span
                onClick={onOpenUpdate}
                data-security-notice={security ? "" : undefined}
                title={
                  !updateAvailable
                    ? restart === "server"
                      ? t("settings.update.serverRestart.title")
                      : t("updateNotice.title.restartDue")
                    : updateInfo?.mode === "commit"
                      ? buildCommitNotice(i18n, updateInfo)?.notice
                      : t(
                          security
                            ? "updateNotice.title.securityUpdate"
                            : "updateNotice.title.newRelease",
                        )
                }
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: security ? "var(--orange-text)" : "var(--accent-text)",
                  fontFamily: "var(--font-ui)",
                  letterSpacing: "0.02em",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background: security
                      ? "var(--orange)"
                      : "var(--blue, #58a6ff)",
                    boxShadow: security
                      ? "0 0 8px var(--orange)"
                      : "0 0 8px var(--blue, #58a6ff)",
                  }}
                />
                {!updateAvailable
                  ? restart === "server"
                    ? t("updateNotice.pill.serverRestartDue")
                    : t("updateNotice.pill.restartDue")
                  : updateInfo?.mode === "commit"
                    ? (buildCommitNotice(i18n, updateInfo)?.pill ??
                      t("updateNotice.pill.updateAvailable"))
                    : t(
                        security
                          ? "updateNotice.pill.securityUpdate"
                          : "updateNotice.pill.newRelease",
                      )}
              </span>
            )}
          </div>
          <NavActions actions={officeBarActions} viewport="desktop" />
        </div>
      )}

      {!embed && (
        <RoomTabBar
          onOpenRoomSettings={onEditRoomSettings}
          onSelectRoom={showBackRoom ? onCloseBackRoom : undefined}
          overviewControlsRef={overviewControlsRef}
        />
      )}

      {/* Chat overlays the scene without changing the viewport's fit or origin.
          It stays outside the gesture container so chat scrolling and text
          selection cannot pan or zoom the scene. */}
      <div
        ref={floorEl}
        style={{ flex: 1, display: "flex", minHeight: 0, position: "relative" }}
      >
        {/* Over the top of the scene, under the room tabs: no control there. */}
        {!embed && <OfficeInstallNotice onOpenNewDevice={onOpenNewDevice} />}
        {showBackRoom ? (
          <BackRoomScreen
            roomName={rooms.find((r) => r.id === currentRoomId)?.name ?? ""}
            agents={backAgents}
            needsAttention={needsAttention}
            askCounts={askCountByAgent}
            isMobile={isMobile}
            onBack={() => onCloseBackRoom?.()}
            onClimb={() => floorGo("up", onCloseBackRoom)}
            onSpawn={() => onSpawnBack?.()}
            onOpenAgent={(agentId) => dispatch({ type: "focus", agentId })}
            onContextMenu={onContextMenu}
            frontFull={firstFreeFrontDesk === null}
            onDropToFront={(a) => {
              if (firstFreeFrontDesk === null || !currentRoomId) return;
              apiFetch("POST", `/api/agents/${a.id}/move`, {
                targetRoomId: currentRoomId,
                desk: firstFreeFrontDesk,
              } satisfies MoveAgentReq).catch(() => {});
            }}
            viewportControlsRef={viewportControlsRef}
          />
        ) : (
          /* touch-action: none keeps iOS from turning one-finger drags into page scroll.
          Room-swipe still works because that hook reads touch coordinates directly. */
          <div
            ref={attachContainer}
            data-floor-view
            style={{
              flex: 1,
              position: "relative",
              overflow: "hidden",
              touchAction: "none",
              visibility: overviewShows ? "hidden" : undefined,
            }}
          >
            {/* Ambient gradients */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                background:
                  "radial-gradient(ellipse at 50% 30%, var(--ambient-1) 0%, transparent 50%), radial-gradient(ellipse at 25% 65%, var(--ambient-2) 0%, transparent 35%), radial-gradient(ellipse at 75% 65%, var(--ambient-3) 0%, transparent 35%)",
                pointerEvents: "none",
              }}
            />

            {/* Viewport layer - zoom/pan transform applies here, wrapping the centered scene */}
            <div
              // viewport.setScene is a stable callback from useViewport.
              // eslint-disable-next-line react-hooks/refs
              ref={viewport.setScene}
              style={{
                position: "absolute",
                inset: 0,
                transformOrigin: "0 0",
              }}
            >
              {/* Centered scene container - static centering transform. The
                  viewport's callbacks are stable. */}
              {/* eslint-disable react-hooks/refs */}
              <RoomScene
                frame={frame}
                marker="room"
                boxRef={(el) => {
                  viewport.setContent(el);
                  contentEl.current = el;
                }}
                wrapClick={viewport.wrapClick}
                loadingDesks={loadingDesks}
                inbox={wallInbox}
                onDoor={doorGo}
                onOpenLobby={() =>
                  dispatch({ type: "set_lobby_open", open: true })
                }
                onOpenRoom={(roomId) =>
                  dispatch({ type: "set_current_room", roomId })
                }
                onOpenAgent={(agentId) => dispatch({ type: "focus", agentId })}
                onOpenBackRoom={() => floorGo("down", onOpenBackRoom)}
                onSpawn={onSpawn}
                onContextMenu={onContextMenu}
                onOpenUser={onOpenUserSettingsForUser}
                onOpenRoomSettings={
                  embed
                    ? undefined
                    : () =>
                        onEditRoomSettings && currentRoomId
                          ? onEditRoomSettings(currentRoomId)
                          : onEditOfficePrompt()
                }
                onOpenApps={embed ? undefined : onOpenApps}
                onOpenTasks={onOpenTasks}
                onOpenCronjobs={onOpenCronjobs}
                onOpenElevator={embed ? undefined : () => setElevatorOpen(true)}
                onNewRoom={
                  embed || !createsRooms
                    ? undefined
                    : () => setNewRoomOpen(true)
                }
                onMoveGhost={(spotId) => send({ type: "lobby_move", spotId })}
              />
              {/* eslint-enable react-hooks/refs */}
            </div>

            {/* Zoom controls */}
            {!embed && !overviewShows && (
              /* eslint-disable react-hooks/refs -- stable callbacks from useViewport */
              <ZoomControls
                onZoomIn={viewport.zoomIn}
                onZoomOut={viewport.zoomOut}
                onReset={viewport.resetView}
              />
              /* eslint-enable react-hooks/refs */
            )}

            {!embed && <Vignette />}
          </div>
        )}
        {/* Beside the room view's gesture container, not in it: no room-view
            wheel, pinch, pan or swipe sees the overview's input. */}
        {overviewShows && overviewBoxes && (
          <OfficeOverview
            startBox={overviewBoxes.start}
            restBox={overviewBoxes.rest}
            fromRoomId={lobbyOpen ? LOBBY_ROOM_ID : (currentRoomId ?? null)}
            controlsRef={overviewControlsRef}
          />
        )}
        {/* A phone has no sidebar: this button opens the human chats. */}
        {!embed && isMobile && onOpenChat && (
          <MembersChatButton onClick={onOpenChat} />
        )}
      </div>
    </div>
  );
}
