// Company sign-in handlers (task ab6183d8): opIds companySignIn.{get,
// paused,set,setAccess,setEnabled,setOnlyCompany,startEmpty,test} and
// companyAccount.{get,connect,confirm,remove,mark,unmark}.
// Human-only (invite:manage), checked by the route table. Every one answers
// 404 while the feature is hidden (shared/company-sign-in.ts), and 503
// while the files it needs cannot be read.

import {
  authorizeAtWrite,
  fail,
  noContent,
  ok,
  type HandlerResult,
  type RouteHandler,
} from "../executor.ts";
import type {
  CompanyAccountRes,
  CompanyCheckFailure,
  CompanyDamageWire,
  CompanyFailingWire,
  CompanyPausedMemberWire,
  CompanyPausedRes,
  CompanySignInBlockerWire,
  CompanySignInReq,
  CompanySignInStartRes,
  CompanySignInTestWire,
  CompanySignInWire,
} from "../../../shared/contract-shapes.ts";
import {
  callerLive,
  companyStep,
  connectCompanyAccount,
  type EndRefused,
} from "../../auth.ts";
import {
  accountKeyOf,
  companyAccountsUnreadable,
  companyAllows,
  companyDamage,
  companyStanding,
  disconnectCompanyAccount,
  getCompanyAccount,
  makeCompanyRecords,
  markCompanyMember,
  saveCompanyAccount,
  takeCompanyMark,
  whoHolds,
} from "../../company-sign-in/accounts.ts";
import {
  checkNow,
  failingChecks,
  noteStandings,
} from "../../company-sign-in/check.ts";
import {
  onHoldWithSwitchOn,
  pausedMembers,
} from "../../company-sign-in/paused.ts";
import { accessChange, wasShown } from "../../company-sign-in/access-change.ts";
import { isJson } from "../../company-sign-in/files.ts";
import {
  isRoleByGroup,
  keptOwner,
  losesOwnerRole,
} from "../../company-sign-in/group-roles.ts";
import { noteGroups } from "../../company-sign-in/known-groups.ts";
import {
  markedMembers,
  membersWithoutAccount,
} from "../../company-sign-in/marks.ts";
import type { CompanyIdentity } from "../../company-sign-in/provider.ts";
import { getUserById } from "../../users.ts";
import {
  COMPANY_ACCOUNT_PAGE,
  COMPANY_SETTINGS_PAGE,
  providerFor,
  startCompanySignIn,
} from "../../company-sign-in/http.ts";
import {
  dropOffer,
  offerOf,
  type Offer,
  testResultOf,
} from "../../company-sign-in/offers.ts";
import { enterpriseHint } from "../../company-sign-in/seats.ts";
import { startWithEmptyRecords } from "../../company-sign-in/start-empty.ts";
import { companySignInReady } from "../../../shared/company-sign-in.ts";
import { isIsomuxApp } from "../../../shared/in-app-view.ts";
import {
  HOLD_AFTER_MS,
  decideConnect,
  entryOf,
  type CompanyRules,
  type ConnectRefusal,
} from "../../company-sign-in/rules.ts";
import {
  companyAccessWire,
  companyRedirectUri,
  companyRules,
  companySignInBlockers,
  companySignInLive,
  dropCompanyDraft,
  liveProvider,
  liveRulesWith,
  loadCompanySignIn,
  nextProvider,
  providerHash,
  readCompanyAccess,
  rulesFor,
  saveCompanyAccess,
  saveCompanyDraft,
  setCompanySignInEnabled,
  setOnlyCompany,
  toCompanyProviderWire,
  type AccessRefusal,
  type SaveDraftResult,
} from "../../company-sign-in/settings.ts";

export interface CompanySignInDeps {
  userIdForUsername(username: string): string | null;
  // What is on and waits while this member is paused.
  waits(userId: string): CompanyPausedMemberWire["waits"];
  // The ids of the rooms that a member can be given.
  rooms(): string[];
  // The switch turned, or the groups changed: the open pages hear it
  // (settings.ts companyContextFor).
  switched(): void;
  // A draft was saved or dropped. As `switched`, it may do a step ask.
  draftChanged(): void;
}

