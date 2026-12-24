import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { SubscriptionUsageWire } from "../../shared/types.ts";
import type { AgentAuth, SignIn } from "../../shared/contract-shapes.ts";
import { windowElapsedPercent } from "../../shared/account-usage.ts";
import { bandColor } from "./ContextBattery.tsx";
import { useMinuteTick } from "./use-minute-tick.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { useI18n } from "../i18n.tsx";
import type { Translator } from "../../shared/i18n/translate.ts";

// Subscription-allowance indicator, rendered immediately left
// of the context battery. It answers a different question than its neighbor:
// the battery is "how full is THIS conversation", this pill is "how much of
// the PLAN the backend account is signed in to has been burned". It shows two
// limits at once, one row each: the short window (5-hour) above the long one
// (weekly), as tag, bar and number. The server picks the windows
// (`shownIndexes`); every window the backend reports is a popover line.
//
// It shares the battery's LIFECYCLE: the pill always renders, and with no
// reading it shows empty bars and "?" in a ghost color rather than
// disappearing. An indicator that comes and goes is one the eye stops
// trusting, and a missing pill and a zero-usage pill looked the same.
// The unknown copy says outright that some sessions never report one, so the
// "?" doesn't imply a number is hiding somewhere.
//
// The bars fill UP as usage grows, where the battery beside them drains DOWN.
// Nil chose the bars over rings with that cost stated (task 17ac8da6): both
// limits read at a glance, each with its number.
//
// A marker on each bar is the share of the window's period that has passed, so
// a fill beyond its marker is use ahead of the time. The color follows that
// pace (paceColor). With no marker there is no pace, and the row has the
// battery's bands (bandColor).
//
// It also says which sign-in the agent runs on: a line in the popover and the
// hover title, and on the office sign-in the band color tinted toward the
// accent, so the bands keep their meaning and the two sign-ins still differ
// at a glance.

// The rows' tags with no reading, when the server has named no window yet.
const PLACEHOLDER_TAGS = ["5h", "WK"];

// A reading younger than this is presented as current; only older ones get the
// "Reading taken N ago" line in the popover.
const STALE_READING_MS = 15 * 60 * 1000;

// The reset instant is rendered by shared/i18n/time.ts (ruling 12), in the
// reader's language and the machine's zone - the reset matters to whoever is
// looking at the screen, not to the server. The shape is weekdayDateTime,
// which names the weekday: ruling 20 (Nil) put it back after S5's move to the
// short date style dropped it. Each language orders the parts its own way, so
// English reads "Sat, Aug 1, 09:00".

// "2 days 5 hours" / "3 hours 10 min" / "12 min" - rounded, never seconds.
// Exported for tests. The translator is the first argument (ruling 18); the
// unit counts go through tn(), so a language picks its own plural form, and
// the two-unit frames are their own keys rather than a space-joined pair.
export function formatTimeUntil(i18n: Translator, ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const dayText = i18n.tn("common.days", days);
  const hourText = i18n.tn("subscription.duration.hours", hours);
  const minuteText = i18n.t("subscription.duration.minutes", {
    count: minutes,
  });
  if (days && hours)
    return i18n.t("subscription.duration.daysHours", {
      days: dayText,
      hours: hourText,
    });
  if (days) return dayText;
  if (hours)
    return i18n.t("subscription.duration.hoursMinutes", {
      hours: hourText,
      minutes: minuteText,
    });
  return minuteText;
}

// One line per window: "Weekly: 34% used - resets Sat, Aug 1, 09:00 (in 2 days
// 5 hours)". Use plain spaced hyphens, never em dashes.
// `nowMs` is null for the hover tooltip, which renders on every re-render and
// so must stay a pure function of the props - only the popover, whose clock
// is stamped when it opens, gets the countdown.
export function windowLine(
  i18n: Translator,
  w: SubscriptionUsageWire["windows"][number],
  nowMs: number | null,
): string {
  // The window's own label is what the backend reported ("Weekly (Opus)"), so
  // it is data and stays as delivered (ruling 11).
  const parts = { label: w.label, percent: Math.round(w.usedPercent) };
  if (w.resetsAtMs === null) return i18n.t("subscription.window.used", parts);
  const at = formatDateTime(i18n.language, w.resetsAtMs, "weekdayDateTime");
  if (nowMs === null || w.resetsAtMs <= nowMs)
    return i18n.t("subscription.window.usedResets", { ...parts, at });
  return i18n.t("subscription.window.usedResetsIn", {
    ...parts,
    at,
    duration: formatTimeUntil(i18n, w.resetsAtMs - nowMs),
  });
}

