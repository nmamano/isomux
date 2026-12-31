// The cards of the office's sign-in settings (task 2f2a947a): email sign-in, the
// mail account and company sign-in. One part of AskActionBlock.tsx. The values
// now come from the pages' own routes, and where a page has a line for a change,
// the card shows the same one.
//
// Selectors for tests, besides the card's own: [data-ask-group-in="<name>"] and
// [data-ask-group-out], [data-ask-room-in="<id>"] and [data-ask-room-out] are
// what a company-access step brings and takes; [data-ask-sign-in-note="<kind>"]
// is a line on what the change does.

import type { ReactNode } from "react";
import type {
  CompanyAccountRes,
  CompanyMemberWire,
  CompanySignInBlockerWire,
  CompanySignInWire,
  EmailSignInBlockerWire,
  EmailSignInWire,
  MailSettingsWire,
  MailTls,
} from "../../shared/contract-shapes.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import type { MemberPack } from "../../shared/pack-fit.ts";
import {
  mergedCompanyAccess,
  type CompanyAccessValues,
} from "../../shared/company-access-step.ts";
import { ordinaryRooms, type ActionStepRequest } from "../../shared/types.ts";
import { ENTRA } from "../components/CompanyAccessSection.tsx";
import { StopNote, stopNoteOf } from "../components/CompanyOnlySection.tsx";
import { CompanyOnHoldNote } from "../components/CompanySignInStatus.tsx";
import { Data } from "../components/Data.tsx";
import { ENTERPRISE_DETAILS_URL } from "../components/EnterpriseContractSection.tsx";
import { LoadingDots } from "../components/LoadingDots.tsx";
import { LEVEL_LABEL } from "../components/MemberAccessControl.tsx";
import { companyOwnerComesIn } from "../device-settings.ts";
import { memberLevelOf } from "../member-access.ts";
import { PackAreas } from "./ask-action-members.tsx";
import type {
  ActionContext,
  ActionView,
  Row,
  Step,
  Value,
} from "./ask-action-view.ts";

export type OfficeSignInStep = Step<
  | "email-sign-in"
  | "mail-settings"
  | "mail-remove"
  | "company-sign-in"
  | "company-accounts-only"
  | "company-access"
  | "company-account-remove"
  | "company-account-mark"
>;

// The page's own read for a step of this file, else null.
export function officeSignInPath(
  step: ActionStepRequest,
  nameOf: (userId: string) => string | undefined,
): string | null {
  switch (step.kind) {
    case "email-sign-in":
      return "/api/email-sign-in";
    case "mail-settings":
    case "mail-remove":
      return "/api/mail-settings";
    case "company-sign-in":
    case "company-accounts-only":
    case "company-access":
      return "/api/company-sign-in";
    case "company-account-remove":
    case "company-account-mark": {
      const name = nameOf(step.userId);
      return name
        ? `/api/users/${encodeURIComponent(name)}/company-account`
        : null;
    }
    default:
      return null;
  }
}

const TLS_LABEL: Record<MailTls, PlainMessageKey> = {
  implicit: "settings.mail.tlsImplicit",
  starttls: "settings.mail.tlsStarttls",
  none: "settings.mail.tlsNone",
};
// The pages' own lines for what is missing. The card shows them and leaves Apply
// on: it does not hear when an owner mends it on the page, and the server checks.
const MISSING: Record<
  EmailSignInBlockerWire | CompanySignInBlockerWire,
  PlainMessageKey
> = {
  mail_not_set_up: "settings.emailSignIn.needsMail",
  public_url_needed: "settings.emailSignIn.needsPublicUrl",
  own_email_unconfirmed: "settings.emailSignIn.needsOwnEmail",
  provider_needed: "settings.companySignIn.needsProvider",
  test_needed: "settings.companySignIn.needsTest",
  groups_needed: "settings.companySignIn.needsGroups",
};

type Note = (kind: string, text: ReactNode, loss?: boolean) => ReactNode;

