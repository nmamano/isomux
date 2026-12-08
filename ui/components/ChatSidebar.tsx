// The desktop sidebar (task c61316be): beside the office view, an agent's
// chat and every page, a Codex-style list of the office's rooms and agents.
// On a phone, App shows the same sidebar as a drawer over the view (task
// 3cced5be); the site embed never shows it. On a desktop no click in it
// closes it, only its own hide button does. Its decisions live in
// ui/chat-sidebar.ts.
// Task 5dac6b9b added Pinned and Recent, the folded room summary and the
// drag to reorder and tuck rooms; App draws the slot around it (its width,
// the resize edge and the slide). Task c921308f: a room, agent or member row
// opens its settings with one sliders button, the first of its hover actions.
// Task 4bf1571c: for an owner, the Office row's one opens the office settings.

import { roomChat, type HumanChatKey } from "../human-chat.ts";
import { useRoomChatRows } from "../members-chat/room-chat-rows.ts";
import {
  useMemberChatRows,
  type MemberChatRow,
} from "../members-chat/member-rows.ts";
import { GhostGraphic } from "../office/ghostVariants.tsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  LOBBY_ROOM_ID,
  type AgentInfo,
  type RoomWire,
} from "../../shared/types.ts";
import { hasBackRoom, isBackSeat } from "../../shared/desks.ts";
import type { Page } from "../routes.ts";
import { useAppState, useRoomList } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { useInboxCounts } from "../inbox.ts";
import { askCounts, openAsks } from "../asks-sync.ts";
import { useCan } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { apiFetch } from "../api.ts";
import type {
  TuckedRoomsReq,
  ViewOrderReq,
} from "../../shared/contract-shapes.ts";
import {
  agentAttention,
  CHAT_SIDEBAR_PAGES,
  CHAT_SIDEBAR_SECTIONS_DEFAULT,
  CHAT_SIDEBAR_SHAPE_DEFAULT,
  CHAT_SIDEBAR_SHAPE_FIRST_VISIT,
  CHAT_SIDEBAR_SHAPE_MAX_ITEMS,
  CHAT_SIDEBAR_SHAPE_MAX_PX,
  moveRoom,
  movePinned,
  newAgentSeat,
  listCycleIds,
  pinnedRows,
  recentAgentsList,
  roomAgents,
  roomSummary,
  sidebarRooms,
  sidebarSearch,
  sidebarSectionsForAnchor,
  type ChatSidebarPage,
  type ChatSidebarSections,
  type ChatSidebarShape,
  type ChatSidebarShapeBlock,
  type ChatSidebarShapeItem,
  type SidebarSearchHit,
} from "../chat-sidebar.ts";
import { memberPinKey } from "../../shared/sidebar-pins.ts";
import {
  getChatSidebarPages,
  getChatSidebarSections,
  getChatSidebarShape,
  setChatSidebarPages,
  setChatSidebarSections,
  setChatSidebarShape,
} from "../device-settings.ts";
import type { SidebarPins } from "../sidebar-pins.ts";
import { Character } from "../office/Character.tsx";
import { formatNumber } from "../../shared/i18n/number.ts";
import { StatusLight } from "../office/StatusLight.tsx";
import {
  AppsIcon,
  BuildingIcon,
  ClockIcon,
  InboxIcon,
  PlugIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
  SkillsIcon,
  TasksIcon,
} from "./NavIcons.tsx";

/** The pages the sidebar's nav rows open. */
export type SidebarPage = Exclude<Page, "settings">;

export interface ChatSidebarProps {
  // The agent whose chat is open, or null (a page with no chat under it).
  openAgentId: string | null;
  // The page on top, or null for the chat or the office view.
  page: Page | null;
  // The office view shows (no page, no chat): the Office row is current.
  officeShown: boolean;
  // The office shows a room's back room screen.
  backRoomOpen: boolean;
  // App has restored the saved view (or has none to restore): until then the
  // anchor is not the one the member left, so it opens nothing.
  viewReady: boolean;
  onCollapse: () => void;
  // The Office row: back to the room view the open agent sits in.
  onOffice: () => void;
  // A room header's "+": a new agent in that room. Null when the member may
  // not spawn.
  onNewAgent: ((roomId: string) => void) | null;
  onOpenPage: (page: SidebarPage) => void;
  // A Pinned or Recent row passes `cycleList`, the agents Tab then walks
  // (listCycleIds); every other row passes none.
  onOpenAgent: (agentId: string, cycleList?: string[]) => void;
  // What Tab walks from the open chat: the Pinned and Recent rows ("list")
  // or the room ("room"). The open agent is marked in that section.
  cycleScope?: "list" | "room";
  onAgentContextMenu: (x: number, y: number, agent: AgentInfo) => void;
  // An agent row's sliders: the agent dialog.
  onAgentSettings: (agent: AgentInfo) => void;
  // A row of the Members section: Members chat or a 1:1 chat.
  onOpenHumanChat: (chat: HumanChatKey) => void;
  // An owner's sliders on a member row: Settings on that member.
  onOpenMemberSettings: (userId: string) => void;
  onOpenSettings: () => void;
  // An owner's sliders on the Office row: Settings on the office section.
  onOfficeSettings: () => void;
  // A room header's sliders: Settings on that room.
  onRoomSettings: (roomId: string) => void;
  // A room header's building (task 82997335): that room's office view, or
  // the Lobby for LOBBY_ROOM_ID.
  onShowRoom: (roomId: string) => void;
  // The member's Pinned (agents and members) and Recent agents
  // (ui/sidebar-pins.ts).
  pins: SidebarPins;
  // The sidebar slides out (App's slot): inert until it leaves.
  closing?: boolean;
}

const HEAD_SIZE = 26;

// A search hit's row: its second line and whether Enter opens it.
type SearchHitRow = { detail?: ReactNode; active: boolean };

// Drag payload types, so a room never drops on the pinned list or back.
const ROOM_DRAG = "application/x-isomux-sidebar-room";
const PIN_DRAG = "application/x-isomux-sidebar-pin";

const PinIcon = ({ filled }: { filled: boolean }) => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill={filled ? "currentColor" : "none"}
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinejoin="round"
    style={{ display: "block" }}
  >
    <path d="M6 2.5h4l-.5 4 2.5 2.5H4l2.5-2.5zM8 9v4.5" />
  </svg>
);

const PlusIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    style={{ display: "block" }}
  >
    <path d="M8 3.5v9M3.5 8h9" />
  </svg>
);

const ChatIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinejoin="round"
    style={{ display: "block" }}
  >
    <path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5z" />
  </svg>
);

const Chevron = ({ open }: { open: boolean }) => (
  <svg
    width="9"
    height="9"
    viewBox="0 0 10 10"
    fill="currentColor"
    aria-hidden
    style={{
      display: "block",
      flexShrink: 0,
      transform: open ? "rotate(90deg)" : undefined,
      transition: "transform 0.12s",
    }}
  >
    <path d="M3 1.5l4 3.5-4 3.5z" />
  </svg>
);

function Badge({ n, tone }: { n: number; tone: "red" | "orange" }) {
  if (n <= 0) return null;
  return (
    <span
      data-sidebar-badge=""
      style={{
        minWidth: 16,
        height: 16,
        padding: "0 4px",
        borderRadius: 8,
        background: tone === "red" ? "var(--red)" : "var(--orange)",
        color: "#fff",
        fontSize: 10,
        fontWeight: 700,
        lineHeight: "16px",
        textAlign: "center",
        flexShrink: 0,
      }}
    >
      {n}
    </span>
  );
}

