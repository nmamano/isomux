import {
  useEffect,
  useCallback,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAppState, useDispatch } from "../store.tsx";
import { useI18n } from "../i18n.tsx";
import { formatDateTime, sessionTime } from "../../shared/i18n/time.ts";
import {
  DEFAULT_LANGUAGE,
  type SupportedLanguageCode,
} from "../../shared/languages.ts";
import { CopyButton } from "./CopyButton.tsx";
import { Data } from "./Data.tsx";
import { UpdateOutcomeNotes } from "./UpdateOverlay.tsx";
import {
  OwnChangesNote,
  OwnFilesList,
  openFilesStop,
  ownBase,
  ownCount,
  useOwnChangesReread,
} from "./OwnChanges.tsx";
import { LoadingDots } from "./LoadingDots.tsx";
import { Btn } from "../integrations/kit.tsx";
import { ApiError, apiFetch } from "../api.ts";
import { errorText } from "../error-text.ts";
import type { OwnFiles, UpdateStatusWire } from "../../shared/types.ts";
import {
  buildCommitNotice,
  restartNotice,
  securityUpdateDue,
  type CommitNotice,
} from "../../shared/update-notice.ts";
import { CLOUD_HOST } from "../../shared/cloud-host.ts";

const REPO = "nmamano/isomux";
const CLOUD = `https://${CLOUD_HOST}`;

// Where an image deployment's owner learns to deploy a release
// (UpdateApply "image"; the server picks the platform).
const IMAGE_GUIDES = {
  kubernetes: "https://isomux.com/docs/hosting-kubernetes#update-the-office",
  render: "https://isomux.com/docs/hosting-render#update-the-office",
  container:
    "https://github.com/nmamano/isomux/blob/main/deploy/container/reference.md#updates",
  homebrew: "https://isomux.com/docs/hosting-local#update-with-homebrew",
} as const;

// Not a component, so the language arrives as an argument (ruling 18). The
// clipboard builders above pass DEFAULT_LANGUAGE on purpose: their whole text
// is agent-facing and stays English.
function formatDate(language: SupportedLanguageCode, iso: string): string {
  if (!iso) return "";
  return formatDateTime(language, new Date(iso).getTime(), "fullDate");
}

type CommitStatus = Extract<UpdateStatusWire, { mode: "commit" }>;
type ReleaseStatus = Extract<UpdateStatusWire, { mode: "release" }>;

// The plain-text builders below compose what the copy button puts on the
// clipboard, which the pane's own tip says to hand to an agent. Agents keep
// seeing English (internal-docs/i18n-loop.md, north star), so this text is
// not a UI string and stays out of the catalog on purpose; the visible pane
// around it is translated.
function buildCommitPlainText(notice: CommitNotice): string {
  return [
    notice.title,
    "",
    notice.notice,
    "",
    "To update:",
    "",
    "1. Pull the latest changes",
    "2. Run `bun install`",
    `3. Restart Isomux for the update to take effect. Dev: \`bun run dev\`. User service: \`systemctl --user restart isomux\`. System service: \`sudo systemctl restart isomux\`.`,
    "4. Refresh the browser after the server restarts.",
  ].join("\n");
}

// An untagged image reports its full commit as the version; the pane shows
// the short commit, as the source-checkout notice does.
const imageCommit = (s: ReleaseStatus): string | null =>
  s.apply.kind === "image" &&
  s.current.version !== null &&
  /^[a-f0-9]{40}$/.test(s.current.version)
    ? s.current.version.slice(0, 7)
    : null;

// The two lines the release text and the up-to-date text share, so the two
// cannot drift apart. Commit mode names an untagged box by its short commit,
// as an untagged image does.
function runningLine(s: UpdateStatusWire): string {
  if (s.ownChanges) {
    const n = ownCount(s.ownChanges);
    return `- You are on ${ownBase(s, s.ownChanges)} with ${n} change${n === 1 ? "" : "s"} of your own`;
  }
  const running =
    s.mode === "commit"
      ? (s.current.release ?? `commit ${s.current.sha.slice(0, 7)}`)
      : (s.current.release ??
        (imageCommit(s) ? `commit ${imageCommit(s)}` : s.current.version) ??
        "an unknown version");
  return `- You are on ${running}`;
}