// The server refuses a turn-on and a company-access step while new values of
// the provider wait. The page has "use" and "discard" only with the switch on;
// with it off, the turn-on there takes the new values.
const draftNote = (
  now: CompanySignInWire | undefined,
  note: Note,
  t: ActionContext["t"],
): ReactNode =>
  now?.draft
    ? note(
        "draft",
        t(
          now.enabled
            ? "asks.action.companyDraft"
            : "asks.action.companyDraftOff",
        ),
      )
    : null;

export function officeSignInView(
  ctx: ActionContext,
  step: OfficeSignInStep,
): ActionView {
  const { muted, read, readEnded, stale } = ctx;
  const loading = read !== null && readEnded !== read;
  // `loss`: something stops working, or somebody gets more than before.
  const note: Note = (kind, text, loss = false) => (
    <div
      key={kind}
      // The lines of names have marks of their own.
      data-ask-sign-in-note={kind in MOVED ? undefined : kind}
      style={loss ? { ...muted, color: "var(--orange-text)" } : muted}
    >
      {text}
    </div>
  );
  return {
    ...viewOf(ctx, step, note),
    loading,
    // The owner who confirms has seen what the change does.
    waiting: loading || stale,
  };
}

function viewOf(
  ctx: ActionContext,
  step: OfficeSignInStep,
  note: Note,
): ActionView {
  const { fetched, onOff, t } = ctx;
  switch (step.kind) {
    case "email-sign-in": {
      const now = fetched as EmailSignInWire | undefined;
      const missing = step.enabled ? now?.blockers?.[0] : undefined;
      return {
        name: t("settings.emailSignIn.title"),
        ...(now ? { current: onOff(now.enabled) } : {}),
        requested: onOff(step.enabled),
        lines: [
          step.enabled
            ? note("on", t("settings.emailSignIn.hint"))
            : note("off", t("asks.action.emailSignInOff"), true),
          missing && note("missing", t(MISSING[missing])),
        ],
        marks: {},
        gone: null,
      };
    }
    case "mail-settings":
      return {
        name: t("settings.mail.title"),
        rows: mailRows(ctx, step),
        lines: [note("mail-check", t("asks.action.mailCheck"))],
        marks: {},
        gone: null,
      };
    case "mail-remove": {
      const now = fetched as MailSettingsWire | undefined;
      return {
        name: t("settings.mail.title"),
        ...(now ? { current: onOff(now.configured) } : {}),
        requested: onOff(false),
        lines: [note("mail-remove", t("asks.action.mailRemove"), true)],
        marks: {},
        gone: null,
      };
    }
    case "company-sign-in":
      return companySwitchView(ctx, step, note);
    case "company-accounts-only":
      return companyOnlyView(ctx, step, note);
    case "company-access":
      return companyAccessView(ctx, step, note);
    case "company-account-remove":
    case "company-account-mark":
      return companyAccountView(ctx, step, note);
  }
}

function mailRows(
  { fetched, setting, t }: ActionContext,
  { set }: Step<"mail-settings">,
): Row[] {
  const now = fetched as MailSettingsWire | undefined;
  const tls = (mode: MailTls): Value => ({
    value: mode,
    label: t(TLS_LABEL[mode]),
  });
  const row = <V,>(
    key: string,
    label: PlainMessageKey,
    was: V | null | undefined,
    asked: V | undefined,
    show: (value: V) => Value,
  ): Row[] =>
    asked === undefined
      ? []
      : [
          {
            key,
            label: t(label),
            ...(was === null || was === undefined
              ? {}
              : { current: show(was) }),
            requested: show(asked),
          },
        ];
  return [
    ...row("port", "settings.mail.port", now?.port, set.port, setting),
    ...row("tls", "settings.mail.security", now?.tls, set.tls, tls),
    ...row("from", "settings.mail.from", now?.from, set.from, setting),
  ];
}

