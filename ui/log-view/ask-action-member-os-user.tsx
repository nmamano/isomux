// The ask action card of a member's own OS user.
import { Data } from "../components/Data.tsx";
import {
  FailureRow,
  OsUserPublicApps,
  WarningRow,
} from "../components/MemberOsUserSection.tsx";
import { nameValues } from "../components/Data.tsx";
import { MaskedInput } from "../components/MaskedInput.tsx";
import { dialogInput } from "../components/dialog-styles.ts";
import type {
  ActionContext,
  ActionView,
  Step,
  Value,
} from "./ask-action-view.ts";

// A member's own OS user on or off (task 4088f164): the user now and the
// one asked for, what the change does, the other members on that user,
// the last run's failure or warnings, and the box account's password where
// sudo asks for one, or Close where the change is made. A run or a move
// that goes on, or a state the root command must refuse, is a blocker.
export function memberOsUserView(
  ctx: ActionContext,
  s: Step<"member-os-user">,
  apply: () => Promise<void>,
): ActionView {
  const {
    language,
    memberById,
    muted,
    osPassword,
    osResult,
    osView,
    osWarned,
    phase,
    rich,
    setOsPassword,
    small,
    t,
  } = ctx;
  const member = memberById(s.userId);
  const now = osView;
  const name = member?.name ?? s.userId;
  const off: Value = { value: "off", label: t("asks.action.off") };
  const target = s.osUser ?? now?.newUserName;
  const requested: Value = s.on
    ? target
      ? { value: target, label: target }
      : { value: "on", label: t("asks.action.on") }
    : off;
  const current: Value | undefined = !now
    ? undefined
    : now.osUser
      ? { value: now.osUser.name, label: now.osUser.name }
      : now.state === "off"
        ? off
        : undefined;
  const ownRun = phase === "ran";
  const gone = !member
    ? t("asks.action.memberGone")
    : !now || ownRun || osResult
      ? null
      : !now.support.ok || now.run === null
        ? t("asks.action.osUser.noRun")
        : now.state === "moving"
          ? t("settings.osUser.moving")
          : now.attempt?.status === "running"
            ? t("settings.osUser.runInProgress")
            : s.osUser !== undefined && now.state !== "off"
              ? t("asks.action.osUser.hasOne")
              : !s.on && now.movedIn
                ? t("asks.action.osUser.movedIn")
                : null;
  // The other members on the user: the existing user the step names, or
  // the member's own user that an off leaves to them.
  const sharedWith = s.on
    ? s.existing
      ? (now?.candidates?.find((c) => c.name === s.osUser)?.members ?? [])
      : []
    : (now?.sharedWith ?? []);
  const sharedName = s.on ? s.osUser : now?.osUser?.name;
  const failed =
    now &&
    !ownRun &&
    (now.attempt?.status === "failed" || now.attempt?.status === "stopped")
      ? now.attempt
      : null;
  // While the read is out, the field holds its place (most offices ask
  // for a password), so the card does not jump when it comes.
  const askPassword =
    gone === null && !ownRun && !osResult && (!now || now.run === "password");
  return {
    name,
    loading: !now,
    rows: [
      {
        key: "osUser",
        label: t("settings.osUser.title"),
        ...(current ? { current } : {}),
        requested,
      },
    ],
    lines: [
      // An existing user may be one that can become root: the line that
      // says their agents cannot read the office's files is for a new one.
      !(s.on && s.existing) && !osResult && (
        <div key="hint" style={muted}>
          {s.on ? t("settings.osUser.hint") : t("asks.action.osUser.offHint")}
        </div>
      ),
      sharedWith.length > 0 && sharedName && (
        <div key="shared" role="note" style={muted}>
          {s.on
            ? rich("settings.osUser.shared", {
                members: nameValues(
                  sharedWith.map((m) => m.name),
                  language,
                ),
                name: <Data>{sharedName}</Data>,
              })
            : rich("asks.action.osUser.offShared", {
                members: nameValues(
                  sharedWith.map((m) => m.name),
                  language,
                ),
                name: <Data>{sharedName}</Data>,
              })}
        </div>
      ),
      s.on && now?.publicApps && (
        <OsUserPublicApps key="publicApps" apps={now.publicApps} />
      ),
      failed && <FailureRow key="failed" attempt={failed} />,
      osWarned && !ownRun && (
        <WarningRow key="warned" warnings={osWarned.warnings ?? []} />
      ),
      ownRun && (
        <div key="running" role="status" style={{ fontSize: small }}>
          {t(s.on ? "settings.osUser.turningOn" : "settings.osUser.turningOff")}
        </div>
      ),
      askPassword && (
        <MaskedInput
          key="password"
          aria-label={t("cards.sudoRequest.password")}
          placeholder={t("cards.sudoRequest.password")}
          value={osPassword}
          disabled={!now}
          onChange={(e) => setOsPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && osPassword !== "") void apply();
          }}
          style={{
            ...dialogInput,
            display: "block",
            marginTop: 6,
            maxWidth: 280,
            // A field the member cannot use yet looks disabled.
            ...(now ? {} : { opacity: 0.6 }),
          }}
        />
      ),
    ],
    marks: ownRun ? { "data-ask-action-started": "" } : {},
    gone,
    noApply: ownRun,
    waiting: !now || (askPassword && osPassword === ""),
    ...(osResult ? { closeAt: osResult.at } : {}),
  };
}
