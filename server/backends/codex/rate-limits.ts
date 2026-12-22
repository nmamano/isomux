// The subscription rate limits of a Codex account.

import type {
  SubscriptionUsageResult,
  SubscriptionUsageWindow,
} from "../types.ts";
import type { GetAccountRateLimitsResponse } from "./_generated/v2/GetAccountRateLimitsResponse.ts";
import type { RateLimitSnapshot } from "./_generated/v2/RateLimitSnapshot.ts";
import type { RateLimitWindow } from "./_generated/v2/RateLimitWindow.ts";
import type { PlanType } from "./_generated/PlanType.ts";
import type { CodexSessionAccess } from "./transport.ts";

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 60 * 24;
const MINUTES_PER_WEEK = MINUTES_PER_DAY * 7;

// Human label for a rate-limit window, derived from its duration. Codex names
// its windows "primary"/"secondary", and which of the two is the weekly one
// has moved across codex versions - the duration is the stable fact, so the
// label (and the pick of which windows the pill shows) comes from it.
function codexWindowLabel(minutes: number | null): string {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0)
    return "Plan allowance";
  if (minutes === MINUTES_PER_WEEK) return "Weekly";
  if (minutes === MINUTES_PER_DAY) return "Daily";
  if (minutes % MINUTES_PER_DAY === 0)
    return `${minutes / MINUTES_PER_DAY}-day`;
  if (minutes % MINUTES_PER_HOUR === 0)
    return `${minutes / MINUTES_PER_HOUR}-hour`;
  return `${minutes}-minute`;
}

// The pill's tag for the same window ("WK", "1d", "5h", "90m"), from the same
// duration as codexWindowLabel. null when the duration is unknown.
function codexWindowShortLabel(minutes: number | null): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0)
    return null;
  if (minutes === MINUTES_PER_WEEK) return "WK";
  if (minutes % MINUTES_PER_DAY === 0) return `${minutes / MINUTES_PER_DAY}d`;
  if (minutes % MINUTES_PER_HOUR === 0) return `${minutes / MINUTES_PER_HOUR}h`;
  return `${minutes}m`;
}

// Codex reports `resetsAt` as a bare epoch number - SECONDS in the payload
// isomux has seen (Pau's reference script feeds it straight to
// datetime.fromtimestamp). The generated schema only says "number", so rather
// than hard-code the unit we pick it by magnitude: any epoch-seconds value
// this century is < 1e11, any epoch-ms value from 1973 on is >= 1e11. Wrong
// only for dates outside roughly 1970-5138, which no reset window is.
const EPOCH_MS_THRESHOLD = 1e11;

function codexResetsAtMs(resetsAt: unknown): number | null {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
  if (resetsAt <= 0) return null;
  return resetsAt >= EPOCH_MS_THRESHOLD ? resetsAt : resetsAt * 1000;
}

// Which metered bucket isomux displays when the account has several. Codex's
// own metered limit for agent turns is keyed "codex"; a business account can
// carry other meters that say nothing about this agent's turns.
export const CODEX_PREFERRED_LIMIT_ID = "codex";

// Key used for the historical single-bucket view (GetAccountRateLimitsResponse
// .rateLimits, and any notification whose snapshot has no limitId). Kept
// separate from the keyed buckets so the two never merge into each other.
export const CODEX_LEGACY_LIMIT_KEY = "";

function codexLimitKey(snapshot: RateLimitSnapshot): string {
  return snapshot.limitId ?? CODEX_LEGACY_LIMIT_KEY;
}

// Which cached bucket an ID-LESS rolling update belongs to. limitId is
// nullable metadata, and the generated docs warn that nullable metadata may
// simply be absent from a rolling update - so an id-less push is usually a
// fresher number for a bucket we already know, not news about a new meter.
//   - nothing cached yet: start the legacy bucket (nothing to be ambiguous
//     with, and it's the historical single-bucket shape).
//   - exactly one bucket cached: unambiguous, it's that one.
//   - several buckets cached: genuinely ambiguous. Return null and DROP the
//     update rather than guess - a wrong guess would show one meter's number
//     under another meter's name, and the next keyed push or read re-syncs.
function resolveCodexUpdateKey(
  buckets: Map<string, RateLimitSnapshot>,
  update: RateLimitSnapshot,
): string | null {
  if (update.limitId !== null) return update.limitId;
  if (buckets.size === 0) return CODEX_LEGACY_LIMIT_KEY;
  if (buckets.size === 1) return buckets.keys().next().value ?? null;
  return null;
}

