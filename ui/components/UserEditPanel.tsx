// The form of one member in Settings, and of a new one: their parts, the
// draft of their edits, and the save.
import { versionOf } from "../../shared/blob-version.ts";
import { ordinaryRooms } from "../../shared/types.ts";
import { useEffect, useId, useRef, useState } from "react";
import { useAppState, useEveryRoom } from "../store.tsx";
import { applyRoomOrder } from "../../shared/room-order.ts";
import { apiFetch, ApiError } from "../api.ts";
import { normalizeEmail } from "../../shared/member-email.ts";
import { setMemberEmailNotice } from "../member-email-notice.ts";
import { Data } from "./Data.tsx";
import { useMemoryEditor } from "../hooks/useMemoryEditor.ts";
import { RECORDING_PRIVATE_ATTR } from "../recording-mode.ts";
import {
  LOBBY_ROOM_ID,
  type NotifRoomsSetting,
  type UserRecord,
} from "../../shared/types.ts";
import { memberPinKey } from "../../shared/sidebar-pins.ts";
import type {
  CompanyAccountRes,
  InstructionsReq,
  InstructionsRes,
  PinnedReq,
} from "../../shared/contract-shapes.ts";
import {
  GHOST_COLOR_PALETTE,
  isHexColor,
  normalizeHexColor,
  type GhostVariant,
} from "../../shared/avatar.ts";
import { filledDangerBtn } from "./dialog-styles.ts";
import { ThemeBlock } from "./ThemeBlock.tsx";
import { AvatarPicker } from "./AvatarPicker.tsx";
import { MemberApiTokens } from "./MemberApiTokens.tsx";
import { useUnsavedChangesPrompt } from "./UnsavedChangesPrompt.tsx";
import { PendingMemberSignInLink, useOwnerLinkOut } from "./InvitesPane.tsx";
import { CompanyAccountSection } from "./CompanyAccountSection.tsx";
import { CompanyWayIn } from "./CompanyWayIn.tsx";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import { MemberEmailField } from "./MemberEmailField.tsx";
import { useRoleByGroup } from "../hooks/useRoleByGroup.ts";
import { useMemberEmail } from "../hooks/useMemberEmail.ts";
import { MyDevicesPane } from "./MyDevicesPane.tsx";
import { ExpandableTextarea } from "./ExpandableTextarea.tsx";
import { formatSince } from "./access-shared.tsx";
import { useI18n, type UiTranslator } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import {
  roomViewLevel,
  withRoomViewLevel,
  type RoomViewLevel,
} from "../../shared/room-view-level.ts";
import {
  RoomViewLevelControl,
  RoomViewLevelLegend,
} from "./RoomViewLevelControl.tsx";
import { NotificationsDoor, NotificationsPane } from "./NotificationsPane.tsx";
import { PushThisDevice } from "./PushDevicesBlock.tsx";
import { useCan } from "../hooks/useCan.ts";
import { MemberAccessControl } from "./MemberAccessControl.tsx";
import { MemberOsUserSection } from "./MemberOsUserSection.tsx";
import { MemberPinnedAgents } from "./MemberPinnedAgents.tsx";
import type { MemberLevel } from "../member-access.ts";
import { samePack } from "../../shared/pack-fit.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import {
  MEMBER_FIELD_PART,
  dirtyParts,
  memberParts,
  resolvePart,
  type MemberField,
  type MemberPart,
} from "../settings-parts.ts";
import {
  resolvePreferenceForm,
  type PreferenceEdits,
} from "../preference-form.ts";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import {
  SettingsSaveFooter,
  type SettingsItemView,
} from "./SettingsItemPage.tsx";
import {
  hintStyle,
  inputStyle,
  languageSelectStyle,
  memberPartLabel,
  NO_PINS,
  NO_ROOM_IDS,
  type OwnParts,
  ROOM_NAME_MIN_PX,
  roomColumnHeader,
  sameList,
  sameRoomSet,
  sectionHintStyle,
  sectionTitleStyle,
  subLabelStyle,
  VIEW_COLUMN_PX,
} from "./user-settings-parts.tsx";

// Hands the open form's dots up to the Settings list, which draws them on its
// rows: the list is the form's parent's, not the form's. Reports only a
// change, and nothing once the form is gone.
export function OwnPartsReport({
  kind,
  dirty,
  onReport,
}: OwnParts & { onReport: (report: OwnParts | null) => void }) {
  const signature = JSON.stringify({ kind, dirty });
  useEffect(() => {
    onReport(JSON.parse(signature) as OwnParts);
  }, [signature, onReport]);
  useEffect(() => () => onReport(null), [onReport]);
  return null;
}

// A member's Looks: the avatar, which waits for Save, and for yourself the
// theme, which does not.
export function LooksPart({
  own,
  ...avatar
}: { own: boolean } & React.ComponentProps<typeof AvatarPicker>) {
  const { t } = useI18n();
  return (
    <>
      <h4 className="agent-settings-group-title">{t("settings.part.looks")}</h4>
      <label style={subLabelStyle}>
        {t("common.avatar")}{" "}
        <span style={hintStyle}>{t("settings.profile.avatarHint")}</span>
      </label>
      <AvatarPicker {...avatar} />
      {own && <ThemeBlock />}
    </>
  );
}

export function newMemberRecord(): UserRecord {
  return {
    id: "",
    name: "",
    notifRooms: [],
    createdAt: 0,
    role: "member",
    // A random palette color, as the server's per-id default would be.
    avatarColor:
      GHOST_COLOR_PALETTE[
        Math.floor(Math.random() * GHOST_COLOR_PALETTE.length)
      ],
    avatarVariant: "classic",
    allowedRooms: [],
    hidden: [],
    order: [],
    tucked: [],
    pushRooms: [],
    memberPrompt: null,
    language: null,
  };
}
function roomTableColumns(columnWidths: number[]): string {
  return [
    "12px",
    `minmax(${ROOM_NAME_MIN_PX}px, 1fr)`,
    ...columnWidths.map((w) => `minmax(min-content, ${w}px)`),
    "12px",
  ].join(" ");
}