function latestLine(latest: {
  tag: string;
  publishedAt?: string | null;
  url: string | null;
}): string {
  return `- Latest release: ${latest.tag}${latest.publishedAt ? ` (${formatDate(DEFAULT_LANGUAGE, latest.publishedAt)})` : ""}${latest.url ? `: ${latest.url}` : ""}`;
}

// The marked release when the latest one is another release: the notes of the
// latest one do not say what the marked one fixes.
function earlierSecurityRelease(
  s: ReleaseStatus,
): ReleaseStatus["securityUpdate"] {
  return s.securityUpdate?.tag === s.latest?.tag ? null : s.securityUpdate;
}

function buildReleasePlainText(s: ReleaseStatus): string {
  const marked = earlierSecurityRelease(s);
  const lines = securityUpdateDue(s)
    ? [
        "Security Update Available",
        "",
        "This update fixes a security problem. Install it soon.",
        "",
        runningLine(s),
        ...(marked
          ? [
              `- Security release: ${marked.tag}${marked.url ? `: ${marked.url}` : ""}`,
            ]
          : []),
      ]
    : ["New Release Available", "", runningLine(s)];
  if (s.latest) {
    lines.push(latestLine(s.latest));
    if (s.apply.kind === "image") {
      lines.push(
        "",
        `To update: ${
          s.apply.guide === "homebrew"
            ? "run `brew upgrade isomux`, then `brew services restart isomux`."
            : s.apply.guide === "render"
              ? "use the web service's manual deployment control in Render."
              : `deploy the ${s.latest.tag} release image.`
        } Guide: ${IMAGE_GUIDES[s.apply.guide]}`,
      );
    } else {
      lines.push(
        "",
        `To update: use the update button in the office (owner-only), or as root on the server: isomux-update ${s.latest.tag}`,
      );
    }
  }
  return lines.join("\n");
}

// The up-to-date state: what runs, and the last update's notes when the pane
// shows them.
function buildUpToDatePlainText(
  s: UpdateStatusWire | null,
  outcome: { at: string; messages: string[] } | undefined,
  restart: ReturnType<typeof restartNotice>,
): string {
  const checked = !s || (!s.checksOff && s.checkedAt !== undefined);
  const lines = [checked ? "Up to date" : "No release check has finished"];
  if (s) {
    lines.push("", runningLine(s));
    if (s.latest) lines.push(latestLine(s.latest));
  }
  if (restart === "office") {
    lines.push(
      "",
      "Restart due: a system update replaced files the office runs. The office loads them when it restarts (POST /api/office/restart, owner or owner's agent).",
    );
  }
  if (outcome) {
    lines.push(
      "",
      `Last update, ${formatDate(DEFAULT_LANGUAGE, outcome.at)}:`,
      ...outcome.messages.map((m) => `- ${m}`),
    );
  }
  return lines.join("\n");
}

// Follows any of the texts above when the server itself needs a restart.
const SERVER_RESTART_PLAIN_TEXT = `

Server restart due: Ubuntu installed updates that take effect only after a restart of the whole server. The holder of this office's ${CLOUD_HOST} account restarts it there: the office's page, "Restart my server". It interrupts every agent.`;

const code: React.CSSProperties = {
  fontFamily: "'JetBrains Mono', monospace",
  fontSize: 12,
  color: "var(--text-primary)",
};

const textStyle: React.CSSProperties = {
  fontSize: 13,
  color: "var(--text-dim)",
  lineHeight: 1.6,
};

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

const dimmedButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  opacity: 0.5,
  cursor: "not-allowed",
};

const quietButtonStyle: React.CSSProperties = {
  ...buttonStyle,
  background: "var(--bg-code)",
  color: "var(--text-primary)",
  border: "1px solid var(--border-light)",
};

// The <code> wrap of the catalog's rich entries (ruling 16).
const inCode = (chunk: ReactNode) => <code style={code}>{chunk}</code>;

// "You are on v2026.12.30 with 10 changes of your own". Null with none.
function RunningOwn({ status }: { status: UpdateStatusWire }) {
  const { richN } = useI18n();
  const own = status.ownChanges;
  if (!own) return null;
  return (
    <span data-own-changes-count={ownCount(own)}>
      {richN("settings.update.runningOwn", ownCount(own), {
        version: ownBase(status, own),
        code: inCode,
      })}
    </span>
  );
}

