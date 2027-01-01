// The full-page Settings surface (master-detail), replacing the old crowded modal
// (UserManagementModal). Entered and exited like the Tasks page: rendered in
// App's main view switch, closed via the header back arrow, ESC, or the
// browser back button (popstate).
//
// Layout: a sidebar (master) shows the Office and You groups ABOVE the Rooms
// and Members lists, which start collapsed so the fixed entries stay
// reachable however long the roster grows, then the Housekeeping group, with
// Sign out pinned at the bottom; the detail area shows the selected part with
// a sticky save footer (the parts: ui/settings-parts.ts). On mobile exactly
// one of the two panes shows at a time - the list first, then the detail with
// a back row.
//
// The user rows double as a roster: a green dot on the
// avatar for users with a live connection (store.onlineUserIds, an
// all-audience presence aggregate), plus - for OWNER viewers only - a
// session count / last-seen summary derived from the active-sessions list.
// Non-owner viewers get only the dot and a bare "online".
import { AuditPane } from "./AuditList.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppState, useDispatch } from "../store.tsx";
import { apiFetch, ApiError } from "../api.ts";
import {
  setUsername as saveLocalUsername,
  getUsername,
} from "../device-settings.ts";
import { type UserView, isFullUserView } from "../user-merge.ts";
import { GHOST_COLOR_PALETTE } from "../../shared/avatar.ts";
import { GhostGraphic } from "../office/ghostVariants.tsx";
import { BuildingIcon, UserIcon } from "./NavIcons.tsx";
import {
  EnterprisePane,
  useEnterpriseAvailable,
} from "./EnterpriseContractSection.tsx";
import {
  SidebarGroupDivider,
  SidebarGroupHeader,
  SidebarGroupRows,
  type SidebarGroup as SharedSidebarGroup,
  type SidebarRow as SharedSidebarRow,
} from "./SidebarGroups.tsx";
import { filledDangerBtn } from "./dialog-styles.ts";
import { DevicePane } from "./DevicePane.tsx";
import { SidebarPage } from "./SidebarPage.tsx";
import { OfficePane } from "./OfficePane.tsx";
import { OfficeMovePane } from "./OfficeMovePane.tsx";
import { CopySetupPane } from "./CopySetupPane.tsx";
import { useCopySetupListed } from "../copy-setup.ts";
import { StoragePane } from "./StoragePane.tsx";
import { UsagePane } from "./UsagePane.tsx";
import { RoomPane } from "./RoomPane.tsx";
import { createRoom } from "../office/create-room.ts";
import { useCan, useCreatesRooms } from "../hooks/useCan.ts";
import { RecordingPane } from "./RecordingPane.tsx";
import { UpdatePane } from "./UpdatePane.tsx";
import { ExternalAccessPane } from "./ExternalAccessPane.tsx";
import { OfficeSignInPane } from "./OfficeSignInPane.tsx";
import { useLeaveGuard } from "../page-leave-guard.ts";
import { MailSettingsPane } from "./MailSettingsPane.tsx";
import { SessionsPane } from "./SessionsPane.tsx";
import { NewDevicePane } from "./MyDevicesPane.tsx";
import {
  RemovedMembersPane,
  useRemovedMembersSeed,
} from "./RemovedMembersPane.tsx";
import { isExpandedEditorOpen } from "./ExpandableTextarea.tsx";
import { useAccessListsSeed } from "./access-shared.tsx";
import { isConfirmArmed, useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import { forgetThisDevice } from "../push-subscription.ts";
import {
  getSettingsGroupsOpen,
  setSettingsGroupOpen,
} from "../device-settings.ts";
import {
  memberParts,
  type MemberPart,
  type OfficePart,
  type RoomPart,
} from "../settings-parts.ts";
import {
  EditAgentDialog,
  type AgentSettingsSection,
} from "./EditAgentDialog.tsx";
import {
  SettingsItemPage,
  settingsSectionBox,
  SettingsPartBody,
  type SettingsItemEscape,
  type SettingsItemView,
} from "./SettingsItemPage.tsx";
import {
  memberPartLabel,
  type OwnParts,
  sectionHintStyle,
} from "./user-settings-parts.tsx";
import {
  LooksPart,
  newMemberRecord,
  OwnPartsReport,
  summarizeRoster,
  UserEditPanel,
} from "./UserEditPanel.tsx";
// The rows that are not a part of the office's form or of yours: each is a
// pane of its own. "signIn" and "address" are the office's; "device",
// "recording" and "newDevice" are in the You group. The connections panes are
// on their own page, Integrations; the office bar, the phone menu and the i
// key open it, never Settings (Nil, 2026-10-14: two ways in read as two
// places). API tokens followed them there (task db800fd8).
export type SettingsSection =
  | "signIn"
  | "address"
  | "mail"
  | "enterprise"
  | "updates"
  | "device"
  | "recording"
  | "newDevice"
  | "sessions"
  | "audit"
  | "usage"
  | "storage"
  | "move"
  | "copy";

// What a sidebar row does: open a selection, or create a room (the Rooms
// group's New room row), which is an action and never a selection.
type SidebarTarget = Selection | { kind: "newRoom" };
type SidebarRow = SharedSidebarRow<SidebarTarget>;
type SidebarGroup = SharedSidebarGroup<SidebarTarget>;

// What the detail pane shows: a user's editor, or one settings section.
// null = nothing selected - on mobile that means the list is showing; on
// desktop the detail renders a placeholder. User selections are keyed by the
// STABLE user id (not the lowercased-name map key), so a rename from this or
// another session never dangles the selection.
// Structural equality over the three arms. Re-selecting the row you are
// already on must be a no-op, or it would run the unsaved-changes prompt
// against a pane you never left.
function sameItem(a: Selection, b: Selection): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "section" && b.kind === "section")
    return a.section === b.section;
  if (a.kind === "user" && b.kind === "user") return a.id === b.id;
  if (a.kind === "room" && b.kind === "room") return a.roomId === b.roomId;
  if (a.kind === "agent" && b.kind === "agent") return a.agentId === b.agentId;
  return (
    a.kind === "office" ||
    a.kind === "self" ||
    a.kind === "newMember" ||
    a.kind === "removedMembers"
  );
}

