// The ask action cards on members and agents: access, room access, role,
// pack, preferences, room lists, avatar, email, removal.
import type { ReactNode } from "react";
import { Data, nameValues } from "../components/Data.tsx";
import { noTranslate } from "../no-translate.ts";
import { agentAccessOf } from "../../shared/agent-access.ts";
import type {
  MemberViewAllStep,
  MemberViewList,
  MemberViewRoomStep,
} from "../../shared/action-steps.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";
import { applyRoomOrder } from "../../shared/room-order.ts";
import {
  roomViewLevel,
  viewStepRooms,
  type RoomViewLevel,
} from "../../shared/room-view-level.ts";
import type {
  AccessibleRoomWire,
  MeRoomsRes,
  RemovedMemberListRes,
} from "../../shared/contract-shapes.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { GhostGraphic } from "../office/ghostVariants.tsx";
import { SUPPORTED_LANGUAGES } from "../../shared/languages.ts";
import { isThemeId } from "../../shared/theme-ids.ts";
import { getThemeById } from "../themes.ts";
import { isVoiceOutput, resolveVoice } from "../../shared/voice.ts";
import { VOICE_ENGINE_LABEL } from "../voice-engines.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import { AREA_LABEL as PACK_AREA_LABEL } from "../components/AreaLevelsGrid.tsx";
import {
  LEVEL_LABEL,
  STOP_HINT,
  STOP_LABEL,
} from "../components/AccessSlider.tsx";
import {
  LEVEL_MEANING,
  LEVEL_NAME,
} from "../components/RoomViewLevelControl.tsx";
import type {
  ActionContext,
  ActionView,
  Step,
  Value,
} from "./ask-action-view.ts";
import { otherMemberLine } from "./ask-action-sign-in.tsx";

const PREFERENCE_LABEL: Record<string, PlainMessageKey> = {
  language: "settings.sidebar.language",
  theme: "common.theme",
  voiceInput: "integrations.voice.mic",
  voiceOutput: "integrations.voice.readAloud",
  voiceName: "integrations.voice.voiceName",
};
// The room's view level after a member-view step, from the level now
// (undefined when the member's lists are not known) and whether the room
// keeps its tucked flag. It mirrors clampViewFields and viewRefusal on the
// server: a step the server refuses (sound or push for a hidden or tucked
// room) shows the level it asks for.
function levelAfterView(
  list: MemberViewList,
  on: boolean,
  now: RoomViewLevel | undefined,
  keepsTucked: boolean,
): RoomViewLevel {
  switch (list) {
    case "shown":
      if (!on) return "hidden";
      if (now === undefined || now === "hidden")
        return keepsTucked ? "tucked" : "shown";
      return now;
    case "tucked":
      if (on) return now === "hidden" ? "hidden" : "tucked";
      return now === undefined || now === "tucked" ? "shown" : now;
    case "notif":
      if (on) return now === "push" ? "push" : "notify";
      return now === undefined || now === "notify" || now === "push"
        ? "shown"
        : now;
    case "push":
      if (on) return "push";
      return now === undefined || now === "push" ? "notify" : now;
  }
}

export function agentAccessView(
  ctx: ActionContext,
  s: Step<"agent-access">,
): ActionView {
  const { agents, askingAgentId, muted, t } = ctx;
  const target = agents.find((a) => a.id === s.agentId);
  const current = target ? agentAccessOf(target) : null;
  // A pack an older version stored on the step is not shown: Apply sends
  // the stop alone.
  const self = s.agentId === askingAgentId;
  return {
    name: target?.name ?? s.agentId,
    ...(current
      ? { current: { value: current, label: t(STOP_LABEL[current]) } }
      : {}),
    requested: { value: s.access, label: t(STOP_LABEL[s.access]) },
    lines: [
      <div key="hint" style={muted}>
        {t(STOP_HINT[s.access])}
      </div>,
      self && (
        <div key="self" style={muted}>
          {t("asks.action.self")}
        </div>
      ),
    ],
    marks: self ? { "data-ask-action-self": "" } : {},
    gone: target ? null : t("asks.action.gone"),
  };
}

