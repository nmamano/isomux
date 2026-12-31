// Action steps on how members sign in: sign-in by email code, the office's
// mail account and company sign-in (task 2f2a947a). One family of
// server/step-asks.ts (STEP_FAMILY in server/step-asks-common.ts).
//
// These settings open or close a way into the office, so their routes are for
// an owner alone. The create asks the route's own authorization before it reads
// any state. No answer to the agent names a value, but step_done confirms a
// guess, and a refusal's code says what is missing (docs/security-audit.md 6.2).

import type {
  ActionStepRequest,
  AskStep,
  CompanyAccessSet,
  MailSettingsSet,
} from "../shared/types.ts";
import type {
  CompanyAccessWire,
  CompanySignInBlockerWire,
  EmailSignInBlockerWire,
  MailSmtpReq,
  MailTls,
} from "../shared/contract-shapes.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import { normalizeEmail } from "../shared/member-email.ts";
import { parseMemberPack } from "../shared/pack-fit.ts";
import {
  mergedCompanyAccess,
  sameCompanyAccess,
  type CompanyAccessValues,
} from "../shared/company-access-step.ts";
import type {
  StepAskDeps,
  StepFailure,
  StepRoute,
  StepRun,
  StepRunDeps,
} from "./step-asks.ts";
import {
  allSet,
  invalid,
  isObject,
  notAllowed,
  unknownMember,
  unknownRoom,
  type CompleteInput,
  type FamilyStep,
  type StepFamily,
} from "./step-asks-common.ts";

type S = FamilyStep<"sign-in">;
type CompanyStep = Extract<S, { kind: `company-${string}` }>;

// What the steps read of the office (server/office-step-runs.ts).
export interface SignInReads {
  emailSignIn(): boolean;
  // What stops this member from turning it on now, or null.
  emailBlocker(userId: string): EmailSignInBlockerWire | null;
  // The stored mail account, without the password. "unreadable": there is a
  // file, and nothing can read it.
  mail():
    | "none"
    | "unreadable"
    | "relay"
    | (Pick<MailSmtpReq, "host" | "port" | "tls" | "user" | "from"> & {
        // The server is this machine.
        local: boolean;
      });
  // Why the page's own save would refuse this request, or null.
  mailRefusal(req: MailSmtpReq): string | null;
  // Whether company sign-in is offered at all.
  companyOffered(): boolean;
  company():
    | "unreadable"
    | {
        enabled: boolean;
        onlyCompany: boolean;
        // Values that sign-ins use, or would use with the switch on, and saved
        // values that are not live yet.
        provider: boolean;
        draft: boolean;
        blocker: CompanySignInBlockerWire | null;
        access: CompanyAccessWire;
      };
  // Whether the records of the members' accounts cannot be read.
  companyRecordsUnreadable(): boolean;
  // Whether a member has neither an account nor the mark.
  companyMembersWithoutAccount(): boolean;
  companyAccount(userId: string): { connected: boolean; marked: boolean };
  // Why the page's own save would refuse these values, or null.
  companyAccessRefusal(
    access: CompanyAccessValues,
  ): { code: string; message: string } | null;
}

const TLS_MODES: readonly MailTls[] = ["implicit", "starttls", "none"];

const refused = (
  status: 404 | 409 | 422,
  code: string,
  message: string,
): StepFailure => ({ ok: false, status, code, message });

// ---- Who may come in ----

const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((t) => typeof t === "string" && t.trim() !== "");
const unique = (list: readonly string[]) => [...new Set(list)];
// One list of a company-access step: the whole of it, or what comes and goes.
function readList(
  body: Record<string, unknown>,
  names: { whole: string; add: string; remove: string },
): string | Record<string, string[]> {
  const { whole, add, remove } = names;
  const lists: Record<string, string[]> = {};
  for (const name of [whole, add, remove]) {
    const list = body[name];
    if (list === undefined) continue;
    if (!isTexts(list)) return `${name} is a list of names or ids`;
    if (name !== whole && list.length === 0) return `${name} is empty`;
    lists[name] = unique(list);
  }
  if (lists[whole] && (lists[add] || lists[remove]))
    return `send ${whole}, or ${add} and ${remove}`;
  if (lists[add]?.some((x) => lists[remove]?.includes(x)))
    return `a name is in ${add} and in ${remove}`;
  return lists;
}
const onlyKeys = (body: object, keys: readonly string[]) =>
  Object.keys(body).length > 0 &&
  Object.keys(body).every((key) => keys.includes(key));

