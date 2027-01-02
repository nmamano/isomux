// The supervisor: one mailbox per member, one check every few minutes.
//
// A check belongs to the connection it began with. A disconnect, a pause, a
// new sign-in and the member's removal end that connection, and the check
// looks again after each answer of Google and before each delivery and each
// write. The next check is planned when the last one ended.

import { createHash } from "node:crypto";
import {
  GMAIL_APP,
  GMAIL_LOG_SENDER_MAX,
  GMAIL_LOG_SUBJECT_MAX,
  gmailAllows,
  gmailSignInModes,
  type GmailDeadReason,
  type GmailKeyType,
  type GmailLabel,
  type GmailReplyMode,
  type GmailRoute,
  type GmailRouteProblem,
  type GmailSignInError,
  type GmailSignInReq,
  type GmailSignInRes,
  type GmailState,
  type GmailStatus,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import type { GmailDraftArgs, GmailReplyArgs } from "../../shared/types.ts";
import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import type { GapReason } from "../../shared/message-log.ts";
import type {
  GapLog,
  InboundLog,
  MessageNote,
} from "../messaging/message-log.ts";
import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { buildGmailBlocks, cleanEmailText } from "./block.ts";
import {
  GMAIL_SCOPE,
  GMAIL_DRAFT_SCOPE,
  GMAIL_SEND_SCOPE,
  GOOGLE_AUTH_URL,
  GoogleError,
  type GmailEmail,
  type GmailHit,
  type GmailDraftEnd,
  type GmailReplyEnd,
  type GmailReplyTo,
  type GmailThread,
  type GoogleApi,
  type GoogleErrorKind,
  type GoogleKey,
  type GoogleTokens,
} from "./google.ts";
import {
  checkQuery,
  newHits,
  primaryProbe,
  routeFor,
  tabToProbe,
} from "./search.ts";
import {
  listGmailMembers,
  readAccount,
  readPosition,
  removeGmailMember,
  writeAccount,
  writePosition,
  type GmailPosition,
  type StoredGmailAccount,
} from "./store.ts";

export const GMAIL_CHECK_MS = 5 * 60_000;
// Near the day's limit: from GMAIL_SLOW_FROM requests on.
export const GMAIL_SLOW_CHECK_MS = 15 * 60_000;
export const GMAIL_SLOW_FROM = 4_000;
export const GMAIL_DAY_REQUESTS = 5_000;
// After a limit for a minute.
export const GMAIL_MINUTE_WAIT_MS = 60_000;
// How far a search reaches back before the last good check.
export const GMAIL_OVERLAP_MS = 10 * 60_000;
// no_contact: this long without a good check, and never less than two checks
// and this margin.
export const GMAIL_NO_CONTACT_MS = 15 * 60_000;
export const GMAIL_NO_CONTACT_MARGIN_MS = 5 * 60_000;
export const GMAIL_NO_CONTACT_PAGE_MS = 60 * 60_000;
// After a break.
export const GMAIL_CATCH_UP_MS = 3 * 24 * 60 * 60_000;
export const GMAIL_CATCH_UP_EMAILS = 200;
export const GMAIL_TABS_MS = 24 * 60 * 60_000;
export const GMAIL_LABELS_MS = 60 * 60_000;
export const GMAIL_SIGN_IN_MS = 10 * 60_000;

export interface GmailClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface GmailSupervisorDeps {
  stateRoot: string;
  clock: GmailClock;
  google: GoogleApi;
  // The office's public origin; null without an https address.
  publicOrigin(): string | null;
  randomToken(): string;
  routes: {
    rows(userId: string): GmailRoute[];
    check(
      userId: string,
      route: GmailRoute,
    ): GmailRouteProblem | null | PolicyFailure;
    labelsNow(userId: string, labels: readonly GmailLabel[] | null): void;
    // Sets the route to this mode when it is still there and live.
    allowReplies(userId: string, routeId: string, mode: GmailWriteMode): void;
  };
  log?(userId: string): InboundLog<GmailRoute> & GapLog<GmailRoute>;
  // Queues one block to the route's agent; false when the agent refused it.
  deliver(
    userId: string,
    route: GmailRoute,
    text: string,
    notes: MessageNote[],
  ): boolean;
  // Takes the member's Gmail deliveries that wait out of every queue, and
  // deletes the member's Gmail rows of the log.
  forget(userId: string): void;
  paused(userId: string): boolean;
  // Throws MemberClosedError for a member who is being removed.
  assertMemberOpen(userId: string): void;
  memberName?(userId: string): string;
  emitStatus?(userId: string, status: GmailStatus | null): void;
  onError?(userId: string, error: unknown): void;
  pager?: {
    raise(userId: string, key: string, title: string, body: string): void;
  };
}

export type GmailSignInResult =
  { ok: true; status: GmailStatus } | { ok: false; error: GmailSignInError };

export interface GmailSupervisor {
  boot(): void;
  // Null with no mailbox.
  status(userId: string): GmailStatus | null;
  // The return address for a key, for the setup form. Null for a web key in an
  // office with no https address.
  redirectUri(keyType: GmailKeyType): string | null;
  // Starts a sign-in; nothing is stored. Fails without a stored key when the
  // request has none, without an https address for a web key, and while company
  // sign-in pauses the member.
  signIn(
    userId: string,
    req: GmailSignInReq,
  ):
    | { ok: true; res: GmailSignInRes }
    | { ok: false; error: "no_key" | "no_https" | "paused" };
  // The address that Google sent the browser to. The sign-in is the member's
  // own, used once. It replaces the mailbox only when all went well.
  finish(userId: string, query: URLSearchParams): Promise<GmailSignInResult>;
  labels(userId: string): Promise<GmailLabel[]>;
  // One email as it is at Google now, for a pass-on. "no_contact": no mailbox
  // that works, a pause, a limit of Google, or no answer.
  email(
    userId: string,
    id: string,
  ): Promise<GmailEmail | "gone" | "no_contact">;
  // The address that the email names for answers. "gone" and "no_contact" as
  // for email().
  replyToOf(
    userId: string,
    id: string,
  ): Promise<GmailReplyTo | "gone" | "no_contact">;
  // Ready to send, or to make a draft, now: the mailbox works, Google gave the
  // permission of this mode, and there is an access token that is good for the
  // call. The caller then makes its last checks and calls with no wait in
  // between. "no_permission": also when Google ended the sign-in.
  sender(
    userId: string,
    mode: GmailWriteMode,
  ): Promise<GmailSender | "no_contact" | "no_permission">;
  // A draft that waits in this conversation, the member's own too, or null.
  // "no_contact" as for email(), also for an answer that cannot be read.
  draftIn(
    userId: string,
    threadId: string,
  ): Promise<{ url?: string } | null | "no_contact">;
  // The moment of the connection, which a sign-in of the same mailbox keeps.
  // Null with no mailbox.
  connectedAt(userId: string): number | null;
  // Deletes the key, the routes, the position and the log rows at once, then
  // ends the sign-in at Google; a failure there is only reported.
  disconnect(userId: string): void;
  pause(userId: string): void;
  resume(userId: string): void;
  shutdown(): Promise<void>;
}

export interface GmailSender {
  // One call. Never rejects. What Google answered counts also when the
  // connection ended meanwhile. After a refused token the next sender has a new
  // one.
  send(
    args: GmailReplyArgs,
    opts: { language: string; answer?: { state: string; choice: string } },
  ): Promise<GmailReplyEnd>;
  makeDraft(args: GmailDraftArgs): Promise<GmailDraftEnd>;
}

// The return address of a Desktop key. Nothing answers there: the member
// copies the address that their browser stops on.
const DESKTOP_REDIRECT = "http://127.0.0.1:47831/";
const PAGE_SIZE = 50;
// A look for a draft goes through the newest 100. Google counts each page as 10
// requests of the day.
const DRAFT_PAGES = 2;
const LIST_DRAFTS_REQUESTS = 10;
// The newest emails of a thread that a search gives.
const THREAD_HITS = 5;
// An access token is renewed this long before its end.
const TOKEN_MARGIN_MS = 60_000;
const SEARCH_REQUESTS = 10;
// The log's place of an email: an email has one row, whatever its route.
export const GMAIL_PLACE = "mail";

const DEAD_TEXT: Record<GmailDeadReason, string> = {
  signed_out:
    "Google ended the sign-in. Your agents get no email until you sign in again in Integrations › Messages.",
  key_deleted:
    "Your Google key does not exist any more. Your agents get no email until you add a new key in Integrations › Messages.",
  admin_policy:
    "Your company's Google admin does not allow this access. Your agents get no email until the admin allows the key and you sign in again in Integrations › Messages.",
};

// The connection that a check belongs to has ended.
class Ended extends Error {}

const DEAD_KINDS: readonly GoogleErrorKind[] = [
  "signed_out",
  "key_deleted",
  "admin_policy",
] satisfies GmailDeadReason[];
const isDeadKind = (kind: GoogleErrorKind): kind is GmailDeadReason =>
  DEAD_KINDS.includes(kind);

const PACIFIC_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
// The day of Google's limits, YYYY-MM-DD.
const pacificDay = (at: number) => PACIFIC_DAY.format(at);

// The next midnight in Pacific time. Each of its days begins at a whole hour.
function pacificMidnight(now: number): number {
  const hour = 60 * 60_000;
  const today = pacificDay(now);
  let at = Math.floor(now / hour) * hour + hour;
  while (pacificDay(at) === today) at += hour;
  return at;
}

// The office's day, YYYY-MM-DD.
function officeDay(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const SCOPE_OF: Record<GmailWriteMode, string> = {
  draft: GMAIL_DRAFT_SCOPE,
  ask: GMAIL_SEND_SCOPE,
};
const permissions = ({ scopes }: StoredGmailAccount) => ({
  canSend: scopes?.includes(SCOPE_OF.ask) === true,
  canDraft: scopes?.includes(SCOPE_OF.draft) === true,
});
const allows = (account: StoredGmailAccount, mode: GmailReplyMode) =>
  gmailAllows(permissions(account), mode);

// The number of the key's Google project, in front of the client id.
const projectOf = (clientId: string) => clientId.split("-")[0];

interface Pending {
  state: string;
  verifier: string;
  redirectUri: string;
  key: GoogleKey;
  keyType: GmailKeyType;
  until: number;
  // With a routeId: the route to set to this mode when Google gives its
  // permission.
  replies?: GmailSignInReq["replies"];
}

// One connection: from a sign-in, the boot or the end of a pause to the next
// of them, or to its end.
interface Connection {
  userId: string;
  account: StoredGmailAccount;
  position: GmailPosition;
  state: GmailState;
  // When this connection began, by the office's clock.
  since: number;
  access: GoogleTokens | null;
  renewing: Promise<GoogleTokens> | null;
  timer: unknown;
  // The page of this loss of contact went out.
  paged: boolean;
}

export function createGmailSupervisor(
  deps: GmailSupervisorDeps,
): GmailSupervisor {
  const { clock, google, stateRoot } = deps;
  const connections = new Map<string, Connection>();
  const pending = new Map<string, Pending>();
  // Bumped by a disconnect and by a sign-in that is kept: another sign-in that
  // waits for Google stops.
  const changes = new Map<string, number>();
  const changed = (userId: string) =>
    changes.set(userId, (changes.get(userId) ?? 0) + 1);
  const paused = new Set<string>();
  const isPaused = (userId: string) =>
    paused.has(userId) || deps.paused(userId);
  let shuttingDown = false;

  // ------------------------------------------------------------ the states

  function view(
    c: Pick<Connection, "account" | "position" | "state">,
  ): GmailStatus {
    const { account, position } = c;
    const { others } = position;
    return {
      ...(account.address ? { address: account.address } : {}),
      connectedAt: account.connectedAt,
      keyType: account.keyType,
      ...permissions(account),
      status: c.state,
      ...(position.lastCheckAt === undefined
        ? {}
        : { lastCheckAt: position.lastCheckAt }),
      ...(position.lastEmailAt === undefined
        ? {}
        : { lastEmailAt: position.lastEmailAt }),
      others: others.day === officeDay(clock.now()) ? others.count : 0,
      ...(position.heldBack ? { heldBack: position.heldBack } : {}),
    };
  }

  function emit(c: Connection): void {
    try {
      deps.emitStatus?.(c.userId, view(c));
    } catch {
      console.error("[gmail] a Gmail status was not told");
    }
  }

  function page(c: Connection, key: string, title: string, body: string) {
    try {
      deps.pager?.raise(c.userId, `gmail:${c.userId}:${key}`, title, body);
    } catch {
      console.error("[gmail] a Gmail page was not raised");
    }
  }

  // The member's connection as it is now, also during a pause that nobody told
  // pause() about.
  const current = (c: Connection) =>
    !shuttingDown && connections.get(c.userId) === c;
  const live = (c: Connection) => current(c) && !isPaused(c.userId);

  // Every write and every delivery of a check goes through this first.
  function assertLive(c: Connection): void {
    if (!live(c)) throw new Ended();
  }

  function store(c: Connection): void {
    assertLive(c);
    writePosition(stateRoot, c.userId, c.position);
  }

  // For a write that a failed disk must not turn into the end of the checks.
  function tryStore(c: Connection): void {
    try {
      store(c);
    } catch (err) {
      deps.onError?.(c.userId, err);
    }
  }

  // The requests that the key's Google project used today.
  function requestsToday(c: Connection): number {
    const { requests } = c.position;
    return requests.day === pacificDay(clock.now()) ? requests.count : 0;
  }

  const interval = (c: Connection) =>
    requestsToday(c) >= GMAIL_SLOW_FROM ? GMAIL_SLOW_CHECK_MS : GMAIL_CHECK_MS;

  // After a check that was not good: the state by the time without one.
  function noteNoCheck(c: Connection): void {
    const now = clock.now();
    const since = c.position.lastCheckAt ?? c.since;
    if (requestsToday(c) >= GMAIL_DAY_REQUESTS) {
      c.state = { state: "no_contact", since, until: pacificMidnight(now) };
      return;
    }
    const limit = Math.max(
      GMAIL_NO_CONTACT_MS,
      2 * interval(c) + GMAIL_NO_CONTACT_MARGIN_MS,
    );
    // The time that the office was off is no loss of contact. A loss that has
    // begun lasts until a good check, without the end of an earlier day's limit.
    if (
      c.state.state !== "no_contact" &&
      now - Math.max(since, c.since) < limit
    )
      return;
    c.state = { state: "no_contact", since };
    if (c.paged || now - Math.max(since, c.since) < GMAIL_NO_CONTACT_PAGE_MS)
      return;
    c.paged = true;
    page(
      c,
      "no_contact",
      "No contact with Gmail",
      "Isomux could not read your email for an hour. It keeps trying.",
    );
  }

  const isDead = (c: Connection) => c.state.state === "dead";

  function die(c: Connection, reason: GmailDeadReason): void {
    if (!live(c) || isDead(c)) return;
    const since = clock.now();
    c.state = { state: "dead", reason, since };
    c.position.dead = { reason, since };
    clock.clearTimeout(c.timer);
    tryStore(c);
    emit(c);
    page(c, reason, "Gmail stopped", DEAD_TEXT[reason]);
  }

  // --------------------------------------------------------- calls to Google

  async function renew(c: Connection): Promise<GoogleTokens> {
    c.renewing ??= google
      .renew(c.account, c.account.refreshToken)
      .finally(() => (c.renewing = null));
    const access = await c.renewing;
    c.access = access;
    return access;
  }

  // An access token that is good for a call now.
  async function goodAccess(c: Connection): Promise<GoogleTokens> {
    assertLive(c);
    const { access } = c;
    if (access && access.expiresAt - TOKEN_MARGIN_MS > clock.now())
      return access;
    const renewed = await renew(c);
    assertLive(c);
    return renewed;
  }

  function countRequests(c: Connection, requests: number): void {
    const day = pacificDay(clock.now());
    c.position.requests = { day, count: requestsToday(c) + requests };
  }

  // A run of calls with one renewal at most after a refused token: only the
  // renewal says what a 401 means. With `waits`, a call that meets the limit
  // for a minute waits once and goes on: a search that began again would meet
  // the limit at the same page.
  function caller(c: Connection, waits = false) {
    let renewed = false;
    return async <T>(
      requests: number,
      call: (accessToken: string) => Promise<T>,
    ): Promise<T> => {
      let waited = !waits;
      for (;;) {
        const access = await goodAccess(c);
        countRequests(c, requests);
        try {
          const value = await call(access.accessToken);
          assertLive(c);
          return value;
        } catch (err) {
          assertLive(c);
          if (!(err instanceof GoogleError)) throw err;
          if (err.kind === "day_limit")
            c.position.requests = {
              day: pacificDay(clock.now()),
              count: GMAIL_DAY_REQUESTS,
            };
          if (err.kind === "minute_limit" && !waited) {
            waited = true;
            await minute(c);
            continue;
          }
          if (err.kind !== "token_refused" || renewed) throw err;
          renewed = true;
          c.access = null;
        }
      }
    };
  }
  type Call = ReturnType<typeof caller>;

  // The timer is free while a check runs. When the connection ends, the timer
  // goes, and the check with it.
  const minute = (c: Connection) =>
    new Promise<void>((resolve) => {
      c.timer = clock.setTimeout(resolve, GMAIL_MINUTE_WAIT_MS);
    });

  // ---------------------------------------------------------------- a check

  // The emails of the search since `since`, whole threads, and the time of
  // its first page.
  async function searchAll(c: Connection, call: Call, since: number) {
    const query = checkQuery(since, deps.routes.rows(c.userId));
    const threads = new Map<string, GmailThread>();
    const heldBack: Record<string, number> = {};
    let startedAt: number | null = null;
    let pageToken: string | undefined;
    do {
      const found = await call(SEARCH_REQUESTS, (token) =>
        google.search(token, query, {
          pageSize: PAGE_SIZE,
          ...(pageToken ? { pageToken } : {}),
        }),
      );
      startedAt ??= found.googleNow;
      for (const thread of found.threads) threads.set(thread.id, thread);
      for (const [reason, count] of Object.entries(found.heldBack ?? {}))
        heldBack[reason] = (heldBack[reason] ?? 0) + count;
      pageToken = found.nextPageToken;
    } while (pageToken);
    return { threads: [...threads.values()], heldBack, startedAt };
  }

  // A thread shows its newest emails only: when all of them are new, older
  // ones may be new too.
  async function hitsOf(
    call: Call,
    thread: GmailThread,
    since: number,
    known: ReadonlySet<string>,
  ): Promise<GmailHit[]> {
    const { hits } = thread;
    if (
      hits.length < THREAD_HITS ||
      thread.messageCount <= hits.length ||
      !hits.every((h) => h.receivedAt >= since && !known.has(h.id))
    )
      return hits;
    return (
      (await unlessGone(
        call(1, (token) => google.getThread(token, thread.id)),
      )) ?? hits
    );
  }

  async function check(c: Connection): Promise<void> {
    const { userId, position } = c;
    const call = caller(c, true);
    const routesNow = () => deps.routes.rows(userId);

    if (
      routesNow().some((r) => r.match.kind === "label") &&
      clock.now() - (position.labelsAt ?? -Infinity) >= GMAIL_LABELS_MS
    ) {
      const labels = await call(1, (token) => google.listLabels(token));
      deps.routes.labelsNow(userId, labels);
      position.labelsAt = clock.now();
    }

    // The window. goodAt is Google's clock, and now the office's: a clock that
    // is wrong by minutes moves the 3 days by as much.
    const oldest = clock.now() - GMAIL_CATCH_UP_MS;
    const late = position.goodAt < oldest;
    const since = Math.max(
      position.startAt,
      late ? oldest : position.goodAt - GMAIL_OVERLAP_MS,
    );
    const { threads, heldBack, startedAt } = await searchAll(c, call, since);
    const known = new Set(position.known.map((k) => k.id));
    const hits: GmailHit[] = [];
    for (const thread of threads)
      hits.push(...(await hitsOf(call, thread, since, known)));
    const fresh = newHits(hits, since, known, routesNow());

    if (clock.now() - position.tabs.at >= GMAIL_TABS_MS)
      position.tabs = { at: clock.now(), inPrimary: {} };
    for (const hit of fresh) {
      const tab = tabToProbe(hit, routesNow(), position.tabs.inPrimary);
      if (!tab) continue;
      const probe = primaryProbe(hit);
      const found = await call(SEARCH_REQUESTS, (token) =>
        google.search(token, probe.query, { pageSize: PAGE_SIZE }),
      );
      position.tabs.inPrimary[tab] = probe.answer(found.threads);
      store(c);
    }

    // From here on no email is new again: each one is known when its fate is
    // decided.
    const routes = routesNow();
    const routed: { hit: GmailHit; route: GmailRoute }[] = [];
    const settled: GmailHit[] = [];
    for (const hit of fresh) {
      const route = routeFor(hit, routes, position.tabs.inPrimary);
      if (route) routed.push({ hit, route });
      else settled.push(hit);
    }
    const others = settled.length;
    const over = routed.splice(
      0,
      Math.max(0, routed.length - GMAIL_CATCH_UP_EMAILS),
    );
    const log = deps.log?.(userId);
    const missed = (route: GmailRoute, reason: GapReason) =>
      log?.missed(route, route.id, reason);
    if (late)
      for (const route of routes) if (!route.dead) missed(route, "age_limit");
    for (const route of new Map(
      over.map((o) => [o.route.id, o.route]),
    ).values())
      missed(route, "page_limit");
    settled.push(...over.map((o) => o.hit));
    learn(c, settled);
    const day = officeDay(clock.now());
    position.others = {
      day,
      count: (position.others.day === day ? position.others.count : 0) + others,
    };
    store(c);

    const read: { email: GmailEmail; route: GmailRoute }[] = [];
    try {
      for (const { hit, route } of routed) {
        const email = await unlessGone(
          call(1, (token) => google.getMessage(token, hit.id)),
        );
        if (email) read.push({ email: { ...email, ...hit }, route });
        else learn(c, [hit]);
      }
    } finally {
      // Also when Google stops in the middle: what was read is not read again.
      if (live(c)) handOver(c, read);
    }

    assertLive(c);
    position.goodAt = startedAt ?? position.goodAt;
    position.known = position.known.filter(
      (k) => k.receivedAt >= position.goodAt - GMAIL_OVERLAP_MS,
    );
    position.lastCheckAt = clock.now();
    if (Object.keys(heldBack).length > 0)
      position.heldBack = { at: clock.now(), reasons: heldBack };
    store(c);
    // The next loss gets a row of its own, also when an earlier check wrote
    // this one and then stopped.
    for (const route of routesNow())
      log?.missedClosed(route, route.id, String(position.goodAt));
  }

  // The emails whose fate is decided.
  function learn(c: Connection, hits: readonly GmailHit[]): void {
    const { position } = c;
    for (const { id, receivedAt } of hits) {
      position.known.push({ id, receivedAt });
      if (receivedAt >= (position.lastEmailAt ?? 0)) {
        position.lastEmailAt = receivedAt;
        position.newestId = id;
      }
    }
  }

  // Gives each route's agent its emails, oldest first. An email that the queue
  // refused is done too: one stopped agent must not hold the mailbox back.
  function handOver(
    c: Connection,
    read: readonly { email: GmailEmail; route: GmailRoute }[],
  ): void {
    const { userId } = c;
    const log = deps.log?.(userId);
    const byRoute = Map.groupBy(read, (r) => r.route.id);
    for (const [routeId, items] of byRoute) {
      const emails = items.map((i) => i.email);
      const noteOf = (email: GmailEmail): MessageNote => ({
        place: GMAIL_PLACE,
        key: email.id,
        messageId: email.id,
        at: email.receivedAt,
        role: "message",
        sender: cleanEmailText(
          email.fromName ? `${email.fromName} <${email.from}>` : email.from,
          { oneLine: true, max: GMAIL_LOG_SENDER_MAX },
        ),
        subject: cleanEmailText(email.subject, {
          oneLine: true,
          max: GMAIL_LOG_SUBJECT_MAX,
        }),
      });
      // The route as it is now: the reads took a while.
      const route = deps.routes.rows(userId).find((r) => r.id === routeId);
      const problem = route
        ? (route.dead ?? deps.routes.check(userId, route))
        : "route_gone";
      if (isPolicyFailure(problem)) throw new Error(problem.failure);
      if (!route || problem) {
        log?.refused(
          route ?? items[0].route,
          emails.map(noteOf),
          problem === "agent_gone" ? "agent_gone" : "route_gone",
        );
        learn(c, emails);
        store(c);
        continue;
      }
      const notes = new Map(emails.map((e) => [e.id, noteOf(e)]));
      const byId = new Map(emails.map((e) => [e.id, e]));
      const blocks = buildGmailBlocks({
        memberName: deps.memberName?.(userId) ?? "the member",
        emails,
        reservedChars:
          formatMessagingSenderPrefix(GMAIL_APP, route.name).length + 1,
        routeId,
        answers:
          route.replyMode !== undefined && allows(c.account, route.replyMode)
            ? route.replyMode
            : "read",
      });
      for (const block of blocks) {
        assertLive(c);
        deps.deliver(
          userId,
          route,
          block.text,
          block.ids.map((id) => notes.get(id)!),
        );
        // A crash before this write repeats the delivery and never loses it.
        learn(
          c,
          block.ids.map((id) => byId.get(id)!),
        );
        store(c);
      }
    }
  }

  // Null for an email or a thread that is gone.
  async function unlessGone<T>(call: Promise<T>): Promise<T | null> {
    try {
      return await call;
    } catch (err) {
      if (err instanceof GoogleError && err.kind === "not_found") return null;
      throw err;
    }
  }

  // One read for an agent's call, with no wait for a limit: the timer is that
  // of the next check.
  async function readNow<T>(
    userId: string,
    call: (accessToken: string) => Promise<T>,
    requests = 1,
  ): Promise<T | "gone" | "no_contact"> {
    const c = connections.get(userId);
    if (!c || !live(c) || isDead(c) || requestsToday(c) >= GMAIL_DAY_REQUESTS)
      return "no_contact";
    try {
      return (await unlessGone(caller(c)(requests, call))) ?? "gone";
    } catch (err) {
      if (!(err instanceof GoogleError)) {
        if (!(err instanceof Ended)) deps.onError?.(userId, err);
      } else if (isDeadKind(err.kind)) die(c, err.kind);
      return "no_contact";
    }
  }

  // One check, then the plan of the next one.
  async function runCheck(c: Connection): Promise<void> {
    let wait: number | null = null;
    try {
      assertLive(c);
      if (requestsToday(c) < GMAIL_DAY_REQUESTS) {
        await check(c);
        if (isDead(c)) return;
        c.state = { state: "connected" };
        c.paged = false;
      } else noteNoCheck(c);
    } catch (err) {
      if (!current(c) || isDead(c)) return;
      // A pause only: the next check sees if it is over.
      if (live(c)) {
        const kind = err instanceof GoogleError ? err.kind : "failed";
        if (isDeadKind(kind)) return die(c, kind);
        if (kind === "minute_limit") wait = GMAIL_MINUTE_WAIT_MS;
        else if (kind !== "day_limit") deps.onError?.(c.userId, err);
        noteNoCheck(c);
        // What the check used and learned before it stopped.
        tryStore(c);
      }
    }
    emit(c);
    const { state } = c;
    const until = state.state === "no_contact" ? state.until : undefined;
    const now = clock.now();
    c.timer = clock.setTimeout(
      () => void runCheck(c),
      until !== undefined && until > now ? until - now : (wait ?? interval(c)),
    );
  }

  // ------------------------------------------------- the connection's life

  function end(userId: string): void {
    const c = connections.get(userId);
    if (c) clock.clearTimeout(c.timer);
    connections.delete(userId);
  }

  function start(
    userId: string,
    account: StoredGmailAccount,
    position: GmailPosition,
    access: GoogleTokens | null = null,
  ): void {
    end(userId);
    const { dead } = position;
    const c: Connection = {
      userId,
      account,
      position,
      state: dead ? { state: "dead", ...dead } : { state: "connecting" },
      since: clock.now(),
      access,
      renewing: null,
      timer: null,
      paged: false,
    };
    connections.set(userId, c);
    emit(c);
    if (!dead) void runCheck(c);
  }

  const newPosition = (now: number): GmailPosition => ({
    startAt: now,
    goodAt: now,
    known: [],
    tabs: { at: clock.now(), inPrimary: {} },
    requests: { day: "", count: 0 },
    others: { day: "", count: 0 },
  });

  function startStored(userId: string): void {
    const account = readAccount(stateRoot, userId);
    if (!account || shuttingDown) return;
    start(
      userId,
      account,
      readPosition(stateRoot, userId) ?? newPosition(clock.now()),
    );
  }

  function revoke(userId: string, token: string): void {
    google.revoke(token).catch((err) => deps.onError?.(userId, err));
  }

  // ------------------------------------------------------------- a sign-in

  const EXCHANGE_ERRORS: Partial<Record<GoogleErrorKind, GmailSignInError>> = {
    signed_out: "expired",
    key_deleted: "key_refused",
    admin_policy: "admin_policy",
  };
  // What Google's page sends back instead of a code.
  const PAGE_ERRORS: Record<string, GmailSignInError> = {
    access_denied: "refused",
    client_user_mismatch: "wrong_account",
    admin_policy_enforced: "admin_policy",
  };

  async function finish(
    userId: string,
    query: URLSearchParams,
  ): Promise<GmailSignInResult> {
    const refuse = (error: GmailSignInError) => ({ ok: false, error }) as const;
    const begun = pending.get(userId);
    if (!begun || query.get("state") !== begun.state) return refuse("expired");
    pending.delete(userId);
    if (begun.until <= clock.now()) return refuse("expired");
    const said = query.get("error");
    if (said !== null)
      return refuse(
        Object.hasOwn(PAGE_ERRORS, said) ? PAGE_ERRORS[said] : "check_failed",
      );
    const code = query.get("code");
    if (!code) return refuse("check_failed");
    const before = changes.get(userId);

    let access: GoogleTokens | null = null;
    let kept = false;
    try {
      access = await google.exchange(
        begun.key,
        code,
        begun.verifier,
        begun.redirectUri,
      );
      const { refreshToken, accessToken, scopes } = access;
      if (!refreshToken || !scopes.includes(GMAIL_SCOPE))
        return refuse("no_access");
      deps.assertMemberOpen(userId);

      // The sender of a sent email is the mailbox's address, to show.
      const sent = await google.search(accessToken, "in:sent", {
        pageSize: 1,
        metadataOnly: true,
      });
      const own = sent.threads
        .flatMap((t) => t.hits)
        .findLast((h) => h.labelIds.includes("SENT"));
      const old = readAccount(stateRoot, userId);
      const position = old
        ? await positionFor(userId, begun.key, accessToken)
        : null;

      deps.assertMemberOpen(userId);
      if (changes.get(userId) !== before || isPaused(userId))
        return refuse("expired");
      const account: StoredGmailAccount = {
        ...begun.key,
        keyType: begun.keyType,
        refreshToken,
        connectedAt: position && old ? old.connectedAt : clock.now(),
        ...(own?.from ? { address: own.from } : {}),
        scopes,
      };
      // Read again: a check may have gone on meanwhile. A copy: the mailbox at
      // work keeps its own when a write below fails.
      const next: GmailPosition = position
        ? { ...(connections.get(userId)?.position ?? position) }
        : {
            ...newPosition(sent.googleNow),
            ...(own ? { newestId: own.id } : {}),
          };
      delete next.dead;
      // The day's requests count for each Google project.
      if (old && projectOf(old.clientId) !== projectOf(account.clientId))
        next.requests = { day: "", count: 0 };
      writePosition(stateRoot, userId, next);
      // Another mailbox: its labels are other labels, and nothing stays of the
      // old one. Before the account, so that none of it meets the new one when
      // a step fails.
      if (old && !position) {
        deps.routes.labelsNow(userId, null);
        deps.forget(userId);
      }
      writeAccount(stateRoot, userId, account);
      kept = true;
      changed(userId);
      start(userId, account, next, access);
      if (old && projectOf(old.clientId) !== projectOf(account.clientId))
        revoke(userId, old.refreshToken);
      const { routeId, mode } = begun.replies ?? {};
      if (routeId !== undefined && mode && allows(account, mode))
        try {
          deps.routes.allowReplies(userId, routeId, mode);
        } catch (err) {
          // The sign-in is kept; the route can be set again.
          deps.onError?.(userId, err);
        }
      return { ok: true, status: view(connections.get(userId)!) };
    } catch (err) {
      if (!(err instanceof GoogleError)) throw err;
      return refuse(EXCHANGE_ERRORS[err.kind] ?? "check_failed");
    } finally {
      // A sign-in that the office does not keep ends at Google too, but a
      // revoke ends every sign-in of the project, so never the one at work.
      const stored = readAccount(stateRoot, userId);
      if (
        !kept &&
        access &&
        (!stored ||
          projectOf(stored.clientId) !== projectOf(begun.key.clientId))
      )
        revoke(userId, access.refreshToken ?? access.accessToken);
    }
  }

  // Where the checks go on after a sign-in: the stored position when the key
  // is of the same mailbox, else null. A key works for one Google account, so
  // the same project is the same mailbox.
  async function positionFor(
    userId: string,
    key: GoogleKey,
    accessToken: string,
  ): Promise<GmailPosition | null> {
    const old = readAccount(stateRoot, userId);
    const position =
      connections.get(userId)?.position ?? readPosition(stateRoot, userId);
    if (!old || !position) return null;
    if (projectOf(old.clientId) === projectOf(key.clientId)) return position;
    const { newestId } = position;
    return newestId !== undefined &&
      (await unlessGone(google.getMessage(accessToken, newestId)))
      ? position
      : null;
  }

  function redirectUri(keyType: GmailKeyType): string | null {
    if (keyType === "desktop") return DESKTOP_REDIRECT;
    const origin = deps.publicOrigin();
    if (!origin || !URL.canParse(origin)) return null;
    const { protocol, hostname } = new URL(origin);
    // What Google takes as a return address.
    return protocol === "https:" || hostname === "localhost"
      ? `${origin}/api/gmail/callback`
      : null;
  }

  return {
    boot() {
      for (const userId of listGmailMembers(stateRoot)) {
        if (deps.paused(userId)) paused.add(userId);
        else startStored(userId);
      }
    },

    status(userId) {
      const c = connections.get(userId);
      if (c) return view(c);
      // Paused: nothing runs.
      const account = readAccount(stateRoot, userId);
      if (!account) return null;
      const position =
        readPosition(stateRoot, userId) ?? newPosition(clock.now());
      return view({
        account,
        position,
        state: position.dead
          ? { state: "dead", ...position.dead }
          : { state: "connecting" },
      });
    },

    redirectUri,

    signIn(userId, req) {
      if (isPaused(userId)) return { ok: false, error: "paused" };
      const stored = readAccount(stateRoot, userId);
      const key =
        req.clientId !== undefined && req.clientSecret !== undefined
          ? {
              clientId: req.clientId,
              clientSecret: req.clientSecret,
              keyType: req.keyType ?? "web",
            }
          : stored;
      if (!key) return { ok: false, error: "no_key" };
      const { clientId, clientSecret, keyType } = key;
      const back = redirectUri(keyType);
      if (back === null) return { ok: false, error: "no_https" };
      const state = deps.randomToken();
      const verifier = deps.randomToken();
      pending.set(userId, {
        state,
        verifier,
        redirectUri: back,
        key: { clientId, clientSecret },
        keyType,
        until: clock.now() + GMAIL_SIGN_IN_MS,
        ...(req.replies ? { replies: req.replies } : {}),
      });
      const modes = gmailSignInModes(deps.routes.rows(userId), req.replies);
      const url = `${GOOGLE_AUTH_URL}?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: back,
        response_type: "code",
        scope: [GMAIL_SCOPE, ...[...modes].map((m) => SCOPE_OF[m])].join(" "),
        // Without consent Google gives no sign-in that lasts.
        access_type: "offline",
        prompt: "consent",
        state,
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      })}`;
      return { ok: true, res: { url, redirectUri: back } };
    },

    finish,

    async labels(userId) {
      const c = connections.get(userId);
      if (!c || !live(c) || isDead(c)) return [];
      try {
        return await caller(c)(1, (token) => google.listLabels(token));
      } catch (err) {
        if (err instanceof Ended) return [];
        if (err instanceof GoogleError && isDeadKind(err.kind))
          die(c, err.kind);
        throw err;
      }
    },

    email: (userId, id) =>
      readNow(userId, (token) => google.getMessage(token, id)),

    replyToOf: (userId, id) =>
      readNow(userId, (token) => google.replyToOf(token, id)),

    async draftIn(userId, threadId) {
      let pageToken: string | undefined;
      for (let page = 0; page < DRAFT_PAGES; page++) {
        const found = await readNow(
          userId,
          (token) => google.listDrafts(token, pageToken),
          LIST_DRAFTS_REQUESTS,
        );
        if (found === "gone" || found === "no_contact") return "no_contact";
        const draft = found.drafts.find((d) => d.threadId === threadId);
        if (draft) return draft.url === undefined ? {} : { url: draft.url };
        pageToken = found.nextPageToken;
        if (pageToken === undefined) break;
      }
      return null;
    },

    async sender(userId, mode) {
      const c = connections.get(userId);
      if (!c || !live(c)) return "no_contact";
      if (isDead(c) || !allows(c.account, mode)) return "no_permission";
      if (requestsToday(c) >= GMAIL_DAY_REQUESTS) return "no_contact";
      let access: GoogleTokens;
      try {
        access = await goodAccess(c);
      } catch (err) {
        if (!(err instanceof GoogleError)) {
          if (!(err instanceof Ended)) deps.onError?.(userId, err);
          return "no_contact";
        }
        if (!isDeadKind(err.kind)) return "no_contact";
        die(c, err.kind);
        return "no_permission";
      }
      const once = async <T extends GmailReplyEnd | GmailDraftEnd>(
        call: (accessToken: string) => Promise<T>,
      ): Promise<T> => {
        countRequests(c, 1);
        const end = await call(access.accessToken);
        if (end.end === "failed" && end.why === "token" && c.access === access)
          c.access = null;
        return end;
      };
      return {
        send: (args, opts) => once((token) => google.reply(token, args, opts)),
        makeDraft: (args) => once((token) => google.createDraft(token, args)),
      };
    },

    connectedAt: (userId) =>
      (connections.get(userId)?.account ?? readAccount(stateRoot, userId))
        ?.connectedAt ?? null,

    disconnect(userId) {
      changed(userId);
      pending.delete(userId);
      const account = readAccount(stateRoot, userId);
      end(userId);
      try {
        deps.forget(userId);
      } finally {
        try {
          removeGmailMember(stateRoot, userId);
          deps.emitStatus?.(userId, null);
        } finally {
          // Nobody else has the token any more.
          if (account) revoke(userId, account.refreshToken);
        }
      }
    },

    pause(userId) {
      if (paused.has(userId)) return;
      paused.add(userId);
      pending.delete(userId);
      end(userId);
    },

    resume(userId) {
      if (paused.delete(userId)) startStored(userId);
    },

    // A check that waits for Google writes nothing more.
    async shutdown() {
      shuttingDown = true;
      for (const c of connections.values()) clock.clearTimeout(c.timer);
      connections.clear();
      await Promise.resolve();
    },
  };
}