export function memberRoomView(
  ctx: ActionContext,
  s: Step<"member-room">,
): ActionView {
  const {
    allRooms,
    managerLine,
    managerUserId,
    memberById,
    muted,
    rooms,
    small,
    t,
  } = ctx;
  const member = memberById(s.userId);
  const room =
    rooms.find((r) => r.id === s.roomId) ??
    allRooms.find((r) => r.id === s.roomId);
  const label = (granted: boolean) =>
    granted ? t("asks.action.roomGranted") : t("asks.action.roomRemoved");
  // An owner reaches every room by rule. A member's rooms are in the full
  // record only (an owner's view).
  const has =
    member?.role === "owner"
      ? true
      : member?.allowedRooms
        ? member.allowedRooms.includes(s.roomId)
        : undefined;
  const widens = s.grant && s.userId === managerUserId;
  return {
    name: member?.name ?? s.userId,
    ...(has !== undefined
      ? {
          current: {
            value: has ? "granted" : "removed",
            label: label(has),
          },
        }
      : {}),
    requested: {
      value: s.grant ? "granted" : "removed",
      label: label(s.grant),
    },
    lines: [
      <div key="room" {...noTranslate()} style={{ fontSize: small }}>
        {room?.name ?? s.roomId}
      </div>,
      <div key="hint" style={muted}>
        {t(
          s.grant ? "asks.action.roomGrantHint" : "asks.action.roomRemoveHint",
        )}
      </div>,
      widens && managerLine(s.userId),
    ],
    marks: widens ? { "data-ask-action-manager": "" } : {},
    gone: member ? null : t("asks.action.memberGone"),
  };
}

export function memberRoleView(
  ctx: ActionContext,
  s: Step<"member-role">,
): ActionView {
  const {
    managerLine,
    managerUserId,
    memberById,
    memberUserId,
    muted,
    small,
    t,
  } = ctx;
  const member = memberById(s.userId);
  const label = (role: "owner" | "member") =>
    role === "owner" ? t("asks.action.roleOwner") : t("asks.action.roleMember");
  const widens = s.role === "owner" && s.userId === managerUserId;
  const selfDemote = s.role === "member" && s.userId === memberUserId;
  return {
    name: member?.name ?? s.userId,
    ...(member
      ? { current: { value: member.role, label: label(member.role) } }
      : {}),
    requested: { value: s.role, label: label(s.role) },
    lines: [
      <div key="hint" style={muted}>
        {t(
          s.role === "owner"
            ? "settings.role.officeOwnerExplanation"
            : "asks.action.roleMemberHint",
        )}
      </div>,
      widens && managerLine(s.userId),
      selfDemote && (
        <div key="self-demote" style={{ fontSize: small }}>
          {t("asks.action.selfDemote")}
        </div>
      ),
    ],
    marks: {
      ...(widens ? { "data-ask-action-manager": "" } : {}),
      ...(selfDemote ? { "data-ask-action-self-demote": "" } : {}),
    },
    gone: member ? null : t("asks.action.memberGone"),
  };
}

// The areas of a permission pack, each with its level.
export function PackAreas({
  pack,
  ctx: { small, t },
}: {
  pack: MemberPack;
  ctx: Pick<ActionContext, "small" | "t">;
}) {
  const areas = Object.keys(pack.areas) as (keyof typeof PACK_AREA_LABEL)[];
  if (areas.length === 0) return null;
  return (
    <div
      data-ask-action-pack=""
      style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}
    >
      {areas.map((area) => (
        <span
          key={area}
          style={{
            display: "inline-flex",
            gap: 4,
            padding: "1px 6px",
            borderRadius: 6,
            background: "var(--bg-surface)",
            fontSize: small,
          }}
        >
          <span>{t(PACK_AREA_LABEL[area])}</span>
          <span style={{ color: "var(--text-muted)" }}>
            {t(LEVEL_LABEL[pack.areas[area]!])}
          </span>
        </span>
      ))}
    </div>
  );
}

export function memberPackView(
  ctx: ActionContext,
  s: Step<"member-pack">,
): ActionView {
  const { memberById, muted, t } = ctx;
  const member = memberById(s.userId);
  const packValue = (
    pack: { agentCeiling: keyof typeof STOP_LABEL } | null | undefined,
  ): Value =>
    pack
      ? {
          value: pack.agentCeiling,
          label: t("asks.action.packCeiling", {
            stop: t(STOP_LABEL[pack.agentCeiling]),
          }),
        }
      : { value: "none", label: t("asks.action.packNone") };
  // A member's pack is in the full record only (an owner's view).
  const known = member && member.allowedRooms !== undefined;
  return {
    name: member?.name ?? s.userId,
    ...(known ? { current: packValue(member.pack) } : {}),
    requested: packValue(s.pack),
    lines: [
      s.pack && <PackAreas key="pack" pack={s.pack} ctx={ctx} />,
      s.pack && (
        <div key="hint" style={muted}>
          {t("settings.memberPack.hint")}
        </div>
      ),
    ],
    marks: {},
    gone: member ? null : t("asks.action.memberGone"),
  };
}

