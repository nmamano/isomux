// The check of company sign-in: every 15 minutes the office uses each connected
// member's refresh token. A refusal of the provider or of the groups pauses the
// member at once; no answer for 24 hours puts them on hold (rules.ts). The
// timer also writes again what could not be saved, and tells the office when a
// member's standing changes, also by the clock alone.

import { companyStep, type EndRefused } from "../auth.ts";
import { noteLoopActivity } from "../event-loop-stall.ts";
import { officeLockedNow } from "../office-lock-gate.ts";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import { listUsers } from "../users.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
  flushCompanyRecords,
  getCompanyAccount,
  getCompanyToken,
  onStandingsMayChange,
  refuseCompanyAccount,
  saveGoodCheck,
  saveNewToken,
  dropOldWaiting,
  type CompanyPause,
} from "./accounts.ts";
import type { CompanyCheckFailure } from "../../shared/contract-shapes.ts";
import { applyGroupRole } from "./group-roles.ts";
import { noteGroups } from "./known-groups.ts";
import { checkRefresh } from "./provider.ts";
import { mayCheck, settleCheck, type Standing } from "./rules.ts";
import { dropOldDamagedCopies } from "./files.ts";
import { companyRules, draftClientKey, liveProvider } from "./settings.ts";

// Each member this long after their last check, and a member on hold after a
// minute, so an outage does not cost more than it lasts.
export const CHECK_EVERY_MS = 15 * 60 * 1000;
export const HELD_CHECK_EVERY_MS = 60 * 1000;
export const CHECKS_AT_ONCE = 10;
const TURN_EVERY_MS = 30 * 1000;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;

export interface CompanyCheckDeps {
  // A member was open, refused or on hold, and is another one now. `before`
  // is null at the first good read of the records, which reports each member
  // who is not open again.
  standingChanged(userId: string, now: Standing, before: Standing | null): void;
  // After the changes, and at the end of each turn (owner-cards.ts).
  settled(): void;
}

type Failure = Pick<FailingCheck, "reason" | "detail" | "since" | "answers"> & {
  of: number;
};

const fresh = () => ({
  deps: null as CompanyCheckDeps | null,
  timer: null as ReturnType<typeof setInterval> | null,
  stopped: false,
  // When each member was last asked about.
  askedAt: new Map<string, number>(),
  // The checks that wait for a place or an answer, by member.
  checks: new Map<string, Promise<void>>(),
  // Of these, the ones that may have spent a refresh token.
  sent: new Set<string>(),
  places: CHECKS_AT_ONCE,
  waiting: [] as (() => void)[],
  // At a start, and while the records cannot be read: a stop can have come
  // between a refusal and the end of the sessions and links.
  endRefused: true,
  // As last reported.
  standings: new Map<string, Standing>(),
  // By member. `of`: the last good answer before it, so a later one ends it.
  failures: new Map<string, Failure>(),
  // When the old copies of damaged files were last looked at.
  sweptAt: -Infinity,
  // A good answer from then on shows that the checks work.
  goodFrom: Date.now(),
});
// A check that outlives a reset (tests) keeps the state it began with.
let state = fresh();

const goesOn = (now: typeof state) => !now.stopped && !officeLockedNow();

// At the boot of an office that runs; an office that is locked or moves runs no
// check. First ends again what the refused members have, then checks the
// members on hold, then the others spread over the 15 minutes.
export function startCompanyChecks(deps: CompanyCheckDeps): void {
  if (state.timer) clearInterval(state.timer);
  state = fresh();
  state.deps = deps;
  state.standings = standings();
  onStandingsMayChange(noteStandings);
  spreadChecks();
  const turn = () => {
    noteLoopActivity("timer", "company-sign-in-check");
    checkNow();
  };
  state.timer = setInterval(turn, TURN_EVERY_MS);
  state.timer.unref();
  turn();
}

// Starts no more calls, and waits for the ones that run, so that each new
// refresh token is saved before another process uses it.
export async function stopCompanyChecks(): Promise<void> {
  state.stopped = true;
  if (state.timer) clearInterval(state.timer);
  const { sent, checks } = state;
  await Promise.all(
    [...checks].flatMap(([id, c]) => (sent.has(id) ? [c] : [])),
  );
}

// One turn of the timer: what is unsaved, the checks that are due, the
// standings. It ends when its checks have ended.
export async function companyCheckTurn(): Promise<void> {
  const now = state;
  if (!companySignInReady() || !goesOn(now)) return;
  flushCompanyRecords();
  // Also when the clock went back since.
  if (Math.abs(Date.now() - now.sweptAt) >= SWEEP_EVERY_MS) {
    now.sweptAt = Date.now();
    dropOldDamagedCopies();
    dropOldWaiting();
  }
  // The step also writes the ended sessions and links that it could not before.
  // At its first good read, each member who is not open counts as a change: a
  // session of the admin socket can be open, which worked only until now.
  await companyStep((endRefused) => {
    if (companyAccountsUnreadable()) now.endRefused = true;
    else if (now.endRefused) {
      for (const { id } of listUsers()) {
        const standing = companyStanding(id);
        if (standing === "refused") endRefused(id);
        if (standing !== "open") now.standings.delete(id);
      }
      now.endRefused = false;
    }
  });
  noteStandings();
  if (companyAccountsUnreadable()) return;
  await Promise.all(dueMembers(now).map((userId) => check(now, userId)));
  if (state === now) now.deps?.settled();
}