// Pick the bucket the pill describes: the codex meter when the account has
// one, otherwise the historical view, otherwise whatever single bucket exists.
function pickCodexLimitBucket(
  buckets: Map<string, RateLimitSnapshot>,
): { key: string; snapshot: RateLimitSnapshot } | null {
  for (const key of [CODEX_PREFERRED_LIMIT_ID, CODEX_LEGACY_LIMIT_KEY]) {
    const snapshot = buckets.get(key);
    if (snapshot) return { key, snapshot };
  }
  const first = buckets.entries().next().value;
  return first ? { key: first[0], snapshot: first[1] } : null;
}

// Merge one rolling window update into what we already knew about that slot.
// The sparse rule is RECURSIVE: an update can carry a fresh usedPercent while
// leaving windowDurationMins / resetsAt null, and treating the whole window as
// replaced would throw away the duration the label is derived from - the
// window would silently become "Plan allowance" with no reset time the first
// time a percentage-only update arrived. usedPercent is the live value and is
// always taken from the update; the nullable metadata falls back.
function mergeRateLimitWindow(
  prev: RateLimitWindow | null,
  next: RateLimitWindow | null,
): RateLimitWindow | null {
  if (!next) return prev;
  if (!prev) return next;
  return {
    usedPercent: next.usedPercent,
    windowDurationMins: next.windowDurationMins ?? prev.windowDurationMins,
    resetsAt: next.resetsAt ?? prev.resetsAt,
  };
}

// Merge two snapshots of the SAME metered bucket. `newer` wins wherever it
// carries a value; every nullable field falls back to `older`. Used in both
// directions: a rolling update merged onto the cache (cache is older), and a
// late `account/rateLimits/read` merged UNDER a notification that overtook it
// (the read is older). Exported for tests.
export function mergeRateLimitSnapshots(
  older: RateLimitSnapshot,
  newer: RateLimitSnapshot,
): RateLimitSnapshot {
  return {
    limitId: newer.limitId ?? older.limitId,
    limitName: newer.limitName ?? older.limitName,
    // Nothing reads it yet. Falling back on null is our convention for
    // metadata here, not a documented upstream contract.
    normalModelSlug: newer.normalModelSlug ?? older.normalModelSlug,
    // A null window is "not in this update", not "this window is gone". An
    // account that genuinely loses a window reports it via a fresh read (or a
    // new limitId), not by omitting it from a rolling update.
    primary: mergeRateLimitWindow(older.primary, newer.primary),
    secondary: mergeRateLimitWindow(older.secondary, newer.secondary),
    credits: newer.credits ?? older.credits,
    individualLimit: newer.individualLimit ?? older.individualLimit,
    // THE ONE FIELD THAT DOES NOT FALL BACK. Every other nullable field here
    // treats null as "not in this update" and keeps the older value. The
    // generated schema says the opposite for this one: "`None` is unavailable,
    // not a sparse-update recovery". So a newer null means the backend is no
    // longer telling us, and carrying the old answer forward would invent a
    // spend-control state nobody reported. Newer wins exactly, null included.
    spendControlReached: newer.spendControlReached,
    planType: newer.planType ?? older.planType,
    rateLimitReachedType:
      newer.rateLimitReachedType ?? older.rateLimitReachedType,
  };
}