export function preferencesView(
  ctx: ActionContext,
  s: Step<"member-preferences">,
): ActionView {
  const { self, sessionContext, t } = ctx;
  const label = (key: string, value: unknown): string => {
    if (key === "language")
      return value === null
        ? t("asks.action.notSet")
        : (SUPPORTED_LANGUAGES.find((l) => l.code === value)?.label ??
            (typeof value === "string" ? value : ""));
    if (key === "theme")
      return isThemeId(value)
        ? t(getThemeById(value).displayNameKey)
        : t("asks.action.notSet");
    if (
      value === null &&
      (key === "voiceInput" || key === "voiceOutput" || key === "voiceName")
    )
      return t("asks.action.officeDefault");
    if (key === "voiceInput" || key === "voiceOutput")
      return t(VOICE_ENGINE_LABEL[isVoiceOutput(value) ? value : "browser"]);
    if (typeof value === "boolean")
      return t(value ? "asks.action.on" : "asks.action.off");
    return String(value);
  };
  // The values as they apply: a voice value the member did not pick is the
  // office's or the default, and no theme is none picked. The office's is
  // known for the viewer only.
  const now: Record<string, unknown> | null = self
    ? {
        language: self.language ?? null,
        theme: self.theme ?? null,
        ...resolveVoice(
          self,
          self.id === sessionContext?.userId
            ? sessionContext.officeVoice
            : undefined,
        ),
      }
    : null;
  return {
    name: t("asks.action.yourPreferences"),
    rows: Object.entries(s.set).map(([key, value]) => ({
      key,
      label: t(PREFERENCE_LABEL[key] ?? "asks.action.yourPreferences"),
      ...(now
        ? {
            current: {
              value: String(now[key]),
              label: label(key, now[key]),
            },
          }
        : {}),
      requested: { value: String(value), label: label(key, value) },
    })),
    lines: [],
    marks: {},
    gone: null,
  };
}

export function memberViewView(
  ctx: ActionContext,
  s: MemberViewRoomStep,
): ActionView {
  const { allRooms, fetched, muted, rooms, self, t } = ctx;
  const room =
    // An edit of the step can leave another kind's read here.
    (fetched as Partial<MeRoomsRes> | undefined)?.rooms?.find(
      (r) => r.id === s.roomId,
    ) ??
    rooms.find((r) => r.id === s.roomId) ??
    allRooms.find((r) => r.id === s.roomId);
  const lists = self?.hidden
    ? {
        hidden: self.hidden,
        tucked: self.tucked ?? [],
        notif: self.notifRooms ?? [],
        push: self.pushRooms ?? [],
      }
    : null;
  const on = lists
    ? s.list === "shown"
      ? !lists.hidden.includes(s.roomId)
      : lists[s.list].includes(s.roomId)
    : undefined;
  const notified = !!lists?.notif.includes(s.roomId);
  const pushed = !!lists?.push.includes(s.roomId);
  // What the view core does with the room's alerts: hiding or tucking a
  // room stops them, notifications off stops the push, and a push turns
  // notifications on.
  const alertsStop =
    on !== undefined &&
    on !== s.on &&
    ((s.list === "shown" && !s.on) || (s.list === "tucked" && s.on)
      ? notified || pushed
      : s.list === "notif" && !s.on && pushed);
  const notifOn =
    on !== undefined && on !== s.on && s.list === "push" && s.on && !notified;
  const now = lists
    ? roomViewLevel(
        {
          hidden: lists.hidden,
          tucked: lists.tucked,
          notifRooms: lists.notif,
          pushRooms: lists.push,
        },
        s.roomId,
      )
    : undefined;
  const after = levelAfterView(
    s.list,
    s.on,
    now,
    !!lists?.tucked.includes(s.roomId),
  );
  const level = (l: RoomViewLevel): Value => ({
    value: l,
    label: t(LEVEL_NAME[l]),
  });
  return {
    name: room?.name ?? s.roomId,
    ...(now !== undefined ? { current: level(now) } : {}),
    requested: level(after),
    lines: [
      <div key="info" style={muted}>
        {t(LEVEL_MEANING[after])}
      </div>,
      alertsStop && (
        <div key="alerts" style={muted}>
          {t("asks.action.alertsStop")}
        </div>
      ),
      notifOn && (
        <div key="notif" style={muted}>
          {t("asks.action.notifOn")}
        </div>
      ),
    ],
    marks: {
      ...(alertsStop ? { "data-ask-action-alerts-stop": "" } : {}),
      ...(notifOn ? { "data-ask-action-notif-on": "" } : {}),
    },
    gone: room ? null : t("asks.action.roomGone"),
  };
}