// What GET /api/office/update says beside the status, for owners.
interface UpdateInfo {
  // Office-wide mid-turn count, computed by the server: the local agent store
  // is projected to this viewer's visible rooms and would undercount for a
  // room-restricted owner, while the restart interrupts everyone. Null while
  // loading or after a failed fetch - the copy then says the count is
  // unavailable rather than silently substituting the projected local count.
  busy: number | null;
  busyUnavailable: boolean;
  // Undefined: not read yet. Null: the read failed.
  ownFiles: OwnFiles | null | undefined;
  // The server also reads the own changes again for it. One at a time.
  load: () => void;
}

function useUpdateInfo(): UpdateInfo {
  const [busy, setBusy] = useState<number | null>(null);
  const [busyUnavailable, setBusyUnavailable] = useState(false);
  const [ownFiles, setOwnFiles] = useState<OwnFiles | null | undefined>();
  const out = useRef(false);
  const load = useCallback(() => {
    if (out.current) return;
    out.current = true;
    apiFetch<{ busyAgents: number; ownFiles: OwnFiles | null }>(
      "GET",
      "/api/office/update",
    )
      .then((r) => {
        setBusy(r.busyAgents);
        setBusyUnavailable(false);
        setOwnFiles(r.ownFiles);
      })
      .catch(() => {
        setBusy(null);
        setBusyUnavailable(true);
        setOwnFiles((old) => old ?? null);
      })
      .finally(() => {
        out.current = false;
      });
  }, []);
  return { busy, busyUnavailable, ownFiles, load };
}

