// The full-screen update screen. Every tab of every member shows it while an
// update runs, from the updater's own progress events (ui/update-watch.ts
// holds the rules). Hide always closes it. The tab that launched the update
// reloads itself when the office is back on the new version, unless the
// installer left notes to read (UpdateStatusWire.outcome); other tabs get a
// Reload button.

import { useEffect, useState, type ReactNode } from "react";
import { useAppState, useDispatch } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { elapsedClock } from "../elapsed-clock.ts";
import { onHostedOrigin } from "../device-settings.ts";
import { keepLastInput } from "../member-input.ts";
import { reloadBrowser } from "../reload-browser.ts";
import { CopyButton } from "./CopyButton.tsx";
import { DISCORD_URL, REPO_URL } from "../repo.ts";
import {
  updateScreen,
  visibleScreen,
  watchedRestartSafe,
  watchedStart,
  type UpdateScreen,
} from "../update-watch.ts";
import { CLOUD_HOST } from "../../shared/cloud-host.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import {
  UPDATE_RESTART_AFTER_SECONDS,
  UPDATE_RESTART_NOTICE_AFTER_SECONDS,
  UPDATE_SLOW_AFTER_SECONDS,
  UPDATE_STEP_KEYS,
} from "../../shared/update-steps.ts";

const buttonStyle: React.CSSProperties = {
  padding: "7px 16px",
  borderRadius: 8,
  border: "none",
  background: "var(--accent-text)",
  color: "var(--bg-base)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const quietButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  background: "var(--bg-code)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-light)",
};

function Dots() {
  return (
    <div aria-hidden style={{ display: "flex", gap: 6, marginBottom: 16 }}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: "var(--accent-text)",
            animation: `dotBounce 1.4s ${i * 0.16}s infinite ease-in-out both`,
          }}
        />
      ))}
    </div>
  );
}

// The two lines under the step. First the time since the updater started, by
// this browser's clock, and how long an update takes. A box clock ahead of this
// one shows 0:00, never a negative time. Then whether to restart the server: a
// long update says from when on, when the updater says that it is safe.
// With no start there is no time to count. The page that Caddy shows while the
// office is stopped says the same (scripts/office-down-page.ts).
function UpdateTimeLines({
  started,
  restartSafe,
}: {
  started: number | null;
  restartSafe: boolean;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (started === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  const ranFor = (seconds: number) =>
    started !== null && now - started >= seconds * 1000;
  return (
    <>
      <p
        style={{
          fontSize: 12,
          color: "var(--text-dim)",
          lineHeight: 1.6,
          margin: "4px 0 0",
        }}
      >
        {started !== null && (
          <>
            <span style={{ fontVariantNumeric: "tabular-nums" }}>
              {elapsedClock(now - started)}
            </span>
            {" · "}
          </>
        )}
        {ranFor(UPDATE_SLOW_AFTER_SECONDS)
          ? t("update.screen.slow")
          : t("update.screen.hint")}
      </p>
      <p style={{ fontSize: 13, lineHeight: 1.6, margin: "8px 0 0" }}>
        {started !== null &&
        restartSafe &&
        ranFor(UPDATE_RESTART_NOTICE_AFTER_SECONDS) ? (
          <RestartWay
            started={ranFor(UPDATE_RESTART_AFTER_SECONDS) ? null : started}
          />
        ) : (
          t("update.screen.noRestart")
        )}
      </p>
    </>
  );
}

// How an owner restarts the server: a Hosted one in the customer's account.
// With the start of the update, also from when on.
function RestartWay({ started }: { started: number | null }) {
  const { t, rich, language } = useI18n();
  const times =
    started === null
      ? null
      : {
          start: formatDateTime(language, started, "timeShort"),
          end: formatDateTime(
            language,
            started + UPDATE_RESTART_AFTER_SECONDS * 1000,
            "timeShort",
          ),
        };
  if (!onHostedOrigin())
    return times
      ? t("update.screen.restartSelfHostedBy", times)
      : t("update.screen.restartSelfHosted");
  const account = {
    host: (
      <a
        href={`https://${CLOUD_HOST}`}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: "var(--accent-text)" }}
      >
        {CLOUD_HOST}
      </a>
    ),
    strong: (chunk: ReactNode) => <strong>{chunk}</strong>,
  };
  return times
    ? rich("update.screen.restartHostedBy", { ...times, ...account })
    : rich("update.screen.restartHosted", account);
}

// The installer's messages, as written (they come from the box in English).
export function UpdateOutcomeNotes({
  title,
  messages,
}: {
  title: string;
  messages: string[];
}) {
  return (
    <div style={{ marginTop: 16, textAlign: "left", width: "100%" }}>
      <h3 style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>{title}</h3>
      <ul
        style={{
          margin: "6px 0 0",
          paddingLeft: 18,
          fontSize: 12,
          lineHeight: 1.6,
          color: "var(--text-dim)",
        }}
      >
        {messages.map((m, i) => (
          <li key={i}>{m}</li>
        ))}
      </ul>
    </div>
  );
}

type FailedScreen = Extract<UpdateScreen, { kind: "failed" }>;