// What a step for all rooms asks for: [on, off]. No step hides every room.
const VIEW_ALL_LABEL: Record<
  MemberViewList,
  readonly [PlainMessageKey, PlainMessageKey?]
> = {
  shown: ["asks.action.allRooms.shown"],
  tucked: ["asks.action.allRooms.tucked", "asks.action.allRooms.tuckedOff"],
  notif: ["asks.action.allRooms.soundOn", "asks.action.allRooms.soundOff"],
  push: ["asks.action.allRooms.pushOn", "asks.action.allRooms.pushOff"],
};

// One list set for all the member's rooms at once: the rooms that change, by
// name, and what else changes with them. The server works the rooms out
// again at the Apply. Without the member's lists or rooms (the read failed)
// it says only what is asked; while the rooms are read, the lines hold their
// space, made from the rooms the state has.
export function memberViewAllView(
  ctx: ActionContext,
  s: MemberViewAllStep,
): ActionView {
  const {
    allRooms,
    fetched,
    language,
    muted,
    readEnded,
    rich,
    rooms,
    self,
    t,
  } = ctx;
  const label = VIEW_ALL_LABEL[s.list][s.on ? 0 : 1];
  const view: ActionView = {
    name: t("asks.action.allRooms.name"),
    ...(label
      ? { requested: { value: s.on ? "on" : "off", label: t(label) } }
      : {}),
    lines: [],
    marks: {},
    gone: null,
  };
  const read = (fetched as Partial<MeRoomsRes> | undefined)?.rooms;
  if (!self?.hidden || (!read && readEnded === ctx.read)) return view;
  const held: AccessibleRoomWire[] = (
    allRooms.length > 0 ? allRooms : rooms
  ).filter((r) => r.id !== LOBBY_ROOM_ID);
  // A member's state leaves out the rooms they hide: a name of usual length
  // holds the place of each.
  const known = read ?? [
    ...held,
    ...self.hidden
      .filter((id) => !held.some((r) => r.id === id))
      .map((id) => ({ id, name: "x".repeat(8) })),
  ];
  const lists = {
    hidden: self.hidden,
    tucked: self.tucked ?? [],
    notifRooms: self.notifRooms ?? [],
    pushRooms: self.pushRooms ?? [],
  };
  // An owner who looks at another member's ask reads their own rooms.
  const ids = known
    .map((r) => r.id)
    .filter((id) => self.role === "owner" || self.allowedRooms?.includes(id));
  const { change, left } = viewStepRooms(lists, ids, s.list, s.on);
  const after = (id: string) =>
    levelAfterView(
      s.list,
      s.on,
      roomViewLevel(lists, id),
      lists.tucked.includes(id),
    );
  const stayHidden = change.filter((id) => after(id) === "hidden");
  const backTucked =
    s.list === "shown" ? change.filter((id) => after(id) === "tucked") : [];
  const sounds = change.some((id) => lists.notifRooms.includes(id));
  const pushes = change.some((id) => lists.pushRooms.includes(id));
  const alertsStop =
    s.list === "tucked" ? s.on && sounds : s.list === "notif" && pushes;
  const notifOn =
    s.list === "push" &&
    s.on &&
    change.some((id) => !lists.notifRooms.includes(id));
  const names = (of: string[]) => {
    const list = known.filter((r) => of.includes(r.id)).map((r) => r.name);
    return nameValues(
      read ? list : list.map((name) => name.replace(/\S/g, "x")),
      language,
    );
  };
  const line = (key: string, text: ReactNode) => (
    <div key={key} style={muted}>
      {text}
    </div>
  );
  const lines = [
    change.length > 0 &&
      line(
        "change",
        rich("asks.action.allRooms.change", { rooms: names(change) }),
      ),
    alertsStop &&
      line(
        "alerts",
        t(
          s.list === "notif"
            ? "asks.action.allRooms.pushStops"
            : "asks.action.allRooms.alertsStop",
        ),
      ),
    notifOn && line("notif", t("asks.action.allRooms.soundToo")),
    s.list === "push" &&
      !s.on &&
      change.length > 0 &&
      line("sound", t("asks.action.allRooms.soundStays")),
    left.length > 0 &&
      line("left", rich("asks.action.allRooms.left", { rooms: names(left) })),
    stayHidden.length > 0 &&
      line(
        "hidden",
        rich("asks.action.allRooms.hidden", { rooms: names(stayHidden) }),
      ),
    backTucked.length > 0 &&
      line(
        "tucked",
        rich("asks.action.allRooms.backTucked", { rooms: names(backTucked) }),
      ),
  ];
  if (!read)
    return {
      ...view,
      lines: [
        <div
          key="loading"
          data-ask-action-loading=""
          aria-hidden="true"
          style={{ borderRadius: 4, background: "var(--bg-surface)" }}
        >
          <div style={{ visibility: "hidden" }}>{lines}</div>
        </div>,
      ],
    };
  return {
    ...view,
    lines,
    marks: {
      "data-ask-action-rooms-change": change.join(" "),
      "data-ask-action-rooms-left": left.join(" "),
      "data-ask-action-rooms-hidden": stayHidden.join(" "),
      "data-ask-action-rooms-tucked": backTucked.join(" "),
      ...(alertsStop ? { "data-ask-action-alerts-stop": "" } : {}),
      ...(notifOn ? { "data-ask-action-notif-on": "" } : {}),
    },
  };
}