function readAccessSet(set: unknown): CompanyAccessSet | StepFailure {
  const keys = [
    "allowedGroups",
    "addGroups",
    "removeGroups",
    "ownersGroup",
    "autoMembers",
    "newMembers",
  ];
  if (!isObject(set) || !onlyKeys(set, keys))
    return invalid(`step.set takes one or more of ${keys.join(", ")}`);
  const { allowedGroups, ownersGroup, autoMembers, newMembers } = set;
  const everyone = allowedGroups === null;
  const groups = readList(everyone ? { ...set, allowedGroups: [] } : set, {
    whole: "allowedGroups",
    add: "addGroups",
    remove: "removeGroups",
  });
  if (typeof groups === "string") return invalid(`step.set: ${groups}`);
  const read: CompanyAccessSet = {
    ...groups,
    ...(everyone ? { allowedGroups: null } : {}),
  };
  if (ownersGroup !== undefined) {
    if (ownersGroup !== null && typeof ownersGroup !== "string")
      return invalid("step.set.ownersGroup is a group, or null for none");
    read.ownersGroup = ownersGroup?.trim() ? ownersGroup : null;
  }
  if (autoMembers !== undefined) {
    if (typeof autoMembers !== "boolean")
      return invalid("step.set.autoMembers is true or false");
    read.autoMembers = autoMembers;
  }
  if (newMembers !== undefined) {
    const inner = ["rooms", "addRooms", "removeRooms", "pack"];
    if (!isObject(newMembers) || !onlyKeys(newMembers, inner))
      return invalid(
        `step.set.newMembers takes one or more of ${inner.join(", ")}`,
      );
    const rooms = readList(newMembers, {
      whole: "rooms",
      add: "addRooms",
      remove: "removeRooms",
    });
    if (typeof rooms === "string")
      return invalid(`step.set.newMembers: ${rooms}`);
    read.newMembers = rooms;
    if ("pack" in newMembers) {
      // Null is full access, so a pack that does not parse is never read as it.
      const pack =
        newMembers.pack === null ? null : parseMemberPack(newMembers.pack);
      if (pack === null && newMembers.pack !== null)
        return refused(
          422,
          "invalid_pack",
          "step.set.newMembers.pack is {areas, agentCeiling}, or null for full access",
        );
      read.newMembers.pack = pack;
    }
  }
  return read;
}

const BLOCKERS: Record<
  EmailSignInBlockerWire | CompanySignInBlockerWire,
  string
> = {
  mail_not_set_up: "mail is not set up",
  public_url_needed: "external access with a Public URL is off",
  own_email_unconfirmed: "this member's own sign-in email is not confirmed",
  provider_needed: "company sign-in has no working provider",
  test_needed: "nobody tested the company sign-in",
  groups_needed: "nobody chose who can sign in",
};
const blocked = (code: keyof typeof BLOCKERS) =>
  refused(409, code, BLOCKERS[code]);
const unreadable = () =>
  refused(
    409,
    "records_unreadable",
    "the office cannot read its company sign-in files",
  );
const newValuesWait = () =>
  refused(
    409,
    "new_values_wait",
    "new values of the provider wait for an owner on the settings page",
  );

const notSetUp = () =>
  refused(409, "company_not_set_up", "company sign-in is not set up");

const bodyOnly = (pick: unknown, keys: readonly string[]) =>
  pick === undefined ||
  pick === null ||
  (isObject(pick) && Object.keys(pick).every((key) => keys.includes(key)));

function doneLine(step: S, target: string): LogMessage {
  switch (step.kind) {
    case "email-sign-in":
      return step.enabled
        ? msg("systemEntries.stepAsk.emailSignInOn")
        : msg("systemEntries.stepAsk.emailSignInOff");
    case "mail-settings":
      return msg("systemEntries.stepAsk.mailSettingsSet");
    case "mail-remove":
      return msg("systemEntries.stepAsk.mailRemoved");
    case "company-sign-in":
      return step.enabled
        ? msg("systemEntries.stepAsk.companySignInOn")
        : msg("systemEntries.stepAsk.companySignInOff");
    case "company-accounts-only":
      return step.on
        ? msg("systemEntries.stepAsk.companyOnlyOn")
        : msg("systemEntries.stepAsk.companyOnlyOff");
    case "company-access":
      return msg("systemEntries.stepAsk.companyAccessSet");
    case "company-account-remove":
      return msg("systemEntries.stepAsk.companyAccountRemoved", {
        member: target,
      });
    case "company-account-mark":
      return step.on
        ? msg("systemEntries.stepAsk.companyMarkOn", { member: target })
        : msg("systemEntries.stepAsk.companyMarkOff", { member: target });
  }
}