// What the copy button puts on the clipboard for a report. Agents and the
// Isomux team read it, so it stays English and out of the catalog, like the
// Update pane's clipboard text.
function failureReport(s: FailedScreen): string {
  return [
    "Isomux update failed",
    `Running: ${s.version ?? "unknown"}`,
    ...(s.target ? [`Target: ${s.target}`] : []),
    `Step: ${s.phase}`,
    ...(s.message ? [`Message: ${s.message}`] : []),
  ].join("\n");
}

// The updater's own message, so an owner can report a failed update
// without a shell. The step is in the copied report.
function FailureDetails({ screen }: { screen: FailedScreen }) {
  if (!screen.message) return null;
  return (
    <div style={{ marginTop: 12, width: "100%" }}>
      <pre
        style={{
          margin: 0,
          padding: "8px 10px",
          maxHeight: 160,
          overflow: "auto",
          textAlign: "left",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: 12,
          lineHeight: 1.5,
          color: "var(--text-primary)",
          background: "var(--bg-code)",
          border: "1px solid var(--border-light)",
          borderRadius: 8,
          userSelect: "text",
        }}
      >
        {screen.message}
      </pre>
    </div>
  );
}

// Where an owner gets help with a failed update. Both links open a new tab,
// so the office tab stays on this screen.
function HelpLinks() {
  const { rich } = useI18n();
  const link = (href: string) => (inner: React.ReactNode) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: "var(--accent-text)" }}
    >
      {inner}
    </a>
  );
  return (
    <p
      style={{
        fontSize: 12,
        color: "var(--text-dim)",
        lineHeight: 1.6,
        margin: "12px 0 0",
      }}
    >
      {rich("update.screen.nextSteps", {
        issue: link(`${REPO_URL}/issues/new`),
        discord: link(DISCORD_URL),
      })}
    </p>
  );
}

export function UpdateOverlay() {
  const { updateWatch, updateInfo, connected, sessionContext } = useAppState();
  const dispatch = useDispatch();
  const { t } = useI18n();
  const screen = updateScreen(updateWatch, updateInfo, connected);
  // The installer's notes are for owners, like the Update pane. With notes to
  // read, the launching tab (always an owner's) waits for Reload too.
  const notes =
    screen.kind === "done" && sessionContext?.role === "owner"
      ? screen.outcome
      : null;
  const reloadSelf = screen.kind === "done" && screen.clicked && !notes;
  // The failure's step and message are for owners too; the requested path
  // names no step and shows none.
  const failure =
    screen.kind === "failed" &&
    screen.phase !== null &&
    sessionContext?.role === "owner"
      ? screen
      : null;

  useEffect(() => {
    if (!reloadSelf) return;
    keepLastInput();
    reloadBrowser();
  }, [reloadSelf]);

  const shown = visibleScreen(updateWatch, screen);
  if (shown.kind === "none" || reloadSelf) return null;

  const version = (v: string | null) =>
    v ?? t("settings.update.unknownVersion");
  const busy = shown.kind === "running" || shown.kind === "requested";
  const started =
    shown.kind === "running" ? watchedStart(updateWatch, updateInfo) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={busy ? "update-screen-title" : undefined}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-base)",
        animation: "fadeIn 0.2s ease",
      }}
    >
      <div
        role="status"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          maxWidth: 420,
          padding: 24,
          textAlign: "center",
          color: "var(--text-primary)",
        }}
      >
        {busy && (
          <>
            <Dots />
            <h2
              id="update-screen-title"
              style={{ fontSize: 17, fontWeight: 700, margin: 0 }}
            >
              {t("update.screen.title")}
            </h2>
          </>
        )}
        <p
          style={{
            fontSize: 13,
            color: busy ? "var(--text-dim)" : "var(--text-primary)",
            lineHeight: 1.6,
            margin: "8px 0 0",
          }}
        >
          {shown.kind === "running"
            ? t(UPDATE_STEP_KEYS[shown.step])
            : shown.kind === "requested"
              ? t("update.screen.requested")
              : shown.kind === "done"
                ? t("update.screen.done", { version: version(shown.version) })
                : t("update.screen.failed", {
                    version: version(shown.version),
                  })}
        </p>
        {busy && (
          <UpdateTimeLines
            key={started}
            started={started}
            restartSafe={watchedRestartSafe(updateWatch, updateInfo)}
          />
        )}
        {shown.kind === "done" && notes && (
          <UpdateOutcomeNotes
            title={t("update.outcome.title")}
            messages={notes.messages}
          />
        )}
        {shown.kind === "failed" && failure && (
          <>
            <FailureDetails screen={failure} />
            <HelpLinks />
          </>
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 20 }}>
          {shown.kind === "done" && (
            <button onClick={() => reloadBrowser()} style={buttonStyle}>
              {t("update.screen.reload")}
            </button>
          )}
          {shown.kind === "failed" && failure && (
            <CopyButton getText={() => failureReport(failure)} size={30} />
          )}
          <button
            onClick={() => dispatch({ type: "update_hide", screen: shown })}
            style={quietButtonStyle}
          >
            {t("update.screen.hide")}
          </button>
        </div>
      </div>
    </div>
  );
}