// Part 5 of task 3be8a01f: a member's sign-in email set or removed. The
// address shows in full, as plain text in a Data span that wraps
// ([data-ask-action-member-email] holds it), with one line by the
// member's state ([data-ask-action-member-email-hint]): a member who never
// signed in is signed in by whoever reads that mail; one who signed in
// before gets a confirmation link. A remove shows neither.
export function memberEmailView(
  ctx: ActionContext,
  s: Step<"member-email">,
): ActionView {
  const { memberById, muted, rich, t } = ctx;
  const member = memberById(s.userId);
  const gone = member ? null : t("asks.action.memberGone");
  if (s.email === null)
    return {
      name: member?.name ?? s.userId,
      lines: [],
      marks: {},
      gone,
    };
  return {
    name: member?.name ?? s.userId,
    lines: [
      <div
        key="address"
        data-ask-action-member-email=""
        style={{ overflowWrap: "anywhere" }}
      >
        {rich("asks.action.memberEmailTo", { email: <Data>{s.email}</Data> })}
      </div>,
      ...(member
        ? [
            <div key="hint" style={muted} data-ask-action-member-email-hint="">
              {t(
                member.pendingSignIn
                  ? "asks.action.memberEmailHintNew"
                  : "asks.action.memberEmailHintConfirm",
              )}
            </div>,
          ]
        : []),
    ],
    marks: {},
    gone,
  };
}

// The fields the step names, as the member has them now and as asked: the
// colour and the ghost shape's name, as the avatar picker titles them.
export function memberAvatarView(
  ctx: ActionContext,
  s: Step<"member-avatar">,
): ActionView {
  const { memberById, t } = ctx;
  const member = memberById(s.userId);
  const asked = (color: string, variant: string): Value => {
    const parts = [
      ...(s.avatarColor !== undefined ? [color] : []),
      ...(s.avatarVariant !== undefined ? [variant] : []),
    ];
    return { value: parts.join(" "), label: parts.join(" · ") };
  };
  const now = member
    ? { color: member.avatarColor, variant: member.avatarVariant }
    : null;
  const want = now
    ? {
        color: s.avatarColor ?? now.color,
        variant: s.avatarVariant ?? now.variant,
      }
    : null;
  return {
    name: member?.name ?? s.userId,
    ...(now ? { current: asked(now.color, now.variant) } : {}),
    requested: asked(s.avatarColor ?? "", s.avatarVariant ?? ""),
    lines: [
      now && want && (
        <div
          key="ghosts"
          aria-hidden="true"
          style={{ display: "flex", alignItems: "center", gap: 8 }}
        >
          <GhostGraphic
            variant={now.variant}
            color={now.color}
            size={22}
            animated={false}
          />
          <span>→</span>
          <GhostGraphic
            variant={want.variant}
            color={want.color}
            size={22}
            animated={false}
          />
        </div>
      ),
    ],
    marks: {},
    gone: member ? null : t("asks.action.memberGone"),
  };
}