// The switch went on: the members on hold wait for this.
export function checkNow(): void {
  void companyCheckTurn().catch(() =>
    console.error("[company-sign-in] a turn of the check failed"),
  );
}

// ---- What fails ----

// A connected member who is not refused and whom the office cannot check.
export interface FailingCheck {
  userId: string;
  reason: CompanyCheckFailure;
  // The provider's text, at most 300 characters.
  detail: string | null;
  // The first failure in a row since the start, and how many answers failed
  // since. For no_provider and earlier_client, which send nothing: when the
  // office saw it, and 0.
  since: number;
  answers: number;
  lastGoodAt: number;
}

const SEND_NOTHING: readonly CompanyCheckFailure[] = [
  "no_provider",
  "earlier_client",
];

export function failingChecks(): FailingCheck[] {
  return listUsers().flatMap(({ id }) => failureOf(id) ?? []);
}
export function failureOf(userId: string): FailingCheck | null {
  const { failures } = state;
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return null;
  const record = getCompanyAccount(userId);
  const stored = getCompanyToken(userId);
  const provider = liveProvider();
  // With a provider and no token of this account, only a sign-in helps. With no
  // provider a sign-in does not help either, so everybody counts: a restored
  // backup has no client secret and no tokens. An owner with the account of a
  // test waits for its values to go live: nothing fails (notices.ts).
  if (
    !rules.on ||
    !record?.account ||
    record.refused ||
    (provider && stored?.account !== record.account) ||
    (provider &&
      stored?.clientKey !== rules.clientKey &&
      stored?.clientKey === draftClientKey())
  ) {
    failures.delete(userId);
    return null;
  }
  const seen = failures.get(userId);
  const kept = seen?.of === record.lastGoodAt ? seen : undefined;
  const reason = !provider
    ? "no_provider"
    : stored?.clientKey !== rules.clientKey
      ? "earlier_client"
      : null;
  if (reason === "no_provider") state.goodFrom = Date.now();
  if (reason && kept?.reason !== reason)
    failures.set(userId, {
      reason,
      detail: null,
      since: kept?.since ?? Date.now(),
      answers: 0,
      of: record.lastGoodAt,
    });
  else if (!kept || (!reason && SEND_NOTHING.includes(kept.reason)))
    failures.delete(userId);
  const now = failures.get(userId);
  if (!now) return null;
  const { of: lastGoodAt, ...failure } = now;
  return { userId, ...failure, lastGoodAt };
}
function noteFailure(
  userId: string,
  reason: CompanyCheckFailure,
  detail: string | null,
): void {
  const of = getCompanyAccount(userId)?.lastGoodAt;
  if (of === undefined) return;
  const before = failureOf(userId);
  state.failures.set(userId, {
    reason,
    detail,
    since: before?.since ?? Date.now(),
    answers: (before?.answers ?? 0) + 1,
    of,
  });
}

// For the owners' card: `possible` when the switch is on and somebody is left
// to check, `good` when an answer was good since the start, and since the
// office had no provider.
export function checksNow(): { possible: boolean; good: boolean } {
  const rules = companyRules();
  const left = listUsers().flatMap(({ id }) => {
    const record = getCompanyAccount(id);
    return record?.account && !record.refused ? [record.lastGoodAt] : [];
  });
  return {
    possible: rules !== "unreadable" && rules.on && left.length > 0,
    good: left.some((at) => at >= state.goodFrom),
  };
}

// ---- The standings ----

const standings = () =>
  new Map(listUsers().map(({ id }) => [id, companyStanding(id)]));

// Computes every member's standing and reports the differences. Each write that
// can change a standing calls it, so no path can forget one. At the first good
// read of the records it waits for a turn, and starts one: the turn first ends
// what the refused members have, and drops their last standings.
export function noteStandings(): void {
  const { deps, standings: before } = state;
  if (!deps) return;
  if (state.endRefused && !companyAccountsUnreadable()) return checkNow();
  const current = standings();
  // A member who is gone keeps a last standing that was not open: a restore
  // tells the change from it.
  const gone = [...before].filter(
    ([id, was]) => was !== "open" && !current.has(id),
  );
  state.standings = new Map([...gone, ...current]);
  for (const [userId, now] of current) {
    const was = before.get(userId) ?? null;
    if (now === (was ?? "open")) continue;
    try {
      deps.standingChanged(userId, now, was);
    } catch (err) {
      console.error("[company-sign-in] standingChanged threw:", err);
    }
  }
  deps.settled();
}

// ---- A refusal ----