// Commit-mode body: the source-checkout notice (running version, latest
// release, main drift - copy composed in shared/update-notice.ts) with manual
// update instructions.
function CommitBody({
  status,
  notice,
  ownFilesList,
}: {
  status: CommitStatus;
  notice: CommitNotice;
  ownFilesList: ReactNode;
}) {
  const { t, rich } = useI18n();
  return (
    <>
      <p style={{ ...textStyle, margin: "16px 0 0" }}>
        {notice.notice}{" "}
        {status.latest?.url ? (
          <a
            href={status.latest.url}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent-text)", textDecoration: "none" }}
          >
            {t("settings.update.releaseNotesParen")}
          </a>
        ) : (
          <a
            href={`https://github.com/${REPO}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent-text)", textDecoration: "none" }}
          >
            {t("settings.update.githubParen")}
          </a>
        )}
      </p>
      {ownFilesList}

      <p
        style={{
          ...textStyle,
          margin: "16px 0 6px",
          fontWeight: 600,
          color: "var(--text-primary)",
        }}
      >
        {t("settings.update.toUpdate")}
      </p>
      <ol style={{ ...textStyle, margin: 0, paddingLeft: 20 }}>
        <li>{t("settings.update.stepPull")}</li>
        <li style={{ marginTop: 4 }}>
          {rich("settings.update.stepInstall", { code: inCode })}
        </li>
        <li style={{ marginTop: 4 }}>
          {rich("settings.update.stepRestart", { code: inCode })}
        </li>
        <li style={{ marginTop: 4 }}>{t("settings.update.stepRefresh")}</li>
      </ol>

      <p
        style={{
          fontSize: 12,
          color: "var(--text-muted)",
          marginTop: 14,
          lineHeight: 1.5,
          fontStyle: "italic",
        }}
      >
        {t("settings.update.tip")}
      </p>
    </>
  );
}

// Release-mode body: what's running vs. the latest release, and (for owners)
// the update trigger with its confirm step. `phase` walks
// info -> confirm -> starting -> started, with `error` rendered inline. Once
// the launch is accepted, the update screen (UpdateOverlay) takes over.
function ReleaseBody({
  status,
  info,
  ownFilesList,
  onClose,
}: {
  status: ReleaseStatus;
  info: UpdateInfo;
  ownFilesList: ReactNode;
  onClose: () => void;
}) {
  const { sessionContext } = useAppState();
  const dispatch = useDispatch();
  const { t, tn, rich, language } = useI18n();
  // Image deployments have no host updater: no busy count, no trigger.
  const image = status.apply.kind === "image" ? status.apply : null;
  const isOwner = sessionContext?.role === "owner";
  const canTrigger = isOwner && !image;
  const [phase, setPhase] = useState<
    "info" | "confirm" | "starting" | "started"
  >("info");
  const [error, setError] = useState<string | null>(null);
  const { busy, busyUnavailable, load } = info;
  useEffect(() => {
    if (canTrigger) load();
  }, [canTrigger, load]);
  // Changed files hold the update back, so the button waits for the commit.
  const stopped = canTrigger && openFilesStop(status);
  useOwnChangesReread(stopped, load);
  if (stopped && phase === "confirm") setPhase("info");

  const commit = imageCommit(status);
  const running =
    status.current.release ??
    (commit ? t("updateNotice.running", { sha: commit }) : null) ??
    status.current.version;
  const latest = status.latest;
  const asking = phase === "confirm" || phase === "starting";
  // What happens to the own commits belongs to the confirm step. Open files say
  // why the button is dimmed, from the first step.
  const showsOwn = status.ownChanges?.files
    ? stopped && latest !== null && phase !== "started"
    : asking;
  const markedUrl = earlierSecurityRelease(status)?.url;

  const trigger = useCallback(async () => {
    if (!latest || !canTrigger) return;
    setPhase("starting");
    setError(null);
    dispatch({ type: "update_launching" });
    try {
      await apiFetch("POST", "/api/office/update", { tag: latest.tag });
      dispatch({ type: "update_clicked" });
      setPhase("started");
    } catch (err) {
      setError(errorText(t, err));
      setPhase("confirm");
    }
  }, [latest, canTrigger, dispatch, t]);

  return (
    <>
      {securityUpdateDue(status) && (
        <p
          data-security-update=""
          style={{
            ...textStyle,
            margin: "16px 0 0",
            fontWeight: 600,
            color: "var(--orange-text)",
          }}
        >
          {t("settings.update.securityLine")}
          {markedUrl && (
            <>
              {" "}
              <a
                href={markedUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--accent-text)", textDecoration: "none" }}
              >
                {t("settings.update.releaseNotesParen")}
              </a>
            </>
          )}
        </p>
      )}
      <ul style={{ ...textStyle, margin: "16px 0 0", paddingLeft: 20 }}>
        <li>
          {status.ownChanges ? (
            <RunningOwn status={status} />
          ) : (
            rich("settings.update.runningOn", {
              version: running ?? t("settings.update.unknownVersion"),
              code: inCode,
            })
          )}
          {ownFilesList}
        </li>
        {latest && (
          <li style={{ marginTop: 4 }}>
            {rich("settings.update.latestRelease", {
              tag: latest.tag,
              published: latest.publishedAt
                ? ` (${formatDate(language, latest.publishedAt)})`
                : "",
              code: inCode,
            })}
            {latest.url && (
              <>
                {" - "}
                <a
                  href={latest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    color: "var(--accent-text)",
                    textDecoration: "none",
                  }}
                >
                  {t("settings.update.releaseNotes")}
                </a>
              </>
            )}
          </li>
        )}
      </ul>

      {isOwner && status.outcome && (
        <UpdateOutcomeNotes
          title={t("settings.update.lastUpdate", {
            date: formatDate(language, status.outcome.at),
          })}
          messages={status.outcome.messages}
        />
      )}

      {image && latest && (
        <p style={{ ...textStyle, margin: "16px 0 0" }}>
          {image.guide === "homebrew"
            ? rich("settings.update.imageHomebrew", { code: inCode })
            : image.guide === "render"
              ? t("settings.update.imageRender")
              : t("settings.update.imageRelease", { tag: latest.tag })}{" "}
          <a
            href={IMAGE_GUIDES[image.guide]}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent-text)", textDecoration: "none" }}
          >
            {t("settings.update.updateGuide")}
          </a>
        </p>
      )}

      {status.ownChanges && showsOwn && (
        <OwnChangesNote
          own={status.ownChanges}
          style={{ ...textStyle, margin: "16px 0 0" }}
          code={inCode}
        />
      )}
      {(phase === "confirm" || phase === "starting") && (
        <p style={{ ...textStyle, margin: "16px 0 0" }}>
          {t("settings.update.restartWarning")}
          {busy !== null &&
            " " +
              (busy === 0
                ? t("settings.update.busyNone")
                : tn("settings.update.busy", busy))}
          {busy === null &&
            busyUnavailable &&
            " " + t("settings.update.busyUnavailable")}
        </p>
      )}

      {error && (
        <p
          style={{
            ...textStyle,
            margin: "12px 0 0",
            color: "var(--red-text)",
          }}
        >
          {error}
        </p>
      )}

      {!isOwner && !image && (
        <p
          style={{
            fontSize: 12,
            color: "var(--text-muted)",
            marginTop: 14,
            lineHeight: 1.5,
            fontStyle: "italic",
          }}
        >
          {t("settings.update.ownerOnly")}
        </p>
      )}

      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          gap: 8,
          marginTop: 20,
        }}
      >
        {canTrigger && latest && phase === "info" && (
          <button
            data-update-now=""
            onClick={() => {
              setPhase("confirm");
              load();
            }}
            disabled={stopped}
            style={stopped ? dimmedButtonStyle : buttonStyle}
          >
            {t("settings.update.updateNow")}
          </button>
        )}
        {canTrigger &&
          latest &&
          (phase === "confirm" || phase === "starting") && (
            <button
              data-update-now="confirm"
              onClick={() => void trigger()}
              disabled={phase === "starting"}
              style={buttonStyle}
            >
              {phase === "starting"
                ? t("settings.update.updating")
                : busy !== null
                  ? t("settings.update.updateNowBusy", { count: busy })
                  : t("settings.update.updateNow")}
            </button>
          )}
        <button
          onClick={phase === "confirm" ? () => setPhase("info") : onClose}
          style={
            phase === "info" && !canTrigger ? buttonStyle : quietButtonStyle
          }
        >
          {phase === "confirm" || phase === "starting"
            ? t("common.cancel")
            : phase === "started"
              ? t("common.close")
              : t("settings.update.gotIt")}
        </button>
      </div>
    </>
  );
}

// A package upgrade replaced a file the office runs (server/restart-due.ts),
// and the installer keeps needrestart from restarting the office: the line
// says so, and an owner restarts it here, after the same confirm with the
// office-wide busy count that an update asks for.
function RestartDue({ info }: { info: UpdateInfo }) {
  const { sessionContext } = useAppState();
  const { t, tn } = useI18n();
  const isOwner = sessionContext?.role === "owner";
  const { busy, busyUnavailable, load } = info;
  const [phase, setPhase] = useState<
    "info" | "confirm" | "starting" | "started"
  >("info");
  const [error, setError] = useState<string | null>(null);

  const restart = useCallback(async () => {
    setPhase("starting");
    setError(null);
    try {
      await apiFetch("POST", "/api/office/restart");
      setPhase("started");
    } catch (err) {
      setError(errorText(t, err));
      setPhase("confirm");
    }
  }, [t]);

  const asking = phase === "confirm" || phase === "starting";
  return (
    <>
      <p style={{ ...textStyle, margin: "16px 0 0" }}>
        {t("settings.update.restartDue")}
      </p>
      {asking && (
        <p style={{ ...textStyle, margin: "12px 0 0" }}>
          {t("settings.update.restartNowWarning")}
          {busy !== null &&
            " " +
              (busy === 0
                ? t("settings.update.busyNone")
                : tn("settings.update.busy", busy))}
          {busy === null &&
            busyUnavailable &&
            " " + t("settings.update.busyUnavailable")}
        </p>
      )}
      {error && (
        <p
          style={{
            ...textStyle,
            margin: "12px 0 0",
            color: "var(--red-text)",
          }}
        >
          {error}
        </p>
      )}
      {isOwner && (
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            marginTop: 16,
          }}
        >
          {phase === "info" && (
            <button
              onClick={() => {
                setPhase("confirm");
                load();
              }}
              style={buttonStyle}
            >
              {t("settings.update.restartNow")}
            </button>
          )}
          {asking && (
            <>
              <button
                onClick={() => setPhase("info")}
                disabled={phase === "starting"}
                style={quietButtonStyle}
              >
                {t("common.cancel")}
              </button>
              <button
                onClick={() => void restart()}
                disabled={phase === "starting"}
                style={buttonStyle}
              >
                {phase === "starting"
                  ? t("settings.update.restarting")
                  : busy !== null
                    ? t("settings.update.restartNowBusy", { count: busy })
                    : t("settings.update.restartNow")}
              </button>
            </>
          )}
          {phase === "started" && (
            <button disabled style={buttonStyle}>
              {t("settings.update.restarting")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

// Ubuntu asks for a restart of the whole server (Hosted only). Its button is
// in the customer's cloud.isomux.com account: the office never restarts the
// server.
function ServerRestartDue() {
  const { t, rich } = useI18n();
  return (
    <section data-server-restart-due="" style={{ marginTop: 28 }}>
      <h3 className="agent-settings-group-title" style={{ margin: 0 }}>
        {t("settings.update.serverRestart.title")}
      </h3>
      <p style={{ ...textStyle, margin: "12px 0 0" }}>
        {rich("settings.update.serverRestart.text", {
          host: <Data>{CLOUD_HOST}</Data>,
          strong: (chunk) => <strong>{chunk}</strong>,
        })}
      </p>
      <div
        style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}
      >
        <a
          href={CLOUD}
          target="_blank"
          rel="noopener noreferrer"
          style={{ ...buttonStyle, textDecoration: "none" }}
        >
          {t("settings.update.serverRestart.open")}
        </a>
      </div>
    </section>
  );
}

// The copy button's size, and the height of the Refresh button beside it.
const COPY_SIZE = 28;

type CheckError = { code: "failed" | "off" } | { code: "limit"; at: number };

function checkErrorOf(err: unknown): CheckError {
  if (err instanceof ApiError) {
    const at = err.detail?.retryAtMs;
    if (err.code === "check_limit" && typeof at === "number") {
      return { code: "limit", at };
    }
    if (err.code === "check_off") return { code: "off" };
  }
  return { code: "failed" };
}

// The owner's release check now. Its result arrives as an update_status event,
// like the hourly check's. A failure shows until a newer check finishes.
function useReleaseCheck(checkedAt: number | undefined) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    error: CheckError;
    // The last finished check when the owner asked.
    after: number | undefined;
  } | null>(null);
  const check = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      await apiFetch("POST", "/api/office/update/check");
    } catch (err) {
      setFailure({ error: checkErrorOf(err), after: checkedAt });
    } finally {
      setBusy(false);
    }
  }, [checkedAt]);
  const error = failure?.after === checkedAt ? (failure?.error ?? null) : null;
  return { busy, error, check };
}

// When the last release check ended, and why the owner's one gave nothing.
function CheckedLine({
  status,
  busy,
  error,
}: {
  status: UpdateStatusWire | null;
  busy: boolean;
  error: CheckError | null;
}) {
  const { t, rich, language } = useI18n();
  const line: React.CSSProperties = {
    fontSize: 12,
    lineHeight: 1.5,
    color: "var(--text-muted)",
    margin: "4px 0 0",
  };
  return (
    <>
      <p style={line} data-update-checked="">
        {status?.checksOff
          ? t("settings.update.checksOff")
          : !status || busy
            ? rich("settings.update.lastChecked", { time: <LoadingDots /> })
            : status.checkedAt === undefined
              ? t("settings.update.notChecked")
              : t("settings.update.lastChecked", {
                  time: sessionTime(language, status.checkedAt),
                })}
      </p>
      {error && (
        <p
          role="alert"
          style={{ ...line, color: "var(--red-text)" }}
          data-update-check-error=""
        >
          {error.code === "limit"
            ? t("settings.update.checkLimit", {
                time: sessionTime(language, error.at),
              })
            : error.code === "off"
              ? t("settings.update.checksOff")
              : t("settings.update.checkFailed")}
        </p>
      )}
    </>
  );
}

// The Updates pane. `onClose` leaves the settings page entirely: it is what
// the old dialog's Close and "Got it" buttons did, and there is nothing
// smaller to dismiss now that this is a pane rather than an overlay.
export function UpdatePane({ onClose }: { onClose: () => void }) {
  const { updateInfo, sessionContext } = useAppState();
  const i18n = useI18n();
  const { t, language } = i18n;
  const releaseCheck = useReleaseCheck(updateInfo?.checkedAt);

  // Only a newer release gets the release body: an office on Latest, or past
  // it, takes the up-to-date branch below and is never offered a downgrade.
  const release =
    updateInfo?.mode === "release" && updateInfo.updateAvailable
      ? updateInfo
      : null;
  // The installer's notes describe the release that runs, so they stay
  // visible once the office is up to date.
  const quietOutcome =
    updateInfo?.mode === "release" &&
    !release &&
    sessionContext?.role === "owner"
      ? updateInfo.outcome
      : undefined;
  const commit = updateInfo?.mode === "commit" ? updateInfo : null;
  // Null while quiet - the pill is hidden then, so this pane normally opens
  // with something to say; the guard below covers the status going quiet
  // while the pane is up.
  const notice = commit ? buildCommitNotice(i18n, commit) : null;
  // No finished check: the page cannot say that the office is up to date.
  const unchecked =
    updateInfo !== null &&
    (updateInfo.checksOff === true || updateInfo.checkedAt === undefined);

  const restart = restartNotice(updateInfo, sessionContext?.role);
  const info = useUpdateInfo();
  const ownFilesList = sessionContext?.role === "owner" &&
    updateInfo?.ownChanges && (
      <OwnFilesList
        own={updateInfo.ownChanges}
        files={info.ownFiles}
        read={info.load}
      />
    );

  const getText = useCallback(
    () =>
      (release
        ? buildReleasePlainText(release)
        : notice
          ? buildCommitPlainText(notice)
          : buildUpToDatePlainText(updateInfo, quietOutcome, restart)) +
      (restart === "server" ? SERVER_RESTART_PLAIN_TEXT : ""),
    [release, notice, updateInfo, quietOutcome, restart],
  );

  return (
    <div>
      <div>
        <div
          className="agent-settings-group-title"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <h3 style={{ font: "inherit", margin: 0 }}>
            {release
              ? t(
                  securityUpdateDue(release)
                    ? "updateNotice.title.securityUpdate"
                    : "settings.update.newRelease",
                )
              : (notice?.title ??
                (unchecked
                  ? t("settings.sidebar.updates")
                  : t("settings.update.upToDateTitle")))}
          </h3>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {sessionContext?.role === "owner" && (
              <Btn
                small
                data-update-check=""
                disabled={
                  releaseCheck.busy ||
                  !updateInfo ||
                  updateInfo.checksOff === true
                }
                onClick={() => void releaseCheck.check()}
                style={{ height: COPY_SIZE, borderRadius: 6 }}
              >
                {t("settings.update.refresh")}
              </Btn>
            )}
            <CopyButton getText={getText} size={COPY_SIZE} />
          </div>
        </div>
        <CheckedLine
          status={updateInfo}
          busy={releaseCheck.busy}
          error={releaseCheck.error}
        />

        {release ? (
          <ReleaseBody
            status={release}
            info={info}
            ownFilesList={ownFilesList}
            onClose={onClose}
          />
        ) : commit && notice ? (
          <>
            <CommitBody
              status={commit}
              notice={notice}
              ownFilesList={ownFilesList}
            />
            {restart === "office" && <RestartDue info={info} />}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                marginTop: 20,
              }}
            >
              <button onClick={onClose} style={buttonStyle}>
                {t("settings.update.gotIt")}
              </button>
            </div>
          </>
        ) : (
          // Nothing to report: no release behind, no new commits. Reachable
          // now that the sidebar has a permanent Updates row, where the old
          // dialog could only be opened from the pill.
          <>
            {!unchecked && (
              <p style={{ ...textStyle, margin: "16px 0 0" }}>
                {t("settings.update.upToDate")}
              </p>
            )}
            {updateInfo?.ownChanges && (
              <div style={{ ...textStyle, margin: "16px 0 0" }}>
                <RunningOwn status={updateInfo} />
                {ownFilesList}
              </div>
            )}
            {restart === "office" && <RestartDue info={info} />}
            {quietOutcome && (
              <UpdateOutcomeNotes
                title={t("settings.update.lastUpdate", {
                  date: formatDate(language, quietOutcome.at),
                })}
                messages={quietOutcome.messages}
              />
            )}
          </>
        )}
        {restart === "server" && <ServerRestartDue />}
      </div>
    </div>
  );
}