export function memberRemoveView(
  ctx: ActionContext,
  s: Step<"member-remove">,
): ActionView {
  const { memberById, memberUserId, muted, small, t } = ctx;
  const member = memberById(s.userId);
  const self = s.userId === memberUserId;
  return {
    name: member?.name ?? s.userId,
    lines: [
      <div key="note" style={muted}>
        {t("settings.profile.deleteNote")}
      </div>,
      <div key="passes" style={muted}>
        {t("asks.action.removePasses")}
      </div>,
      self && (
        <div key="self" style={{ fontSize: small }}>
          {t("asks.action.removesYou")}
        </div>
      ),
    ],
    marks: self ? { "data-ask-action-self": "" } : {},
    gone: member ? null : t("asks.action.memberGone"),
    goneDone: true,
  };
}

// A restore or a delete for good, of a member in Removed members.
export function removedMemberView(
  ctx: ActionContext,
  s: Step<"member-restore"> | Step<"member-purge">,
): ActionView {
  const { fetched, language, muted, rich, small, t } = ctx;
  const list = (fetched as RemovedMemberListRes | undefined)?.members;
  const removed = list?.find((m) => m.user.id === s.userId);
  const restore = s.kind === "member-restore";
  const date = (at: number) => formatDateTime(language, at, "date");
  // As the page: the agents line only when something passed to the heir.
  const passed = removed?.passed;
  const passedAny =
    !!passed && passed.agents + passed.schedules + passed.webhooks > 0;
  return {
    name: removed?.user.name ?? s.userId,
    lines: [
      removed && (
        <div key="removed" style={muted}>
          {rich("settings.removedMembers.removedOn", {
            date: date(removed.removedAt),
            name: <Data>{removed.removedBy}</Data>,
            expires: date(removed.expiresAt),
          })}
        </div>
      ),
      restore &&
        removed?.heirName &&
        passedAny &&
        (s.agents ? (
          <div key="agents" style={{ fontSize: small }}>
            {rich("settings.removedMembers.moveBack", {
              heir: <Data>{removed.heirName}</Data>,
            })}
          </div>
        ) : (
          <div key="agents" style={{ fontSize: small }}>
            {rich("asks.action.restoreKeepsAgents", {
              heir: <Data>{removed.heirName}</Data>,
            })}
          </div>
        )),
      <div key="hint" style={muted}>
        {restore
          ? t("settings.removedMembers.intro")
          : t("settings.storage.cannotUndo")}
      </div>,
    ],
    marks: {},
    gone: list && !removed ? t("asks.action.notRemoved") : null,
    // Restored or purged by someone else: a restore after a purge fails,
    // but the card cannot tell the two apart.
    goneDone: true,
  };
}

// The member's room tabs now and after: the rooms of the step first, each
// other one after them. A room that is no tab any more is left out.
export function roomOrderView(
  ctx: ActionContext,
  s: Step<"room-order">,
): ActionView {
  const { allRooms, isMember, rooms, self, t } = ctx;
  const name = (id: string) =>
    (rooms.find((r) => r.id === id) ?? allRooms.find((r) => r.id === id))
      ?.name ?? id;
  const value = (ids: readonly string[]): Value => ({
    value: ids.join(" "),
    label: ids.map(name).join(", "),
  });
  const tucked = isMember ? self?.tucked : undefined;
  const tabs = tucked
    ? rooms.filter((r) => r.id !== LOBBY_ROOM_ID && !tucked.includes(r.id))
    : null;
  const left = tabs && s.rooms.some((id) => tabs.some((r) => r.id === id));
  return {
    name: t("asks.action.roomTabs"),
    rows: [
      {
        key: "order",
        label: t("asks.sortDir"),
        ...(tabs ? { current: value(tabs.map((r) => r.id)) } : {}),
        requested: value(
          tabs ? applyRoomOrder(tabs, s.rooms).map((r) => r.id) : s.rooms,
        ),
      },
    ],
    loading: isMember && !tabs,
    lines: [!isMember && otherMemberLine(ctx)],
    marks: {},
    gone: left === false ? t("asks.action.roomTabsGone") : null,
    noApply: !isMember,
  };
}