function companySwitchView(
  { fetched, onOff, t, tn }: ActionContext,
  { enabled }: Step<"company-sign-in">,
  note: Note,
): ActionView {
  const now = fetched as CompanySignInWire | undefined;
  const held = now?.onHold.members ?? 0;
  const missing = enabled ? now?.blockers[0] : undefined;
  return {
    name: t("settings.companySignIn.title"),
    ...(now ? { current: onOff(now.enabled) } : {}),
    requested: onOff(enabled),
    lines: enabled
      ? [
          now && <CompanyOnHoldNote key="hold" onHold={now.onHold} />,
          draftNote(now, note, t) ??
            (missing && note("missing", t(MISSING[missing]))),
        ]
      : [
          note("off", t("settings.companySignIn.offAsk"), true),
          held > 0 &&
            note("off-hold", tn("settings.companySignIn.offHold", held)),
          now?.onlyCompany && note("only", t("settings.companySignIn.offOnly")),
        ],
    marks: {},
    gone: null,
  };
}

function names(members: readonly CompanyMemberWire[]): ReactNode {
  return members.map(({ username }, i) => (
    <span key={username} data-ask-without-account={username}>
      {i > 0 && ", "}
      <Data>{username}</Data>
    </span>
  ));
}

function companyOnlyView(
  { fetched, onOff, t }: ActionContext,
  { on }: Step<"company-accounts-only">,
  note: Note,
): ActionView {
  const now = fetched as CompanySignInWire | undefined;
  const without = on ? (now?.withoutAccount ?? []) : [];
  return {
    name: t("settings.companySignIn.only.enable"),
    ...(now ? { current: onOff(now.onlyCompany) } : {}),
    requested: onOff(on),
    lines: on
      ? [
          note("only", t("settings.companySignIn.only.hint"), true),
          without.length > 0 &&
            note(
              "without",
              <>
                {t("settings.companySignIn.only.without")}: {names(without)}
                <br />
                {t("settings.companySignIn.only.withoutOff")}
              </>,
            ),
          // Also until the settings are read: most offices see it.
          !(now && companyOwnerComesIn({ ...now, onlyCompany: true })) &&
            note("advice", t("settings.companySignIn.only.advice")),
        ]
      : [note("only-off", t("asks.action.companyOnlyOff"), true)],
    marks: {},
    gone: null,
  };
}

const MOVED = {
  "group-in": "asks.action.companyGroupsAdded",
  "group-out": "asks.action.companyGroupsRemoved",
  "room-in": "asks.action.companyRoomsAdded",
  "room-out": "asks.action.companyRoomsRemoved",
} as const;
// The names that a list wins and loses.
function moved(
  was: readonly string[],
  next: readonly string[],
): { came: string[]; went: string[] } {
  return {
    came: next.filter((x) => !was.includes(x)),
    went: was.filter((x) => !next.includes(x)),
  };
}