// The windows on the pill, as indexes into `usage.windows`, top to bottom. A
// server from before `shownIndexes` names only the headline window. Validates
// rather than trusts: a bad index must not blank the pill or crash the header.
// Exported for tests.
export function shownWindows(usage: SubscriptionUsageWire): number[] {
  const valid = (i: number) => usage.windows[i] !== undefined;
  const shown = (usage.shownIndexes ?? []).filter(valid);
  if (shown.length > 0) return shown;
  return [valid(usage.primaryIndex) ? usage.primaryIndex : 0];
}

// This many points beyond the marker is way ahead. Points, not a ratio: early
// in a period a few percent of use is already a high ratio.
const WAY_AHEAD_POINTS = 25;

// A row's color, from the unrounded used and elapsed percentages. A limit that
// is used up is red however late in the period. The Accounts card
// (AccountUsageCard.tsx) colors its weekly numbers with it too.
export function paceColor(used: number, elapsed: number | null): string {
  if (elapsed === null) return bandColor(used);
  if (used >= 100 || used - elapsed >= WAY_AHEAD_POINTS)
    return "var(--red-text)";
  if (used > elapsed) return "var(--orange-text)";
  return "var(--text-primary)";
}

// The marker as the popover's explanation draws it.
const legendTick: CSSProperties = {
  display: "inline-block",
  width: 2,
  height: 10,
  borderRadius: 1,
  verticalAlign: -1,
  background: "var(--text-primary)",
};

// With no reading the popover shows subscription.unknown instead of the window
// list. Its second sentence exists so the "?" isn't read as "a number exists
// and we lost it": an API key / Bedrock / Vertex session has no plan quota to
// report at all.

