import { useEffect, useId, useRef, useState } from "react";
import type { SubscriptionUsageWire } from "../../shared/types.ts";
import type { AgentAuth, SignIn } from "../../shared/contract-shapes.ts";
import { bandColor } from "./ContextBattery.tsx";
import { getUsagePin, setUsagePin, type UsagePin } from "../device-settings.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { useI18n } from "../i18n.tsx";
import type { Translator } from "../../shared/i18n/translate.ts";

// Subscription-allowance indicator, rendered immediately left
// of the context battery. It answers a different question than its neighbor:
// the battery is "how full is THIS conversation", this pill is "how much of
// the PLAN the backend account is signed in to has been burned". The number
// comes from whichever window is closest to its limit, among the windows for
// the agent's model (the server picks it and says so in `primaryIndex`); every
// window the backend reports is a popover
// row, and the leading one is marked there. The pill itself carries that
// window's short tag ("5h", "WK") beside the ring, so the number is never
// ambiguous at a glance.
//
// It shares the battery's LIFECYCLE: the pill always
// renders, and with no reading it shows an empty ring and "?" in a ghost color
// rather than disappearing. An indicator that comes and goes is one the eye
// stops trusting, and a missing pill and a zero-usage pill looked the same.
// The unknown copy says outright that some sessions never report one, so the
// "?" doesn't imply a number is hiding somewhere.
//
// One deliberate difference from the battery: it fills UP as usage grows, where
// the battery drains DOWN, and it's a ring rather than a battery shell - two
// same-shaped meters with opposite polarity sitting side by side would be a
// trap.
// The color bands are shared with the battery on purpose (bandColor: < 50 dim,
// 50-74 orange, >= 75 red), keyed off the used percentage.
//
// It also says which sign-in the agent runs on: a line in the popover and the
// hover title, and on the office sign-in the band color tinted toward the
// accent, so the bands keep their meaning and the two sign-ins still differ
// at a glance.

// Circle geometry for the ring gauge, in the 24x24 viewBox.
const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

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

// Which window the number tracks, given the server's auto pick and the
// viewer's pin. Exported for tests.
//
// Window labels are NOT unique in general - two Codex windows of equal
// duration render identically, and a server-supplied Claude model_scoped name
// can collide with a fixed one - so a label-only lookup could silently track a
// different limit than the row that was clicked. A pin therefore carries both
// the label and the index it was clicked at, resolved in this order:
//   1. the stored index still holds that label -> use it. Exact, and the only
//      branch that can tell two same-labelled rows apart.
//   2. the label appears exactly once elsewhere -> use that. This is the
//      provider reordering its windows, where the index is stale but the
//      intent is unambiguous.
//   3. anything else - the window is gone, or the label is now ambiguous and
//      we cannot tell which row was meant -> fall back to auto. Showing the
//      most constrained window is always defensible; tracking the wrong limit
//      while claiming to be pinned is not.
export function resolveTrackedWindow(
  windows: SubscriptionUsageWire["windows"],
  primaryIndex: number,
  pin: UsagePin | null,
): { index: number; pinned: boolean } {
  if (pin) {
    if (windows[pin.index]?.label === pin.label) {
      return { index: pin.index, pinned: true };
    }
    const matches: number[] = [];
    windows.forEach((w, i) => {
      if (w.label === pin.label) matches.push(i);
    });
    if (matches.length === 1) return { index: matches[0], pinned: true };
  }
  // Validate rather than trust: an out-of-range index from an older server
  // must not blank the pill or crash the header.
  const auto =
    primaryIndex >= 0 && primaryIndex < windows.length ? primaryIndex : 0;
  return { index: auto, pinned: false };
}

// The one non-data string in the popover's chooser lives at
// subscription.autoChoice: "Auto" alone wouldn't say auto-WHAT, and the
// parenthetical is the whole rule in two words. The chooser's own heading is
// subscription.chooserHint.
//
// With no reading the popover shows subscription.unknown instead of the window
// list. Its second sentence exists so the "?" isn't read as "a number exists
// and we lost it": an API key / Bedrock / Vertex session has no plan quota to
// report at all.