// A working agent's light ticks each second, so it turns amber and then red
// while a turn runs long (the hung warning). The clock lives here, so the
// tick redraws only the light.
function RowLight({
  agent,
  changedAt,
}: {
  agent: AgentInfo;
  changedAt: number | undefined;
}) {
  const working =
    agent.state === "thinking" || agent.state === "tool_executing";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!working) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [working]);
  return (
    <StatusLight
      state={agent.state}
      size={8}
      ring
      elapsedMs={working && changedAt ? now - changedAt : undefined}
    />
  );
}

function Head({ outfit }: { outfit: AgentInfo["outfit"] }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: HEAD_SIZE,
        height: HEAD_SIZE,
        borderRadius: "50%",
        overflow: "hidden",
        background: "var(--bg-code)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <Character state="idle" outfit={outfit} portrait headCrop={HEAD_SIZE} />
    </span>
  );
}

const rowBase: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  width: "100%",
  border: "none",
  borderRadius: 7,
  color: "var(--text-primary)",
  font: "inherit",
  fontSize: 13,
  textAlign: "left",
  cursor: "pointer",
};

function NavRow({
  icon,
  label,
  current = false,
  badge = 0,
  badgeHold = null,
  onClick,
  attr,
  data,
}: {
  icon: ReactNode;
  label: string;
  current?: boolean;
  badge?: number;
  // While the badge's data loads (task 73b5c130): the width the badge last
  // drew, as a dim placeholder in its place (none for 0); null when loaded.
  badgeHold?: number | null;
  onClick: () => void;
  attr: string;
  // More data-* attributes for the row (a room chat row names its room).
  data?: Record<`data-${string}`, string>;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="chat-sidebar-row"
      data-sidebar-nav={attr}
      {...data}
      aria-current={current ? "page" : undefined}
      onClick={onClick}
      style={{ ...rowBase, padding: "6px 10px" }}
    >
      <span style={{ color: "var(--text-dim)", flexShrink: 0 }}>{icon}</span>
      <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
      {badgeHold === null ? (
        <Badge n={badge} tone="red" />
      ) : badgeHold > 0 ? (
        <span
          data-sidebar-skeleton="badge"
          aria-hidden="true"
          style={{
            width: `${badgeHold}px`,
            height: 16,
            borderRadius: 8,
            background: "var(--bg-code)",
            flexShrink: 0,
          }}
        />
      ) : null}
    </button>
  );
}

/** How long a still finger opens an agent row's menu, in ms. */
const LONG_PRESS_MS = 500;
/** How far a finger may move, in px, before it scrolls instead. */
const LONG_PRESS_SLOP = 10;

// A touch screen's long press on an agent row (task 3cced5be): its menu, as
// a right click gives on a desktop (iOS sends no contextmenu). The listeners
// stay passive, so the list still scrolls; a finger that moves past the slop
// is a scroll. The click that ends the press is dropped, once, and the next
// touch clears that.
function useLongPress(onLongPress: (x: number, y: number) => void): {
  handlers: Pick<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onTouchStart" | "onTouchMove" | "onTouchEnd" | "onTouchCancel"
  >;
  // True when the click that just came ends a long press: drop it.
  takeClick: () => boolean;
} {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const dropClick = useRef(false);
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  return {
    handlers: {
      onTouchStart: (e) => {
        cancel();
        dropClick.current = false;
        fired.current = false;
        const touch = e.touches[0];
        if (!touch) return;
        const at = { x: touch.clientX, y: touch.clientY };
        start.current = at;
        timer.current = setTimeout(() => {
          timer.current = null;
          fired.current = true;
          onLongPress(at.x, at.y);
        }, LONG_PRESS_MS);
      },
      onTouchMove: (e) => {
        const touch = e.touches[0];
        const at = start.current;
        if (
          !touch ||
          !at ||
          Math.hypot(touch.clientX - at.x, touch.clientY - at.y) >
            LONG_PRESS_SLOP
        )
          cancel();
      },
      onTouchEnd: () => {
        cancel();
        if (fired.current) dropClick.current = true;
        fired.current = false;
      },
      onTouchCancel: () => {
        cancel();
        fired.current = false;
      },
    },
    takeClick: () => {
      const drop = dropClick.current;
      dropClick.current = false;
      return drop;
    },
  };
}

function AgentRow({
  agent,
  current,
  open,
  attention,
  unread,
  changedAt,
  pinned,
  pinnedInRoom,
  pinLabel,
  onOpen,
  onContextMenu,
  onSettings,
  onTogglePin,
  drag,
  detail,
  searchActive = false,
}: {
  agent: AgentInfo;
  // The open agent's row in the section Tab walks: marked (task ed329783).
  current: boolean;
  // Any row of the open agent: it keeps its icons on a touch screen.
  open: boolean;
  // agentAttention: its open asks, plus one for a permission prompt.
  attention: number;
  unread: boolean;
  changedAt: number | undefined;
  pinned: boolean;
  // A pinned agent's row in its room (task 3cf03055): muted, with a pin
  // marker, so the eye skips it.
  pinnedInRoom: boolean;
  pinLabel: string;
  onOpen: (agentId: string) => void;
  onContextMenu: (x: number, y: number, agent: AgentInfo) => void;
  onSettings: (agent: AgentInfo) => void;
  onTogglePin: (agentId: string) => void;
  // A row of the Pinned list: drag to reorder.
  drag?: DragBindings;
  // A search hit's second line (its room), in place of the topic.
  detail?: ReactNode;
  // The search hit Enter opens.
  searchActive?: boolean;
}) {
  const { t } = useI18n();
  const settingsLabel = t("sidebar.agentSettings");
  const second = detail ?? agent.topic;
  const longPress = useLongPress((x, y) => onContextMenu(x, y, agent));
  return (
    <div className="chat-sidebar-agent" {...drag?.attrs} data-drop={drag?.drop}>
      <button
        type="button"
        tabIndex={-1}
        className="chat-sidebar-row"
        data-sidebar-agent={agent.id}
        aria-current={current ? "page" : undefined}
        data-sidebar-muted={pinnedInRoom ? "" : undefined}
        data-sidebar-search-active={searchActive ? "" : undefined}
        onClick={() => {
          if (!longPress.takeClick()) onOpen(agent.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenu(e.clientX, e.clientY, agent);
        }}
        {...longPress.handlers}
        style={{
          ...rowBase,
          padding: "5px 10px",
          // A long press opens the row's menu, not the system's callout or a
          // text selection.
          WebkitTouchCallout: "none",
          userSelect: "none",
        }}
      >
        <span style={{ position: "relative", flexShrink: 0, display: "flex" }}>
          <span
            style={{
              display: "flex",
              opacity: pinnedInRoom ? 0.55 : undefined,
            }}
          >
            <Head outfit={agent.outfit} />
          </span>
          <span style={{ position: "absolute", right: -2, bottom: -2 }}>
            <RowLight agent={agent} changedAt={changedAt} />
          </span>
        </span>
        <span
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            lineHeight: 1.25,
            color: pinnedInRoom ? "var(--text-dim)" : undefined,
          }}
        >
          <span
            {...noTranslate()}
            style={{
              fontWeight: current || (unread && !pinnedInRoom) ? 600 : 400,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {agent.name}
          </span>
          {second && (
            <span
              {...(detail === undefined ? noTranslate() : {})}
              style={{
                fontSize: 11.5,
                color: "var(--text-dim)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {second}
            </span>
          )}
        </span>
        {attention > 0 ? (
          <Badge n={attention} tone="orange" />
        ) : unread ? (
          <span
            data-sidebar-unread=""
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: "var(--accent)",
              flexShrink: 0,
            }}
          />
        ) : null}
        {pinnedInRoom && (
          <span
            data-sidebar-pinned-mark=""
            style={{ color: "var(--text-dim)", flexShrink: 0 }}
          >
            <PinIcon filled />
          </span>
        )}
      </button>
      {/* Siblings of the row, not inside it: no button in a button. They
          show on hover over the row's right end, and with no hover (touch
          screens) on the row whose chat is open. */}
      <span
        className="chat-sidebar-row-actions"
        data-in-view={open ? "" : undefined}
      >
        <button
          type="button"
          tabIndex={-1}
          className="chat-sidebar-row-action"
          data-sidebar-agent-settings={agent.id}
          title={settingsLabel}
          aria-label={settingsLabel}
          onClick={() => onSettings(agent)}
        >
          {SettingsIcon}
        </button>
        <button
          type="button"
          tabIndex={-1}
          className="chat-sidebar-row-action chat-sidebar-pin"
          data-sidebar-pin={agent.id}
          aria-pressed={pinned}
          title={pinLabel}
          aria-label={pinLabel}
          onClick={() => onTogglePin(agent.id)}
        >
          <PinIcon filled={pinned} />
        </button>
      </span>
    </div>
  );
}

// The summary on a folded room or back room (ui/chat-sidebar.ts
// roomSummary): one green dot with the working count, and the orange badge
// with the sum of the row badges. Nothing when both are 0.
function Summary({
  working,
  attention,
  attr,
  workingLabel,
}: {
  working: number;
  attention: number;
  attr: Record<string, string>;
  workingLabel: string;
}) {
  return (
    <span
      {...attr}
      style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}
    >
      {working > 0 && (
        <span
          data-sidebar-room-working={working}
          title={workingLabel}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            fontWeight: 600,
            color: "var(--green-text)",
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: "var(--green-text)",
            }}
          />
          {working}
        </span>
      )}
      <Badge n={attention} tone="orange" />
    </span>
  );
}

