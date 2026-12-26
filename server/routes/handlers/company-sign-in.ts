// Company sign-in handlers (task ab6183d8): opIds companySignIn.{get,
// paused,set,setEnabled,startEmpty,test} and companyAccount.{get,connect,confirm,remove}.
// Human-only (invite:manage), checked by the route table. Every one answers
// 404 while the feature is hidden (shared/company-sign-in.ts), and 503
// while the files it needs cannot be read.

import {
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
import { callerLive, companyStep, connectCompanyAccount } from "../../auth.ts";
import {
  accountKeyOf,
  companyAccountsUnreadable,
  companyDamage,
  companyStanding,
  disconnectCompanyAccount,
  getCompanyAccount,
  makeCompanyRecords,
  saveCompanyAccount,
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
  testResultOf,
} from "../../company-sign-in/offers.ts";
import { startWithEmptyRecords } from "../../company-sign-in/start-empty.ts";
import { companySignInReady } from "../../../shared/company-sign-in.ts";
import {
  HOLD_AFTER_MS,
  decideConnect,
  entryOf,
  type ConnectRefusal,
} from "../../company-sign-in/rules.ts";
import {
  companyRedirectUri,
  companyRules,
  companySignInBlockers,
  companySignInLive,
  dropCompanyDraft,
  liveProvider,
  loadCompanySignIn,
  providerHash,
  saveCompanyDraft,
  setCompanySignInEnabled,
  toCompanyProviderWire,
  type SaveDraftResult,
} from "../../company-sign-in/settings.ts";

export interface CompanySignInDeps {
  userIdForUsername(username: string): string | null;
  // What is on and waits while this member is paused.
  waits(userId: string): CompanyPausedMemberWire["waits"];
  // The switch turned: the open pages hear it (SessionContext.companySignIn).
  switched(): void;
}

type Ctx = Parameters<RouteHandler>[0];

const unreadable = (detail?: { damaged: CompanyDamageWire }) =>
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

const DRAFT_MESSAGES: Record<
  Extract<SaveDraftResult, { ok: false }>["code"],
  string
> = {
  invalid_issuer: "Enter the issuer address of your provider, with https.",
  issuer_needs_tenant:
    "Enter the address with your tenant ID. With this one, any Microsoft account could sign in.",
  invalid_client_id: "Enter the client ID.",
  secret_needed: "Enter the client secret.",
  domain_needed: "Enter your company's Google Workspace domain.",
  invalid_request: "A value is too long.",
};
const BLOCKER_MESSAGES: Record<CompanySignInBlockerWire, string> = {
  public_url_needed: "Turn on external access with a Public URL first.",
  provider_needed: "Set up the provider first.",
  test_needed: "Test the sign-in first.",
};
const CONNECT_MESSAGES: Record<ConnectRefusal, string> = {
  session_ended: "Sign in again.",
  provider_changed: "The company sign-in settings changed. Try again.",
  not_allowed: "This account has no access to the office.",
  account_taken: "Another member has this account.",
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
      groups: identity.groups === "too-many" ? [] : [...identity.groups],
      connected: mine?.account === accountKeyOf(identity),
      offer: offer?.from === "test" ? offer.id : null,
    } satisfies CompanySignInTestWire;
  }

  function wire(ctx: Ctx): HandlerResult {
    const now = loadCompanySignIn();
    if (now === "unreadable" || companyAccountsUnreadable())
      return unreadable({ damaged: companyDamage() });
    const tested = now.draft ?? now.live;
    return ok({
      enabled: now.enabled,
      live: companySignInLive(),
      redirectUri: companyRedirectUri(),
      provider: toCompanyProviderWire(now.live),
      draft: toCompanyProviderWire(now.draft),
      blockers: companySignInBlockers(now),
      test: testWire(ctx, tested && providerHash(tested)),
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
      return unreadable();
    const started = await startCompanySignIn({
      purpose: { kind, session },
      returnPath,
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

  // Everything is read and written in this one step (rules.ts decideConnect).
  // Null: connected.
  function connect(ctx: Ctx, userId: string): HandlerResult | null {
    if (companyAccountsUnreadable()) return unreadable();
    const wanted = (ctx.body as { offer?: unknown } | null)?.offer;
    const offer = offerOf(sessionOf(ctx));
    if (!offer || offer.id !== wanted) return notOffered();
    const rules = companyRules();
    if (rules === "unreadable") return unreadable();
    const { identity, from, token } = offer;
    const account = accountKeyOf(identity);
    // An owner can turn the switch on between the test and the click: the
    // draft is then the live provider.
    const now = [
      providerFor("connect"),
      ...(from === "test" ? [providerFor("test")] : []),
    ].flatMap((provider) => (provider ? [providerHash(provider)] : []));
    const session = sessionOf(ctx);
    const decided = decideConnect({
      account,
      issuer: identity.issuer,
      entry: entryOf(identity.groups, rules),
      usedProviderHash: offer.providerHash,
      providerHash: now.includes(offer.providerHash)
        ? offer.providerHash
        : null,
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
    if (session) dropOffer(session);
    return null;
  }

  return {
    "companySignIn.get": shown(wire),

    "companySignIn.paused": shown(() => {
      if (companyAccountsUnreadable()) return unreadable();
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
      if (loadCompanySignIn() === "unreadable") return unreadable();
      const { body } = ctx;
      if (!body || typeof body !== "object" || Array.isArray(body))
        return fail(422, "invalid_request");
      if ("draft" in body) {
        if (body.draft !== null) return fail(422, "invalid_request");
        dropCompanyDraft();
        noteStandings();
        return wire(ctx);
      }
      const saved = saveCompanyDraft(body as CompanySignInReq);
      return saved.ok
        ? wire(ctx)
        : fail(422, saved.code, DRAFT_MESSAGES[saved.code]);
    }),

    "companySignIn.setEnabled": shown((ctx) => {
      const now = loadCompanySignIn();
      if (now === "unreadable") return unreadable();
      const enabled = (ctx.body as { enabled?: unknown } | null)?.enabled;
      if (typeof enabled !== "boolean") return fail(422, "invalid_request");
      const [blocker] = companySignInBlockers(now);
      if (enabled && blocker)
        return fail(409, blocker, BLOCKER_MESSAGES[blocker]);
      if (enabled) {
        if (companyAccountsUnreadable()) return unreadable();
        makeCompanyRecords();
      }
      setCompanySignInEnabled(enabled);
      noteStandings();
      if (enabled) checkNow();
      deps.switched();
      return wire(ctx);
    }),

    "companySignIn.startEmpty": shown(async (ctx) => {
      const { records, settings } = (ctx.body ?? {}) as Record<string, unknown>;
      const lost = { records: records === true, settings: settings === true };
      const { userId } = ctx.identity;
      if (!userId || (!lost.records && !lost.settings))
        return fail(422, "invalid_request");
      try {
        if (!(await companyStep(() => startWithEmptyRecords(lost, userId))))
          return fail(
            409,
            "changed",
            "The damage is not the same any more. Look again.",
          );
      } catch {
        // No error text: it can name a file.
        console.error("[company-sign-in] empty records could not be saved");
        return fail(500, "not_saved", "The office could not save this.");
      }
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
      if (companyAccountsUnreadable()) return unreadable();
      const account = getCompanyAccount(id);
      const connected = !!account?.account;
      const offer = id === ctx.identity.userId ? offerOf(sessionOf(ctx)) : null;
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
              }
            : null,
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
      if (companyAccountsUnreadable()) return unreadable();
      disconnectCompanyAccount(id);
      return noContent();
    }),
  };
}