// One-line roster summary under the user's name. Replaces the
// old rooms/env/profile line, which truncated into invisibility and answered
// nothing anyone asked; this one answers "are they here, and if not, when
// were they last?". Kept short enough to never ellipsize at sidebar width.
// `stats` is non-null only for OWNER viewers (session count / last-seen are
// owner-only signals); everyone else gets a bare "online" or, when offline,
// no line at all - same as the old public-view behavior.
// `pending` (owner viewers only) marks an owner-created member who has not
// accepted a sign-in link yet.
export function summarizeRoster(
  online: boolean,
  stats: { count: number; lastSeenAt: number } | null,
  pending: boolean,
  i18n: UiTranslator,
): string {
  const { t, tn } = i18n;
  if (online) {
    if (!stats) return t("settings.members.online");
    return tn("settings.members.onlineSessions", stats.count);
  }
  if (pending) return t("settings.members.neverSignedIn");
  if (!stats) return "";
  return t("settings.members.lastSeen", {
    when: formatSince(i18n, stats.lastSeenAt),
  });
}

type UserEditPanelProps = {
  user: UserRecord;
  // Create mode: `user` is a blank draft, Save creates the member
  // (POST /api/users) and hands the new id to onCreated. Sections that need a
  // stored record (memory, variable names, delete) are hidden until then.
  creating?: boolean;
  isMobile: boolean;
  onClose: () => void;
  onRenamed?: (newName: string) => void;
  onDeleted?: () => void;
  // `part`: open this part of the new member instead of the current one.
  onCreated?: (id: string, part?: MemberPart) => void;
  // Create mode from an unknown-email card (task 3be8a01f part 4): the email
  // field starts with this address. Create mails nothing (task 64653ac7).
  cardEmail?: string;
  // Parent (UserSettingsView) calls `closeRef.current(after?)` when it wants
  // to navigate away from the currently-edited user (switch selection, close
  // the page, ESC, mobile back). The panel decides whether to gate on a
  // "Discard unsaved changes?" confirmation. The optional `after` runs once
  // the close is committed - used by the parent to chain "discard then select
  // Y" / "discard then close the page". Same pattern as TaskView's closeRef.
  closeRef?: React.MutableRefObject<((after?: () => void) => void) | null>;
  // The open part (task 1f79f2e3): absent, the first part on a desktop and
  // the part list on a phone; null, the part list.
  part: MemberPart | null | undefined;
  onPart: (part: MemberPart | null) => void;
  // Opens your Notifications from your Rooms.
  onNotifications?: () => void;
  // Settings draws the member's parts: drilled in for another member, as
  // You rows for yourself.
  children: (view: SettingsItemView<MemberPart>) => React.ReactNode;
};