function companyAccessView(
  ctx: ActionContext,
  { set }: Step<"company-access">,
  note: Note,
): ActionView {
  const { allRooms, fetched, onOff, read, readEnded, rich, rooms, t } = ctx;
  const now = fetched as CompanySignInWire | undefined;
  // While new values of the provider wait, the groups of now are theirs.
  const was = now?.draft ? undefined : now?.access;
  const next = was ? mergedCompanyAccess(set, was) : null;
  const roomName = (id: string) =>
    ordinaryRooms([...rooms, ...allRooms]).find((r) => r.id === id)?.name ?? id;
  const list = (values: readonly string[], none: PlainMessageKey): Value => ({
    value: [...values].sort().join("\n"),
    label: values.length > 0 ? values.join(", ") : t(none),
  });
  const everyone = {
    value: "everyone",
    label: t("settings.companySignIn.access.everyone"),
  };
  const level = (pack: MemberPack | null): Value => {
    const value = memberLevelOf({ owner: false, pack });
    return {
      value,
      label: t(
        value === "custom"
          ? "settings.apiTokens.access.custom"
          : LEVEL_LABEL[value],
      ),
    };
  };
  const inner = set.newMembers;
  const loading = !now && read !== null && readEnded !== read;
  // With no values of now, only what the step itself holds shows.
  const own =
    was || loading
      ? null
      : mergedCompanyAccess(set, {
          allowedGroups: [],
          ownersGroup: null,
          autoMembers: false,
          newMembers: { rooms: [], pack: null },
        });
  const row = (
    key: string,
    label: PlainMessageKey,
    asked: boolean,
    show: (values: CompanyAccessValues) => Value,
    // The step holds the whole value, not only what comes and goes.
    whole = true,
  ): Row[] => {
    if (!asked || (own && !whole)) return [];
    const values = next ?? own;
    return [
      {
        key,
        label: t(label),
        ...(was?.chosen ? { current: show(was) } : {}),
        requested: values ? show(values) : { value: "", label: "" },
      },
    ];
  };
  const rows = [
    ...row(
      "allowedGroups",
      "settings.companySignIn.access.title",
      !!(set.allowedGroups !== undefined || set.addGroups || set.removeGroups),
      ({ allowedGroups }) =>
        allowedGroups
          ? list(allowedGroups, "asks.action.companyNone")
          : everyone,
      set.allowedGroups !== undefined,
    ),
    ...row(
      "ownersGroup",
      "asks.action.companyOwnersGroup",
      set.ownersGroup !== undefined,
      ({ ownersGroup }) =>
        list(ownersGroup ? [ownersGroup] : [], "asks.action.companyNone"),
    ),
    ...row(
      "autoMembers",
      "settings.companySignIn.access.auto",
      set.autoMembers !== undefined,
      ({ autoMembers }) => onOff(autoMembers),
    ),
    ...row(
      "newMembers.rooms",
      "asks.action.companyNewRooms",
      !!(inner?.rooms || inner?.addRooms || inner?.removeRooms),
      ({ newMembers }) => ({
        ...list(newMembers.rooms.map(roomName), "asks.action.companyNone"),
        value: [...newMembers.rooms].sort().join("\n"),
      }),
      inner?.rooms !== undefined,
    ),
    ...row(
      "newMembers.pack",
      "asks.action.companyNewAccess",
      inner?.pack !== undefined,
      ({ newMembers }) => level(newMembers.pack),
    ),
  ];
  const named = (
    ids: readonly string[],
    mark: keyof typeof MOVED,
    nameOf: (id: string) => string = (id) => id,
  ) =>
    ids.length > 0 &&
    note(
      mark,
      rich(MOVED[mark], {
        names: ids.map((id, i) => (
          <span key={id} {...{ [`data-ask-${mark}`]: id }}>
            {i > 0 && ", "}
            <Data>{nameOf(id)}</Data>
          </span>
        )),
      }),
      mark === "group-out",
    );
  // With no values of now, what the step names. So nothing jumps at the read.
  const groups = !was
    ? { came: set.addGroups ?? [], went: set.removeGroups ?? [] }
    : was.allowedGroups && next?.allowedGroups
      ? moved(was.allowedGroups, next.allowedGroups)
      : { came: [], went: [] };
  const newRooms = !was
    ? { came: inner?.addRooms ?? [], went: inner?.removeRooms ?? [] }
    : next
      ? moved(was.newMembers.rooms, next.newMembers.rooms)
      : { came: [], went: [] };
  const failed = !now && !loading && read !== null;
  return {
    name: t("settings.companySignIn.title"),
    rows,
    lines: [
      draftNote(now, note, t),
      named(groups.came, "group-in"),
      named(groups.went, "group-out"),
      named(newRooms.came, "room-in", roomName),
      named(newRooms.went, "room-out", roomName),
      next?.allowedGroups === null &&
        set.allowedGroups === null &&
        ENTRA.test(now?.provider?.issuer ?? "") &&
        note("assignment", t("settings.companySignIn.access.assignment"), true),
      set.ownersGroup &&
        note(
          "owners-group",
          [
            t("asks.action.companyOwnersGroupNote"),
            t("settings.companySignIn.access.ownersNote"),
            (!was ||
              (next?.allowedGroups &&
                !next.allowedGroups.includes(set.ownersGroup))) &&
              t("asks.action.companyOwnersToo"),
          ]
            .filter(Boolean)
            .join(" "),
          true,
        ),
      set.autoMembers === false &&
        note("auto-off", t("asks.action.companyAutoOff")),
      set.autoMembers &&
        now?.enterpriseHint &&
        note(
          "enterprise",
          rich("settings.companySignIn.access.enterpriseHint", {
            link: (chunk) => (
              <a
                href={ENTERPRISE_DETAILS_URL}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--accent-text)" }}
              >
                {chunk}
              </a>
            ),
          }),
        ),
      !!inner &&
        next?.autoMembers &&
        next.newMembers.rooms.length === 0 &&
        note("no-rooms", t("settings.companySignIn.access.noRooms")),
      inner?.pack && <PackAreas key="pack" pack={inner.pack} ctx={ctx} />,
    ],
    marks: {},
    gone: null,
    // The Apply needs the version of what the card shows.
    ...(failed ? { blocked: t("settings.companySignIn.loadFailed") } : {}),
  };
}