// A member row of the Members section, and of Pinned (task b2889127): ghost
// with online dot, name, unread badge. Over the row's right end on hover, as
// on an agent row: an owner's sliders to that member's settings, then a pin
// button. A removed member's row is muted and has neither.
function MemberRow({
  row,
  current,
  pinned,
  onOpen,
  onSettings,
  onTogglePin,
  drag,
  searchActive = false,
}: {
  row: MemberChatRow;
  current: boolean;
  pinned: boolean;
  onOpen: (userId: string) => void;
  onSettings: ((userId: string) => void) | null;
  // Null on a removed member's row.
  onTogglePin: ((key: string) => void) | null;
  // A row of the Pinned list: drag to reorder.
  drag?: DragBindings;
  // The search hit Enter opens.
  searchActive?: boolean;
}) {
  const { t } = useI18n();
  const settingsLabel = t("humanChat.memberSettings", { name: row.name });
  const pinLabel = t(pinned ? "sidebar.unpin" : "sidebar.pin");
  const pinKey = memberPinKey(row.id);
  return (
    <div
      className="chat-sidebar-member"
      {...drag?.attrs}
      data-drop={drag?.drop}
    >
      <button
        type="button"
        tabIndex={-1}
        className="chat-sidebar-row"
        data-sidebar-member={row.id}
        {...(row.removed ? { "data-removed": "" } : {})}
        {...(row.online ? { "data-online": "" } : {})}
        aria-current={current ? "page" : undefined}
        data-sidebar-search-active={searchActive ? "" : undefined}
        title={
          row.removed ? `${row.name} (${t("humanChat.removed")})` : undefined
        }
        onClick={() => onOpen(row.id)}
        style={{
          ...rowBase,
          padding: "5px 10px",
          opacity: row.removed ? 0.55 : 1,
        }}
      >
        <span
          style={{
            position: "relative",
            flexShrink: 0,
            display: "flex",
            width: HEAD_SIZE,
            justifyContent: "center",
          }}
        >
          <GhostGraphic
            variant={row.avatarVariant as never}
            color={row.avatarColor}
            size={22}
            animated={false}
            shadow={false}
          />
          {!row.removed && (
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 0,
                bottom: -1,
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: row.online ? "var(--green)" : "var(--text-dim)",
                border: "2px solid var(--bg-surface)",
              }}
            />
          )}
        </span>
        <span
          {...noTranslate()}
          style={{
            flex: 1,
            minWidth: 0,
            fontWeight: row.unread > 0 ? 600 : 400,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {row.name}
        </span>
        <Badge n={row.unread} tone="red" />
      </button>
      {(onTogglePin || onSettings) && (
        <span
          className="chat-sidebar-row-actions"
          data-in-view={current ? "" : undefined}
        >
          {onSettings && (
            <button
              type="button"
              className="chat-sidebar-row-action"
              data-sidebar-member-settings={row.id}
              title={settingsLabel}
              aria-label={settingsLabel}
              onClick={() => onSettings(row.id)}
            >
              {SettingsIcon}
            </button>
          )}
          {onTogglePin && (
            <button
              type="button"
              tabIndex={-1}
              className="chat-sidebar-row-action chat-sidebar-pin"
              data-sidebar-pin={pinKey}
              aria-pressed={pinned}
              title={pinLabel}
              aria-label={pinLabel}
              onClick={() => onTogglePin(pinKey)}
            >
              <PinIcon filled={pinned} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

function SectionHeader({
  label,
  open,
  onToggle,
  right,
  attr,
  strong = true,
  list = false,
}: {
  label: ReactNode;
  open: boolean;
  onToggle: () => void;
  right?: ReactNode;
  attr: Record<string, string>;
  strong?: boolean;
  // A list label (Pinned, Recent, Members, Tucked rooms; tasks 7f93306a,
  // b2889127, 203d7927, fe49d6d0): small capitals in the accent hue, at a
  // lighter weight, so it never reads as a room.
  list?: boolean;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="chat-sidebar-row"
      aria-expanded={open}
      onClick={onToggle}
      {...attr}
      style={{
        ...rowBase,
        gap: 7,
        padding: "6px 10px",
        fontSize: 12,
        fontWeight: strong ? 700 : 400,
        color: "var(--text-secondary)",
        ...(list && {
          fontSize: 10.5,
          fontWeight: 500,
          color: "var(--accent-text)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
        }),
      }}
    >
      <Chevron open={open} />
      <span
        {...noTranslate()}
        style={{
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
      <span style={{ flex: 1 }} />
      {right}
    </button>
  );
}

// An element's drag hooks: what it carries and where a drop goes.
type DragBindings = {
  attrs: {
    draggable: true;
    onDragStart: (e: React.DragEvent) => void;
    onDragEnd: () => void;
    onDragEnter: (e: React.DragEvent) => void;
    onDragOver: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
  };
  // Where the blue drop line shows (styles.ts [data-drop]).
  drop: "before" | "after" | undefined;
};

// Where a dragged room or pin would land: before or after `id`, or into
// Tucked rooms (id null). It holds until the next target, the drop or the
// drag's end: a dragleave's relatedTarget is not reliable enough to clear it.
type DropAt = { id: string | null; before: boolean };

// The blue line a drop target shows, above or below it.
const dropLine = (
  at: DropAt | null,
  id: string,
): "before" | "after" | undefined =>
  at?.id === id ? (at.before ? "before" : "after") : undefined;

const pointerHalf = (e: React.DragEvent) => {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return e.clientY < rect.top + rect.height / 2;
};

// The two blocks of the sidebar's list (task 4dcad6bf): the page rows with
// the Office row and the divider, drawn at once (task f66e07e3); and the
// lists below them, ready at full_state, with placeholders until then.
const blockStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 1,
  flexShrink: 0,
};

// Bar widths for the placeholders, so they do not all end in one line.
const SKELETON_WIDTHS = ["62%", "48%", "70%", "55%", "66%", "44%"];

const skeletonBar = (width: string, height: number): React.CSSProperties => ({
  width,
  height,
  borderRadius: height / 2,
  background: "var(--bg-code)",
});

function SkeletonItem({
  item,
  index,
}: {
  item: ChatSidebarShapeItem;
  index: number;
}) {
  const width = SKELETON_WIDTHS[index % SKELETON_WIDTHS.length];
  const head = Math.min(HEAD_SIZE, Math.max(0, item.h - 6));
  return (
    <div
      data-sidebar-skeleton-item={item.kind}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: `${item.top}px`,
        height: `${item.h}px`,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: item.kind === "divider" ? "0 4px" : "0 10px",
        boxSizing: "border-box",
      }}
    >
      {item.kind === "divider" ? (
        <span
          style={{
            flex: 1,
            height: 1,
            background: "var(--border-subtle)",
          }}
        />
      ) : item.kind === "header" ? (
        <span style={skeletonBar(width === "70%" ? "40%" : "30%", 8)} />
      ) : (
        <>
          {/* An agent or member row's head; a page row's icon. */}
          <span
            style={{
              width: item.kind === "row" ? head : 14,
              height: item.kind === "row" ? head : 14,
              borderRadius: item.kind === "row" ? "50%" : 4,
              background: "var(--bg-code)",
              flexShrink: 0,
            }}
          />
          <span style={skeletonBar(width, 9)} />
        </>
      )}
    </div>
  );
}

// The lists' placeholders: their rows' shapes, dimmed, at the places they
// had on this device's last load, in a box at least the block's height;
// nothing to click. On a first visit (`fill`, task 73b5c130), rows run past
// any screen, clipped to the space the sidebar has, so the loaded rows
// replace them in place.
function SidebarSkeleton({
  shape,
  fill,
}: {
  shape: ChatSidebarShapeBlock;
  fill: boolean;
}) {
  return (
    <div
      data-sidebar-skeleton="lists"
      aria-hidden="true"
      style={{
        position: "relative",
        minHeight: fill ? 0 : `${shape.H}px`,
        flex: "1 0 auto",
        overflow: fill ? "hidden" : undefined,
        pointerEvents: "none",
      }}
    >
      {shape.items.map((item, i) => (
        <SkeletonItem key={i} item={item} index={i} />
      ))}
    </div>
  );
}

const shapePx = (n: number) =>
  Math.min(CHAT_SIDEBAR_SHAPE_MAX_PX, Math.max(0, Math.round(n)));

// A drawn block's shape: each sidebar row not inside another, and the
// divider, in order, with its place in the block, and H the last one's
// bottom (the block also fills the space below, task 73b5c130). Null when
// the block takes no space (a hidden sidebar): its stored shape stays.
function measureBlock(el: HTMLElement): ChatSidebarShapeBlock | null {
  const base = el.getBoundingClientRect();
  if (base.height <= 0) return null;
  const items = [
    ...el.querySelectorAll(".chat-sidebar-row, [data-sidebar-divider]"),
  ]
    .filter((row) => !row.parentElement?.closest(".chat-sidebar-row"))
    .slice(0, CHAT_SIDEBAR_SHAPE_MAX_ITEMS)
    .map((row): ChatSidebarShapeItem => {
      const rect = row.getBoundingClientRect();
      return {
        kind: row.hasAttribute("data-sidebar-divider")
          ? "divider"
          : row.hasAttribute("data-sidebar-nav")
            ? "nav"
            : row.hasAttribute("aria-expanded")
              ? "header"
              : "row",
        top: shapePx(rect.top - base.top),
        h: shapePx(rect.height),
      };
    });
  const H = items.reduce((max, i) => Math.max(max, i.top + i.h), 0);
  return { H, items };
}

// The drawn width of the element under `root`, 0 when none is drawn.
const drawnWidth = (root: Element, selector: string) => {
  const el = root.querySelector(selector);
  return el ? shapePx(el.getBoundingClientRect().width) : 0;
};

export function ChatSidebar({
  openAgentId,
  page,
  officeShown,
  backRoomOpen,
  viewReady,
  onCollapse,
  onOffice,
  onNewAgent,
  onOpenPage,
  onOpenAgent,
  cycleScope = "room",
  onAgentContextMenu,
  onAgentSettings,
  onOpenHumanChat,
  onOpenMemberSettings,
  onOpenSettings,
  onOfficeSettings,
  onRoomSettings,
  onShowRoom,
  pins,
  closing = false,
}: ChatSidebarProps): React.ReactElement {
  const {
    agents,
    office,
    asks,
    answeredAsks,
    needsAttention,
    stateChangedAt,
    openHumanChat,
    currentRoomId,
    lobbyOpen: lobbyInView,
    sessionContext,
    hasReceivedInitialState,
    asksLoaded,
    totalOnlineUsers,
    rooms,
    isMobile,
  } = useAppState();
  const memberRows = useMemberChatRows();
  const roomChatRows = useRoomChatRows();
  const amOwner = sessionContext?.role === "owner";
  // The open human chat's row is current while no page covers it.
  const humanChatShown = page === null ? openHumanChat : null;
  const { t, language } = useI18n();
  // A member with a permission pack sees only the pages of its areas, as in
  // the office bar.
  // Until the member's own record arrives, the rows draw as this device last
  // drew them (all of them when nothing is stored), so they do not move when
  // it arrives (task f66e07e3).
  const selfKnown = useSelfUser() !== null;
  const canTasks = useCan("tasks", "read");
  const canSchedules = useCan("schedules", "read");
  const canWebhooks = useCan("webhooks", "read");
  const canAutomations = canSchedules || canWebhooks;
  const canApps = useCan("apps", "read");
  const canSkills = useCan("skills", "read");
  const canPages = useMemo(() => {
    const can: Record<ChatSidebarPage, boolean> = {
      apps: canApps,
      tasks: canTasks,
      cronjobs: canAutomations,
      skills: canSkills,
    };
    return CHAT_SIDEBAR_PAGES.filter((page) => can[page]);
  }, [canApps, canTasks, canAutomations, canSkills]);
  const [storedPages] = useState(getChatSidebarPages);
  const pageShown = (page: ChatSidebarPage) =>
    (selfKnown ? canPages : (storedPages ?? CHAT_SIDEBAR_PAGES)).includes(page);
  // The rows the member's record shows, stored as soon as it is known or
  // changes: a tab closed with no page hide keeps them too.
  useEffect(() => {
    if (!selfKnown) return;
    if (JSON.stringify(getChatSidebarPages()) !== JSON.stringify(canPages))
      setChatSidebarPages(canPages);
  }, [selfKnown, canPages]);
  const list = useRoomList();
  // The chat's header pill leaves out the open agent's asks, which its chat
  // already shows; with the chat in view, so does this badge.
  const inbox = useInboxCounts(
    page === null ? (openAgentId ?? undefined) : undefined,
  );
  const askCountByAgent = useMemo(
    () => askCounts(openAsks(asks, answeredAsks)),
    [asks, answeredAsks],
  );
  const openAgent = openAgentId
    ? (agents.find((a) => a.id === openAgentId) ?? null)
    : null;
  const openRoomId = openAgent?.roomId ?? null;
  const { shown, more } = sidebarRooms(list, openRoomId);
  const working = agents.filter(
    (a) => a.state === "thinking" || a.state === "tool_executing",
  ).length;
  const receptionist = agents.find((a) => a.roomId === LOBBY_ROOM_ID);
  const pinnedSet = useMemo(() => new Set(pins.pinned), [pins.pinned]);
  const pinned = pinnedRows(pins.pinned, agents, memberRows);
  const recentAgents = recentAgentsList(pins.recent, pins.pinned, agents);

  // The lists' placeholder shape, as this device last drew them (task
  // 4dcad6bf). The drawn shape is stored when the page hides: the state a
  // refresh replaces. Lists still loading keep their stored shape.
  // The head's office name, working count and Inbox badge (task 73b5c130)
  // are stored with them, as drawn widths. A first visit (nothing stored)
  // fills the lists' space with placeholder rows.
  const [stored] = useState(getChatSidebarShape);
  const shape = stored ?? CHAT_SIDEBAR_SHAPE_DEFAULT;
  // The Inbox badge counts the asks, read after full_state: it holds until
  // that read lands or fails.
  const badgeHeld = !hasReceivedInitialState || !asksLoaded;
  const asksIn = useRef(asksLoaded);
  useEffect(() => {
    asksIn.current = asksLoaded;
  });
  const navRef = useRef<HTMLElement>(null);
  const listsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const store = () => {
      const el = listsRef.current;
      const nav = navRef.current;
      if (!el || !nav || el.querySelector("[data-sidebar-skeleton]")) return;
      const lists = measureBlock(el);
      if (!lists) return;
      const before = getChatSidebarShape();
      const next: ChatSidebarShape = {
        lists,
        head: {
          name: drawnWidth(nav, "[data-sidebar-office-name]"),
          working: drawnWidth(nav, "[data-sidebar-working]"),
          // Until the asks are read, no badge says nothing: keep the last.
          inbox: asksIn.current
            ? drawnWidth(nav, '[data-sidebar-nav="asks"] [data-sidebar-badge]')
            : (before ?? CHAT_SIDEBAR_SHAPE_DEFAULT).head.inbox,
        },
      };
      if (JSON.stringify(next) !== JSON.stringify(before))
        setChatSidebarShape(next);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") store();
    };
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Which sections are open, kept on this device. The open agent's room (and
  // its back room, for a back agent) opens each time the open agent changes;
  // with no open agent, the room in view does. The member's toggles hold
  // until then, also across a reload to the same spot.
  const [sections, setSections] = useState<ChatSidebarSections>(
    () => getChatSidebarSections() ?? CHAT_SIDEBAR_SECTIONS_DEFAULT,
  );
  useEffect(() => setChatSidebarSections(sections), [sections]);
  const anchorRoom = openRoomId ?? currentRoomId;
  const anchorBack = openAgent
    ? isBackSeat(openAgent.desk)
    : backRoomOpen && !lobbyInView;
  // The room in view: on a touch screen, with no hover, its open header
  // always shows its buttons.
  const roomInView = openAgent
    ? openRoomId
    : lobbyInView
      ? LOBBY_ROOM_ID
      : currentRoomId;
  const anchored = sidebarSectionsForAnchor(
    sections,
    {
      key: `${openAgentId ?? ""}|${anchorRoom ?? ""}|${anchorBack ? 1 : 0}`,
      room: anchorRoom,
      back: anchorBack,
      tucked: more.some((r) => r.id === anchorRoom),
    },
    viewReady,
  );
  if (anchored !== sections) setSections(anchored);
  const toggle = (field: "rooms" | "back", id: string) =>
    setSections((s) => ({
      ...s,
      [field]: s[field].includes(id)
        ? s[field].filter((x) => x !== id)
        : [...s[field], id],
    }));
  const flip = (field: "more" | "lobby" | "pinned" | "recent") =>
    setSections((s) => ({ ...s, [field]: !s[field] }));
  const membersOpen = sections.members !== false;
  // The agents an open Pinned or Recent section shows: a folded room leaves
  // them out of its summary, and their room rows show no badge and no unread
  // dot, so each unread shows once (tasks 3cf03055, fdb6dcb4).
  // They are also the agents Tab walks after a chat opens from one of them.
  const listIds = listCycleIds(pinned, recentAgents, sections);
  const shownElsewhere = new Set(listIds);
  // The open agent's row is marked in the section Tab walks (cycleScope),
  // else in the other one when that row does not show (task ed329783).
  const listRowShows = openAgentId !== null && shownElsewhere.has(openAgentId);
  const roomRowShows =
    openAgent === null
      ? false
      : openAgent.roomId === LOBBY_ROOM_ID
        ? sections.lobby
        : sections.rooms.includes(openAgent.roomId) &&
          (!isBackSeat(openAgent.desk) ||
            sections.back.includes(openAgent.roomId));
  const markList = listRowShows && (cycleScope === "list" || !roomRowShows);
  const markRoom = roomRowShows && (cycleScope === "room" || !listRowShows);

  // The room order and the tucked list, written through the same calls as
  // the room tab bar (useRoomList), so the two always agree.
  const tuckedSet = useMemo(() => new Set(list.tucked), [list.tucked]);
  const writeOrder = (order: string[]) => {
    const body: ViewOrderReq = { order };
    list.writeOrder(order, () =>
      apiFetch<void>("PUT", "/api/me/view/order", body),
    );
  };
  const writeTucked = (tucked: string[]) => {
    const body: TuckedRoomsReq = { tucked };
    list.writeTucked(tucked, () =>
      apiFetch<void>("PUT", "/api/me/view/tucked", body),
    );
  };
  const setTucked = (roomId: string, tuck: boolean) => {
    if (tuck === tuckedSet.has(roomId)) return;
    writeTucked(
      tuck
        ? [...list.tucked, roomId]
        : list.tucked.filter((id) => id !== roomId),
    );
  };
  // A drag in progress: a room or a pinned row, and where it would land.
  const [dragging, setDragging] = useState<{
    kind: "room" | "pin";
    id: string;
  } | null>(null);
  const [dropAt, setDropAt] = useState<DropAt | null>(null);
  const endDrag = () => {
    setDragging(null);
    setDropAt(null);
  };
  const dragBindings = (
    kind: "room" | "pin",
    id: string,
    onDrop: (dragged: string, before: boolean) => void,
  ): DragBindings => {
    const type = kind === "room" ? ROOM_DRAG : PIN_DRAG;
    // Enter as well as over: the line shows from the first event on the row.
    const over = (e: React.DragEvent) => {
      if (dragging?.kind !== kind) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const before = pointerHalf(e);
      if (dropAt?.id !== id || dropAt.before !== before)
        setDropAt({ id, before });
    };
    return {
      attrs: {
        draggable: true,
        onDragStart: (e) => {
          e.dataTransfer.setData(type, id);
          e.dataTransfer.effectAllowed = "move";
          setDragging({ kind, id });
        },
        onDragEnd: endDrag,
        onDragEnter: over,
        onDragOver: over,
        onDrop: (e) => {
          if (dragging?.kind !== kind) return;
          e.preventDefault();
          const before = pointerHalf(e);
          const dragged = dragging.id;
          endDrag();
          if (dragged !== id) onDrop(dragged, before);
        },
      },
      drop: dragging?.kind === kind ? dropLine(dropAt, id) : undefined,
    };
  };
  // A room dropped on a room takes its place and its kind: dropped among the
  // tucked rooms it tucks, dragged out of them it untucks.
  const dropRoom = (targetId: string) => (dragged: string, before: boolean) => {
    writeOrder(
      moveRoom(
        list.rooms.map((r) => r.id),
        dragged,
        targetId,
        before,
      ),
    );
    setTucked(dragged, tuckedSet.has(targetId));
  };
  // "Tucked rooms" itself takes a dropped room into the tucked list.
  const overTucked = (e: React.DragEvent) => {
    if (dragging?.kind !== "room") return;
    e.preventDefault();
    if (dropAt?.id !== null) setDropAt({ id: null, before: false });
  };
  const tuckDrop = {
    onDragEnter: overTucked,
    onDragOver: overTucked,
    onDrop: (e: React.DragEvent) => {
      if (dragging?.kind !== "room") return;
      e.preventDefault();
      const dragged = dragging.id;
      endDrag();
      setTucked(dragged, true);
    },
  };

  // The search (task 0f0b78ea): while the query is not blank, the hits take
  // the place of the lists. The arrows move the highlight,
  // Enter opens the highlighted hit; an open clears the query.
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const hits = useMemo(
    () => sidebarSearch(query, agents, memberRows),
    [query, agents, memberRows],
  );
  const searching = query.trim() !== "";
  // Held on a hit when the hits shrink (an agent leaves).
  const activeHit = Math.min(active, hits.length - 1);
  const resultsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    resultsRef.current
      ?.querySelector("[data-sidebar-search-active]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeHit, query]);
  const endSearch = () => {
    setQuery("");
    setActive(0);
  };
  const openHit = (hit: SidebarSearchHit<MemberChatRow>) => {
    endSearch();
    if (hit.kind === "agent") onOpenAgent(hit.agent.id);
    else onOpenHumanChat({ kind: "dm", peerId: hit.member.id });
  };
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // A key that picks an input method's candidate is not ours (Safari
    // sends the confirming Enter after compositionend, with keyCode 229).
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === "Escape") {
      // App closes the chat or page on Escape: this one only leaves the
      // search.
      e.stopPropagation();
      e.preventDefault();
      if (query !== "") endSearch();
      else e.currentTarget.blur();
      return;
    }
    if (hits.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive(Math.max(0, Math.min(hits.length - 1, activeHit + step)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.blur();
      openHit(hits[activeHit]);
    }
  };
  // A hit's second line: its room, and the back room for a back agent.
  const roomLine = (agent: AgentInfo): ReactNode => {
    if (agent.roomId === LOBBY_ROOM_ID) return t("common.lobby");
    const room = rooms.find((r) => r.id === agent.roomId);
    if (!room) return "";
    return (
      <>
        <span {...noTranslate()}>{room.name}</span>
        {isBackSeat(agent.desk) && ` · ${t("office.backRoom.title")}`}
      </>
    );
  };

  // Pinned and Recent list their agents; every other row is a room row (a
  // room, a back room, the Lobby). A pinned agent's room row is muted. While
  // an open Pinned or Recent section shows an agent, its row there carries
  // its badge and unread dot, and its room row shows neither.
  const agentRow = (
    agent: AgentInfo,
    place: "room" | "list",
    drag?: DragBindings,
    hit?: SearchHitRow,
  ) => {
    const pinned = pinnedSet.has(agent.id);
    const pinnedInRoom = place === "room" && pinned;
    const marksElsewhere = place === "room" && shownElsewhere.has(agent.id);
    const open = agent.id === openAgentId;
    return (
      <AgentRow
        key={agent.id}
        agent={agent}
        current={open && (hit ? true : place === "list" ? markList : markRoom)}
        open={open}
        attention={
          marksElsewhere
            ? 0
            : agentAttention(agent, askCountByAgent.get(agent.id) ?? 0)
        }
        unread={!marksElsewhere && needsAttention.has(agent.id)}
        changedAt={stateChangedAt.get(agent.id)}
        pinned={pinned}
        pinnedInRoom={pinnedInRoom}
        pinLabel={t(pinned ? "sidebar.unpin" : "sidebar.pin")}
        onOpen={
          hit
            ? (id) => {
                endSearch();
                onOpenAgent(id);
              }
            : place === "list"
              ? (id) => onOpenAgent(id, listIds)
              : (id) => onOpenAgent(id)
        }
        onContextMenu={onAgentContextMenu}
        onSettings={onAgentSettings}
        onTogglePin={pins.togglePin}
        drag={drag}
        detail={hit?.detail}
        searchActive={hit?.active}
      />
    );
  };
  const workingLabel = t("office.status.working");
  // A room header's first action: the room's office view.
  const showRoomButton = (roomId: string) => (
    <button
      type="button"
      tabIndex={-1}
      className="chat-sidebar-row-action"
      data-sidebar-show-room={roomId}
      title={t("sidebar.showRoom")}
      aria-label={t("sidebar.showRoom")}
      onClick={() => onShowRoom(roomId)}
    >
      {BuildingIcon}
    </button>
  );

  // A room's chat row, first in its section: none without the room chats
  // area (no summary) or for a room the member does not see.
  const roomChatRow = (roomId: string) => {
    const row = roomChatRows.find((r) => r.roomId === roomId);
    if (!row) return null;
    return (
      <NavRow
        attr="room-chat"
        data={{ "data-room-chat": roomId }}
        icon={
          <span
            style={{
              display: "flex",
              width: HEAD_SIZE,
              justifyContent: "center",
            }}
          >
            {ChatIcon}
          </span>
        }
        label={t("roomChat.row")}
        current={
          humanChatShown?.kind === "room" && humanChatShown.roomId === roomId
        }
        badge={row.unread}
        onClick={() => onOpenHumanChat(roomChat(roomId))}
      />
    );
  };
  const roomSection = (room: RoomWire) => {
    const { front, back } = roomAgents(agents, room.id);
    const open = sections.rooms.includes(room.id);
    const backOpen = sections.back.includes(room.id);
    const summary = open
      ? null
      : roomSummary([...front, ...back], askCountByAgent, shownElsewhere);
    const backSummary = backOpen
      ? null
      : roomSummary(back, askCountByAgent, shownElsewhere);
    // A full front room seats the new agent in the back room.
    const plusLabel =
      newAgentSeat(agents, room.id) === null
        ? t("sidebar.newAgentInBack", { room: room.name })
        : t("sidebar.newAgentIn", { room: room.name });
    const drag = dragBindings("room", room.id, dropRoom(room.id));
    return (
      <div key={room.id}>
        <div
          className="chat-sidebar-room-row"
          {...drag.attrs}
          data-drop={drag.drop}
        >
          <SectionHeader
            label={room.name}
            open={open}
            onToggle={() => toggle("rooms", room.id)}
            attr={{ "data-sidebar-room": room.id }}
            right={
              summary && (
                <Summary
                  {...summary}
                  workingLabel={workingLabel}
                  attr={{ "data-sidebar-room-summary": room.id }}
                />
              )
            }
          />
          {/* Over the header's right end, on hover: they take no room in the
              row, so the summary keeps the same right edge as a back room's. */}
          <span
            className="chat-sidebar-row-actions"
            data-in-view={room.id === roomInView && open ? "" : undefined}
          >
            {showRoomButton(room.id)}
            <button
              type="button"
              tabIndex={-1}
              className="chat-sidebar-row-action"
              data-sidebar-room-settings={room.id}
              title={t("sidebar.roomSettings")}
              aria-label={t("sidebar.roomSettings")}
              onClick={() => onRoomSettings(room.id)}
            >
              {SettingsIcon}
            </button>
            {onNewAgent && (
              <button
                type="button"
                tabIndex={-1}
                className="chat-sidebar-row-action"
                data-sidebar-new-agent={room.id}
                title={plusLabel}
                aria-label={plusLabel}
                onClick={() => onNewAgent(room.id)}
              >
                {PlusIcon}
              </button>
            )}
          </span>
        </div>
        {open && (
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {roomChatRow(room.id)}
            {front.map((a) => agentRow(a, "room"))}
            {hasBackRoom(room) && back.length > 0 && (
              <div style={{ paddingLeft: 14 }}>
                <SectionHeader
                  label={t("office.backRoom.title")}
                  open={backOpen}
                  strong={false}
                  onToggle={() => toggle("back", room.id)}
                  attr={{ "data-sidebar-back-room": room.id }}
                  right={
                    backSummary && (
                      <Summary
                        {...backSummary}
                        workingLabel={workingLabel}
                        attr={{ "data-sidebar-back-room-summary": room.id }}
                      />
                    )
                  }
                />
                {backOpen && (
                  <div
                    data-sidebar-back-room-agents=""
                    style={{
                      marginLeft: 14,
                      paddingLeft: 4,
                      borderLeft: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 1,
                    }}
                  >
                    {back.map((a) => agentRow(a, "room"))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // A member row, in Members or in Pinned (with drag).
  const memberRow = (
    row: MemberChatRow,
    drag?: DragBindings,
    hit?: SearchHitRow,
  ) => (
    <MemberRow
      key={row.id}
      row={row}
      current={
        humanChatShown?.kind === "dm" && humanChatShown.peerId === row.id
      }
      pinned={pinnedSet.has(memberPinKey(row.id))}
      onOpen={(peerId) => {
        if (hit) endSearch();
        onOpenHumanChat({ kind: "dm", peerId });
      }}
      onSettings={amOwner && !row.removed ? onOpenMemberSettings : null}
      onTogglePin={row.removed ? null : pins.togglePin}
      drag={drag}
      searchActive={hit?.active}
    />
  );

  // Pinned and Recent: lists of agents (and, in Pinned, members) that also
  // stay in their rooms and in Members.
  const listSection = (
    name: "pinned" | "recent",
    label: string,
    rows: ReactNode[],
  ) =>
    rows.length > 0 && (
      <div>
        <SectionHeader
          label={label}
          open={sections[name]}
          list
          onToggle={() => flip(name)}
          attr={{ "data-sidebar-section": name }}
        />
        {sections[name] && (
          <div
            data-sidebar-section-agents={name}
            style={{ display: "flex", flexDirection: "column", gap: 1 }}
          >
            {rows}
          </div>
        )}
      </div>
    );
  const pinDrag = (key: string) =>
    dragBindings("pin", key, (dragged, before) =>
      pins.setPinned(movePinned(pins.pinned, dragged, key, before)),
    );

  return (
    <nav
      ref={navRef}
      data-chat-sidebar=""
      data-sidebar-closing={closing ? "" : undefined}
      inert={closing || undefined}
      aria-label={t("sidebar.label")}
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: "var(--chat-sidebar-w)",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-surface)",
        borderRight: "1px solid var(--border-strong)",
        color: "var(--text-primary)",
        fontFamily: "var(--font-ui)",
        minHeight: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          height: 48,
          padding: "0 8px 0 14px",
          borderBottom: "1px solid var(--border-subtle)",
          flexShrink: 0,
        }}
      >
        {/* Until full_state, the name and the working count hold the widths
            they last drew (task 73b5c130). */}
        {!hasReceivedInitialState ? (
          <>
            {shape.head.name > 0 && (
              <span
                data-sidebar-skeleton="name"
                aria-hidden="true"
                style={{
                  ...skeletonBar(`${shape.head.name}px`, 10),
                  flexShrink: 0,
                }}
              />
            )}
            {shape.head.working > 0 && (
              <span
                data-sidebar-skeleton="working"
                aria-hidden="true"
                style={{
                  ...skeletonBar(`${shape.head.working}px`, 8),
                  flexShrink: 0,
                }}
              />
            )}
          </>
        ) : (
          <span
            {...noTranslate()}
            data-sidebar-office-name=""
            style={{
              fontWeight: 700,
              fontSize: 14,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {office.name ?? ""}
          </span>
        )}
        {hasReceivedInitialState && working > 0 && (
          <span
            data-sidebar-working=""
            style={{
              fontSize: 11,
              color: "var(--green-text)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {working} {t("office.status.working")}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          data-sidebar-collapse=""
          className="chat-sidebar-row"
          title={t("sidebar.hide")}
          aria-label={t("sidebar.hide")}
          onClick={onCollapse}
          style={{
            ...rowBase,
            width: "auto",
            padding: 6,
            background: "var(--btn-surface)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-dim)",
            flexShrink: 0,
          }}
        >
          {SidebarIcon}
        </button>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "8px 6px",
          display: "flex",
          flexDirection: "column",
          gap: 1,
        }}
      >
        {/* The page rows draw at once; the rows the member's permissions
            decide draw as stored until their own record arrives (task
            f66e07e3). */}
        <div data-sidebar-block="top" style={blockStyle}>
          {pageShown("apps") && (
            <NavRow
              attr="apps"
              icon={AppsIcon}
              label={t("common.apps")}
              current={page === "apps"}
              onClick={() => onOpenPage("apps")}
            />
          )}
          <NavRow
            attr="asks"
            icon={InboxIcon}
            label={t("nav.inbox")}
            badge={inbox.newAsks}
            badgeHold={badgeHeld ? shape.head.inbox : null}
            current={page === "asks"}
            onClick={() => onOpenPage("asks")}
          />
          {pageShown("tasks") && (
            <NavRow
              attr="tasks"
              icon={TasksIcon}
              label={t("common.tasks")}
              current={page === "tasks"}
              onClick={() => onOpenPage("tasks")}
            />
          )}
          {pageShown("cronjobs") && (
            <NavRow
              attr="cronjobs"
              icon={ClockIcon}
              label={t("common.automations")}
              current={page === "cronjobs"}
              onClick={() => onOpenPage("cronjobs")}
            />
          )}
          {pageShown("skills") && (
            <NavRow
              attr="skills"
              icon={SkillsIcon}
              label={t("common.skills")}
              current={page === "skills"}
              onClick={() => onOpenPage("skills")}
            />
          )}
          <NavRow
            attr="integrations"
            icon={PlugIcon}
            label={t("common.integrations")}
            current={page === "integrations"}
            onClick={() => onOpenPage("integrations")}
          />
          <NavRow
            attr="settings"
            icon={SettingsIcon}
            label={t("common.settings")}
            current={page === "settings"}
            onClick={onOpenSettings}
          />
          {/* An owner's sliders over the row's right end, on hover; a sibling
    of the row, as on agent and member rows. */}
          <div className="chat-sidebar-office">
            <NavRow
              attr="office"
              icon={BuildingIcon}
              label={t("sidebar.office")}
              current={officeShown}
              onClick={onOffice}
            />
            {amOwner && (
              <span
                className="chat-sidebar-row-actions"
                data-in-view={officeShown ? "" : undefined}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  className="chat-sidebar-row-action"
                  data-sidebar-office-settings=""
                  title={t("sidebar.officeSettings")}
                  aria-label={t("sidebar.officeSettings")}
                  onClick={onOfficeSettings}
                >
                  {SettingsIcon}
                </button>
              </span>
            )}
          </div>
          <div
            data-sidebar-divider=""
            style={{
              height: 1,
              background: "var(--border-subtle)",
              margin: "8px 4px",
              flexShrink: 0,
            }}
          />
        </div>
        {/* The search field (task 0f0b78ea), under the page rows: they are
            not subject to search. It scrolls with them; the Skills page's
            search look. Disabled until the first full_state: no agent to
            find before it. */}
        <div style={{ padding: "0 0 8px", flexShrink: 0 }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              padding: "6px 10px",
              borderRadius: 8,
              border: "1px solid var(--border)",
              background: "var(--bg-input)",
              color: "var(--text-muted)",
              opacity: hasReceivedInitialState ? 1 : 0.5,
            }}
          >
            {SearchIcon}
            <input
              type="search"
              value={query}
              disabled={!hasReceivedInitialState}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
              placeholder={t("sidebar.search")}
              aria-label={t("sidebar.search")}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="go"
              style={{
                flex: 1,
                minWidth: 0,
                border: "none",
                outline: "none",
                background: "transparent",
                color: "var(--text-primary)",
                fontSize: isMobile ? 16 : 12.5,
              }}
            />
          </label>
        </div>
        {/* While the query is not blank, the hits take the place of the
            lists. */}
        {searching ? (
          <div
            ref={resultsRef}
            data-sidebar-search-results=""
            style={{ display: "flex", flexDirection: "column", gap: 1 }}
          >
            {hits.map((hit, i) =>
              hit.kind === "agent"
                ? agentRow(hit.agent, "list", undefined, {
                    detail: roomLine(hit.agent),
                    active: i === activeHit,
                  })
                : memberRow(hit.member, undefined, { active: i === activeHit }),
            )}
            {hits.length === 0 && (
              <div
                data-sidebar-search-none=""
                style={{
                  padding: "8px 10px",
                  fontSize: 12.5,
                  color: "var(--text-dim)",
                }}
              >
                {t("sidebar.searchNone")}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* The lists draw at the first full_state, all in one paint: Pinned
            and Recent need its agents, and the roster and the member's own
            record come before it on the same socket. Drawn earlier, Members
            would show first and then move down (task 3010302f). Until
            then, placeholders hold their place. */}
            {/* The block fills the space below it in both states (task
            73b5c130), so its placeholders and its rows take the same box. */}
            <div
              ref={listsRef}
              data-sidebar-block="lists"
              style={{ ...blockStyle, flexGrow: 1 }}
            >
              {hasReceivedInitialState ? (
                <>
                  {listSection(
                    "pinned",
                    t("sidebar.pinned"),
                    pinned.map((row) =>
                      row.kind === "agent"
                        ? agentRow(row.agent, "list", pinDrag(row.key))
                        : memberRow(row.member, pinDrag(row.key)),
                    ),
                  )}
                  {listSection(
                    "recent",
                    t("sidebar.recent"),
                    recentAgents.map((a) => agentRow(a, "list")),
                  )}
                  {memberRows.length > 0 && (
                    <div>
                      <SectionHeader
                        label={t("sidebar.members")}
                        open={membersOpen}
                        list
                        onToggle={() =>
                          setSections((s) => ({
                            ...s,
                            members: s.members === false,
                          }))
                        }
                        attr={{ "data-sidebar-members": "" }}
                        right={
                          // The office's online members, you included, as the
                          // members chat header counts them (task 5799ea81; the
                          // room bar drew it before task 76e081d5).
                          totalOnlineUsers > 0 && (
                            <span
                              data-sidebar-online-count=""
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                flexShrink: 0,
                                fontSize: 11,
                                fontWeight: 400,
                                color: "var(--text-dim)",
                                textTransform: "none",
                                letterSpacing: "normal",
                              }}
                            >
                              <span
                                aria-hidden
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: "50%",
                                  background: "var(--green)",
                                  flexShrink: 0,
                                }}
                              />
                              {t("membersChat.online", {
                                count: formatNumber(language, totalOnlineUsers),
                              })}
                            </span>
                          )
                        }
                      />
                      {membersOpen && memberRows.map((row) => memberRow(row))}
                    </div>
                  )}
                  {shown.map(roomSection)}
                  <div>
                    <div className="chat-sidebar-room-row">
                      <SectionHeader
                        label={t("common.lobby")}
                        open={sections.lobby}
                        onToggle={() => flip("lobby")}
                        attr={{ "data-sidebar-room": LOBBY_ROOM_ID }}
                      />
                      <span
                        className="chat-sidebar-row-actions"
                        data-in-view={
                          roomInView === LOBBY_ROOM_ID && sections.lobby
                            ? ""
                            : undefined
                        }
                      >
                        {showRoomButton(LOBBY_ROOM_ID)}
                      </span>
                    </div>
                    {sections.lobby && roomChatRow(LOBBY_ROOM_ID)}
                    {sections.lobby &&
                      receptionist &&
                      agentRow(receptionist, "room")}
                  </div>
                  {more.length > 0 && (
                    <>
                      <div
                        {...tuckDrop}
                        className="chat-sidebar-drop-into"
                        data-drop={
                          dragging?.kind === "room" && dropAt?.id === null
                            ? "into"
                            : undefined
                        }
                      >
                        <SectionHeader
                          label={t("office.tabs.tuckedRooms")}
                          open={sections.more}
                          list
                          onToggle={() => flip("more")}
                          attr={{ "data-sidebar-more-rooms": "" }}
                          right={
                            <span
                              style={{ fontSize: 11, color: "var(--text-dim)" }}
                            >
                              {more.length}
                            </span>
                          }
                        />
                      </div>
                      {sections.more && (
                        <div
                          data-sidebar-tucked-rooms=""
                          style={{ paddingLeft: 8 }}
                        >
                          {more.map(roomSection)}
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : (
                <SidebarSkeleton
                  shape={stored ? stored.lists : CHAT_SIDEBAR_SHAPE_FIRST_VISIT}
                  fill={!stored}
                />
              )}
            </div>
          </>
        )}
      </div>
    </nav>
  );
}