// Your own settings are one item, however a door names them: by your id
// (your ghost, a card's pick, Members > yourself) or as "self". Two would
// each get their own form, and the way between them would lose an edit.
function ownAsSelf(selection: Selection, selfUserId: string | null): Selection;
function ownAsSelf(
  selection: Selection | null,
  selfUserId: string | null,
): Selection | null;
function ownAsSelf(
  selection: Selection | null,
  selfUserId: string | null,
): Selection | null {
  return selection?.kind === "user" && selection.id === selfUserId
    ? { kind: "self", part: selection.part ?? undefined }
    : selection;
}

// An item with parts: its selection names one.
function hasParts(selection: Selection): boolean {
  return (
    selection.kind === "office" ||
    selection.kind === "self" ||
    selection.kind === "user" ||
    selection.kind === "room" ||
    selection.kind === "agent" ||
    selection.kind === "newMember"
  );
}

// The open part of an item selection, if it names one.
function partOf(selection: Selection): string | null | undefined {
  return "part" in selection ? selection.part : undefined;
}

// A listed item (a member, a room, an agent) also names its open part
// (ui/settings-parts.ts). Absent: the first part on a desktop, the item's
// part list on a phone; null: the part list.
//
// The office's parts and yours are rows of the Settings list itself, not a
// drill-in, so one is always open: absent is General.
export type Selection =
  | { kind: "office"; part?: OfficePart }
  // Your own settings. It opens before your record loads.
  | { kind: "self"; part?: MemberPart }
  | { kind: "user"; id: string; part?: MemberPart | null }
  // forBrowser: New device opened from Install as app in another app's
  // browser (NewDevicePane forBrowser). fromCompanyTest: Sign-in opened by
  // the way back from a company sign-in test.
  | {
      kind: "section";
      section: SettingsSection;
      forBrowser?: true;
      fromCompanyTest?: true;
    }
  // Rooms are not a fixed set, so a room cannot be a section name. It carries
  // its id instead, which is also how the room-tab double-click points here.
  | { kind: "room"; roomId: string; part?: RoomPart | null }
  // An agent's settings (task 1f79f2e3): its doors open Settings on it.
  | { kind: "agent"; agentId: string; part?: AgentSettingsSection | null }
  // An owner creating a member: the member editor with no record behind it.
  // `email` (part 4): opened from an unknown-email card's Create member. The
  // form starts with only this email filled in, and Create mails it a
  // sign-in link.
  | { kind: "newMember"; part?: MemberPart | null; email?: string }
  // The members removed in the last 30 days (task 321e7b8e), owners only.
  | { kind: "removedMembers" };

// A list row's data attributes: its key, and the part it opens while its item
// (the office, you) is the open one. The other rows name no part.
function rowAttrs(row: SidebarRow): Record<string, string> {
  const { target } = row;
  const part =
    row.partOfOpenItem && (target.kind === "self" || target.kind === "office")
      ? target.part
      : undefined;
  return {
    "data-sidebar-row": row.key,
    ...(part ? { "data-settings-part": part } : {}),
    ...(part && row.dirty ? { "data-settings-part-dirty": "" } : {}),
  };
}

// The groups whose header opens and closes them: the two whose rows come
// from live data and can run long.
const COLLAPSIBLE_GROUPS = new Set(["rooms", "members"]);

// The collapsible group that holds a selection, if it is closed in `open`,
// added to a copy of it. The New member row shows in a closed Members group,
// so it opens nothing.
function withGroupOf(
  open: Set<string>,
  selection: Selection | null,
): Set<string> {
  const group =
    selection?.kind === "room"
      ? "rooms"
      : selection?.kind === "user"
        ? "members"
        : null;
  return group === null || open.has(group) ? open : new Set(open).add(group);
}

