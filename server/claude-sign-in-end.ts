// The end of a Claude sign-in (task e37cfbbf). Claude records an end date at
// the sign-in (refreshTokenExpiresAt). Isomux cannot see whether Claude
// extended it since, so before that date a quiet Inbox card says that the
// sign-in may end. When Claude says that it did end, a page says so and the
// Model providers page shows "Expired" with the last email. The office's
// sign-in: a card for each owner. A member's own: for that member alone.

import type { ClaudeSignInReading } from "./backends/claude/credentials-file.ts";
import { errMessage } from "../shared/errors.ts";
import { localTimeZone, validTimeZone } from "../shared/time-zone.ts";
import type { ClaudeSignInEndWire } from "../shared/types.ts";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
// The quiet card opens this long before the recorded date.
export const SOON_MS = 3 * DAY_MS;
// A sign-in that still works this long after the date was extended: Claude
// never moves the date later, so nothing more is known until a new sign-in.
export const PAST_MS = DAY_MS;
// A date that moves earlier by less than this is the same sign-in.
export const SAME_DATE_MS = DAY_MS;
// The email is not asked for again before this after a failure.
export const EMAIL_RETRY_MS = HOUR_MS;

// The page keys, under one office source.
export const CLAUDE_SIGN_IN_OFFICE = {
  feature: "claude-sign-in",
  name: "Model providers",
} as const;
export type ClaudeSignInScope =
  { kind: "office" } | { kind: "member"; userId: string };
export type ClaudeSignInCard = "soon" | "ended";
export function claudeSignInCardKey(
  scope: ClaudeSignInScope,
  card: ClaudeSignInCard,
): string {
  return `claude-sign-in:${scope.kind === "office" ? "office" : "personal"}:${card}`;
}

export type ClaudeSignIn = {
  scope: ClaudeSignInScope;
  dir: string;
  env: Record<string, string | undefined>;
};

export type ListedClaudeSignIn =
  | ({ state: "on" } & ClaudeSignIn)
  // The scope's Claude does not use a sign-in now (an API key, a token
  // variable, a cloud, a personal scope that is off): its open cards close,
  // its record stays, endOf is null.
  | { state: "off"; scope: ClaudeSignInScope }
  // Its folder or env cannot be told now (a member host that is not
  // connected, an env file that does not parse): nothing changes.
  | { state: "unresolved"; scope: ClaudeSignInScope };

// Where a sign-in is. It only moves forward, and a card goes out only on
// the move into a step: a dismissed card stays dismissed and nothing rings
// twice, also after a restart. A jump gives no card for the steps between.
export type ClaudeSignInStep = "live" | "soon" | "past" | "ended";

export interface ClaudeSignInRecord {
  dir: string;
  endsAt: number | null;
  // The last email seen on this sign-in; `claude auth status` does not give
  // it after the end.
  email: string | null;
  step: ClaudeSignInStep;
}

// By scope: "office", or "member:<userId>".
export type ClaudeSignInRecords = Record<string, ClaudeSignInRecord>;

const OFFICE_KEY = "office";
const memberKey = (userId: string) => `member:${userId}`;

export function claudeSignInScopeKey(scope: ClaudeSignInScope): string {
  return scope.kind === "office" ? OFFICE_KEY : memberKey(scope.userId);
}

export interface ClaudeSignInPager {
  raise(userId: string, key: string, title: string, body: string): void;
  close(userId: string, key: string): void;
}

export interface ClaudeSignInEndsDeps {
  // The office's sign-in and each member's own.
  signIns(): ListedClaudeSignIn[];
  // "signed_out" only when the file does not exist or holds no tokens. Any
  // other failure is "unknown": one bad read must not drop a record. Never
  // starts or connects a member host. `fresh` for changed(): an answer kept
  // from before the sign-in would open its card again.
  read(signIn: ClaudeSignIn, fresh: boolean): Promise<ClaudeSignInReading>;
  // The email of a live sign-in, or null. Starts a Claude process, so
  // check() asks for one at a time.
  email(signIn: ClaudeSignIn): Promise<string | null>;
  // Two pagers of CLAUDE_SIGN_IN_OFFICE: "soon" rings nobody, "ended" rings.
  pagers: Record<ClaudeSignInCard, ClaudeSignInPager>;
  users(): readonly { id: string; role: string }[];
  // The zone the member reads dates in; null: the server's.
  timeZone(userId: string): string | null;
  load(): ClaudeSignInRecords;
  // May throw: the record in memory moves all the same, so a full disk does
  // not ring again at each check.
  save(records: ClaudeSignInRecords): void;
  now?: () => number;
}