function companyAccountView(
  ctx: ActionContext,
  s: Step<"company-account-remove" | "company-account-mark">,
  note: Note,
): ActionView {
  const { fetched, isMobile, memberById, memberUserId, muted, onOff, rich, t } =
    ctx;
  const member = memberById(s.userId);
  const now = fetched as CompanyAccountRes | undefined;
  const name = <Data>{member?.name ?? s.userId}</Data>;
  const isMe = s.userId === memberUserId;
  const address = now?.email ?? t("settings.companyAccount.noAddress");
  // In the place of the line on what the change does, which takes about these
  // many lines.
  const lines =
    (s.kind === "company-account-mark" ? 2 : 1) + (isMobile ? 1 : 0);
  const dots = !now && ctx.readEnded !== ctx.read && (
    <div key="loading" style={{ ...muted, minHeight: `${lines * 1.5}em` }}>
      <LoadingDots />
    </div>
  );
  const base = {
    name: member?.name ?? s.userId,
    marks: {},
    gone: member ? null : t("asks.action.memberGone"),
  };
  if (s.kind === "company-account-remove") {
    const none = {
      value: "none",
      label: t("settings.companyAccount.none"),
    };
    // With "Only company accounts" on, an account or the mark is the only way in.
    const shutOut = !!now?.onlyCompany && !now.marked;
    return {
      ...base,
      ...(now
        ? {
            current: now.connected
              ? {
                  value: "connected",
                  label: t("settings.companyAccount.connected", {
                    account: address,
                  }),
                }
              : none,
          }
        : {}),
      requested: none,
      lines: [
        dots,
        shutOut &&
          note("no-way-in", t("settings.companySignIn.only.withoutOn"), true),
        !shutOut &&
          now?.refused &&
          note("paused", rich("settings.companyAccount.way.paused", { name })),
        !shutOut &&
          now?.available &&
          !now.refused &&
          note(
            "disconnect",
            rich(
              isMe
                ? "asks.action.companyDisconnectYou"
                : "asks.action.companyDisconnect",
              { name },
            ),
            true,
          ),
        shutOut &&
          member?.role === "owner" &&
          note("owner-out", t("settings.companySignIn.only.ownerOut"), true),
      ],
    };
  }
  const stop =
    !s.on &&
    now?.marked &&
    stopNoteOf({
      refused: now.marked.refused,
      onlyCompany: now.onlyCompany,
    });
  return {
    ...base,
    rows: [
      {
        key: "mark",
        label: t("settings.companyAccount.marked"),
        ...(now ? { current: onOff(now.marked !== null) } : {}),
        requested: onOff(s.on),
      },
    ],
    lines: s.on
      ? [
          dots,
          now?.refused &&
            note(
              "refused",
              rich("settings.companyAccount.allowRefused", { name }),
              true,
            ),
          // Also with company sign-in off: the mark drops the account.
          now?.connected &&
            !now.refused &&
            note(
              "connected",
              rich(
                isMe
                  ? "settings.companyAccount.allowConnectedYou"
                  : "settings.companyAccount.allowConnected",
                { name, account: <Data>{address}</Data> },
              ),
              true,
            ),
        ]
      : [
          dots,
          stop && (
            <div
              key="stop"
              data-company-mark-note={stop}
              style={{ ...muted, color: "var(--orange-text)" }}
            >
              <StopNote note={stop} username={base.name} isMe={isMe} />
            </div>
          ),
          stop === "only" &&
            member?.role === "owner" &&
            note("owner-out", t("settings.companySignIn.only.ownerOut"), true),
        ],
  };
}
