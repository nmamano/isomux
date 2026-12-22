// The Claude subscription usage reading: the SDK's rate-limit windows as
// isomux shows them.
import { MODEL_FAMILIES } from "../../../shared/types.ts";
import type { ModelFamily } from "../../../shared/types.ts";
import type {
  SubscriptionUsageResult,
  SubscriptionUsageWindow,
} from "../types.ts";

// Which claude.ai rate-limit windows isomux surfaces, in DISPLAY order (the
// pill picks its number by usage, not by this order - see agent-manager).
// seven_day leads because it's the one people mean by "my plan allowance";
// the shorter and per-model windows follow.
//
// A fixed window whose key the SDK's live gating signal cannot name stays out:
// a number that cannot explain anything the agent runs into is worse than no
// number. seven_day_oauth_apps is one such window; it meters third-party OAuth
// apps rather than this session.
// extra_usage (overage credits) is a different currency and stays out too.
// `short` is the tag the pill shows beside its bar. Every weekly window,
// per-model ones included, is "WK": the popover names the model.
const WEEKLY_SHORT_LABEL = "WK";
const WEEKLY_MINS = 7 * 24 * 60;
const CLAUDE_RATE_LIMIT_WINDOWS: {
  key: string;
  label: string;
  short: string;
  mins: number;
  // The model family the window limits; absent for an account window.
  family?: ModelFamily;
}[] = [
  {
    key: "seven_day",
    label: "Weekly",
    short: WEEKLY_SHORT_LABEL,
    mins: WEEKLY_MINS,
  },
  { key: "five_hour", label: "5-hour", short: "5h", mins: 5 * 60 },
  {
    key: "seven_day_opus",
    label: "Weekly (Opus)",
    short: WEEKLY_SHORT_LABEL,
    mins: WEEKLY_MINS,
    family: "opus",
  },
  {
    key: "seven_day_sonnet",
    label: "Weekly (Sonnet)",
    short: WEEKLY_SHORT_LABEL,
    mins: WEEKLY_MINS,
    family: "sonnet",
  },
];

// The model family a per-model window limits, from the server's display name
// ("Fable", "Claude Fable 5" -> "fable"). A name that names no family gives
// the name lower-cased, which equals no agent's modelFamily.
function claudeWindowFamily(displayName: string): string {
  const words = displayName.toLowerCase().split(/[^a-z0-9]+/);
  return (
    MODEL_FAMILIES.find((m) => words.includes(m.family))?.family ??
    displayName.toLowerCase()
  );
}

// Minimum gap between actual /usage control RPCs per conversation. The
// orchestrator refreshes on every cumulative-usage event (many per turn) so a
// runaway loop stays visible while it runs; for Codex that's a cache read of
// pushed data, but for Claude it's a round trip to the CLI. Throttling HERE
// rather than in the orchestrator keeps the cost policy with the backend that
// pays it, and keeps Codex's cheap path unthrottled.
export const CLAUDE_USAGE_MIN_INTERVAL_MS = 60_000;