export interface ClaudeSignInEnds {
  // Reads every sign-in once. Never rejects.
  check(): Promise<void>;
  // After a completed sign-in (`email`: the account's, null when it has
  // none) or a sign-out on `dir`: reads that sign-in now. With `email`
  // given, a live reading is a new sign-in whatever its date. Never rejects.
  changed(dir: string, signedIn?: { email: string | null }): Promise<void>;
  // What to show for the sign-in in `dir`: null at "live" and "past", and
  // for a scope that is off.
  endOf(dir: string): ClaudeSignInEnd | null;
}

export type ClaudeSignInEnd =
  | Extract<ClaudeSignInEndWire, { state: "may_end" }>
  | { state: "expired"; email: string | null };

// Which record a live reading belongs to. Only a live reading compares
// dates; an "ended" one moves the step alone.
// - a later date, null to a date, another dir, or a record that ended: a
//   new sign-in, with no email.
// - earlier by SAME_DATE_MS or more: a new date (a renewal can move it
//   earlier): a new record that keeps the email.
// - earlier by less, the same, or a date to null: the same record, with its
//   own date and step.
export function recordForLive(
  record: ClaudeSignInRecord | null,
  dir: string,
  endsAt: number | null,
): ClaudeSignInRecord {
  const fresh = (email: string | null): ClaudeSignInRecord => ({
    dir,
    endsAt,
    email,
    step: "live",
  });
  if (!record || record.dir !== dir || record.step === "ended")
    return fresh(null);
  if (endsAt === null) return record;
  if (record.endsAt === null || endsAt > record.endsAt) return fresh(null);
  return record.endsAt - endsAt >= SAME_DATE_MS ? fresh(record.email) : record;
}

const STEPS: readonly ClaudeSignInStep[] = ["live", "soon", "past", "ended"];

function stepAt(endsAt: number | null, now: number): ClaudeSignInStep {
  if (endsAt === null || now < endsAt - SOON_MS) return "live";
  return now < endsAt + PAST_MS ? "soon" : "past";
}

// "Jan 19", in the reader's zone.
function monthDay(at: number, timeZone: string | null): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: validTimeZone(timeZone) ?? localTimeZone(),
    month: "short",
    day: "numeric",
  }).format(new Date(at));
}

// The title and the body of a card.
function cardText(
  scope: ClaudeSignInScope,
  card: ClaudeSignInCard,
  date: string,
): [string, string] {
  const office = scope.kind === "office";
  const whose = office ? "The office's" : "Your";
  if (card === "ended")
    return [
      `${whose} Claude sign-in has ended`,
      office
        ? "Claude agents on it are stopped until an owner signs in again."
        : "Your Claude agents on it are stopped until you sign in again.",
    ];
  return [
    `${whose} Claude sign-in may end by ${date}`,
    `Claude recorded that date at the last sign-in. Isomux can't see if it was extended since. If it wasn't, ${office ? "Claude agents" : "your Claude agents"} on it stop. To be safe, sign in again before then.`,
  ];
}