// Wire plan slugs -> the labels Codex itself shows in /status, copied from
// openai/codex rust-v0.179.0 codex-rs/tui/src/subscription.rs
// (SubscriptionDisplay::Status; the plans it does not name take KnownPlan::display_name
// in codex-rs/protocol/src/auth.rs). Typed over the whole PlanType union, so a
// schema regen that adds a plan fails the typecheck until it has a label.
// A slug outside the union passes through verbatim.
const CODEX_PLAN_DISPLAY_NAMES: Record<PlanType, string> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro 200",
  prolite: "Pro 100",
  promax: "Pro 500",
  team: "Business",
  self_serve_business_usage_based: "Business",
  business: "Enterprise",
  self_serve_business_prolite: "Business Premium",
  enterprise_cbp_automation: "Enterprise (Automation)",
  enterprise_cbp_usage_based: "Enterprise",
  enterprise: "Enterprise",
  ent26: "Enterprise",
  hc_consumption: "Enterprise",
  law: "Enterprise",
  finserv: "Enterprise",
  edu: "Edu",
  edu_plus: "Edu Plus",
  edu_pro: "Edu Pro",
  sci: "Academic Researchers",
  sci_plus: "Academic Researchers Plus",
  unknown: "Unknown",
};

// RateLimitSnapshot -> isomux's backend-agnostic reading. Exported for tests.
// Windows come back in DISPLAY order, longest first (the plan-shaped one
// leads); which of them the pill shows is the orchestrator's call. Clamping
// happens here, at the wire boundary. "unavailable" means the app-server
// answered with no usable window - authoritative enough to clear the pill.
export function normalizeCodexSubscriptionUsage(
  snapshot: RateLimitSnapshot | null | undefined,
): SubscriptionUsageResult {
  if (!snapshot) return { kind: "unknown" };
  const scored: { window: SubscriptionUsageWindow; minutes: number }[] = [];
  for (const win of [snapshot.primary, snapshot.secondary]) {
    const w = win as RateLimitWindow | null | undefined;
    if (!w) continue;
    if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent))
      continue;
    const minutes =
      typeof w.windowDurationMins === "number" &&
      Number.isFinite(w.windowDurationMins)
        ? w.windowDurationMins
        : 0;
    scored.push({
      window: {
        label: codexWindowLabel(minutes || null),
        shortLabel: codexWindowShortLabel(minutes || null),
        durationMins: minutes || null,
        usedPercent: Math.max(0, Math.min(100, w.usedPercent)),
        resetsAtMs: codexResetsAtMs(w.resetsAt),
      },
      minutes,
    });
  }
  if (scored.length === 0) return { kind: "unavailable" };
  // Longest first; Array.prototype.sort is stable, so equal durations keep
  // primary-before-secondary order.
  scored.sort((a, b) => b.minutes - a.minutes);
  return {
    kind: "usage",
    usage: {
      plan: snapshot.planType
        ? (CODEX_PLAN_DISPLAY_NAMES[snapshot.planType] ?? snapshot.planType)
        : null,
      windows: scored.map((s) => s.window),
    },
  };
}

// When the usage limit that stopped a turn resets, from the account's
// rate-limit snapshot (epoch ms), or null when the snapshot does not say.
// rateLimitReachedType "rate_limit_reached" is a window limit; the workspace
// credit and usage-limit types, and a reached spend control, do not end at a
// window reset, so they give null. A snapshot that does not name the type
// counts only when a window is at 100%. The reset is the latest one among the
// windows at the limit (both must reset before a turn can run), or, when none
// reports 100%, among the fullest windows. Exported for tests.
export function codexUsageLimitResetMs(
  snapshot: RateLimitSnapshot | null,
): number | null {
  if (!snapshot || snapshot.spendControlReached === true) return null;
  const reached = snapshot.rateLimitReachedType;
  if (reached !== null && reached !== "rate_limit_reached") return null;
  const windows = [snapshot.primary, snapshot.secondary].flatMap((w) => {
    const at = w ? codexResetsAtMs(w.resetsAt) : null;
    return w && at !== null ? [{ used: w.usedPercent, at }] : [];
  });
  const full = windows.filter((w) => w.used >= 100);
  if (reached === null && full.length === 0) return null;
  const top = Math.max(...windows.map((w) => w.used));
  const chosen = full.length > 0 ? full : windows.filter((w) => w.used === top);
  if (chosen.length === 0) return null;
  return Math.max(...chosen.map((w) => w.at));
}