export function UserSettingsView({
  initialUserId,
  onSwitchUser,
  onClose,
  initialTarget,
  covered = false,
}: {
  // Live-avatars: when set, the page opens with this user's editor selected
  // (used by ghost click → settings shortcut). Read once on mount; updates to
  // this prop while the page is mounted do NOT re-sync the selection. App.tsx
  // keys the page on each door into Settings, so a door taken while the page
  // is open mounts a fresh page that applies the new target.
  initialUserId?: string | null;
  // Which sidebar row to open on. Every door into this page carries its own
  // target - the update pill lands on Updates, the bar's Theme button on your
  // Looks, a room tab on that room - so the page never has to guess where the
  // reader meant to go. Read once on mount, like initialUserId.
  initialTarget?: Selection | null;
  onSwitchUser: (name: string | null) => void;
  onClose: () => void;
  // A menu or a dialog is open over the page: Escape is theirs.
  covered?: boolean;
}) {
  const {
    users,
    rooms,
    agents,
    isMobile,
    sessionContext,
    onlineUserIds,
    activeSessions,
    removedMembers,
  } = useAppState();
  const i18n = useI18n();
  const { t } = i18n;
  const isOwner = sessionContext?.role === "owner";
  const createsRooms = useCreatesRooms();
  const readsPager = useCan("pager", "read");
  const dispatch = useDispatch();
  useRemovedMembersSeed(isOwner);
  const enterpriseAvailable = useEnterpriseAvailable(isOwner);
  const copyListed = useCopySetupListed();
  const userList = useMemo(
    () => [...users.values()].sort((a, b) => a.name.localeCompare(b.name)),
    [users],
  );

  // Roster signals. Seed the invites + sessions lists here
  // (not just in the account panes): the owner sidebar's per-user session
  // count / last-seen needs sessions data even when no account pane is open.
  // For members the seed only feeds You > Sign-in - their roster rows
  // never render session stats (owner-only signal).
  useAccessListsSeed();
  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);
  // Per-user aggregate over the active auth sessions, keyed by the STABLE
  // userId (SessionWire.userId) so a rename or casing change can never split
  // one user's sessions across rows. lastSeenAt is the max across the user's
  // sessions - the "last login/activity" answer for offline users.
  const sessionStats = useMemo(() => {
    const stats = new Map<string, { count: number; lastSeenAt: number }>();
    for (const s of activeSessions) {
      const cur = stats.get(s.userId);
      if (cur) {
        cur.count += 1;
        if (s.lastSeenAt > cur.lastSeenAt) cur.lastSeenAt = s.lastSeenAt;
      } else {
        stats.set(s.userId, { count: 1, lastSeenAt: s.lastSeenAt });
      }
    }
    return stats;
  }, [activeSessions]);

  const selfUserId = sessionContext?.userId ?? null;
  const [picked, setSelection] = useState<Selection | null>(() => {
    // An explicit target beats everything else: the caller named the row.
    if (initialTarget) return initialTarget;
    if (initialUserId) {
      // Only select ids that resolve to a record already in the store; if it
      // isn't there yet (rare race on first connect), fall through to the
      // default selection and let the hydration effect below catch up.
      for (const u of users.values()) {
        if (u.id === initialUserId) return { kind: "user", id: u.id };
      }
    }
    // Phones open on the list (master) so the page isn't a wall of fields;
    // desktop preselects the current user - editing your own settings is the
    // most common reason to open the page.
    if (isMobile) return null;
    return sessionContext ? { kind: "self" } : null;
  });
  // Every read of the open row goes through here (ownAsSelf).
  const selection = ownAsSelf(picked, selfUserId);

  // Rooms and Members start collapsed (task db800fd8). A header click opens
  // or closes its group and is kept on the device; a selection that lands in
  // a closed group opens it for this visit only, so the open row is never
  // hidden and a header click always changes what shows.
  const [openGroups, setOpenGroups] = useState(() =>
    withGroupOf(getSettingsGroupsOpen(), selection),
  );
  function show(next: Selection | null) {
    setSelection(next);
    setOpenGroups((open) => withGroupOf(open, ownAsSelf(next, selfUserId)));
  }
  function toggleGroup(id: string) {
    const open = !openGroups.has(id);
    setOpenGroups((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
    setSettingsGroupOpen(id, open);
  }

  // The default selection (initialUserId, or self on desktop) can't resolve
  // if the page mounts before the users roster has hydrated (e.g. a view
  // restore racing the users_list broadcast). Apply it as soon as a roster
  // containing the target lands - but never after the user has made any
  // explicit navigation choice (select() and the mobile back-to-list both
  // consume the ref), so it can't override a selection the user has since
  // made or cleared. If a roster snapshot lacks the target (partial or
  // stale hydration), stay armed and retry on the next roster change
  // rather than permanently giving up.
  const defaultAppliedRef = useRef(
    selection !== null || (isMobile && !initialUserId),
  );
  useEffect(() => {
    if (defaultAppliedRef.current || users.size === 0) return;
    const targetId =
      initialUserId ?? (isMobile ? undefined : sessionContext?.userId);
    if (!targetId) {
      // No default to apply - stop watching.
      defaultAppliedRef.current = true;
      return;
    }
    for (const u of users.values()) {
      if (u.id === targetId) {
        defaultAppliedRef.current = true;
        // One-shot hydration catch-up - same setState-in-effect pattern as
        // App's view restore. Safe to bypass the dirty gate: the ref being
        // unconsumed means no explicit selection was ever made, so no
        // editor with unsaved state can be mounted.
        const next: Selection = { kind: "user", id: u.id };
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setSelection(next);
        setOpenGroups((open) =>
          withGroupOf(open, ownAsSelf(next, sessionContext?.userId ?? null)),
        );
        return;
      }
    }
  }, [users, initialUserId, isMobile, sessionContext]);

  // Filled by the currently-mounted detail panel - UserEditPanel, or the
  // External access card inside ExternalAccessPane - whichever holds unsaved
  // form state. Lets us route every navigation away from it (sidebar click,
  // header back arrow, ESC, mobile back row) through the panel's
  // dirty-check, so we surface the "Discard unsaved changes?" prompt
  // instead of silently dropping in-progress edits.
  const detailCloseRef = useRef<((after?: () => void) => void) | null>(null);
  // The drilled item's state that Escape needs, kept fresh by
  // SettingsItemPage.
  const itemEscapeRef = useRef<SettingsItemEscape | null>(null);
  function leaveEdit(after?: () => void) {
    if (selection !== null && detailCloseRef.current) {
      detailCloseRef.current(after);
    } else {
      after?.();
    }
  }
  // A click outside the page (the desktop sidebar) leaves through the same
  // dirty check.
  useLeaveGuard((after) => leaveEdit(after));

  function select(door: Selection) {
    const next = ownAsSelf(door, selfUserId);
    // Any explicit choice consumes the pending hydration default (above) so
    // a late-arriving roster can't override it.
    defaultAppliedRef.current = true;
    if (selection !== null && sameItem(selection, next)) {
      // Another part of the open item: the form stays, nothing to leave.
      if (partOf(next) !== partOf(selection)) show(next);
      return;
    }
    leaveEdit(() => show(next));
  }
  // The door beside a room's level. Absent without the page's own right.
  const openNotifications = readsPager
    ? () => select({ kind: "self", part: "notifications" })
    : undefined;
  // A sidebar row: open its selection, or run New room.
  function pick(target: SidebarTarget) {
    if (target.kind === "newRoom") newRoom();
    else select(target);
  }
  // Settings > Rooms > New room: one click, one room. It leaves the open
  // editor through the unsaved-changes check, creates the room and opens its
  // General part. The ref, not the disabled row, stops a second click in the
  // same tick.
  const creatingRoom = useRef(false);
  const [newRoomState, setNewRoomState] = useState<
    { kind: "idle" } | { kind: "pending" } | { kind: "failed"; message: string }
  >({ kind: "idle" });
  function newRoom() {
    if (creatingRoom.current) return;
    defaultAppliedRef.current = true;
    leaveEdit(() => {
      if (creatingRoom.current) return;
      creatingRoom.current = true;
      setNewRoomState({ kind: "pending" });
      createRoom(dispatch)
        .then((room) => {
          setNewRoomState({ kind: "idle" });
          show({ kind: "room", roomId: room.id, part: "general" });
        })
        .catch((err) =>
          setNewRoomState({
            kind: "failed",
            message:
              err instanceof ApiError
                ? err.message
                : t("office.newRoom.failed"),
          }),
        )
        .finally(() => {
          creatingRoom.current = false;
        });
    });
  }
  // A part row of the open item.
  function selectPart(part: string | null) {
    defaultAppliedRef.current = true;
    setSelection((cur) =>
      cur && hasParts(cur) ? ({ ...cur, part } as Selection) : cur,
    );
  }

  // Mobile back-to-list. An explicit "show me the list" also consumes the
  // hydration default - otherwise the roster arriving later would bounce
  // the user straight back into a detail they just left.
  function backToList() {
    defaultAppliedRef.current = true;
    leaveEdit(() => setSelection(null));
  }

  // Holds the server's lockout-prevention reason if Sign out is refused.
  // Shown inline near the button until dismissed.
  const [logoutBlockedReason, setLogoutBlockedReason] = useState<string | null>(
    null,
  );
  // This device needs a new invite to sign in again: Sign out asks first.
  const signOutStep = useConfirmStep();

  // ESC: mobile detail → back to the list; otherwise leave the page. Both
  // routed through the dirty check. Capture + stopPropagation so App's own
  // Escape handler (closeLog, which knows nothing of unsaved edits) never sees
  // it. No deps - re-registers every render so the closures stay fresh.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // An expanded editor collapses on Escape instead of navigating this
      // page; our capture listener runs first, so stand down for it.
      if (isExpandedEditorOpen()) return;
      // An armed confirm step takes Escape to end itself.
      if (isConfirmArmed()) return;
      // A menu or a dialog over the page takes it.
      if (covered) return;
      e.stopPropagation();
      // A drilled item: its prompt first, then a phone's part goes back to
      // the part list. No way out while it saves.
      const item = itemEscapeRef.current;
      if (item?.prompt.open) {
        item.prompt.cancel();
        return;
      }
      if (item?.busy) return;
      if (isMobile && item && item.part !== null) {
        item.onPart(null);
        return;
      }
      if (isMobile && selection) {
        backToList();
      } else {
        leaveEdit(() => onClose());
      }
    }
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  });

  const selectedAgent =
    selection?.kind === "agent"
      ? (agents.find((a) => a.id === selection.agentId) ?? null)
      : null;
  const selectedUser =
    selection?.kind === "user"
      ? ([...users.values()].find((u) => u.id === selection.id) ?? null)
      : null;

  // The record a new member starts from; the editor diffs against it.
  const [newMemberDraft] = useState(newMemberRecord);

  const canEdit = (u: UserView) =>
    (sessionContext?.userId === u.id || isOwner) && isFullUserView(u);

  const accountAvailable = isOwner || !!sessionContext;

  // The sidebar is grouped by WHO owns the setting: the office, you (this
  // device too), a room, another member, an agent. Agents get no group on
  // purpose: you reach an agent by clicking it in the scene, its form doubles
  // as the spawn form, and the list would churn hourly. The office and the
  // rooms have no other door, which is what earns them one.
  const sectionRow = (section: SettingsSection, label: string): SidebarRow => ({
    key: section,
    label,
    selected: selection?.kind === "section" && selection.section === section,
    target: { kind: "section", section },
  });

  const selfRecord =
    [...users.values()].find((u) => u.id === selfUserId) ?? null;
  // Your own record, when you may edit it (yourself, a full record).
  const selfEditable =
    selfRecord && isFullUserView(selfRecord) && canEdit(selfRecord)
      ? selfRecord
      : null;
  // The parts of the open form (the office's or yours) with their dots, handed
  // up by the form (OwnPartsReport).
  const [report, setReport] = useState<OwnParts | null>(null);
  // The rows of an item whose parts are in this list: from its open form (its
  // dots), else the parts the viewer gets.
  const ownRows = <P extends MemberPart | OfficePart>(
    kind: "office" | "self",
    parts: { id: P; label: string }[],
  ): SidebarRow[] => {
    const isOpen = selection?.kind === kind;
    const reported = isOpen && report?.kind === kind ? report : null;
    const openPart = isOpen ? (selection.part ?? "general") : null;
    return parts.map((p) => ({
      key: `${kind}:${p.id}`,
      label: p.label,
      selected: openPart === p.id,
      target: { kind, part: p.id } as Selection,
      dirty: reported?.dirty.includes(p.id) ?? false,
      partOfOpenItem: isOpen,
    }));
  };
  // The list needs no loaded record, so no row comes in late.
  const selfRows = (): SidebarRow[] =>
    selfUserId
      ? ownRows(
          "self",
          memberParts({
            viewerIsOwner: isOwner,
            isMe: true,
            creating: false,
            targetIsOwner: isOwner,
            readsPager,
          }).map((id) => ({ id, label: memberPartLabel(t, id) })),
        )
      : [];
  const officeRow = (id: OfficePart): SidebarRow[] =>
    ownRows("office", [
      {
        id,
        label:
          id === "general"
            ? t("settings.part.general")
            : id === "instructions"
              ? t("common.instructionsAndMemory")
              : t("settings.part.agents"),
      },
    ]);
  const buildGroups = (): SidebarGroup[] =>
    accountAvailable
      ? [
          {
            id: "office",
            label: t("settings.sidebar.office"),
            icon: BuildingIcon,
            rows: [
              // An office made from a copy, while something of it waits.
              ...(copyListed ? [sectionRow("copy", t("copySetup.title"))] : []),
              ...officeRow("general"),
              ...officeRow("instructions"),
              ...(isOwner
                ? [
                    sectionRow("signIn", t("settings.part.signIn")),
                    ...officeRow("agents"),
                    sectionRow("address", t("settings.sidebar.address")),
                    sectionRow("mail", t("settings.sidebar.mail")),
                  ]
                : []),
              // The Enterprise Contract box, owners only and never on Hosted.
              ...(isOwner && enterpriseAvailable
                ? [sectionRow("enterprise", t("settings.sidebar.enterprise"))]
                : []),
              sectionRow("updates", t("settings.sidebar.updates")),
            ],
          },
          {
            id: "you",
            label: t("common.you"),
            icon: UserIcon,
            rows: [
              // Your own member parts: the same editor as another member's,
              // as flat rows here, so one path leads to your own settings.
              ...selfRows(),
              // This browser's own.
              sectionRow("device", t("settings.sidebar.thisDevice")),
              sectionRow("recording", t("settings.sidebar.recording")),
              {
                ...sectionRow("newDevice", t("settings.sidebar.newDevice")),
                add: true,
              },
            ],
          },
          {
            id: "rooms",
            label: t("common.rooms"),
            // Dynamic: one row per room the viewer can see, so the rows carry a
            // glyph and read as a list of live things - like the roster below,
            // and unlike the fixed rows above.
            dynamic: true,
            rows: [
              ...rooms.map((room) => ({
                key: `room:${room.id}`,
                label: room.name,
                selected:
                  selection?.kind === "room" && selection.roomId === room.id,
                target: { kind: "room" as const, roomId: room.id },
              })),
              // Last, and shown while the group is closed, like New member.
              ...(createsRooms
                ? [
                    {
                      key: "newRoom",
                      label: t("office.newRoom.door"),
                      selected: false,
                      target: { kind: "newRoom" as const },
                      add: true as const,
                      disabled: newRoomState.kind === "pending",
                      error:
                        newRoomState.kind === "failed"
                          ? newRoomState.message
                          : null,
                    },
                  ]
                : []),
            ],
          },
          {
            id: "members",
            label: t("settings.sidebar.members"),
            rows: [],
            roster: true,
          },
          // Mostly read-only panes a member rarely needs, out of the way at
          // the end (Nil, 2026-10-23).
          {
            id: "housekeeping",
            label: t("settings.sidebar.housekeeping"),
            rows: [
              ...(isOwner
                ? [
                    sectionRow("sessions", t("settings.sidebar.sessions")),
                    sectionRow("audit", t("audit.title")),
                  ]
                : []),
              sectionRow("usage", t("settings.sidebar.usage")),
              // Storage is owner-only, matching the server: prune is gated on
              // officeOwner and the usage read strips paths for anyone else.
              // Moving the office (task 78733adf) is an owner action, on Hosted
              // too.
              ...(isOwner
                ? [
                    sectionRow("storage", t("settings.sidebar.storage")),
                    sectionRow("move", t("settings.sidebar.move")),
                  ]
                : []),
            ],
          },
        ]
      : [];

  async function signOut() {
    setLogoutBlockedReason(null);
    // First, while the session still works: this device stops getting the
    // member's pages.
    if (sessionContext) await forgetThisDevice(sessionContext);
    // DELETE /api/sessions/current revokes this session; the server core then
    // fans out session_expired and closes the socket, so the page reload lands
    // us on the login wall. A 409 means the lockout-prevention refused it
    // (last owner session); surface the reason inline.
    apiFetch("DELETE", "/api/sessions/current").catch((err) => {
      if (err instanceof ApiError && err.status === 409) {
        setLogoutBlockedReason(err.message);
      }
    });
  }

  // The header props of a group that opens and closes; none for the rest.
  const collapsible = (id: string) =>
    COLLAPSIBLE_GROUPS.has(id)
      ? { collapsed: !openGroups.has(id), onToggle: () => toggleGroup(id) }
      : {};

  // The Settings list column.
  const renderList = () => {
    // The roster splits the sidebar in two. Slicing on it keeps group ORDER
    // in buildGroups alone, so adding or moving a group never means editing
    // the JSX below.
    const sidebarGroups = buildGroups();
    const rosterIndex = sidebarGroups.findIndex((group) => group.roster);
    const groupsBeforeRoster =
      rosterIndex === -1 ? [] : sidebarGroups.slice(0, rosterIndex);
    const groupsAfterRoster =
      rosterIndex === -1 ? [] : sidebarGroups.slice(rosterIndex + 1);
    const rosterGroup = rosterIndex === -1 ? null : sidebarGroups[rosterIndex];
    return (
      <>
        {/* Groups render in the order of sidebarGroups. The roster group
              is rendered in place rather than as rows, so the ordering
              lives in that one array and not here. */}
        {groupsBeforeRoster.map((group, i) => (
          <SidebarGroupRows
            key={group.id}
            group={group}
            first={i === 0}
            onSelect={(target) => pick(target)}
            rowAttrs={rowAttrs}
            {...collapsible(group.id)}
          />
        ))}

        {groupsBeforeRoster.length > 0 && <SidebarGroupDivider />}
        <SidebarGroupHeader
          groupId="members"
          label={rosterGroup?.label ?? t("settings.sidebar.members")}
          {...collapsible("members")}
        />
        {openGroups.has("members") && (
          <>
            {userList.map((u) => {
              const isMe = sessionContext?.userId === u.id;
              // Your own row lights You > General instead.
              const selected =
                !isMe && selection?.kind === "user" && selection.id === u.id;
              const editable = canEdit(u);
              const online = onlineSet.has(u.id);
              // Session count / last-seen are OWNER-only signals (task
              // 8e882cd4); non-owner viewers get just the online dot and a
              // bare "online". The server already scopes /api/sessions to the
              // caller, but the design keeps even a member's own session
              // stats off the roster for consistency.
              const summary = summarizeRoster(
                online,
                isOwner ? (sessionStats.get(u.id) ?? null) : null,
                isOwner && u.pendingSignIn === true,
                i18n,
              );
              // Editable rows are real <button>s (keyboard-focusable, with
              // aria-current marking the selection); rows the session can't
              // edit render as plain non-interactive divs.
              const Row = editable ? "button" : "div";
              return (
                <Row
                  key={u.id}
                  onClick={
                    editable
                      ? () =>
                          // Yourself: You > General, the one path to your
                          // own settings. select runs on a click, never
                          // during render.
                          // eslint-disable-next-line react-hooks/refs
                          select(
                            isMe
                              ? { kind: "user", id: u.id, part: "general" }
                              : { kind: "user", id: u.id },
                          )
                      : undefined
                  }
                  aria-current={selected ? "true" : undefined}
                  title={editable ? undefined : t("settings.members.editHint")}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    width: "100%",
                    textAlign: "left",
                    font: "inherit",
                    padding: "8px 14px",
                    border: "none",
                    cursor: editable ? "pointer" : "default",
                    background: selected ? "var(--bg-hover)" : "transparent",
                    borderLeft: selected
                      ? "2px solid var(--accent)"
                      : "2px solid transparent",
                    color: editable ? "inherit" : "var(--text-hint)",
                  }}
                >
                  <span
                    style={{
                      position: "relative",
                      display: "flex",
                      flexShrink: 0,
                    }}
                  >
                    <GhostGraphic
                      variant={u.avatarVariant}
                      color={u.avatarColor}
                      size={22}
                    />
                    {online && (
                      <span
                        style={onlineDotStyle}
                        title={t("settings.members.onlineNow")}
                      />
                    )}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: editable
                          ? "var(--text-primary)"
                          : "var(--text-hint)",
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        minWidth: 0,
                      }}
                    >
                      <span
                        {...noTranslate()}
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {u.name}
                      </span>
                      {isMe && (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 400,
                            color: "var(--text-muted)",
                            flexShrink: 0,
                          }}
                        >
                          {t("settings.you")}
                        </span>
                      )}
                      <RoleBadge role={u.role} />
                    </div>
                    {summary && (
                      <div
                        style={{
                          fontSize: 10,
                          color: "var(--text-muted)",
                          fontFamily: "var(--font-ui)",
                          marginTop: 2,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {summary}
                      </div>
                    )}
                  </div>
                </Row>
              );
            })}
          </>
        )}
        {/* Outside the open check: it stays under a collapsed list. */}
        {isOwner && (
          <button
            onClick={() => select({ kind: "newMember" })}
            aria-current={selection?.kind === "newMember" ? "true" : undefined}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              width: "100%",
              textAlign: "left",
              font: "inherit",
              fontSize: 13,
              color: "var(--text-muted)",
              padding: "8px 14px",
              border: "none",
              cursor: "pointer",
              background:
                selection?.kind === "newMember"
                  ? "var(--bg-hover)"
                  : "transparent",
              borderLeft:
                selection?.kind === "newMember"
                  ? "2px solid var(--accent)"
                  : "2px solid transparent",
            }}
          >
            <span
              aria-hidden="true"
              style={{ width: 22, textAlign: "center", fontSize: 16 }}
            >
              +
            </span>
            {t("settings.members.newMember")}
          </button>
        )}
        {isOwner && removedMembers.length > 0 && (
          <button
            onClick={() => select({ kind: "removedMembers" })}
            aria-current={
              selection?.kind === "removedMembers" ? "true" : undefined
            }
            data-removed-members-row=""
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              width: "100%",
              textAlign: "left",
              font: "inherit",
              fontSize: 13,
              color: "var(--text-muted)",
              padding: "8px 14px",
              border: "none",
              cursor: "pointer",
              background:
                selection?.kind === "removedMembers"
                  ? "var(--bg-hover)"
                  : "transparent",
              borderLeft:
                selection?.kind === "removedMembers"
                  ? "2px solid var(--accent)"
                  : "2px solid transparent",
            }}
          >
            <span aria-hidden="true" style={{ width: 22 }} />
            {t("settings.removedMembers.row", {
              count: removedMembers.length,
            })}
          </button>
        )}

        {groupsAfterRoster.map((group) => (
          <SidebarGroupRows
            key={group.id}
            group={group}
            first={false}
            onSelect={(target) => pick(target)}
            rowAttrs={rowAttrs}
            {...collapsible(group.id)}
          />
        ))}

        <div style={{ flex: 1 }} />

        <p
          style={{
            fontSize: 10,
            color: "var(--text-muted)",
            margin: "16px 14px 10px",
            lineHeight: 1.4,
          }}
        >
          {t("settings.profilesNote")}
        </p>

        {sessionContext && (
          <div style={{ padding: "0 14px" }}>
            <button
              {...signOutStep.bind("signOut")}
              onClick={() =>
                signOutStep.confirm("signOut", () => void signOut())
              }
              style={{
                padding: "8px 14px",
                borderRadius: 6,
                border: filledDangerBtn.border,
                background: filledDangerBtn.background,
                color: filledDangerBtn.color,
                fontSize: 12,
                fontWeight: 600,
                cursor: "pointer",
              }}
              title={t("settings.signOutHint")}
            >
              {t(
                signOutStep.armed ? "common.confirmQuestion" : "common.signOut",
              )}
            </button>
            {logoutBlockedReason && (
              <p
                style={{
                  margin: "8px 0 0",
                  padding: "8px 12px",
                  border: "1px solid #ff6b6b",
                  borderRadius: 6,
                  background: "rgba(255,107,107,0.08)",
                  fontSize: 11,
                  color: "var(--red-text)",
                }}
              >
                {logoutBlockedReason}
              </p>
            )}
          </div>
        )}
      </>
    );
  };

  // The page with the Settings list in its list column.
  const listPage = (
    list: React.ReactNode,
    detail: React.ReactNode,
  ): React.ReactElement => (
    <SidebarPage
      title={t("common.settings")}
      onClose={() => leaveEdit(() => onClose())}
      listShown={selection === null}
      onBackToList={backToList}
      backLabel={t("common.settings")}
      listLabel={t("common.settings")}
      detailAttrs={{ "data-testid": "settings-content" }}
      list={list}
    >
      {detail}
    </SidebarPage>
  );

  // The phone back row of a named item: "<name> settings", not the bare
  // name the header's Close can show (task 9ec5ce17). The name keeps its form
  // under browser translation; the rest translates.
  const itemBack = (name: string): React.ReactNode =>
    i18n.rich("settings.itemBack", {
      name: <span {...noTranslate()}>{name}</span>,
    });

  // A listed item drilled in (task 1f79f2e3): its parts replace the list
  // column, under a back row to the Settings list.
  const itemPage = <P extends string>(
    item: string,
    backLabel: React.ReactNode,
    view: SettingsItemView<P>,
  ) => (
    <SettingsItemPage
      item={item}
      backLabel={backLabel}
      view={view}
      onPart={selectPart}
      onBackToSettings={() => {
        defaultAppliedRef.current = true;
        leaveEdit(() => setSelection(null));
      }}
      onClose={() => leaveEdit(() => onClose())}
      escapeRef={itemEscapeRef}
    />
  );

  if (selection?.kind === "agent") {
    // An agent that is gone leaves the Settings list.
    if (!selectedAgent) {
      setSelection(null);
      return null;
    }
    return (
      <EditAgentDialog
        // One form per agent: another agent's page starts from its own.
        key={selectedAgent.id}
        // The live record, so a change the server sends while the page is
        // open (limitedClaudeFamilies after a variables save) reaches it.
        agent={selectedAgent}
        part={selection.part}
        onPart={selectPart}
        closeRef={detailCloseRef}
        onClose={() => setSelection(null)}
        onClosePage={onClose}
      >
        {(view) =>
          itemPage(
            `agent:${selectedAgent.id}`,
            itemBack(selectedAgent.name),
            view,
          )
        }
      </EditAgentDialog>
    );
  }

  if (selection?.kind === "room") {
    const room = rooms.find((r) => r.id === selection.roomId);
    return (
      <RoomPane
        key={selection.roomId}
        roomId={selection.roomId}
        part={selection.part}
        onPart={selectPart}
        closeRef={detailCloseRef}
        onNotifications={openNotifications}
        onDeleted={() => setSelection(null)}
      >
        {(view) =>
          itemPage(`room:${selection.roomId}`, itemBack(room?.name ?? ""), view)
        }
      </RoomPane>
    );
  }

  if (selection?.kind === "newMember" && isOwner) {
    return (
      <UserEditPanel
        key="newMember"
        user={newMemberDraft}
        creating
        cardEmail={selection.email}
        isMobile={isMobile}
        part={selection.part}
        onPart={selectPart}
        closeRef={detailCloseRef}
        onClose={() => setSelection(null)}
        // Create keeps the part it was pressed on.
        onCreated={(id, part) =>
          show({ kind: "user", id, part: part ?? selection.part })
        }
      >
        {(view) => itemPage("newMember", t("settings.members.newMember"), view)}
      </UserEditPanel>
    );
  }

  // The record's way out of a rename or a delete of the member this device
  // is signed in as.
  const onRenamedFor = (edited: UserView) => (newName: string) => {
    // Selection is id-keyed, so a rename never dangles it.
    // If the edited user is the current device's user and they
    // renamed (case-changing too), keep localStorage in sync so
    // the next claim_user doesn't fork a new empty record.
    const localKey = getUsername()?.toLowerCase();
    if (localKey && localKey === edited.name.toLowerCase()) {
      saveLocalUsername(newName);
      onSwitchUser(newName);
    }
  };
  const onDeletedFor = (edited: UserView) => () => {
    // If the deleted user is the current device's user, clear
    // localStorage so the picker auto-opens on the next render.
    const localKey = getUsername()?.toLowerCase();
    if (localKey && localKey === edited.name.toLowerCase()) {
      saveLocalUsername("");
      if (typeof localStorage !== "undefined")
        localStorage.removeItem("isomux-username");
      onSwitchUser(null);
    }
    setSelection(null);
  };

  if (selectedUser && isFullUserView(selectedUser)) {
    return (
      <UserEditPanel
        key={selectedUser.id}
        user={selectedUser}
        isMobile={isMobile}
        part={selection?.kind === "user" ? selection.part : undefined}
        onPart={selectPart}
        closeRef={detailCloseRef}
        onClose={() => setSelection(null)}
        onRenamed={onRenamedFor(selectedUser)}
        onDeleted={onDeletedFor(selectedUser)}
      >
        {(view) =>
          itemPage(`user:${selectedUser.id}`, itemBack(selectedUser.name), view)
        }
      </UserEditPanel>
    );
  }

  // A section that saves lays itself out (SettingsFormLayout): its fields in
  // the section's padded column and its footer across the pane. Owner-only
  // sections render null for members (unreachable via the sidebar, which only
  // offers "devices" to them). A pane that holds unsaved form state registers
  // into detailCloseRef, so navigating away routes through its own discard
  // prompt.
  const formPane =
    selection?.kind !== "section" ? null : selection.section === "address" &&
      isOwner ? (
      <ExternalAccessPane closeRef={detailCloseRef} />
    ) : selection.section === "mail" && isOwner ? (
      <MailSettingsPane
        closeRef={detailCloseRef}
        onOpenOwnEmail={() => select({ kind: "self", part: "signIn" })}
      />
    ) : selection.section === "device" ? (
      <DevicePane
        closeRef={detailCloseRef}
        onOpenNewDevice={() =>
          select({ kind: "section", section: "newDevice", forBrowser: true })
        }
      />
    ) : selection.section === "recording" ? (
      <RecordingPane closeRef={detailCloseRef} />
    ) : selection.section === "storage" && isOwner ? (
      <StoragePane closeRef={detailCloseRef} />
    ) : null;

  const sectionDetail = (
    <>
      {formPane ? (
        formPane
      ) : selection?.kind === "section" ? (
        <div
          style={{
            ...settingsSectionBox(isMobile),
            // The usage tables take more width on a wide screen, so the
            // agent names are not cut (task e54f4abf).
            ...(selection.section === "usage" && { maxWidth: 960 }),
          }}
        >
          {selection.section === "signIn" && isOwner ? (
            <OfficeSignInPane
              fromCompanyTest={selection.fromCompanyTest === true}
              closeRef={detailCloseRef}
            />
          ) : selection.section === "sessions" && isOwner ? (
            <SessionsPane />
          ) : selection.section === "newDevice" && sessionContext ? (
            <NewDevicePane forBrowser={selection.forBrowser === true} />
          ) : selection.section === "enterprise" && isOwner ? (
            <EnterprisePane />
          ) : selection.section === "usage" ? (
            <UsagePane />
          ) : selection.section === "audit" && isOwner ? (
            <AuditPane />
          ) : selection.section === "move" && isOwner ? (
            <OfficeMovePane
              onOpenCopySetup={() =>
                select({ kind: "section", section: "copy" })
              }
            />
          ) : selection.section === "copy" ? (
            <CopySetupPane
              onOpenMember={(id) =>
                select({ kind: "user", id, part: "osUser" })
              }
            />
          ) : selection.section === "updates" ? (
            <UpdatePane onClose={() => leaveEdit(() => onClose())} />
          ) : null}
        </div>
      ) : selection?.kind === "removedMembers" && isOwner ? (
        <div style={settingsSectionBox(isMobile)}>
          <RemovedMembersPane onRestored={(id) => show({ kind: "user", id })} />
        </div>
      ) : (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-ghost)",
            fontSize: 13,
          }}
        >
          {t("settings.selectHint")}
        </div>
      )}
    </>
  );

  // The office's form or yours in the pane, with its dots handed up to the
  // list.
  const ownPart = <P extends MemberPart | OfficePart>(
    kind: "office" | "self",
    view: SettingsItemView<P>,
  ) => (
    <>
      <OwnPartsReport
        kind={kind}
        dirty={view.parts.filter((p) => p.dirty).map((p) => p.id)}
        onReport={setReport}
      />
      {view.part !== null && (
        <OwnPartLayout part={view.part} footer={view.footer}>
          {view.body}
        </OwnPartLayout>
      )}
    </>
  );

  // The Settings list page is one element for every state that is not a
  // drill-in, so the list column never mounts again under an open pane.
  return listPage(
    renderList(),
    selection?.kind === "office" ? (
      <OfficePane
        part={selection.part ?? "general"}
        onPart={selectPart}
        closeRef={detailCloseRef}
      >
        {(view) => ownPart("office", view)}
      </OfficePane>
    ) : selection?.kind === "self" && selfEditable ? (
      <UserEditPanel
        key={selfEditable.id}
        user={selfEditable}
        isMobile={isMobile}
        // Your own rows always name a part: they are not a drill-in.
        part={selection.part ?? "general"}
        onPart={selectPart}
        closeRef={detailCloseRef}
        onNotifications={openNotifications}
        onClose={() => setSelection(null)}
        onRenamed={onRenamedFor(selfEditable)}
        onDeleted={onDeletedFor(selfEditable)}
      >
        {(view) => ownPart("self", view)}
      </UserEditPanel>
    ) : selection?.kind === "self" ? (
      // Your record has not loaded. The theme needs none; the rest waits.
      <OwnPartLayout part={selection.part ?? "general"} footer={null}>
        {selection.part === "looks" ? (
          <LooksPart
            own
            color={GHOST_COLOR_PALETTE[0]}
            variant="classic"
            held
            onColorChange={() => {}}
            onVariantChange={() => {}}
          />
        ) : (
          <p style={sectionHintStyle}>{t("common.loading")}</p>
        )}
      </OwnPartLayout>
    ) : (
      sectionDetail
    ),
  );
}