export function createClaudeSignInEnds(
  deps: ClaudeSignInEndsDeps,
): ClaudeSignInEnds {
  const now = deps.now ?? Date.now;
  const records = new Map(Object.entries(deps.load()));
  // The scopes whose last listing was off.
  const off = new Set<string>();
  // When the email of a record may be asked for again, after a failure.
  const emailRetryAt = new WeakMap<ClaudeSignInRecord, number>();
  // The reads of one scope run one after the other.
  const chains = new Map<string, Promise<unknown>>();
  let saved = JSON.stringify(Object.fromEntries(records));
  let saveFailed = false;
  let checking: Promise<void> | null = null;

  function save(): void {
    const next = Object.fromEntries(records);
    const text = JSON.stringify(next);
    if (text === saved) return;
    try {
      deps.save(next);
      saved = text;
      saveFailed = false;
    } catch (err) {
      if (!saveFailed)
        console.error(
          `[sign-in-end] the records could not be saved: ${errMessage(err)}`,
        );
      saveFailed = true;
    }
  }

  // Closes the cards of a scope, all but `keep`. The office's: for every
  // member, as one can have lost the owner role.
  function closeCards(scope: ClaudeSignInScope, keep?: ClaudeSignInStep): void {
    const holders =
      scope.kind === "office" ? deps.users().map((u) => u.id) : [scope.userId];
    for (const card of ["soon", "ended"] as const)
      if (card !== keep)
        for (const userId of holders)
          deps.pagers[card].close(userId, claudeSignInCardKey(scope, card));
  }

  function raise(
    scope: ClaudeSignInScope,
    card: ClaudeSignInCard,
    endsAt: number | null,
  ): void {
    const readers =
      scope.kind === "office"
        ? deps
            .users()
            .filter((u) => u.role === "owner")
            .map((u) => u.id)
        : [scope.userId];
    for (const userId of readers) {
      const date =
        endsAt === null ? "" : monthDay(endsAt, deps.timeZone(userId));
      const [title, body] = cardText(scope, card, date);
      deps.pagers[card].raise(
        userId,
        claudeSignInCardKey(scope, card),
        title,
        body,
      );
    }
  }

  // Reads one sign-in and moves its record. Answers whether it is live.
  async function settle(
    listed: ListedClaudeSignIn,
    fresh: boolean,
    signedIn?: { email: string | null },
  ): Promise<boolean> {
    if (listed.state === "unresolved") return false;
    const { scope } = listed;
    const key = claudeSignInScopeKey(scope);
    if (listed.state === "off") {
      off.add(key);
      closeCards(scope);
      return false;
    }
    off.delete(key);
    const reading = await deps
      .read(listed, fresh)
      .catch((): ClaudeSignInReading => ({ kind: "unknown" }));
    if (reading.kind === "unknown") return false;
    if (reading.kind === "signed_out") {
      records.delete(key);
      closeCards(scope);
      save();
      return false;
    }
    const { dir } = listed;
    const { endsAt } = reading;
    const old = records.get(key) ?? null;
    let record: ClaudeSignInRecord;
    if (reading.kind === "ended")
      record =
        old?.dir === dir ? old : { dir, endsAt, email: null, step: "live" };
    else if (signedIn)
      record = { dir, endsAt, email: signedIn.email, step: "live" };
    else record = recordForLive(old, dir, endsAt);
    records.set(key, record);
    if (old && record !== old) closeCards(scope);

    const step =
      reading.kind === "ended" ? "ended" : stepAt(record.endsAt, now());
    // Only forward, also when the clock goes back.
    const moves = STEPS.indexOf(step) > STEPS.indexOf(record.step);
    closeCards(scope, moves ? step : record.step);
    if (moves) {
      // The card first, then the record: a stop between the two finds the
      // open card by its key, and a raise of an open card rings nobody.
      if (step === "soon" || step === "ended")
        raise(scope, step, record.endsAt);
      record.step = step;
    }
    save();
    return reading.kind === "live";
  }

  // settle() after the earlier ones of the same scope. Never rejects.
  function inTurn(
    listed: ListedClaudeSignIn,
    fresh: boolean,
    signedIn?: { email: string | null },
  ): Promise<boolean> {
    const key = claudeSignInScopeKey(listed.scope);
    const turn = (chains.get(key) ?? Promise.resolve())
      .then(() => settle(listed, fresh, signedIn))
      .catch((err) => {
        console.error(`[sign-in-end] ${key}: ${errMessage(err)}`);
        return false;
      });
    chains.set(key, turn);
    return turn;
  }

  async function askEmail(signIn: ClaudeSignIn): Promise<void> {
    const key = claudeSignInScopeKey(signIn.scope);
    const record = records.get(key);
    if (!record || record.dir !== signIn.dir || record.email !== null) return;
    if (now() < (emailRetryAt.get(record) ?? -Infinity)) return;
    const email = await deps.email(signIn).catch(() => null);
    // Another sign-in took its place during the read.
    if (records.get(key) !== record) return;
    if (email === null) {
      emailRetryAt.set(record, now() + EMAIL_RETRY_MS);
      return;
    }
    record.email = email;
    save();
  }

  async function checkAll(): Promise<void> {
    const kept = new Set([
      OFFICE_KEY,
      ...deps.users().map((u) => memberKey(u.id)),
    ]);
    for (const key of [...records.keys()])
      if (!kept.has(key)) records.delete(key);
    save();
    const listed = deps.signIns();
    const live = await Promise.all(
      listed.map((signIn) => inTurn(signIn, false)),
    );
    // One at a time: each starts a Claude process.
    for (const [i, signIn] of listed.entries())
      if (live[i] && signIn.state === "on") await askEmail(signIn);
  }

  return {
    check() {
      checking ??= checkAll()
        .catch((err) => {
          console.error(`[sign-in-end] the check failed: ${errMessage(err)}`);
        })
        .finally(() => {
          checking = null;
        });
      return checking;
    },
    async changed(dir, signedIn) {
      try {
        // A sign-out of a scope that is off: nothing reads its folder, and
        // its email goes too.
        if (!signedIn)
          for (const [key, record] of [...records])
            if (record.dir === dir && off.has(key)) records.delete(key);
        save();
        await Promise.all(
          deps
            .signIns()
            .filter((signIn) => signIn.state === "on" && signIn.dir === dir)
            .map((signIn) => inTurn(signIn, true, signedIn)),
        );
      } catch (err) {
        console.error(`[sign-in-end] ${errMessage(err)}`);
      }
    },
    endOf(dir) {
      for (const [key, record] of records) {
        if (record.dir !== dir || off.has(key)) continue;
        if (record.step === "ended")
          return { state: "expired", email: record.email };
        if (record.step === "soon" && record.endsAt !== null)
          return { state: "may_end", at: record.endsAt };
      }
      return null;
    },
  };
}