type Ctx = Parameters<RouteHandler>[0];

export const recordsUnreadable = (detail?: { damaged: CompanyDamageWire }) =>
  fail(
    503,
    "records_unreadable",
    "The office cannot read its company sign-in files.",
    detail,
  );

const notOffered = () =>
  fail(
    409,
    "not_offered",
    "This account no longer waits here. Connect it again.",
  );

const notSaved = () =>
  fail(500, "not_saved", "The office could not save this.");
// One step under the auth mutex, which asks again who clicked: it can have
// waited. Null: done. A write that throws changed nothing.
async function savedStep(
  ctx: Ctx,
  step: (endRefused: EndRefused) => HandlerResult | null,
): Promise<HandlerResult | null> {
  const atWrite = authorizeAtWrite(ctx);
  try {
    return await companyStep((endRefused) =>
      atWrite.stillAllowed() ? step(endRefused) : atWrite.refusal(),
    );
  } catch {
    // No error text: it can name a file.
    console.error("[company-sign-in] a change could not be saved");
    return notSaved();
  }
}

const DRAFT_MESSAGES: Record<
  Extract<SaveDraftResult, { ok: false }>["code"],
  string
> = {
  invalid_issuer: "Enter the issuer address of your provider, with https.",
  issuer_needs_tenant:
    "Enter the address with your tenant ID. With this one, any Microsoft account could sign in.",
  invalid_client_id: "Enter the client ID.",
  secret_needed: "Enter the client secret.",
  domain_needed: "Google Workspace does not work with Isomux yet.",
  invalid_secret_end: "Enter the full date, with a year from 2000 to 2100.",
  invalid_request: "A value is too long.",
};
const BLOCKER_MESSAGES: Record<CompanySignInBlockerWire, string> = {
  public_url_needed: "Turn on external access with a Public URL first.",
  provider_needed: "Set up the provider first.",
  test_needed: "Test the sign-in first.",
  groups_needed: "Choose who can sign in first.",
};
const ACCESS_MESSAGES: Record<AccessRefusal, string> = {
  groups_needed: "Add at least one group, or let everyone in.",
  groups_not_supported: "Groups of Google Workspace are not supported yet.",
  invalid_rooms: "One of these rooms does not exist any more.",
  invalid_pack: "Choose the access of a new member.",
  invalid_request: "A value is missing or too long.",
};
const CONNECT_MESSAGES: Record<ConnectRefusal, string> = {
  session_ended: "Sign in again.",
  provider_changed: "The company sign-in settings changed. Try again.",
  not_allowed: "This account has no access to the office.",
  account_taken: "Another member has this account.",
  account_removed:
    "This account belonged to a member whom an owner removed. Sign in with it on the sign-in page, then an owner decides.",
  member_has_account:
    "You have a company account already. An owner can disconnect it.",
};

const isEarlier = (issuer: string | null): boolean => {
  const live = liveProvider();
  return live !== null && live.issuer !== issuer;
};

const sessionOf = (ctx: Ctx): string | null => ctx.callerSessionIdHash ?? null;

// The gravest failure names the others too: first what stops every check, then
// what an owner can mend.
const GRAVEST: readonly CompanyCheckFailure[] = [
  "no_provider",
  "bad_client",
  "bad_issuer",
  "provider_error",
  "bad_token",
  "unreachable",
  "earlier_client",
];
function failingWire(): CompanyFailingWire | null {
  const failing = failingChecks();
  if (failing.length === 0) return null;
  const place = (reason: CompanyCheckFailure) =>
    (GRAVEST.indexOf(reason) + 100) % 100;
  const [{ reason, detail }] = [...failing].sort(
    (a, b) => place(a.reason) - place(b.reason),
  );
  const open = failing.filter((f) => companyStanding(f.userId) === "open");
  return {
    reason,
    detail,
    members: failing.length,
    since: Math.min(...failing.map((f) => f.since)),
    pausesAt:
      open.length > 0
        ? Math.min(...open.map((f) => f.lastGoodAt)) + HOLD_AFTER_MS
        : null,
  };
}