// The rate limits one session knows: the pushed updates and the reads.
export class CodexRateLimits {
  // Latest known subscription rate limits for the signed-in ChatGPT account,
  // keyed by metered limitId (see codexLimitKey). Fed by
  // `account/rateLimits/updated` notifications and, until one arrives, a
  // single `account/rateLimits/read`. Describes the ACCOUNT, not this thread,
  // so every agent on the same CODEX_HOME sees the same figures. Buckets are
  // kept apart rather than flattened: an account can meter more than one
  // thing, and blending two meters would invent a number.
  private rateLimitBuckets = new Map<string, RateLimitSnapshot>();
  private rateLimitObservedAtMs = new Map<string, number>();
  private rateLimitBucketRevision = new Map<string, number>();
  private rateLimitsRevision = 0;
  private rateLimitsReadInFlight: Promise<boolean> | null = null;
  // Set once a read has come back (successfully or not). Distinguishes "no
  // rate-limit data because nothing has been asked or pushed yet" (unknown)
  // from "asked, and this account reports none" (authoritative).
  private rateLimitsReadSettled = false;

  constructor(
    private readonly session: Pick<
      CodexSessionAccess,
      "bootstrapped" | "closed" | "bootstrapError" | "request"
    >,
  ) {}

  // When the usage limit of the displayed bucket resets (codexUsageLimitResetMs).
  resetsAtMs(): number | null {
    return codexUsageLimitResetMs(
      pickCodexLimitBucket(this.rateLimitBuckets)?.snapshot ?? null,
    );
  }

  async getSubscriptionUsage(options?: {
    forceRefresh?: boolean;
  }): Promise<SubscriptionUsageResult> {
    // Periodic samples use pushed data. An on-demand self-check always asks
    // app-server, while concurrent callers still share one request.
    const refreshed =
      options?.forceRefresh || this.rateLimitBuckets.size === 0
        ? await this.readRateLimits()
        : false;
    const bucket = pickCodexLimitBucket(this.rateLimitBuckets);
    if (bucket) {
      const normalized = normalizeCodexSubscriptionUsage(bucket.snapshot);
      if (normalized.kind !== "usage") return normalized;
      const observedAtMs = this.rateLimitObservedAtMs.get(bucket.key);
      // Both bucket write paths stamp this map. If that invariant ever breaks,
      // keep the manager's prior sample instead of inventing a newer time.
      if (observedAtMs === undefined) return { kind: "unknown" };
      return {
        ...normalized,
        observedAtMs,
        refreshed: options?.forceRefresh && refreshed ? true : undefined,
      };
    }
    // No data. Only authoritative once a read actually came back: before that
    // we simply haven't asked yet, and clearing would blank a live pill on
    // every session replacement.
    return this.rateLimitsReadSettled
      ? { kind: "unavailable" }
      : { kind: "unknown" };
  }

  // Merge a sparse rolling update into the matching bucket. A null field in an
  // update means "not included this time" and must NOT clear a value already
  // observed (see AccountRateLimitsUpdatedNotification's doc comment). Fields
  // are merged one by one rather than object-spread so a schema addition can't
  // silently ride in as an unmerged wholesale replacement.
  mergeRateLimits(next: RateLimitSnapshot): void {
    const key = resolveCodexUpdateKey(this.rateLimitBuckets, next);
    // Ambiguous id-less update against several meters - see
    // resolveCodexUpdateKey. Dropping beats misfiling.
    if (key === null) return;
    const prev = this.rateLimitBuckets.get(key);
    this.rateLimitBuckets.set(
      key,
      prev ? mergeRateLimitSnapshots(prev, next) : next,
    );
    // This is the receipt time of the merged snapshot. Nullable fields that
    // the sparse push omits can still come from an older snapshot.
    this.rateLimitObservedAtMs.set(key, Date.now());
    this.rateLimitBucketRevision.set(key, ++this.rateLimitsRevision);
  }