// ISO 8601 -> epoch ms, null for anything unparseable. The SDK types resets_at
// as `string | null`, but this whole path is defensive by design.
function parseResetsAt(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// One window entry -> our shape, or null when there's nothing to show.
// utilization is nullable in the SDK types (the window exists, the number
// isn't in yet); clamping happens here, at the boundary with the unstable
// API, so nothing downstream has to trust the range.
function claudeWindow(
  raw: unknown,
  label: string,
  shortLabel: string,
  durationMins: number,
  modelFamily?: string,
): SubscriptionUsageWindow | null {
  if (!raw || typeof raw !== "object") return null;
  const { utilization, resets_at } = raw as {
    utilization?: unknown;
    resets_at?: unknown;
  };
  if (typeof utilization !== "number" || !Number.isFinite(utilization))
    return null;
  return {
    label,
    shortLabel,
    durationMins,
    usedPercent: Math.max(0, Math.min(100, utilization)),
    resetsAtMs: parseResetsAt(resets_at),
    ...(modelFamily === undefined ? {} : { modelFamily }),
  };
}

// The usage call without its scan of the account's local transcripts (the
// answer's `behaviors`, which isomux never reads): on a sign-in shared by many
// agents the scan took 15-24 s, where the plan limits alone take about 1 s.
export const USAGE_LIMITS_ONLY = { skipBehaviors: true } as const;

// The Claude plan slug ("max") as its name ("Max").
function claudePlanName(slug: string): string {
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

// Shape the experimental /usage response into isomux's backend-agnostic form.
// Exported for tests. Every field is validated at runtime because the source
// API is explicitly unstable.
//
// The three outcomes are distinct on purpose (see SubscriptionUsageResult):
// `rate_limits_available: false` is the AUTHORITATIVE "this account has no
// plan allowance" (API key / Bedrock / Vertex), so it clears the pill; a
// response we can't make sense of at all is "unknown" and leaves the previous
// reading alone.
export function normalizeClaudeSubscriptionUsage(
  raw: unknown,
): SubscriptionUsageResult {
  if (!raw || typeof raw !== "object") return { kind: "unknown" };
  const resp = raw as {
    subscription_type?: unknown;
    rate_limits_available?: unknown;
    rate_limits?: unknown;
  };
  if (typeof resp.rate_limits_available !== "boolean")
    return { kind: "unknown" };
  if (!resp.rate_limits_available) return { kind: "unavailable" };
  const limits = resp.rate_limits;
  if (!limits || typeof limits !== "object") return { kind: "unavailable" };
  const byKey = limits as Record<string, unknown>;
  const windows: SubscriptionUsageWindow[] = [];
  for (const { key, label, short, mins, family } of CLAUDE_RATE_LIMIT_WINDOWS) {
    const win = claudeWindow(byKey[key], label, short, mins, family);
    if (win) windows.push(win);
  }
  // Per-model weekly windows the server sends as a list. Additive and
  // server-labelled ("Fable"). Each limits only its own model, so it carries
  // that model's family: the pill's rows come from the windows closest to
  // its limit among those that apply to the agent's model.
  const modelScopedNames = new Set<string>();
  if (Array.isArray(byKey.model_scoped)) {
    for (const entry of byKey.model_scoped) {
      const name = (entry as { display_name?: unknown } | null)?.display_name;
      if (typeof name !== "string" || name.length === 0) continue;
      const win = claudeWindow(
        entry,
        `Weekly (${name})`,
        WEEKLY_SHORT_LABEL,
        WEEKLY_MINS,
        claudeWindowFamily(name),
      );
      if (!win) continue;
      windows.push(win);
      modelScopedNames.add(name);
    }
  }
  // DISABLE_TELEMETRY suppresses the model_scoped convenience list, but the
  // same experimental response still carries per-model windows in its
  // canonical limits list. Union both sources so limits-only models remain
  // visible, with model_scoped winning when both shapes name the same model.
  if (Array.isArray(byKey.limits)) {
    for (const entry of byKey.limits) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as {
        kind?: unknown;
        percent?: unknown;
        resets_at?: unknown;
        scope?: unknown;
      };
      if (row.kind !== "weekly_scoped") continue;
      const scope = row.scope;
      if (!scope || typeof scope !== "object") continue;
      const model = (scope as { model?: unknown }).model;
      if (!model || typeof model !== "object") continue;
      const name = (model as { display_name?: unknown }).display_name;
      if (
        typeof name !== "string" ||
        name.length === 0 ||
        modelScopedNames.has(name)
      ) {
        continue;
      }
      const win = claudeWindow(
        { utilization: row.percent, resets_at: row.resets_at },
        `Weekly (${name})`,
        WEEKLY_SHORT_LABEL,
        WEEKLY_MINS,
        claudeWindowFamily(name),
      );
      if (!win) continue;
      windows.push(win);
      modelScopedNames.add(name);
    }
  }
  // The account has plan limits, but the response carried no usable number:
  // authoritative enough to clear rather than to freeze a stale figure.
  if (windows.length === 0) return { kind: "unavailable" };
  return {
    kind: "usage",
    usage: {
      plan:
        typeof resp.subscription_type === "string"
          ? claudePlanName(resp.subscription_type)
          : null,
      windows,
    },
  };
}