export function SubscriptionPill({
  usage,
  signIn,
  auth,
  agentId,
  provider,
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
  // Both are the pin's storage key - see getUsagePin. `provider` is the
  // agent's engine, so a pin never crosses from one provider's windows to
  // another's.
  agentId: string;
  provider: string;
  isMobile?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Mirror of the stored pin, seeded once from localStorage. LogView keys this
  // component on agent + provider, so an agent or engine switch REMOUNTS it and
  // this initializer re-runs - no prop-into-state effect to keep in sync.
  const i18n = useI18n();
  const { t } = i18n;
  const [pin, setPin] = useState<UsagePin | null>(() =>
    getUsagePin(agentId, provider),
  );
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
  const tracked = reading
    ? resolveTrackedWindow(reading.windows, reading.primaryIndex, pin)
    : null;
  const headline = reading && tracked ? reading.windows[tracked.index] : null;

  const choose = (next: UsagePin | null) => {
    setUsagePin(agentId, provider, next);
    setPin(next);
  };

  // Color and fill come from the RAW clamped percentage, the number is only
  // rounded for the label - same contract as the context battery, whose bands
  // key off the raw float. Rounding first would paint 49.6% orange, i.e. a
  // different threshold than the one the two indicators are supposed to share.
  const rawUsed = headline
    ? Math.max(0, Math.min(100, headline.usedPercent))
    : 0;
  const used = Math.round(rawUsed);
  const band = reading ? bandColor(rawUsed) : "var(--text-ghost)";
  const color =
    signIn === "office"
      ? `color-mix(in srgb, ${band} 70%, var(--accent-text))`
      : band;
  const dash = (RING_CIRCUMFERENCE * rawUsed) / 100;
  // "?" is plain ASCII on purpose - no iOS auto-emoji risk (unlike ？/⍰), same
  // rule the battery's unknown label follows.
  const label = reading ? `${used}%` : "?";
  // Which window the number is from ("5h", "WK"), beside the ring: backend
  // data, shown as delivered. A server from before the field sends none, and a
  // window of unknown length has none; the pill then shows no tag.
  const tag =
    typeof headline?.shortLabel === "string" && headline.shortLabel.length > 0
      ? headline.shortLabel
      : null;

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
  // Both lists stay in display order. What identifies the window behind the
  // number is the popover's bullet + bold on that row and the button's
  // accessible name ("5-hour plan allowance 95% used"), NOT position.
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
      style={{
        display: "inline-flex",
        alignItems: "center",
        flexShrink: 0,
        color,
      }}
    >
      <button
        ref={btnRef}
        onClick={toggle}
        title={isMobile ? undefined : tooltip}
        aria-label={
          headline && tracked
            ? t(
                tracked.pinned
                  ? "subscription.ariaTrackedPinned"
                  : "subscription.ariaTracked",
                { label: headline.label, used },
              )
            : t("subscription.ariaUnknown")
        }
        aria-expanded={popoverOpen}
        aria-controls={popoverOpen ? popoverId : undefined}
        data-testid="subscription-pill"
        data-sign-in={signIn}
        style={{
          display: "inline-flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 1,
          background: "none",
          border: "none",
          padding: 0,
          margin: 0,
          cursor: "pointer",
          color: "inherit",
          lineHeight: 1,
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          <svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            aria-hidden="true"
            style={{ display: "block", flexShrink: 0 }}
          >
            {/* track. With no reading the ring is the only mark left, so it
              carries a bit more weight than the track behind a real arc -
              matching how the battery's empty shell stays legible. */}
            <circle
              cx={12}
              cy={12}
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={5}
              opacity={reading ? 0.3 : 0.55}
            />
            {/* used arc, starting at 12 o'clock and filling clockwise */}
            {rawUsed > 0 && (
              <circle
                cx={12}
                cy={12}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={5}
                strokeDasharray={`${dash} ${RING_CIRCUMFERENCE - dash}`}
                transform="rotate(-90 12 12)"
              />
            )}
          </svg>
          {tag && (
            <span
              style={{
                fontFamily: "'JetBrains Mono',monospace",
                fontSize: 9,
                fontWeight: 600,
                whiteSpace: "nowrap",
                lineHeight: 1,
              }}
            >
              {tag}
            </span>
          )}
        </span>
        <span
          className="context-battery-pct"
          style={{
            fontFamily: "'JetBrains Mono',monospace",
            fontSize: 10,
            fontWeight: 600,
            color: "inherit",
            whiteSpace: "nowrap",
            lineHeight: 1,
          }}
        >
          {label}
        </span>
      </button>
      {popoverOpen && (
        <div
          ref={popRef}
          id={popoverId}
          // With a reading this is role="dialog", not role="tooltip": a tooltip
          // is non-interactive descriptive content, and the popover holds the
          // limit chooser's buttons. Without one there is nothing to choose, so
          // it degrades to the battery's plain descriptive tooltip.
          role={reading ? "dialog" : "tooltip"}
          aria-label={reading ? t("subscription.chooserHint") : undefined}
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
          {reading && tracked ? (
            <>
              {planLine && <div>{planLine}</div>}
              {signInLine && <div>{signInLine}</div>}
              <div style={{ marginTop: 4, color: "var(--text-dim)" }}>
                {t("subscription.chooserHint")}
              </div>
              {popoverLines.map((line, i) => (
                <ChoiceRow
                  key={i}
                  text={i === tracked.index ? `\u2022 ${line}` : line}
                  active={i === tracked.index}
                  selected={tracked.pinned && i === tracked.index}
                  onClick={() =>
                    choose({ label: reading.windows[i].label, index: i })
                  }
                />
              ))}
              <ChoiceRow
                text={t("subscription.autoChoice")}
                active={!tracked.pinned}
                selected={!tracked.pinned}
                onClick={() => choose(null)}
              />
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

// One selectable line in the popover's chooser. `active` = this is the window
// the number currently comes from (bulleted and bold); `selected` = this is the
// viewer's explicit choice, which is what aria-pressed reports. The two differ
// on the auto path: a window can be driving the number without being pinned.
function ChoiceRow({
  text,
  active,
  selected,
  onClick,
}: {
  text: string;
  active: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  // Selection reads as an accent-tinted background (--bg-subtle was too faint
  // to notice); hovering tints the row so the rows read as clickable at all.
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-pressed={selected}
      style={{
        display: "block",
        width: "100%",
        textAlign: "left",
        background: selected
          ? "var(--accent-bg)"
          : hovered
            ? "var(--accent-hover)"
            : "none",
        border: "none",
        borderRadius: 4,
        padding: "2px 4px",
        margin: 0,
        cursor: "pointer",
        color: "inherit",
        font: "inherit",
        fontWeight: active ? 600 : 400,
        lineHeight: 1.4,
      }}
    >
      {text}
    </button>
  );
}