// The open part of the office or of yours, in the pane beside the list.
function OwnPartLayout({
  part,
  footer,
  children,
}: {
  part: string;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const { isMobile } = useAppState();
  return (
    <>
      <div
        style={{
          flex: 1,
          padding: isMobile ? "14px 16px 24px" : "20px 24px 24px",
          maxWidth: 720,
          width: "100%",
          boxSizing: "border-box",
        }}
      >
        <SettingsPartBody part={part}>{children}</SettingsPartBody>
      </div>
      {footer}
    </>
  );
}

// Compact role indicator next to each user's display name. Intentionally
// muted: the owner/member distinction is about who can mint invites and
// revoke sessions, not about who can do things inside the office (everyone
// authenticated has full operational access).
function RoleBadge({ role }: { role: "owner" | "member" }) {
  const { t } = useI18n();
  const isOwner = role === "owner";
  return (
    <span
      style={{
        fontSize: 10,
        fontWeight: 600,
        textTransform: "uppercase",
        letterSpacing: 0.5,
        padding: "1px 6px",
        borderRadius: 4,
        border: `1px solid ${isOwner ? "var(--accent)" : "var(--border)"}`,
        color: isOwner ? "var(--accent-text)" : "var(--text-ghost)",
        background: "transparent",
        flexShrink: 0,
      }}
      title={
        isOwner ? t("settings.role.ownerHint") : t("settings.role.memberHint")
      }
    >
      {isOwner ? t("settings.role.owner") : t("settings.role.member")}
    </span>
  );
}

// Green presence dot overlaid on the sidebar avatar for users with a live
// connection. Ringed in the page background so it reads as a badge over any
// ghost color.
const onlineDotStyle: React.CSSProperties = {
  position: "absolute",
  right: -2,
  bottom: -1,
  width: 7,
  height: 7,
  borderRadius: "50%",
  background: "var(--green)",
  border: "1.5px solid var(--bg-base)",
};