// A member's settings, as parts. One form across every part: moving between
// them keeps it mounted, and the one Save writes every part. Cancel and
// Discard set every field back to the saved record, in place, so the
// Settings list it draws for yourself does not mount again.
export function UserEditPanel({
  user,
  creating = false,
  isMobile,
  onClose,
  onRenamed,
  onDeleted,
  onCreated,
  cardEmail,
  closeRef,
  part,
  onPart,
  onNotifications,
  children,
}: UserEditPanelProps) {
  const readsPager = useCan("pager", "read");
  const { rooms, sessionContext, agents, users } = useAppState();
  const { t, rich } = useI18n();
  // Owner-only fields: role and allowedRooms. The server rejects
  // changes to those fields from non-owner sessions even on self-edit,
  // but we also hide the editor here so members don't see disabled
  // controls they can't use.
  const isOwner = sessionContext?.role === "owner";
  // Self-edit vs owner-editing-another. Notifications are
  // SELF-only (view.*), so they render only when isMe; an owner editing a
  // member manages record fields + access, not their prefs.
  const isMe = !creating && sessionContext?.userId === user.id;
  // The TARGET's access is rule-based for owners (they reach every room without
  // materialized grants), literal allowedRooms for members. Drives the self-pref
  // rendering (Notifications) and whether a save writes grants.
  const targetIsOwner = user.role === "owner";
  const roleByGroup = useRoleByGroup(
    user.name,
    isOwner &&
      !creating &&
      part === "access" &&
      companySignInReady() &&
      sessionContext?.companyOwnersGroup === true,
  );
  const [officeOwner, setOfficeOwner] = useState(targetIsOwner);
  // Whose access the Rooms table edits: the drafted role (task 2c57281c), so
  // a demote picks the member's rooms in the same save.
  const ownerTarget = officeOwner;
  // Use the unfiltered global rooms list when available so the owner
  // can manage other users' access to rooms they've hidden from their
  // own view, and so the Notifications list reflects every room the
  // target user might actually see. Members fall back to their
  // projected `rooms` (which already match what they can see).
  const editorRooms = ordinaryRooms(useEveryRoom());
  const [name, setName] = useState(user.name);
  // New member form only: the sign-in email (task 3be8a01f).
  const [newEmail, setNewEmail] = useState(cardEmail ?? "");
  const [notifSetting, setNotifSetting] = useState<NotifRoomsSetting>(
    user.notifRooms,
  );
  // Like tucked below: a tuck made in the tab bar also drops the room's
  // notifications on the server, so the change lands here when the member
  // has not edited the column.
  const [notifBase, setNotifBase] = useState<NotifRoomsSetting>(
    user.notifRooms,
  );
  if (!sameRoomSet(notifBase, user.notifRooms)) {
    setNotifBase(user.notifRooms);
    if (sameRoomSet(notifSetting, notifBase)) setNotifSetting(user.notifRooms);
  }
  const [allowedSetting, setAllowedSetting] = useState<string[]>(
    user.allowedRooms,
  );
  // The member's permission pack (task 134b8f77); null is full access.
  const [packSetting, setPackSetting] = useState<MemberPack | null>(
    user.pack ?? null,
  );
  // The level the draft left when an edit made it Custom; feeds the legend.
  const [startedFrom, setStartedFrom] = useState<MemberLevel | null>(null);
  // Per-user DISPLAY preference: room ids the user has hidden
  // from their own view. SELF-only, like notifications - an owner editing a
  // member manages access, not their view. Saved as the complement (the
  // "shown" list) via PUT /api/me/view/shown. Access holds the view, and the
  // view is one ordered level per room (shared/room-view-level.ts).
  const [hiddenSetting, setHiddenSetting] = useState<string[]>(user.hidden);
  // Rooms tucked into the tab bar's overflow chip. The bar writes the same
  // field, so a tuck made there while this form is open lands here when the
  // member has not edited the column. A record from a server older than
  // this field has no `tucked`.
  const userTucked = user.tucked ?? NO_ROOM_IDS;
  const [tuckedSetting, setTuckedSetting] = useState<string[]>(userTucked);
  const [tuckedBase, setTuckedBase] = useState<string[]>(userTucked);
  if (!sameRoomSet(tuckedBase, userTucked)) {
    setTuckedBase(userTucked);
    if (sameRoomSet(tuckedSetting, tuckedBase)) setTuckedSetting(userTucked);
  }
  // The room ids the TARGET can reach, for rendering their self prefs: an owner
  // reaches every live room by rule; a member SELF-editing reads their LIVE
  // record (user.allowedRooms - they have no Access column, and the record
  // refreshes via user_self_updated if an owner grants mid-edit); an owner
  // editing a member uses the editable allowedSetting. Without
  // the owner rule an owner self-editing sees disabled notification toggles
  // (their allowedRooms is [] by rule).
  const accessibleForPrefs = targetIsOwner
    ? editorRooms.map((r) => r.id)
    : !isOwner && isMe
      ? user.allowedRooms
      : allowedSetting;
  // A MEMBER's projected `rooms` exclude the rooms they've hidden, so the
  // view column could never offer re-showing one. GET /api/me/rooms
  // returns id+name for every ACCESSIBLE room (hidden included) - fetched for
  // member self-edit and REFETCHED whenever their access set changes (an
  // owner granting/revoking a room while this panel is mounted lands as a
  // user_self_updated refresh of user.allowedRooms), so the rows can't go
  // permanently stale. Owners already hold the live allRooms.
  const [meRooms, setMeRooms] = useState<{ id: string; name: string }[] | null>(
    null,
  );
  const accessKey = [...user.allowedRooms].sort().join(",");
  useEffect(() => {
    if (isOwner || !isMe) return;
    apiFetch<{ rooms: { id: string; name: string }[] }>("GET", "/api/me/rooms")
      .then((r) => setMeRooms(r.rooms))
      .catch(() => {});
  }, [isOwner, isMe, accessKey]);
  // An owner sets up another member's sidebar Pinned list (task 35596be5).
  // Like tucked: a pin the member makes meanwhile lands here when the owner
  // has not edited the list; once they have, their draft wins at Save.
  // The lists compare on the entries the owner can name: an owner sees every
  // agent and member, so another entry is dead, and the server drops it at
  // the next write. A saved list with a dead entry thus reads clean, and
  // still adopts a pin the member makes after the save.
  const editsPins = isOwner && !isMe && !creating;
  const userPins = user.pinnedAgents ?? NO_PINS;
  const nameablePins = new Set([
    ...agents.map((a) => a.id),
    ...[...users.values()]
      .filter((u) => u.id !== user.id)
      .map((u) => memberPinKey(u.id)),
  ]);
  const samePins = (a: readonly string[], b: readonly string[]) =>
    sameList(
      a.filter((key) => nameablePins.has(key)),
      b.filter((key) => nameablePins.has(key)),
    );
  const [pinsSetting, setPinsSetting] = useState<string[]>(userPins);
  const [pinsBase, setPinsBase] = useState<string[]>(userPins);
  if (!sameList(pinsBase, userPins)) {
    setPinsBase(userPins);
    if (samePins(pinsSetting, pinsBase)) setPinsSetting(userPins);
  }
  const pinsChanged = editsPins && !samePins(pinsSetting, userPins);
  // Rooms whose turn ends push to the member's devices (the Push level).
  // Like tucked: the room settings pane writes the same field, so a change
  // saved there lands here when the member has not edited the column.
  const userPush = user.pushRooms ?? NO_ROOM_IDS;
  const [pushSetting, setPushSetting] = useState<string[]>(userPush);
  const [pushBase, setPushBase] = useState<string[]>(userPush);
  if (!sameRoomSet(pushBase, userPush)) {
    setPushBase(userPush);
    if (sameRoomSet(pushSetting, pushBase)) setPushSetting(userPush);
  }
  // Rows of the Rooms table - RENDERING only; the destructive shown-complement
  // written on save is computed from a fresh /api/me/rooms read in handleSave,
  // never from these rows. Owner viewers: the unfiltered global list (they
  // manage access to every room). Member self-edit: the fetched accessible
  // list, falling back to the projected rooms until it lands.
  const rowsForPrefs: { id: string; name: string }[] = applyRoomOrder(
    !isOwner && isMe ? (meRooms ?? editorRooms) : editorRooms,
    // The viewer's own tab order, also when an owner edits another member.
    rooms.map((r) => r.id),
  );
  // A row's drafted view level. A room without access reads as hidden, and
  // its control is locked.
  function draftLevel(roomId: string): RoomViewLevel {
    if (!accessibleForPrefs.includes(roomId)) return "hidden";
    return roomViewLevel(
      {
        hidden: hiddenSetting,
        tucked: tuckedSetting,
        notifRooms: notifSetting,
        pushRooms: pushSetting,
      },
      roomId,
    );
  }
  const anyPush = rowsForPrefs.some((r) => draftLevel(r.id) === "push");
  const [memberPrompt, setMemberPrompt] = useState<string>(
    user.memberPrompt ?? "",
  );
  // Keep the version tied to the draft's baseline, never a live WS refresh.
  const [promptBaseline, setPromptBaseline] = useState(user.memberPrompt ?? "");
  const [promptVersion, setPromptVersion] = useState(() =>
    versionOf(user.memberPrompt ?? ""),
  );
  const [promptConflict, setPromptConflict] = useState<InstructionsRes | null>(
    null,
  );
  // Member-scoped memory for this user, edited via the unified /api/memory verbs
  // (load + version-guarded save), keyed by the stable userId so it survives a
  // rename. Saved separately from the user PATCH.
  const mem = useMemoryEditor("member", user.id, !creating);
  // The member's sign-in email, saved by the form's Save against the name
  // before a rename: an owner edits anyone's, a member reads their own.
  const email = useMemberEmail(user.name, !creating && (isOwner || isMe));
  // As CompanyAccountSection read it: undefined before the answer, and null
  // when there was none.
  const [company, setCompany] = useState<CompanyAccountRes | null>();
  // While a link is out, the place of the link buttons is empty: nothing to
  // hold there until the answer.
  const linkOut = useOwnerLinkOut(user.name);
  const holdsWayIn =
    companySignInReady() && sessionContext?.companySignIn === true && !linkOut;
  // Your language, a preference that saves through its own route. The browser's
  // language shows while the record has none, and Save can store it, but it is
  // no edit of yours.
  const [languageEdit, setLanguageEdit] =
    useState<PreferenceEdits["language"]>(null);
  const languageForm = resolvePreferenceForm(
    user,
    typeof navigator === "undefined" ? null : navigator.language,
    { language: languageEdit },
  );
  const languageSaves = isMe && languageForm.canSave;
  // Live-avatars: visual identity for the user's ghost in the office
  // scene. Color is stored as #rrggbb (normalized at save time);
  // variant is one of GHOST_VARIANTS. Both default to the user record's
  // current value (which the server fills in with a hash-derived hue +
  // "classic" for legacy records on read).
  const [avatarColor, setAvatarColor] = useState<string>(user.avatarColor);
  const [avatarVariant, setAvatarVariant] = useState<GhostVariant>(
    user.avatarVariant,
  );
  const languageId = useId();
  const [saving, setSaving] = useState(false);
  // A save succeeded since the page opened: the footer reads Saved while the
  // form equals what was saved.
  const [savedHere, setSavedHere] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The server refuses it too (403 owner_self_delete).
  const deleteOwnBlocked = isMe && targetIsOwner;
  const deleteOwnBlockedId = useId();
  // Holds the server's lockout-prevention reason if delete_user is refused.
  // Same shape as the logout_blocked / revoke_blocked surfaces elsewhere -
  // shown inline next to Delete so the member sees why the row didn't go.
  const [deleteBlockedReason, setDeleteBlockedReason] = useState<string | null>(
    null,
  );
  // Marks a delete as in-flight so the button can't double-submit. Kept in a
  // ref (no re-render needed); REST gives a definitive 204/4xx so there is no
  // longer a raw listener to correlate.
  const pendingDeleteReqRef = useRef<boolean>(false);

  function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    if (pendingDeleteReqRef.current) return;
    pendingDeleteReqRef.current = true;
    setDeleteBlockedReason(null);
    // DELETE is definitive: a 204 means the server removed the record, evicted
    // the target's sessions, and fanned out users_list, so resolve directly. A
    // 403 (owner!=self) / 409 (last-owner lockout) carries the reason the
    // retired delete_user_blocked used to surface.
    apiFetch("DELETE", `/api/users/${encodeURIComponent(user.name)}`)
      .then(() => {
        pendingDeleteReqRef.current = false;
        onDeleted?.();
      })
      .catch((err) => {
        pendingDeleteReqRef.current = false;
        setDeleteBlockedReason(
          err instanceof ApiError
            ? err.message
            : t("settings.profile.deleteFailed"),
        );
        setConfirmDelete(false);
      });
  }

  // One room's view level sets its entry in all four lists at once
  // (shared/room-view-level.ts). The server holds the same invariant
  // (clampViewFields).
  function setRoomLevel(roomId: string, level: RoomViewLevel) {
    const next = withRoomViewLevel(
      {
        hidden: hiddenSetting,
        tucked: tuckedSetting,
        notifRooms: notifSetting,
        pushRooms: pushSetting,
      },
      roomId,
      level,
    );
    setHiddenSetting(next.hidden);
    setTuckedSetting(next.tucked);
    setNotifSetting(next.notifRooms);
    setPushSetting(next.pushRooms);
  }

  // When a room is removed from access, prune notifSetting to fit. The server
  // applies the same prune on save, but the client-side mirror keeps the form
  // state consistent mid-edit.
  function toggleRoomAllowed(roomId: string) {
    const has = allowedSetting.includes(roomId);
    const newAllowed = has
      ? allowedSetting.filter((id) => id !== roomId)
      : [...allowedSetting, roomId];
    setAllowedSetting(newAllowed);
    setNotifSetting(notifSetting.filter((id) => newAllowed.includes(id)));
  }

  // The fields that hold an unsaved edit. The parts' dots read them through
  // MEMBER_FIELD_PART (ui/settings-parts.ts).
  function dirtyFields(): MemberField[] {
    const fields: MemberField[] = [];
    if (isOwner && officeOwner !== targetIsOwner) fields.push("role");
    // Name is trim-saved (see handleSave), so compare trimmed to avoid
    // false-positive dirtiness on trailing whitespace the user can't see.
    if (name.trim() !== user.name) fields.push("name");
    if (creating && newEmail.trim()) fields.push("newEmail");
    if ((memberPrompt.trim() || null) !== (promptBaseline || null))
      fields.push("prompt");
    if (mem.dirty) fields.push("memory");
    if (
      avatarColor !== user.avatarColor ||
      avatarVariant !== user.avatarVariant
    )
      fields.push("avatar");
    // A drafted owner has no room grants and no pack.
    if (!officeOwner && !sameRoomSet(allowedSetting, user.allowedRooms))
      fields.push("allowedRooms");
    if (isOwner && !officeOwner && !samePack(packSetting, user.pack))
      fields.push("pack");
    if (
      !sameRoomSet(notifSetting, user.notifRooms) ||
      (isMe &&
        (!sameRoomSet(hiddenSetting, user.hidden) ||
          !sameRoomSet(tuckedSetting, userTucked) ||
          !sameRoomSet(pushSetting, userPush)))
    )
      fields.push("roomView");
    if (pinsChanged) fields.push("pins");
    if (email.dirty) fields.push("email");
    if (languageSaves && languageEdit !== null) fields.push("language");
    return fields;
  }
  function isDirty(): boolean {
    return dirtyFields().length > 0;
  }

  // Parent-driven close path (closeRef) and the panel's own Cancel. A clean
  // form runs onClose + after at once; a dirty one shows the "Discard unsaved
  // changes?" prompt and stashes `after` - e.g. "select user Y" or "close the
  // page" - for Discard, or for a save that finishes while the prompt is open.
  // Every field back to the saved record.
  function revert() {
    setOfficeOwner(targetIsOwner);
    setName(user.name);
    setNewEmail("");
    setNotifSetting(user.notifRooms);
    setAllowedSetting(user.allowedRooms);
    setPackSetting(user.pack ?? null);
    setStartedFrom(null);
    setHiddenSetting(user.hidden);
    setTuckedSetting(userTucked);
    setPinsSetting(userPins);
    setPushSetting(userPush);
    setMemberPrompt(promptBaseline);
    setPromptConflict(null);
    mem.reset();
    email.reset();
    setLanguageEdit(null);
    setAvatarColor(user.avatarColor);
    setAvatarVariant(user.avatarVariant);
    setError(null);
    setConfirmDelete(false);
    setDeleteBlockedReason(null);
  }

  const discardPrompt = useUnsavedChangesPrompt(isDirty(), {
    closeRef,
    onDiscard: revert,
    onLeave: onClose,
  });

  // Tab-close guard while dirty:
  // in-app navigation already routes through the discard prompt, but closing
  // or reloading the tab was the one silent loss path. No deps - the handler
  // must see fresh form state each render.
  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (!isDirty()) return;
      e.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  });

  async function handleSave() {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (creating) {
      void handleCreate(trimmed);
      return;
    }
    setSaving(true);
    setError(null);
    const renamed = trimmed !== user.name;
    const origName = user.name; // URL target BEFORE any rename takes effect
    const normalizedColor = isHexColor(avatarColor)
      ? normalizeHexColor(avatarColor)
      : user.avatarColor;
    const memoryChanged = mem.dirty;
    const promptChanged =
      (memberPrompt.trim() || null) !== (promptBaseline || null);
    const recordChanged =
      (isOwner && officeOwner !== targetIsOwner) ||
      renamed ||
      normalizedColor !== user.avatarColor ||
      avatarVariant !== user.avatarVariant;
    // The field the write in flight carries: a refusal opens its part.
    let writing: MemberField | null = null;
    const refuse = (message: string, field: MemberField | null) => {
      setError(message);
      if (field !== null) onPart(MEMBER_FIELD_PART[field]);
    };
    try {
      // The update_user split is sequenced to preserve the WS atomicity
      // guarantees and dodge the rename->404. (1) Owner access change FIRST,
      // against the ORIGINAL username, so a combined rename + grant doesn't 404
      // the access PUT after the record renames; setAccess prune-clamps the
      // target's notif/default server-side in one write. A role change
      // carries the pack and rooms in its PATCH instead (task 2c57281c): a
      // demote is one write, and a promotion writes no grants.
      const roleChanged = isOwner && officeOwner !== targetIsOwner;
      const packChanged =
        isOwner && !officeOwner && !samePack(packSetting, user.pack);
      const roomsChanged =
        !officeOwner && !sameRoomSet(allowedSetting, user.allowedRooms);
      if (
        isOwner &&
        !targetIsOwner &&
        !roleChanged &&
        (packChanged || roomsChanged)
      ) {
        // Owners are rule-based (no materialized grants), so an owner target
        // never writes allowedRooms - only a member's access is editable here.
        writing = packChanged ? "pack" : "allowedRooms";
        await apiFetch(
          "PUT",
          `/api/users/${encodeURIComponent(origName)}/access`,
          {
            allowedRooms: allowedSetting,
            ...(packChanged ? { pack: packSetting } : {}),
          },
        );
      }
      // (1b) The instructions, against the original name, before a rename can
      // move the route. The answer carries the stored text and its version.
      if (promptChanged) {
        writing = "prompt";
        const body: InstructionsReq = {
          instructions: memberPrompt.trim() || null,
          version: promptVersion,
        };
        const saved = await apiFetch<InstructionsRes>(
          "PUT",
          `/api/users/${encodeURIComponent(origName)}/instructions`,
          body,
        );
        setPromptBaseline(saved.instructions ?? "");
        setPromptVersion(saved.version);
        setPromptConflict(null);
      }
      // (1d) The member's Pinned list, against the original name.
      if (pinsChanged) {
        writing = "pins";
        const body: PinnedReq = { pinned: pinsSetting };
        await apiFetch(
          "PUT",
          `/api/users/${encodeURIComponent(origName)}/pinned`,
          body,
        );
      }
      // (1e) The sign-in email, against the original name. A refusal stops
      // the save; the hook read the stored state again.
      if (email.dirty) {
        const r = await email.save();
        if (!r.ok) {
          refuse(r.message, "email");
          return;
        }
      }
      // (1f) Your language.
      if (languageSaves) {
        writing = "language";
        await apiFetch<void>(
          "PATCH",
          "/api/me/preferences",
          languageForm.request,
        );
        setLanguageEdit(null);
      }
      // (2) Record fields (name/avatar), against the original name.
      if (recordChanged) {
        writing = renamed ? "name" : roleChanged ? "role" : "avatar";
        await apiFetch("PATCH", `/api/users/${encodeURIComponent(origName)}`, {
          role: roleChanged ? (officeOwner ? "owner" : "member") : undefined,
          name: renamed ? trimmed : undefined,
          avatarColor: normalizedColor,
          avatarVariant,
          // A demote: the pack (none is Full access) and the rooms.
          ...(roleChanged && !officeOwner && packSetting
            ? { pack: packSetting }
            : {}),
          ...(roleChanged && roomsChanged
            ? { allowedRooms: allowedSetting }
            : {}),
        });
      }
      // (2b) Member memory is a separate version-guarded REPLACE keyed by the stable
      // userId (rename-safe). A 409 means it changed under us - surface + keep open.
      if (memoryChanged) {
        const m = await mem.save();
        if (!m.ok) {
          refuse(m.message, "memory");
          return;
        }
      }
      writing = "roomView";
      // (3) View prefs are SELF-only: the fields render only for isMe. Shown
      // FIRST: the server clamps notifRooms to the effective
      // shown set on every shown write, so re-showing a room and enabling its
      // notification in one save only works in this order. The shown list is
      // the complement of hiddenSetting over the accessible set - and because
      // any accessible room OMITTED from it becomes hidden, the complement is
      // computed over a FRESH authoritative accessible list fetched at save
      // time, never a possibly stale client snapshot. A room
      // granted/created while this panel is mounted must default to shown,
      // not get silently hidden. If the pre-write read fails, fail the save
      // rather than risk a destructive stale complement.
      if (isMe && !sameRoomSet(hiddenSetting, user.hidden)) {
        let accessibleNow: { id: string }[];
        try {
          accessibleNow = (
            await apiFetch<{ rooms: { id: string; name: string }[] }>(
              "GET",
              "/api/me/rooms",
            )
          ).rooms;
        } catch {
          refuse(t("settings.profile.roomListFailed"), "roomView");
          return;
        }
        await apiFetch("PUT", "/api/me/view/shown", {
          shown: accessibleNow
            .filter((r) => !hiddenSetting.includes(r.id))
            .map((r) => r.id),
        });
      }
      // Tucked before notifications: the server drops a tucked room's
      // notifications, so an untuck must land first.
      if (isMe && !sameRoomSet(tuckedSetting, userTucked)) {
        await apiFetch("PUT", "/api/me/view/tucked", {
          tucked: tuckedSetting,
        });
      }
      // notif-rooms takes the full list.
      if (isMe && !sameRoomSet(notifSetting, user.notifRooms)) {
        await apiFetch("PUT", "/api/me/view/notif-rooms", {
          notifRooms: notifSetting,
        });
      }
      if (isMe && !sameRoomSet(pushSetting, userPush)) {
        await apiFetch("PUT", "/api/me/view/push-rooms", {
          pushRooms: pushSetting,
        });
      }
      if (renamed) onRenamed?.(trimmed);
      // Unlike the old modal (which collapsed the editor on save), the page
      // stays on the saved user. Sync local fields to exactly what was saved
      // so the form reads clean once the broadcast refreshes the record -
      // including normalizations the server applies (trim, hex color).
      setName(trimmed);
      setMemberPrompt(memberPrompt.trim());
      setAvatarColor(normalizedColor);
      // An address that differs only in case or spaces is no edit: show the
      // saved form.
      email.reset();
      setSavedHere(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") {
        // Read the current text for comparison; keep the member's draft intact.
        try {
          const current = await apiFetch<InstructionsRes>(
            "GET",
            `/api/users/${encodeURIComponent(origName)}/instructions`,
          );
          setPromptBaseline(current.instructions ?? "");
          setPromptVersion(current.version);
          setPromptConflict(current);
          refuse(t("settings.profile.promptConflict"), "prompt");
        } catch {
          refuse(err.message, "prompt");
        }
      } else {
        refuse(
          err instanceof ApiError ? err.message : t("common.saveFailed"),
          writing,
        );
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleCreate(trimmed: string) {
    // A typed email must be one address before anything is created.
    const email = newEmail.trim() ? normalizeEmail(newEmail) : null;
    if (newEmail.trim() && !email) {
      setError(t("settings.members.newEmailInvalid"));
      onPart(MEMBER_FIELD_PART.newEmail);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await apiFetch<{ user: UserRecord }>("POST", "/api/users", {
        name: trimmed,
        role: officeOwner ? "owner" : "member",
        instructions: memberPrompt.trim() || null,
        avatarColor: isHexColor(avatarColor)
          ? normalizeHexColor(avatarColor)
          : user.avatarColor,
        avatarVariant,
        ...(!officeOwner && allowedSetting.length > 0
          ? { allowedRooms: allowedSetting }
          : {}),
        ...(!officeOwner && packSetting ? { pack: packSetting } : {}),
      });
      // The email is a second call, owners only: users.create stays free of
      // emails (agents reach it). The member never signed in, so no mail
      // goes out: the member opens on Sign-in, where the owner mails them a
      // sign-in link (task 64653ac7). If the save fails, the member exists:
      // their email section opens with the address and the reason.
      if (email) {
        try {
          await apiFetch(
            "PUT",
            `/api/users/${encodeURIComponent(r.user.name)}/email`,
            { email },
          );
        } catch (err) {
          setMemberEmailNotice(r.user.name, {
            email,
            error:
              err instanceof ApiError ? err.message : t("common.saveFailed"),
          });
        }
        onCreated?.(r.user.id, "signIn");
        return;
      }
      onCreated?.(r.user.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.saveFailed"));
      if (err instanceof ApiError && err.code === "name_taken")
        onPart(MEMBER_FIELD_PART.name);
      setSaving(false);
    }
  }

  // Drives the footer's Cancel and Save (SettingsSaveFooter).
  const dirty = isDirty();
  // The parts with an unsaved edit, from the same field table a refused
  // save opens its part by (ui/settings-parts.ts).
  const dirtySet = dirtyParts(MEMBER_FIELD_PART, dirtyFields());
  const ids = memberParts({
    viewerIsOwner: isOwner,
    isMe,
    creating,
    targetIsOwner: officeOwner,
    readsPager,
  });
  const open = resolvePart(part, ids, isMobile);

  const bodies: Record<MemberPart, React.ReactNode> = {
    general: (
      <>
        <h4 className="agent-settings-group-title">
          {t("settings.part.general")}
        </h4>
        <label style={subLabelStyle}>{t("common.name")}</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, 32))}
          maxLength={32}
          style={{ ...inputStyle, maxWidth: 340 }}
        />
        {creating && (
          <>
            <label style={subLabelStyle}>
              {t("settings.memberEmail.title")}{" "}
              <span style={hintStyle}>
                {t("settings.members.newEmailHint")}
              </span>
            </label>
            <input
              type="email"
              data-new-member-email=""
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              maxLength={254}
              placeholder={t("settings.memberEmail.placeholder")}
              style={{ ...inputStyle, maxWidth: 340 }}
            />
            {/* The address as it will be saved, before the member exists,
                so a typo shows. Always one line, so nothing moves. */}
            <p
              style={{ ...hintStyle, margin: "4px 0 0" }}
              data-new-member-email-shown=""
            >
              {normalizeEmail(newEmail)
                ? rich("settings.members.newEmailShown", {
                    email: <Data>{normalizeEmail(newEmail)}</Data>,
                  })
                : "\u00a0"}
            </p>
          </>
        )}

        {isMe && (
          <>
            <label htmlFor={languageId} style={subLabelStyle}>
              {t("settings.sidebar.language")}
            </label>
            <select
              id={languageId}
              data-member-language=""
              value={languageForm.language}
              onChange={(e) =>
                setLanguageEdit(e.target.value as PreferenceEdits["language"])
              }
              disabled={saving}
              style={languageSelectStyle}
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <p style={{ ...hintStyle, margin: "6px 0 0" }}>
              {t("preferences.languageHint")}
            </p>
          </>
        )}

        {/* The item's destructive action, at the end of its first part. */}
        {!creating && (
          <div style={{ marginTop: 24 }}>
            {deleteOwnBlocked && (
              <p
                id={deleteOwnBlockedId}
                data-delete-own-blocked=""
                style={{
                  margin: "0 0 8px",
                  fontSize: 11,
                  color: "var(--text-muted)",
                  lineHeight: 1.4,
                }}
              >
                {t("settings.profile.deleteOwnBlocked")}
              </p>
            )}
            {confirmDelete && (
              <p
                data-delete-member-note=""
                style={{
                  margin: "0 0 8px",
                  fontSize: 11,
                  color: "var(--text-muted)",
                  lineHeight: 1.4,
                }}
              >
                {t(
                  isMe
                    ? "settings.profile.deleteOwnNote"
                    : "settings.profile.deleteNote",
                )}
              </p>
            )}
            {deleteBlockedReason && (
              <p
                style={{
                  margin: "0 0 8px",
                  padding: "8px 12px",
                  border: "1px solid #ff6b6b",
                  borderRadius: 6,
                  background: "rgba(255,107,107,0.08)",
                  fontSize: 11,
                  color: "var(--red-text)",
                }}
              >
                {deleteBlockedReason}
              </p>
            )}
            <button
              onClick={handleDelete}
              onBlur={() => setConfirmDelete(false)}
              disabled={saving || deleteOwnBlocked}
              aria-describedby={
                deleteOwnBlocked ? deleteOwnBlockedId : undefined
              }
              style={{
                padding: "7px 14px",
                borderRadius: 6,
                // The disabled look leaves the border: no red on a button
                // that is never on.
                border: deleteOwnBlocked
                  ? "1px solid transparent"
                  : confirmDelete
                    ? "1px solid var(--red)"
                    : filledDangerBtn.border,
                background: confirmDelete
                  ? "var(--red-text)"
                  : filledDangerBtn.background,
                color: confirmDelete ? "var(--bg-base)" : "var(--red-text)",
                fontSize: 11,
                fontWeight: 600,
                cursor: "pointer",
              }}
              title={isMe ? undefined : t("settings.profile.deleteHint")}
            >
              {confirmDelete
                ? t("common.confirmQuestion")
                : isMe
                  ? t("settings.profile.deleteOwn")
                  : t("common.delete")}
            </button>
          </div>
        )}
      </>
    ),
    looks: (
      <LooksPart
        own={isMe}
        color={avatarColor}
        variant={avatarVariant}
        onColorChange={setAvatarColor}
        onVariantChange={setAvatarVariant}
      />
    ),
    access: (
      <>
        {isOwner && (
          <MemberAccessControl
            owner={officeOwner}
            pack={packSetting}
            startedFrom={startedFrom}
            savedOwner={!creating && targetIsOwner}
            onChange={(next) => {
              setOfficeOwner(next.owner);
              setPackSetting(next.pack);
              setStartedFrom(next.startedFrom);
            }}
            disabled={saving}
            roleByGroup={roleByGroup}
          />
        )}
      </>
    ),
    osUser: (
      <>
        {isOwner && !creating && (
          <MemberOsUserSection
            username={user.name}
            hintStyle={sectionHintStyle}
          />
        )}
      </>
    ),
    signIn: (
      <>
        <h4 className="agent-settings-group-title">
          {t("settings.part.signIn")}
        </h4>
        {isOwner &&
          !creating &&
          !isMe &&
          (user.pendingSignIn && (company ? company.linksOff : holdsWayIn) ? (
            <CompanyWayIn user={user} company={company} email={email} />
          ) : (
            <PendingMemberSignInLink
              user={user}
              mailTo={email.dirty ? null : (email.saved?.email ?? null)}
            />
          ))}
        {companySignInReady() && (isOwner || isMe) && !creating && (
          <CompanyAccountSection
            username={user.name}
            isMe={isMe}
            viewerIsOwner={isOwner}
            onAccount={setCompany}
          />
        )}
        {(isOwner || isMe) && !creating && (
          <MemberEmailField
            editor={email}
            pendingSignIn={!isMe && !!user.pendingSignIn}
            disabled={saving}
            readOnly={!isOwner}
            noLinks={company?.linksOff === true}
          />
        )}
        {isMe && <MyDevicesPane />}
        {isOwner && !isMe && !creating && (
          <MemberApiTokens key={`tokens:${user.name}`} username={user.name} />
        )}
      </>
    ),
    rooms: (
      <>
        {/* Rooms: ONE table for the per-room settings - Access, and within
            it one view level per room (Hidden < Tucked < Shown <
            Sound < Push). Access is owner-managed on member targets; the
            view column is a SELF-only pref (owner-editing-member: Access
            only; self-edit: the view column). A member viewer only ever
            mounts this panel for themselves (canEdit), so !isOwner ⇒ isMe. */}
        {(isOwner && (!ownerTarget || isMe)) || (!isOwner && isMe) ? (
          <>
            <h4 className="agent-settings-group-title">{t("common.rooms")}</h4>
            {isOwner && !ownerTarget && (
              <p style={sectionHintStyle}>{t("settings.profile.accessHint")}</p>
            )}
            {isMe && (
              <RoomViewLevelLegend
                style={{ marginTop: 8, fontSize: 12 }}
                push={
                  anyPush ? <PushThisDevice username={user.name} /> : undefined
                }
              />
            )}
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                background: "var(--bg-base)",
                padding: "4px 0",
                marginTop: 8,
                display: "grid",
                gridTemplateColumns: roomTableColumns([
                  ...(isOwner && !ownerTarget ? [80] : []),
                  // On a phone the view control has a row of its own.
                  ...(isMe && !isMobile ? [VIEW_COLUMN_PX] : []),
                ]),
                alignItems: "center",
              }}
            >
              <div
                style={{
                  display: "contents",
                  fontSize: 10,
                  fontWeight: 600,
                  color: "var(--text-muted)",
                }}
              >
                <span style={{ gridColumn: 2, padding: "4px 0 6px" }}>
                  {t("settings.profile.roomColumn")}
                </span>
                {isOwner && !ownerTarget && (
                  <span style={roomColumnHeader}>
                    {t("settings.profile.accessColumn")}
                  </span>
                )}
                {isMe && (
                  <span
                    style={{
                      ...roomColumnHeader,
                      textAlign: "left",
                      ...(isMobile && {
                        gridColumn: "2 / -2",
                        padding: "0 0 6px",
                      }),
                    }}
                  >
                    {t("settings.room.yourView")}
                  </span>
                )}
              </div>
              <div
                style={{
                  gridColumn: "1 / -1",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              />
              {rowsForPrefs.length === 0 ? (
                <div
                  style={{
                    gridColumn: "1 / -1",
                    padding: "8px 12px",
                    fontSize: 12,
                    color: "var(--text-muted)",
                  }}
                >
                  {t("common.noRooms")}
                </div>
              ) : (
                rowsForPrefs.map((r) => {
                  const hasAccess = accessibleForPrefs.includes(r.id);
                  const level = draftLevel(r.id);
                  return (
                    <div
                      key={r.id}
                      style={{ display: "contents", fontSize: 12 }}
                    >
                      <span
                        {...noTranslate()}
                        style={{
                          gridColumn: 2,
                          minWidth: 0,
                          padding: "6px 0",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          color: hasAccess
                            ? "var(--text-primary)"
                            : "var(--text-ghost)",
                        }}
                      >
                        {r.name}
                      </span>
                      {isOwner && !ownerTarget && (
                        <span
                          style={{
                            padding: "6px 0",
                            display: "flex",
                            justifyContent: "center",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={hasAccess}
                            onChange={() => toggleRoomAllowed(r.id)}
                            aria-label={t("settings.profile.accessTo", {
                              room: r.name,
                            })}
                            style={{
                              accentColor: "var(--accent)",
                              cursor: "pointer",
                            }}
                          />
                        </span>
                      )}
                      {isMe && (
                        <span
                          style={{
                            padding: isMobile ? "0 0 8px" : "4px 2px",
                            display: "flex",
                            minWidth: 0,
                            gridColumn: isMobile ? "2 / -2" : undefined,
                          }}
                        >
                          <RoomViewLevelControl
                            level={level}
                            onChange={(l) => {
                              // Defensive handler-level gate: the view is
                              // within access.
                              if (!hasAccess) return;
                              setRoomLevel(r.id, l);
                            }}
                            roomName={r.name}
                            disabled={!hasAccess}
                          />
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : null}

        {isMe && onNotifications && (
          <NotificationsDoor onOpen={onNotifications} />
        )}

        {editsPins && (
          <MemberPinnedAgents
            pinned={pinsSetting}
            targetUserId={user.id}
            reachableRoomIds={
              officeOwner ? null : new Set([LOBBY_ROOM_ID, ...allowedSetting])
            }
            onChange={setPinsSetting}
            disabled={saving}
            headingStyle={sectionTitleStyle}
          />
        )}
      </>
    ),
    notifications: (
      <NotificationsPane
        username={user.name}
        member={isMe ? undefined : user.name}
      />
    ),
    instructions: (
      <>
        <h4 className="agent-settings-group-title">
          {t("common.instructionsAndMemory")}
        </h4>

        <label style={subLabelStyle}>
          {t("common.instructions")}{" "}
          <span style={hintStyle}>
            {t("settings.profile.profilePromptHint")}
          </span>
        </label>
        <ExpandableTextarea
          title={t("settings.profile.profilePromptTitle", {
            user: creating ? name.trim() : user.name,
          })}
          hint={t("settings.profile.profilePromptExpandedHint")}
          value={memberPrompt}
          onChange={setMemberPrompt}
          placeholder={t("settings.profile.profilePromptPlaceholder")}
          rows={5}
          recordingPrivate={`member:${creating ? "new" : user.id}:instructions`}
          style={{
            ...inputStyle,
            minHeight: 90,
            resize: "vertical",
            fontFamily: "inherit",
            lineHeight: 1.45,
          }}
        />

        {promptConflict && (
          <label style={subLabelStyle}>
            {t("settings.profile.currentPrompt")}
            <textarea
              readOnly
              {...{
                [RECORDING_PRIVATE_ATTR]: `member:${user.id}:instructions-current`,
              }}
              value={promptConflict.instructions ?? ""}
              style={{ ...inputStyle, minHeight: 90, width: "100%" }}
            />
          </label>
        )}

        {!creating && (
          <>
            <label style={subLabelStyle}>
              {t("common.memory")}{" "}
              <span style={hintStyle}>
                {t("settings.profile.memoryHint", {
                  size: mem.loaded ? mem.size : "…",
                  cap: mem.cap ?? "…",
                })}
              </span>
            </label>
            <ExpandableTextarea
              title={t("settings.profile.memoryTitle", { user: user.name })}
              hint={t("common.memoryEditorHint")}
              status={t("common.memorySize", {
                size: mem.loaded ? mem.size : "…",
                cap: mem.cap ?? "…",
              })}
              value={mem.memory}
              onChange={mem.setMemory}
              placeholder={
                mem.loaded
                  ? t("settings.profile.memoryPlaceholder")
                  : t("common.loadingMemory")
              }
              recordingPrivate={`member:${user.id}:memory`}
              rows={8}
              readOnly={!mem.loaded}
              style={{
                ...inputStyle,
                minHeight: 144,
                resize: "vertical",
                fontFamily: "inherit",
                lineHeight: 1.45,
              }}
            />
          </>
        )}
      </>
    ),
  };

  return children({
    parts: ids.map((id) => ({
      id,
      label: memberPartLabel(t, id),
      dirty: dirtySet.has(id),
    })),
    part: open,
    subtitle: creating ? (
      t("settings.members.newMember")
    ) : (
      <span {...noTranslate()}>{user.name}</span>
    ),
    body: open === null ? null : bodies[open],
    // The Notifications part saves at once.
    footer:
      open === "notifications" && !dirty ? null : (
        <SettingsSaveFooter
          error={error}
          prompt={discardPrompt}
          dirty={dirty || languageSaves}
          saving={saving}
          saved={savedHere}
          canSave={!!name.trim()}
          // Cancel throws the edits away and stays, as on the room and agent
          // parts; the back row and the header's close leave.
          onCancel={revert}
          onSave={() => void handleSave()}
          saveLabel={creating ? t("settings.members.create") : undefined}
        />
      ),
    prompt: discardPrompt,
    busy: saving,
  });
}