export function SubscriptionPill({
  usage,
  signIn,
  auth,
  isMobile,
}: {
  // null/undefined = no reading (no plan limits apply, the backend hasn't
  // reported yet, or the server restarted). The pill still renders, in the
  // ghost-colored "?" state - see the file header.
  usage: SubscriptionUsageWire | null | undefined;
  // The sign-in the agent runs on; undefined when the server has not said,
  // and then the pill says nothing about it.
  signIn?: SignIn;
  // How its engine signs in; "api_key" changes the sign-in line.
  auth?: AgentAuth;
  isMobile?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const i18n = useI18n();
  const { t } = i18n;
  // Stable id so the trigger's aria-controls points at the popover.
  const popoverId = useId();
  // Same fixed-positioning dance as ContextBattery: the header and cwd row
  // clip overflow, so the popover is anchored to the button's viewport rect
  // captured at open time. `atMs` is the clock stamped at that same moment,
  // which the "resets in ..." countdown is measured against.
  const [coords, setCoords] = useState<{
    top: number;
    right: number;
    atMs: number;
  } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const popoverOpen = open && coords !== null;

  // Dismiss on outside pointer / Escape (the popover is not a DOM descendant
  // of the button, so both refs are checked).
  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t)) return;
      if (popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [popoverOpen]);

  // A usable reading, or null. Narrowing it into one const keeps every derived
  // value below on a single fork instead of re-testing `usage` each time; the
  // pill renders either way (see the file header).
  const reading = usage && usage.windows.length > 0 ? usage : null;
  const shown = reading ? shownWindows(reading) : [];

  // Color and fill come from the RAW clamped percentage, the number is only
  // rounded for the label - same contract as the context battery, whose bands
  // key off the raw float. Rounding first would move the color's thresholds.
  const rowColor = (band: string) =>
    signIn === "office"
      ? `color-mix(in srgb, ${band} 70%, var(--accent-text))`
      : band;
  const nowMs = Date.now();
  const rows = reading
    ? shown.map((i) => {
        const w = reading.windows[i];
        const used = Math.max(0, Math.min(100, w.usedPercent));
        const percent = Math.round(used);
        const elapsed = windowElapsedPercent(w, nowMs);
        return {
          // Backend data, shown as delivered. A server from before the field
          // sends none, and a window of unknown length has none.
          tag: w.shortLabel ?? "",
          used,
          elapsed,
          number: `${percent}%`,
          color: rowColor(paceColor(used, elapsed)),
          name: t("subscription.window.used", { label: w.label, percent }),
        };
      })
    : PLACEHOLDER_TAGS.map((tag) => ({
        tag,
        used: 0,
        elapsed: null,
        // Plain ASCII on purpose - no iOS auto-emoji risk (unlike ？/⍰), same
        // rule the battery's unknown label follows.
        number: "?",
        color: rowColor("var(--text-ghost)"),
        name: null,
      }));
  // A popover line has its row's color. With no marker it keeps the popover's
  // own, and a window that is not on the pill is dim, so a "WK" row that is
  // Weekly (Opus) can be told from Weekly.
  const lineColor = (windowIndex: number) => {
    const row = rows[shown.indexOf(windowIndex)];
    if (!row) return "var(--text-dim)";
    return row.elapsed === null ? undefined : row.color;
  };
  const showsElapsed = rows.some((row) => row.elapsed !== null);
  useMinuteTick(showsElapsed);

  const planLine = reading?.plan
    ? t("subscription.plan", { plan: reading.plan })
    : null;
  const caveat = t("subscription.caveat");
  // An agent whose engine signs in with a key (auth "api_key") says so:
  // its account is billed by the API, and has no plan reading.
  const signInLine =
    auth === "api_key"
      ? signIn === "office"
        ? t("subscription.apiKey.office")
        : signIn === "individual"
          ? t("subscription.apiKey.individual")
          : null
      : signIn === "office"
        ? t("subscription.signIn.office")
        : signIn === "individual"
          ? t("subscription.signIn.individual")
          : null;
  // Both lists stay in display order.
  const hoverLines = reading
    ? reading.windows.map((w) => windowLine(i18n, w, null))
    : [];
  const popoverLines = reading
    ? reading.windows.map((w) => windowLine(i18n, w, coords?.atMs ?? null))
    : [];
  // How old the reading is. Account data goes stale while an agent sits idle
  // (nothing refreshes it between turns), so the popover says so rather than
  // presenting a week-old number as current - but a fresh reading stays
  // unannotated because the line appears only when it is actually stale.
  const ageLine =
    reading && coords && coords.atMs - reading.observedAtMs > STALE_READING_MS
      ? t("subscription.readingAge", {
          age: formatTimeUntil(i18n, coords.atMs - reading.observedAtMs),
        })
      : null;
  const tooltip = (
    reading
      ? [planLine, signInLine, ...hoverLines, caveat]
      : [t("subscription.unknown"), signInLine]
  )
    .filter((line): line is string => line !== null)
    .join("\n");

  const toggle = () => {
    const next = !open;
    if (next && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setCoords({
        top: r.bottom + 6,
        right: Math.max(8, window.innerWidth - r.right),
        atMs: Date.now(),
      });
    }
    setOpen(next);
  };

  return (
    <span
      style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}
    >
      <button
        ref={btnRef}
        onClick={toggle}
        title={isMobile ? undefined : tooltip}
        aria-label={
          reading
            ? t("subscription.ariaWindows", {
                windows: new Intl.ListFormat(i18n.language, {
                  type: "conjunction",
                }).format(rows.flatMap((row) => row.name ?? [])),
              })
            : t("subscription.ariaUnknown")
        }
        aria-expanded={popoverOpen}
        aria-controls={popoverOpen ? popoverId : undefined}
        data-testid="subscription-pill"
        data-sign-in={signIn}
        style={{
          // One grid for both rows, so their bars and numbers line up.
          display: "inline-grid",
          gridTemplateColumns: "auto 18px auto",
          alignItems: "center",
          alignContent: "center",
          columnGap: 3,
          rowGap: 3,
          // Two rows high, so a single row is as easy to tap.
          minHeight: 21,
          fontFamily: "'JetBrains Mono',monospace",
          fontSize: 9,
          fontWeight: 600,
          whiteSpace: "nowrap",
          background: "none",
          border: "none",
          padding: 0,
          margin: 0,
          cursor: "pointer",
          color: "inherit",
          lineHeight: 1,
        }}
      >
        {rows.map((row, i) => (
          <span
            key={i}
            data-testid="subscription-pill-row"
            style={{ display: "contents", color: row.color }}
          >
            <span>{row.tag}</span>
            <span style={{ position: "relative", height: 4 }}>
              {/* The clip is on the bar alone: the marker is taller. */}
              <span
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: 2,
                  overflow: "hidden",
                }}
              >
                {/* track. With no reading it is the only mark left, so it
                  carries more weight than the track behind a real fill -
                  matching how the battery's empty shell stays legible. */}
                <span
                  style={{
                    position: "absolute",
                    inset: 0,
                    background: "currentColor",
                    opacity: reading ? 0.3 : 0.55,
                  }}
                />
                <span
                  data-testid="subscription-pill-fill"
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: 0,
                    width: `${row.used}%`,
                    background: "currentColor",
                  }}
                />
              </span>
              {row.elapsed !== null && (
                <span
                  data-testid="subscription-pill-elapsed"
                  style={{
                    position: "absolute",
                    top: -2,
                    bottom: -2,
                    left: `${row.elapsed}%`,
                    // Keeps the marker inside the bar at both ends.
                    transform: `translateX(-${row.elapsed}%)`,
                    width: 2,
                    borderRadius: 1,
                    background: "var(--text-primary)",
                  }}
                />
              )}
            </span>
            {/* Wide enough for two digits, so the header does not move when
              the first reading replaces the "?". */}
            <span style={{ minWidth: "3ch", textAlign: "right" }}>
              {row.number}
            </span>
          </span>
        ))}
      </button>
      {popoverOpen && (
        <div
          ref={popRef}
          id={popoverId}
          role="tooltip"
          style={{
            position: "fixed",
            top: coords.top,
            right: coords.right,
            zIndex: 1000,
            maxWidth: 280,
            padding: "8px 10px",
            background: "var(--bg-surface-solid)",
            border: "1px solid var(--border-medium)",
            borderRadius: 6,
            boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
            color: "var(--text-secondary)",
            fontSize: 12,
            lineHeight: 1.4,
            fontWeight: 400,
            whiteSpace: "normal",
          }}
        >
          {reading ? (
            <>
              {planLine && <div>{planLine}</div>}
              {signInLine && <div>{signInLine}</div>}
              {popoverLines.map((line, i) => (
                <div
                  key={i}
                  style={{
                    marginTop: i === 0 ? 4 : 0,
                    color: lineColor(i),
                  }}
                >
                  {line}
                </div>
              ))}
              {showsElapsed && (
                <div
                  data-testid="subscription-pill-elapsed-hint"
                  style={{ marginTop: 6, color: "var(--text-dim)" }}
                >
                  {i18n.rich("subscription.elapsedHint", {
                    tick: <span style={legendTick} />,
                  })}
                </div>
              )}
              {ageLine && (
                <div style={{ marginTop: 6, color: "var(--text-dim)" }}>
                  {ageLine}
                </div>
              )}
              <div style={{ marginTop: 6, color: "var(--text-dim)" }}>
                {caveat}
              </div>
            </>
          ) : (
            <>
              {t("subscription.unknown")}
              {signInLine && <div style={{ marginTop: 6 }}>{signInLine}</div>}
            </>
          )}
        </div>
      )}
    </span>
  );
}