export function createSignInSteps(deps: StepAskDeps): StepFamily<S> {
  const nameOf = (step: S) =>
    "userId" in step ? (deps.runs?.member(step.userId)?.name ?? null) : null;

  // The page's own request, less the body: the authorization reads only it.
  function pageRoute(step: S): StepRoute | null {
    switch (step.kind) {
      case "email-sign-in":
        return { method: "PUT", path: "/api/email-sign-in" };
      case "mail-settings":
        return { method: "PUT", path: "/api/mail-settings" };
      case "mail-remove":
        return { method: "DELETE", path: "/api/mail-settings" };
      case "company-sign-in":
        return { method: "PUT", path: "/api/company-sign-in/enabled" };
      case "company-accounts-only":
        return { method: "PUT", path: "/api/company-sign-in/only-company" };
      case "company-access":
        return { method: "PUT", path: "/api/company-sign-in/access" };
      case "company-account-remove":
      case "company-account-mark": {
        const name = nameOf(step);
        if (name === null) return null;
        const path = `/api/users/${encodeURIComponent(name)}/company-account`;
        return step.kind === "company-account-remove"
          ? { method: "DELETE", path }
          : { method: step.on ? "PUT" : "DELETE", path: `${path}/mark` };
      }
    }
  }

  // Whether the files that this kind reads cannot be read. A turn-off reads the
  // settings alone, as its route: it stays possible with damaged records.
  const filesUnreadable = (step: CompanyStep, reads: SignInReads) =>
    reads.company() === "unreadable" ||
    (!(step.kind === "company-sign-in" && !step.enabled) &&
      reads.companyRecordsUnreadable());

  function reached(step: S): boolean {
    const reads = deps.runs?.signIn;
    if (!reads) return false;
    switch (step.kind) {
      case "email-sign-in":
        return reads.emailSignIn() === step.enabled;
      case "mail-settings": {
        const mail = reads.mail();
        return typeof mail === "object" && allSet(step.set, { ...mail });
      }
      // An unreadable file is not gone.
      case "mail-remove":
        return reads.mail() === "none";
    }
    if (!reads.companyOffered() || filesUnreadable(step, reads)) return false;
    const now = reads.company();
    if (now === "unreadable") return false;
    switch (step.kind) {
      case "company-sign-in":
        return now.enabled === step.enabled;
      case "company-accounts-only":
        return now.onlyCompany === step.on;
      // While new values wait, the groups of now are theirs.
      case "company-access": {
        if (now.draft || !now.access.chosen) return false;
        const next = mergedCompanyAccess(step.set, now.access);
        return !!next && sameCompanyAccess(next, now.access);
      }
      case "company-account-remove":
        return (
          nameOf(step) !== null && !reads.companyAccount(step.userId).connected
        );
      case "company-account-mark":
        return (
          nameOf(step) !== null &&
          reads.companyAccount(step.userId).marked === step.on
        );
    }
  }

  const mailRequest = (
    set: MailSettingsSet,
    mail: Exclude<ReturnType<SignInReads["mail"]>, string>,
  ): MailSmtpReq => {
    const { host, port, tls, user, from } = mail;
    // No preset: the page hides the port of a known provider, and Gmail's From,
    // and its next save would put them back.
    return { host, port, tls, user, from, ...set, preset: null };
  };

  // Why the step cannot run on the office of now. The routes do not refuse all
  // of it, as they serve an owner who sees the page: that part is checked at the
  // run too. What the route refuses itself, it answers there, to the owner alone
  // and with the names.
  function stateRefusal(
    step: S,
    memberUserId: string,
    runs: StepRunDeps,
    at: "create" | "run",
  ): StepFailure | null {
    const reads = runs.signIn;
    switch (step.kind) {
      case "email-sign-in": {
        const code =
          step.enabled && at === "create"
            ? reads.emailBlocker(memberUserId)
            : null;
        return code && blocked(code);
      }
      case "mail-settings": {
        const mail = reads.mail();
        if (mail === "relay")
          return refused(
            409,
            "mail_relay",
            "the office sends mail through the Isomux mail relay, which has none of these settings",
          );
        if (typeof mail === "string") return blocked("mail_not_set_up");
        // On this machine, another port can be a server that an agent runs: it
        // would get the password and every sign-in code. For any other server
        // the certificate is always checked and TLS is a must (mail-send.ts), so
        // port and tls cannot bring them to anyone else.
        if (
          mail.local &&
          (step.set.port !== undefined || step.set.tls !== undefined)
        )
          return refused(
            409,
            "mail_server_local",
            "the mail server is on this machine: only an owner changes its port and security, on the settings page",
          );
        const why = reads.mailRefusal(mailRequest(step.set, mail));
        return why === null ? null : refused(422, "invalid_request", why);
      }
      case "mail-remove":
        return null;
    }
    if (!reads.companyOffered()) return refused(404, "not_found", "not found");
    const now = reads.company();
    if (now === "unreadable" || filesUnreadable(step, reads))
      return unreadable();
    switch (step.kind) {
      case "company-sign-in":
        if (!step.enabled) return null;
        // The switch would make them the live provider, which no step does.
        if (now.draft) return newValuesWait();
        return at === "create" && now.blocker ? blocked(now.blocker) : null;
      case "company-accounts-only":
        if (at === "run") return null;
        if (!now.enabled)
          return refused(409, "not_on", "company sign-in is off");
        return step.on && reads.companyMembersWithoutAccount()
          ? refused(
              409,
              "members_without_account",
              "some members have no company account: each must connect one, or an owner lets them sign in without it",
            )
          : null;
      case "company-access": {
        if (now.draft) return newValuesWait();
        if (!now.provider) return notSetUp();
        // Else a step for one key would also choose "everyone".
        if (!now.access.chosen) return blocked("groups_needed");
        const { rooms = [], addRooms = [] } = step.set.newMembers ?? {};
        if (![...rooms, ...addRooms].every((id) => runs.roomOpen(id)))
          return unknownRoom();
        const next = mergedCompanyAccess(step.set, now.access);
        if (!next)
          return refused(
            409,
            "everyone_allowed",
            "everyone the provider lets in can sign in: there is no group to take away",
          );
        const why = reads.companyAccessRefusal(next);
        return why && refused(422, why.code, why.message);
      }
      case "company-account-remove":
      case "company-account-mark":
        return null;
    }
  }

  function complete(
    body: Record<string, unknown>,
    kind: S["kind"],
    _input: CompleteInput,
  ): { ok: true; step: AskStep } | StepFailure {
    const runs = deps.runs;
    if (!runs) return invalid("this office runs no action steps");
    switch (kind) {
      case "email-sign-in":
      case "company-sign-in":
        return typeof body.enabled === "boolean"
          ? { ok: true, step: { kind, enabled: body.enabled } }
          : invalid("step.enabled is true or false");
      case "company-accounts-only":
        return typeof body.on === "boolean"
          ? { ok: true, step: { kind, on: body.on } }
          : invalid("step.on is true or false");
      case "mail-remove":
        return { ok: true, step: { kind } };
      case "mail-settings": {
        const { set } = body;
        if (!isObject(set) || !onlyKeys(set, ["port", "tls", "from"]))
          return invalid(
            "step.set takes one or more of port, tls, from: the server, the account and the password are changed on the settings page",
          );
        const { port, tls, from } = set;
        if (port !== undefined && !Number.isInteger(port))
          return invalid("step.set.port is a number");
        if (tls !== undefined && !TLS_MODES.includes(tls as MailTls))
          return invalid(`step.set.tls is one of ${TLS_MODES.join(", ")}`);
        if (from !== undefined && typeof from !== "string")
          return invalid("step.set.from is an email address");
        return {
          ok: true,
          step: {
            kind,
            set: {
              ...(port === undefined ? {} : { port: port as number }),
              ...(tls === undefined ? {} : { tls: tls as MailTls }),
              // As the save stores it. A bad one goes on to the page's check.
              ...(from === undefined
                ? {}
                : { from: normalizeEmail(from) ?? from }),
            },
          },
        };
      }
      case "company-access": {
        const set = readAccessSet(body.set);
        return "ok" in set ? set : { ok: true, step: { kind, set } };
      }
      case "company-account-remove":
      case "company-account-mark": {
        if (typeof body.username !== "string" || body.username === "")
          return invalid("step.username is a member's username");
        const { on } = body;
        if (kind === "company-account-mark" && typeof on !== "boolean")
          return invalid("step.on is true or false");
        const userId = runs.memberIdByName(body.username);
        if (!userId) return unknownMember();
        return {
          ok: true,
          step:
            kind === "company-account-mark"
              ? { kind, userId, on: on as boolean }
              : { kind, userId },
        };
      }
    }
  }

  // The body that the page would send.
  function bodyOf(
    step: S,
    pick: unknown,
    runs: StepRunDeps,
  ): { body?: unknown } | StepFailure {
    const confirm = isObject(pick) ? pick.confirm : undefined;
    const confirmed = confirm === undefined ? {} : { confirm };
    switch (step.kind) {
      case "company-sign-in":
        return bodyOnly(pick, ["confirm"])
          ? { body: { enabled: step.enabled, ...confirmed } }
          : invalid("send nothing, or {confirm}");
      // `version`: of the values that the card showed. The route refuses the
      // change when they are others now.
      case "company-access": {
        const version = isObject(pick) ? pick.version : undefined;
        if (
          typeof version !== "string" ||
          !bodyOnly(pick, ["version", "confirm"])
        )
          return invalid(
            "send {version}, of the settings that the card shows, and confirm",
          );
        const now = runs.signIn.company();
        const next =
          now === "unreadable"
            ? null
            : mergedCompanyAccess(step.set, now.access);
        return next
          ? { body: { ...next, version, ...confirmed } }
          : unreadable();
      }
    }
    if (!bodyOnly(pick, [])) return invalid("this step takes no body");
    switch (step.kind) {
      case "email-sign-in":
        return { body: { enabled: step.enabled } };
      case "company-accounts-only":
        return { body: { on: step.on } };
      case "mail-settings": {
        const mail = runs.signIn.mail();
        return typeof mail === "string"
          ? blocked("mail_not_set_up")
          : { body: mailRequest(step.set, mail) };
      }
      default:
        return {};
    }
  }

  function routeOf(
    step: S,
    memberUserId: string,
    _callerSessionIdHash?: string,
    pick?: unknown,
  ): StepRun | null {
    const runs = deps.runs;
    if (!runs) return null;
    const route = pageRoute(step);
    if (!route) return unknownMember();
    // An owner who is a member by now hears the route's own refusal, and
    // nothing about the office.
    if (runs.authorizeAs(memberUserId, route))
      return { ok: true, routes: [route] };
    const why = stateRefusal(step, memberUserId, runs, "run");
    if (why) return why;
    const read = bodyOf(step, pick, runs);
    if ("ok" in read) return read;
    return { ok: true, routes: [{ ...route, ...read }] };
  }

  function actionRefusal(
    step: Extract<ActionStepRequest, S>,
    askingAgentId: string | undefined,
    memberUserId: string,
    runs: StepRunDeps,
  ): StepFailure | null {
    const route = pageRoute(step);
    if (!route) return unknownMember();
    if (runs.authorizeAs(memberUserId, route))
      return notAllowed("only an office owner can change this setting");
    if (step.kind === "company-access") {
      const { rooms, addRooms, removeRooms } = step.set.newMembers ?? {};
      const named = [rooms, addRooms, removeRooms].flatMap((l) => l ?? []);
      if (
        !named.every(
          (id) =>
            !!askingAgentId &&
            runs.roomOpen(id) &&
            runs.agentReachesRoom(askingAgentId, id),
        )
      )
        return unknownRoom();
    }
    // The core answers step_done: what would stop it does not matter then.
    return reached(step)
      ? null
      : stateRefusal(step, memberUserId, runs, "create");
  }

  return {
    complete,
    isDone: async (step) => reached(step),
    doneLine,
    targetName: (step) => nameOf(step) ?? "",
    routeOf,
    actionRefusal,
  };
}