export function companySignInHandlers(
  deps: CompanySignInDeps,
): Record<string, RouteHandler> {
  const shown =
    (handler: (ctx: Ctx) => HandlerResult | Promise<HandlerResult>) =>
    (ctx: Ctx) =>
      companySignInReady() ? handler(ctx) : fail(404, "not_found");

  // ---- The office's settings ----

  // By the groups of the provider that was tested, as they are saved now.
  function entryWire({ groups }: CompanyIdentity) {
    const now = loadCompanySignIn();
    const rules = now === "unreadable" ? now : rulesFor(nextProvider(now));
    if (rules === "unreadable" || !companyAccessWire([]).chosen) return null;
    const entry = entryOf(groups, rules);
    if (!entry.ok) return entry.reason;
    return entry.inOwnersGroup ? "owner" : "member";
  }

  // The 409 while the request does not bring back what the change does to the
  // members; null: nothing to ask.
  function unconfirmed(
    ctx: Ctx,
    before: CompanyRules | null,
    next: CompanyRules | null,
  ): HandlerResult | null {
    const callerId = ctx.identity.userId ?? "";
    const changes = next && accessChange({ before, next, callerId });
    const { confirm } = (ctx.body ?? {}) as { confirm?: unknown };
    if (!changes || wasShown(changes, confirm)) return null;
    return fail(
      409,
      "changes_access",
      "This changes who can use the office. Confirm it first.",
      { changes },
    );
  }

  function testWire(ctx: Ctx, hashNow: string | null) {
    const session = sessionOf(ctx);
    const result = testResultOf(session);
    // What a test of other values found says nothing about these.
    if (!result || result.providerHash !== hashNow) return null;
    const { at } = result;
    if (!result.ok) {
      const { reason, detail } = result;
      return { ok: false, at, reason, detail } satisfies CompanySignInTestWire;
    }
    const { identity } = result;
    const mine = ctx.identity.userId
      ? getCompanyAccount(ctx.identity.userId)
      : null;
    const offer = offerOf(session);
    return {
      ok: true,
      at,
      name: identity.name,
      email: identity.email,
      emailVerified: identity.emailVerified,
      groups:
        identity.groups === "too-many" ? "too-many" : [...identity.groups],
      entry: entryWire(identity),
      connected: mine?.account === accountKeyOf(identity),
      offer: offer?.from === "test" ? offer.id : null,
    } satisfies CompanySignInTestWire;
  }

  function wire(ctx: Ctx): HandlerResult {
    const now = loadCompanySignIn();
    if (now === "unreadable" || companyAccountsUnreadable())
      return recordsUnreadable({ damaged: companyDamage() });
    const tested = nextProvider(now);
    return ok({
      enabled: now.enabled,
      live: companySignInLive(),
      redirectUri: companyRedirectUri(),
      provider: toCompanyProviderWire(now.live),
      draft: toCompanyProviderWire(now.draft),
      blockers: companySignInBlockers(now),
      test: testWire(ctx, tested && providerHash(tested)),
      access: companyAccessWire(deps.rooms()),
      onlyCompany: now.onlyCompany,
      withoutAccount: membersWithoutAccount(),
      marked: markedMembers(),
      keptOwner: getUserById(keptOwner() ?? "")?.name ?? null,
      enterpriseHint: enterpriseHint(),
      onHold: onHoldWithSwitchOn(ctx.identity.userId ?? null),
      failing: failingWire(),
    } satisfies CompanySignInWire);
  }

  // The address the browser opens, with the pending cookie.
  async function start(
    kind: "connect" | "test",
    ctx: Ctx,
    returnPath: string,
  ): Promise<HandlerResult> {
    const session = sessionOf(ctx);
    if (!session) return fail(401, "unauthenticated", "unauthenticated");
    if (loadCompanySignIn() === "unreadable" || companyAccountsUnreadable())
      return recordsUnreadable();
    const started = await startCompanySignIn({
      purpose: { kind, session },
      returnPath,
      app: isIsomuxApp(ctx.req.headers.get("user-agent")),
    });
    if (started.ok)
      return {
        kind: "response",
        response: Response.json(
          { url: started.url } satisfies CompanySignInStartRes,
          { headers: { "Set-Cookie": started.setCookie } },
        ),
      };
    if (started.reason === "not_set_up")
      return fail(409, "not_set_up", "Company sign-in is not set up.");
    return started.reason === "unreachable"
      ? fail(502, "unreachable", "The provider does not answer.")
      : fail(
          502,
          "bad_issuer",
          "This address is not the issuer address of a provider.",
        );
  }

  // ---- A member's account ----

  // The member of the path. Connect and confirm are for the caller alone: an
  // owner connects nobody else.
  function member(ctx: Ctx, only: "anyone" | "caller") {
    const id = deps.userIdForUsername(ctx.params.username ?? "");
    if (!id) return { refusal: fail(404, "not_found") };
    if (only === "caller" && id !== ctx.identity.userId)
      return {
        refusal: fail(
          403,
          "forbidden",
          "Only the member can connect a company account.",
        ),
      };
    return { id };
  }

  // The provider that made the offer, while the office uses it. An owner can
  // turn the switch on between a test and the click: the draft is then the live
  // provider.
  const providerOf = ({ from, providerHash: hash }: Offer) =>
    [providerFor("connect"), from === "test" ? providerFor("test") : null].find(
      (p) => p && providerHash(p) === hash,
    ) ?? null;

  // By the same rules as the click.
  function losesOwner(userId: string, offer: Offer): boolean {
    const used = providerOf(offer);
    const rules = rulesFor(used);
    return (
      !!used &&
      rules !== "unreadable" &&
      losesOwnerRole(userId, offer.identity.groups, rules)
    );
  }

  // Everything is read and written in this one step (rules.ts decideConnect).
  // Null: connected.
  function connect(ctx: Ctx, userId: string): HandlerResult | null {
    if (companyAccountsUnreadable()) return recordsUnreadable();
    const wanted = (ctx.body as { offer?: unknown } | null)?.offer;
    const offer = offerOf(sessionOf(ctx));
    if (!offer || offer.id !== wanted) return notOffered();
    const { identity, token } = offer;
    const account = accountKeyOf(identity);
    const used = providerOf(offer);
    const rules = rulesFor(used);
    if (rules === "unreadable") return recordsUnreadable();
    const session = sessionOf(ctx);
    const decided = decideConnect({
      account,
      issuer: identity.issuer,
      entry: entryOf(identity.groups, rules),
      usedProviderHash: offer.providerHash,
      providerHash: used ? offer.providerHash : null,
      who: whoHolds(identity),
      sessionMember: callerLive(userId, session) ? userId : null,
      record: getCompanyAccount(userId) ?? undefined,
    });
    if (!decided.ok) {
      const { reason } = decided;
      return reason === "session_ended"
        ? fail(401, "unauthenticated", "unauthenticated")
        : fail(409, reason, CONNECT_MESSAGES[reason]);
    }
    // Disconnected since: the token that the office held is gone.
    if (!token && getCompanyAccount(userId)?.account !== account)
      return notOffered();
    saveCompanyAccount(userId, identity, token, offer.at);
    noteGroups(account, rules.groupsKey, identity.groups);
    if (session) dropOffer(session);
    return null;
  }

  // `change` runs in the auth mutex, and is false when it could not be saved.
  async function changeMark(
    ctx: Ctx,
    change: (userId: string, endRefused: EndRefused) => boolean,
  ): Promise<HandlerResult> {
    const { id, refusal } = member(ctx, "anyone");
    if (refusal) return refusal;
    const refused = await savedStep(ctx, (endRefused) => {
      if (companyAccountsUnreadable()) return recordsUnreadable();
      if (!getUserById(id)) return fail(404, "not_found");
      return change(id, endRefused) ? null : notSaved();
    });
    return refused ?? noContent();
  }

  return {
    "companySignIn.get": shown(wire),

    "companySignIn.paused": shown(() => {
      if (companyAccountsUnreadable()) return recordsUnreadable();
      const members = pausedMembers().flatMap((paused) => {
        const user = getUserById(paused.userId);
        if (!user) return [];
        const { standing, since, cause, detail } = paused;
        return {
          username: user.name,
          owner: user.role === "owner",
          refused: standing === "refused",
          since,
          cause,
          detail,
          waits: deps.waits(user.id),
        };
      });
      return ok({ members } satisfies CompanyPausedRes);
    }),

    "companySignIn.set": shown((ctx) => {
      if (loadCompanySignIn() === "unreadable") return recordsUnreadable();
      const { body } = ctx;
      if (!body || typeof body !== "object" || Array.isArray(body))
        return fail(422, "invalid_request");
      if ("draft" in body) {
        if (body.draft !== null) return fail(422, "invalid_request");
        dropCompanyDraft();
        noteStandings();
        deps.draftChanged();
        return wire(ctx);
      }
      const saved = saveCompanyDraft(body as CompanySignInReq);
      if (saved.ok) deps.draftChanged();
      return saved.ok
        ? wire(ctx)
        : fail(422, saved.code, DRAFT_MESSAGES[saved.code]);
    }),

    "companySignIn.setAccess": shown((ctx) => {
      const now = loadCompanySignIn();
      if (now === "unreadable" || companyAccountsUnreadable())
        return recordsUnreadable();
      const { body } = ctx;
      if (!isJson(body) || typeof body.version !== "string")
        return fail(422, "invalid_request");
      if (!nextProvider(now))
        return fail(409, "provider_needed", BLOCKER_MESSAGES.provider_needed);
      const rooms = deps.rooms();
      if (body.version !== companyAccessWire(rooms).version)
        return fail(
          409,
          "changed",
          "These settings changed since this page opened them.",
        );
      const read = readCompanyAccess(body, rooms);
      if (!read.ok) return fail(422, read.code, ACCESS_MESSAGES[read.code]);
      const before = companyRules();
      const asked = unconfirmed(
        ctx,
        before === "unreadable" ? null : before,
        liveRulesWith(read.access),
      );
      if (asked) return asked;
      saveCompanyAccess(read.access);
      deps.switched();
      return wire(ctx);
    }),

    "companySignIn.setEnabled": shown((ctx) => {
      const now = loadCompanySignIn();
      if (now === "unreadable") return recordsUnreadable();
      const enabled = (ctx.body as { enabled?: unknown } | null)?.enabled;
      if (typeof enabled !== "boolean") return fail(422, "invalid_request");
      const [blocker] = companySignInBlockers(now);
      if (enabled && blocker)
        return fail(409, blocker, BLOCKER_MESSAGES[blocker]);
      if (enabled) {
        if (companyAccountsUnreadable()) return recordsUnreadable();
        const live = companyRules();
        const next = rulesFor(nextProvider(now));
        if (live === "unreadable" || next === "unreadable")
          return recordsUnreadable();
        // New values with the live groups bring no other groups.
        const same = live.on && live.groupsKey === next.groupsKey;
        const asked = same
          ? null
          : unconfirmed(ctx, null, { ...next, on: true });
        if (asked) return asked;
        makeCompanyRecords();
      }
      setCompanySignInEnabled(enabled);
      noteStandings();
      if (enabled) checkNow();
      deps.switched();
      return wire(ctx);
    }),

    "companySignIn.setOnlyCompany": shown(async (ctx) => {
      const on = (ctx.body as { on?: unknown } | null)?.on;
      if (typeof on !== "boolean") return fail(422, "invalid_request");
      const refused = await savedStep(ctx, () => {
        const now = loadCompanySignIn();
        if (now === "unreadable" || companyAccountsUnreadable())
          return recordsUnreadable();
        if (!now.enabled)
          return fail(409, "not_on", "Turn on company sign-in first.");
        const members = on
          ? membersWithoutAccount().map(({ username }) => username)
          : [];
        if (members.length > 0)
          return fail(
            409,
            "members_without_account",
            "Some members have no company account. Each must connect one, or you let them sign in without it.",
            { members },
          );
        if (on !== now.onlyCompany) setOnlyCompany(on);
        return null;
      });
      if (refused) return refused;
      deps.switched();
      return wire(ctx);
    }),

    "companySignIn.startEmpty": shown(async (ctx) => {
      const { records, settings } = (ctx.body ?? {}) as Record<string, unknown>;
      const lost = { records: records === true, settings: settings === true };
      const { userId } = ctx.identity;
      if (!userId || (!lost.records && !lost.settings))
        return fail(422, "invalid_request");
      const refused = await savedStep(ctx, () =>
        startWithEmptyRecords(lost, userId)
          ? null
          : fail(
              409,
              "changed",
              "The damage is not the same any more. Look again.",
            ),
      );
      if (refused) return refused;
      checkNow();
      deps.switched();
      return wire(ctx);
    }),

    "companySignIn.test": shown((ctx) =>
      start("test", ctx, COMPANY_SETTINGS_PAGE),
    ),

    "companyAccount.get": shown((ctx) => {
      const { id, refusal } = member(ctx, "anyone");
      if (refusal) return refusal;
      if (companyAccountsUnreadable()) return recordsUnreadable();
      const account = getCompanyAccount(id);
      const connected = !!account?.account;
      const offer = id === ctx.identity.userId ? offerOf(sessionOf(ctx)) : null;
      const rules = companyRules();
      return ok({
        available: companySignInLive(),
        connected,
        email: connected ? account.email : null,
        connectedAt: connected ? account.connectedAt : null,
        earlier: connected && isEarlier(account.issuer),
        offered:
          offer?.from === "connect"
            ? {
                id: offer.id,
                name: offer.identity.name,
                email: offer.identity.email,
                losesOwner: losesOwner(id, offer),
              }
            : null,
        marked: account?.exempt ? { refused: account.refused } : null,
        refused: companyStanding(id) === "refused",
        linksOff: !companyAllows(id, "sign-in-link"),
        onlyCompany: rules !== "unreadable" && rules.onlyCompany,
        roleByGroup: isRoleByGroup(id),
      } satisfies CompanyAccountRes);
    }),

    "companyAccount.connect": shown((ctx) => {
      const { refusal } = member(ctx, "caller");
      return refusal ?? start("connect", ctx, COMPANY_ACCOUNT_PAGE);
    }),

    "companyAccount.confirm": shown(async (ctx) => {
      const { id, refusal } = member(ctx, "caller");
      if (refusal) return refusal;
      const refused = await connectCompanyAccount(id, () => connect(ctx, id));
      return refused ?? noContent();
    }),

    "companyAccount.remove": shown((ctx) => {
      const { id, refusal } = member(ctx, "anyone");
      if (refusal) return refusal;
      if (companyAccountsUnreadable()) return recordsUnreadable();
      disconnectCompanyAccount(id);
      return noContent();
    }),

    "companyAccount.mark": shown((ctx) =>
      changeMark(ctx, (id, endRefused) => {
        if (getCompanyAccount(id)?.exempt) return true;
        // As before a sign-in: what the refusal ended would open with them.
        if (companyStanding(id) === "refused" && !endRefused(id)) return false;
        markCompanyMember(id);
        return true;
      }),
    ),

    "companyAccount.unmark": shown((ctx) =>
      changeMark(ctx, (id, endRefused) => {
        takeCompanyMark(id);
        // The next turn of the check saves what this could not.
        if (companyStanding(id) === "refused") endRefused(id);
        return true;
      }),
    ),
  };
}