  // Fold a `account/rateLimits/read` response in as an OLDER baseline. It was
  // issued before anything that arrived while it was in flight, so a
  // notification that overtook it keeps its fresher numbers - but the baseline
  // still fills whatever that notification left null. Dropping it wholesale
  // (the first version of this) meant a sparse percentage-only push followed
  // by a full read never recovered the window's duration, and therefore its
  // label and reset time.
  private mergeRateLimitsBaseline(
    baseline: RateLimitSnapshot,
    // The response map's key is the AUTHORITATIVE metered limit id; the
    // snapshot's own limitId is nullable metadata that may be absent even when
    // the entry is keyed. Callers pass the map key when they have one, so a
    // `{ codex: {limitId: null, ...} }` entry files under "codex" and not
    // under the legacy bucket, where it could lose selection.
    keyOverride?: string,
    requestRevision = this.rateLimitsRevision,
  ): void {
    const key = keyOverride ?? codexLimitKey(baseline);
    const current = this.rateLimitBuckets.get(key);
    const currentIsNewer =
      (this.rateLimitBucketRevision.get(key) ?? 0) > requestRevision;
    this.rateLimitBuckets.set(
      key,
      !current
        ? baseline
        : currentIsNewer
          ? mergeRateLimitSnapshots(baseline, current)
          : mergeRateLimitSnapshots(current, baseline),
    );
    if (!currentIsNewer) {
      this.rateLimitObservedAtMs.set(key, Date.now());
      this.rateLimitBucketRevision.set(key, ++this.rateLimitsRevision);
    }
  }

  // `account/rateLimits/read`, deduped so concurrent refreshes share one
  // request. Failures are swallowed - the caller reports "unknown" and keeps
  // whatever it had. Deliberately re-attemptable on a later call, so a user
  // who signs in mid-session starts seeing the pill without a restart.
  readRateLimits(): Promise<boolean> {
    if (this.rateLimitsReadInFlight) return this.rateLimitsReadInFlight;
    const inFlight: Promise<boolean> = (async () => {
      try {
        await this.session.bootstrapped();
        if (this.session.closed() || this.session.bootstrapError())
          return false;
        const requestRevision = this.rateLimitsRevision;
        const resp = await this.session.request<GetAccountRateLimitsResponse>(
          "account/rateLimits/read",
        );
        this.rateLimitsReadSettled = true;
        // A completed read is authoritative for every bucket that existed
        // before it began. Remove those snapshots before folding in the
        // response, but preserve any push that arrived while the read waited.
        for (const key of this.rateLimitBuckets.keys()) {
          if ((this.rateLimitBucketRevision.get(key) ?? 0) > requestRevision)
            continue;
          this.rateLimitBuckets.delete(key);
          this.rateLimitObservedAtMs.delete(key);
          this.rateLimitBucketRevision.delete(key);
        }
        // Everything here is an OLDER baseline than anything pushed while the
        // request was in flight - see mergeRateLimitsBaseline. The historical
        // single-bucket view has no map key of its own, so it files under its
        // own limitId (or the legacy key); the keyed entries file under their
        // MAP key, which is the authoritative metered id.
        if (resp?.rateLimits)
          this.mergeRateLimitsBaseline(
            resp.rateLimits,
            undefined,
            requestRevision,
          );
        for (const [limitId, snap] of Object.entries(
          resp?.rateLimitsByLimitId ?? {},
        )) {
          if (snap)
            this.mergeRateLimitsBaseline(snap, limitId, requestRevision);
        }
        return true;
      } catch {
        // Unauthenticated, API-key-only, or an app-server that doesn't know
        // the method. Not settled: we learned nothing, so the pill keeps
        // whatever it was showing instead of being cleared.
        return false;
      }
    })().finally(() => {
      if (this.rateLimitsReadInFlight === inFlight) {
        this.rateLimitsReadInFlight = null;
      }
    });
    this.rateLimitsReadInFlight = inFlight;
    return inFlight;
  }
}