// Caller holds the auth mutex (auth.ts companyStep).
export function refuseMember(
  userId: string,
  dropToken: boolean,
  why: Pick<CompanyPause, "by" | "detail">,
  endRefused: EndRefused,
): void {
  refuseCompanyAccount(userId, dropToken, why);
  // What is not saved now is saved by a later step.
  endRefused(userId);
}

// ---- The checks ----

// The rules, the record and the token of a member whom an answer can change.
function checkable(userId: string) {
  const rules = companyRules();
  const provider = liveProvider();
  if (rules === "unreadable" || !provider) return null;
  const record = getCompanyAccount(userId) ?? undefined;
  const stored = getCompanyToken(userId);
  if (!record?.account || !stored || !mayCheck({ record, stored, rules }))
    return null;
  return { rules, provider, stored, record, account: record.account };
}

// After a start nobody knows when each member was asked. The open ones get a
// place in the 15 minutes, the longest without an answer first, so that an
// office that restarts often reaches everybody.
function spreadChecks(): void {
  const open = listUsers()
    .flatMap(({ id }) => {
      const record = companyStanding(id) === "open" && checkable(id)?.record;
      return record ? [{ id, lastGoodAt: record.lastGoodAt }] : [];
    })
    .sort((a, b) => a.lastGoodAt - b.lastGoodAt);
  const from = Date.now() - CHECK_EVERY_MS;
  open.forEach(({ id }, i) =>
    state.askedAt.set(id, from + ((i + 0.5) / open.length) * CHECK_EVERY_MS),
  );
}

// The members on hold first.
function dueMembers({ askedAt, checks }: typeof state): string[] {
  const now = Date.now();
  // Also when the clock went back since.
  const due = (at: number, every: number) => at > now || now >= at + every;
  const held: string[] = [];
  const open: string[] = [];
  for (const { id } of listUsers()) {
    const record = checks.has(id) ? undefined : checkable(id)?.record;
    if (!record) continue;
    if (companyStanding(id) === "hold") {
      if (due(askedAt.get(id) ?? 0, HELD_CHECK_EVERY_MS)) held.push(id);
    } else if (due(askedAt.get(id) ?? record.lastGoodAt, CHECK_EVERY_MS))
      open.push(id);
  }
  return [...held, ...open];
}

// One check at a time for a member, CHECKS_AT_ONCE for the office.
function check(now: typeof state, userId: string): Promise<void> {
  const run = async () => {
    if (now.places > 0) now.places--;
    else await new Promise<void>((free) => now.waiting.push(free));
    try {
      await ask(now, userId);
    } finally {
      now.sent.delete(userId);
      now.checks.delete(userId);
      const next = now.waiting.shift();
      if (next) next();
      else now.places++;
    }
  };
  const running = run();
  now.checks.set(userId, running);
  return running;
}

async function ask(now: typeof state, userId: string): Promise<void> {
  const facts = goesOn(now) && checkable(userId);
  if (!facts) return;
  const { rules, provider, stored, account } = facts;
  const at = Date.now();
  now.askedAt.set(userId, at);
  // The token that the answer belongs to.
  let sent = stored;
  const answer = await checkRefresh(
    provider,
    stored.token,
    // accounts.ts accountKeyOf
    account.slice(provider.issuer.length + 1),
    {
      needsGroups: rules.allowedGroups !== null || rules.ownersGroup !== null,
      goesOn: () => {
        if (!goesOn(now)) return false;
        now.sent.add(userId);
        return true;
      },
      gotToken: (token) => {
        sent = saveNewToken(userId, stored, token) ?? stored;
      },
    },
  );
  let followRole = () => {};
  await companyStep((endRefused) => {
    const rulesNow = companyRules();
    if (rulesNow === "unreadable" || companyAccountsUnreadable()) return;
    const result = settleCheck({
      answer,
      sent,
      stored: getCompanyToken(userId),
      record: getCompanyAccount(userId) ?? undefined,
      rules: rulesNow,
    });
    if (result.do === "cannot-tell" && goesOn(now)) {
      if (answer.kind === "unknown")
        noteFailure(userId, answer.reason, answer.detail);
      else noteFailure(userId, "too_many_groups", null);
    }
    // Due at the next turn: the answer did not name the groups that count now.
    if (result.do === "ask-again") now.askedAt.set(userId, 0);
    if (result.do !== "nothing" && answer.kind === "groups")
      noteGroups(account, answer.groupsKey, answer.groups);
    if (result.do === "good") {
      saveGoodCheck(userId, at);
      try {
        followRole = applyGroupRole(userId, result.inOwnersGroup);
      } catch {
        // The next check decides again. No error text: it can name a file.
        console.error("[company-sign-in] a role could not be saved");
      }
    }
    if (result.do === "refuse")
      refuseMember(
        userId,
        result.dropToken,
        answer.kind === "refused"
          ? { by: "provider", detail: answer.detail }
          : { by: "groups", detail: null },
        endRefused,
      );
  });
  followRole();
}

export function _testResetCompanyChecks(): void {
  if (state.timer) clearInterval(state.timer);
  state.stopped = true;
  state = fresh();
}
