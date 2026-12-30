import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ApiError, apiFetch } from "../api.ts";
import {
  OS_USER_NAME_PATTERN,
  type MemberOsUserRunReq,
  type MemberOsUserWire,
  type MemberUserUnsupported,
} from "../../shared/contract-shapes.ts";
import { CopyButton } from "./CopyButton.tsx";
import { LoadingDots } from "./LoadingDots.tsx";
import { MaskedInput } from "./MaskedInput.tsx";
import { Reserved } from "./Reserved.tsx";
import { Data, nameValues } from "./Data.tsx";
import { dialogInput, dialogSaveBtn } from "./dialog-styles.ts";
import {
  getOsUserLayout,
  setOsUserLayout,
  type OsUserLayout,
} from "../device-settings.ts";
import { useI18n } from "../i18n.tsx";
import { useRecordingRedactor } from "../recording-mode.ts";
import { shorten } from "../shorten.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { parseMoveLeftLine } from "../../shared/move-left-line.ts";
import { failureCheckId, type CheckId } from "../../shared/trusted-checks.ts";

// Settings > Members > a member > OS user (server/member-os-user-view.ts,
// internal-docs/member-os-user-design.md 2.1): an office owner turns their
// own OS user on or off with one root command, shown here to copy. Where the
// command cannot run, the OS user shows in a disabled field with the reason;
// nothing renders when the answer has no support field.
//
// While the first read is out, the section holds the shape it drew last for
// the member on this device (HeldSection, task 6268674f). A new row or control
// of a settled state (settledLayout) goes there too.
//
// While off, a server that sends newUserName (task e15a82e7) gets a picker:
// the office's user (no command), an existing user from its list or typed by
// name, or a new user. The enable command and Run carry the pick.
//
// Task 77b253f0: while a command runs or the files move, one status row
// shows alone: no state line, commands or picker. Otherwise the state line,
// which a Copy replaces with the waiting row. Not ready (task 677f6aa9): the
// state line also says to run the enable command, which stands directly under
// it, and both stay after a Copy; every other row comes after them.
// A failure row shows after a failed or stopped command; a long failure
// shows its first reason and folds the rest. A Run that succeeded with
// warnings (task 1c868335) has its row in the same place: programs that
// still run and conversations that stayed show in the open, and the
// command's own lines fold.
//
// The page reads the state again every 3 s while it can still change: while
// the command runs, after a Copy until the state changes, and while the
// member's runner is gone, which can come back with no command. It stops on
// unmount, on a final state, and after the command's own bound of 3 hours,
// which a Copy or a Run starts anew.
export const OS_USER_POLL_MS = 3000;
export const OS_USER_POLL_CAP_MS = 3 * 60 * 60_000;

export function MemberOsUserSection({
  username,
  hintStyle,
}: {
  username: string;
  hintStyle: CSSProperties;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  // The first read: out, failed, or its answer, which later reads replace.
  const [read, setRead] = useState<MemberOsUserWire | "loading" | "failed">(
    "loading",
  );
  const view = typeof read === "string" ? null : read;
  const held = useMemo(() => getOsUserLayout(username), [username]);
  // Set at a Copy: the state then, until the page sees another.
  const [waitingFrom, setWaitingFrom] = useState<string | null>(null);
  // Goes up at a Copy and a Run: the reads start anew, also after the cap.
  const [readsFrom, setReadsFrom] = useState(0);
  const restartReads = () => setReadsFrom((n) => n + 1);
  // The last Run's refusal, shown under the commands.
  const [runError, setRunError] = useState<string | null>(null);
  // The owner's pick while off: "office", "existing:<name>", "new" or
  // "other"; and the names typed for a new and for another existing user
  // (null: the new user's default name).
  const [pick, setPick] = useState("office");
  const [newName, setNewName] = useState<string | null>(null);
  const [otherName, setOtherName] = useState("");
  const route = `/api/users/${encodeURIComponent(username)}/os-user`;

  const show = useCallback(
    (next: MemberOsUserWire) => {
      setRead(next);
      const layout = settledLayout(next);
      if (layout) setOsUserLayout(username, layout);
    },
    [username],
  );

  // Run (4c-iii): the server runs the command as root with the password;
  // the end shows through the GET's attempt.
  const runCommand = async (
    action: "enable" | "disable",
    password: string | null,
    target: OsUserTarget | null,
  ): Promise<boolean> => {
    setRunError(null);
    const body: MemberOsUserRunReq = {
      action,
      ...(password === null ? {} : { password }),
      ...(target
        ? {
            osUser: target.osUser,
            ...(target.existing ? { existing: true } : {}),
          }
        : {}),
    };
    try {
      await apiFetch("POST", `${route}/run`, body);
    } catch (err) {
      setRunError(runErrorLine(err, t));
      return false;
    }
    restartReads();
    try {
      show(await apiFetch<MemberOsUserWire>("GET", route));
    } catch {
      // The poll reads it again.
    }
    return true;
  };

  useEffect(() => {
    let live = true;
    apiFetch<MemberOsUserWire>("GET", route)
      .then((next) => live && show(next))
      .catch(() => live && setRead("failed"));
    return () => {
      live = false;
    };
  }, [route, show]);

  const fingerprint = view ? stateKey(view) : null;
  const running =
    view?.attempt?.status === "running" || view?.state === "moving";
  const waiting = waitingFrom !== null && waitingFrom === fingerprint;
  const runnerGone =
    view?.state === "not_ready" && !view.movedIn && !view.unfinished;
  const polling = !!view?.support?.ok && (running || waiting || runnerGone);

  useEffect(() => {
    if (waitingFrom !== null && fingerprint !== waitingFrom)
      setWaitingFrom(null);
  }, [fingerprint, waitingFrom]);

  useEffect(() => {
    if (!polling) return;
    const start = Date.now();
    let live = true;
    const timer = setInterval(() => {
      if (Date.now() - start > OS_USER_POLL_CAP_MS) {
        clearInterval(timer);
        setWaitingFrom(null);
        return;
      }
      apiFetch<MemberOsUserWire>("GET", route)
        .then((next) => live && show(next))
        .catch(() => {});
    }, OS_USER_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [polling, route, readsFrom, show]);

  if (read === "loading")
    return <HeldSection layout={held} hintStyle={hintStyle} />;
  if (read === "failed")
    return (
      <div data-testid="member-os-user">
        <SectionTitle />
        <p
          data-testid="member-os-user-load-failed"
          role="alert"
          style={{ fontSize: 12, margin: "6px 0", color: "var(--red-text)" }}
        >
          {t("settings.osUser.loadFailed")}
        </p>
      </div>
    );
  // No support: a server older than this page (a UI build is live before
  // the restart that brings its server).
  if (!view?.support) return null;
  if (!view.support.ok) {
    // Their own OS user, or the office's while off. A broken record names
    // no user, so nothing shows. No hint: it describes a change this office cannot make.
    const name =
      view.osUser?.name ??
      (view.state === "off" ? view.officeOsUser : undefined);
    return (
      <div data-testid="member-os-user">
        <SectionTitle />
        {name && (
          <input
            data-testid="member-os-user-name"
            type="text"
            readOnly
            disabled
            value={name}
            aria-label={t("settings.osUser.title")}
            style={nameFieldStyle}
          />
        )}
        <p
          data-testid="member-os-user-unsupported"
          data-reason={view.support.reason}
          style={reasonLineStyle}
        >
          {t(UNSUPPORTED_KEY[view.support.reason])}
        </p>
      </div>
    );
  }

  // Off: turn it on. Not ready: the enable starts the runner, finishes an
  // enable that the office's restart cut, or places the files of a member who
  // came with an office move; its text is the state line. Then the way out,
  // which for a moved-in member deletes her files. Otherwise: turn it off.
  const picking =
    view.state === "off" &&
    view.commands !== null &&
    view.newUserName !== undefined;
  const newUserName = newName ?? view.newUserName ?? "";
  const target = picking
    ? pickTarget(pick, { newName: newUserName, otherName })
    : null;
  // Task 12c796b2: the other members on the member's OS user, or on the
  // existing user the owner picks.
  const pickedCandidate =
    picking && pick.startsWith(EXISTING)
      ? view.candidates?.find((c) => `${EXISTING}${c.name}` === pick)
      : undefined;
  const sharedWith =
    view.state === "off"
      ? (pickedCandidate?.members ?? [])
      : (view.sharedWith ?? []);
  const sharedName =
    view.state === "off" ? pickedCandidate?.name : view.osUser?.name;
  const disableHint = disableHintFor(view, i18n);
  const commands: OsUserCommand[] =
    view.commands === null || running
      ? []
      : picking
        ? target
          ? [
              {
                hint: t("settings.osUser.enableHint"),
                line: `${view.commands.enable} ${target.existing ? "--existing-user" : "--user"} ${target.osUser}`,
                action: "enable",
                target,
              },
            ]
          : []
        : view.state === "off"
          ? [
              {
                hint: t("settings.osUser.enableHint"),
                line: view.commands.enable,
                action: "enable",
              },
            ]
          : view.state === "not_ready" && view.movedIn
            ? [
                {
                  hint: null,
                  line: view.commands.enable,
                  action: "enable",
                },
                {
                  hint: t("settings.osUser.movedInDisableHint"),
                  line: view.commands.disable,
                  action: "disable",
                  // Run sends a plain disable, which the office refuses for
                  // a member who came with a move: copy only.
                  noRun: true,
                },
              ]
            : view.state === "not_ready"
              ? [
                  {
                    hint: null,
                    line: view.commands.enable,
                    action: "enable",
                  },
                  {
                    hint: disableHint,
                    line: view.commands.disable,
                    action: "disable",
                  },
                ]
              : [
                  {
                    hint: disableHint,
                    line: view.commands.disable,
                    action: "disable",
                  },
                ];

  // A root-capable account can read the office's files: its warning
  // replaces the hint that says it cannot.
  const rootWarning = view.rootCapable === true && view.state !== "off";

  const notReady = view.state === "not_ready" && !running;
  // Not ready: the enable command goes up to the state line.
  const enableCommand = notReady
    ? commands.find(({ action }) => action === "enable")
    : undefined;

  // One row for a transition; else a failure row.
  const transition = running
    ? {
        kind: "running" as const,
        text:
          view.attempt?.status === "running"
            ? view.attempt.action === "enable"
              ? t("settings.osUser.turningOn")
              : t("settings.osUser.turningOff")
            : t("settings.osUser.moving"),
      }
    : waiting
      ? { kind: "waiting" as const, text: t("settings.osUser.waiting") }
      : null;
  const failed =
    !transition &&
    (view.attempt?.status === "failed" || view.attempt?.status === "stopped")
      ? view.attempt
      : null;
  const warnings =
    !transition && view.attempt?.status === "warned"
      ? (view.attempt.warnings ?? [])
      : [];

  // A command to copy, with Run where the office can run it.
  const commandBlock = ({
    hint,
    line: command,
    action,
    noRun,
    target,
  }: OsUserCommand) => (
    <div key={action}>
      {hint && (
        <p
          data-testid={
            action === "disable" ? "member-os-user-disable-hint" : undefined
          }
          data-adopted={
            action === "disable" && view.adopted && !view.movedIn
              ? "true"
              : undefined
          }
          style={{ ...hintStyle, ...commandHintStyle }}
        >
          {hint}
        </p>
      )}
      <div style={commandRowStyle}>
        <code data-testid="member-os-user-command" style={commandStyle}>
          {command}
        </code>
        <CopyButton
          getText={() => {
            setWaitingFrom(fingerprint);
            restartReads();
            return command;
          }}
        />
      </div>
      {view.run && !noRun && (
        <RunControl
          withPassword={view.run === "password"}
          onRun={(password) => runCommand(action, password, target ?? null)}
        />
      )}
    </div>
  );

  return (
    <div data-testid="member-os-user">
      <SectionTitle />
      {!rootWarning && (
        <p data-testid="member-os-user-hint" style={hintStyle}>
          {t("settings.osUser.hint")}
        </p>
      )}
      {(!transition || notReady) && (
        <p
          data-testid="member-os-user-state"
          data-state={view.state}
          data-moved-in={view.movedIn ? "true" : undefined}
          data-adopted={view.adopted ? "true" : undefined}
          style={stateLineStyle}
        >
          {stateLine(view, i18n)}
        </p>
      )}
      {enableCommand && commandBlock(enableCommand)}
      {transition && (
        <StatusRow kind={transition.kind} text={transition.text} />
      )}
      {failed && <FailureRow attempt={failed} />}
      {warnings.length > 0 && <WarningRow warnings={warnings} />}
      {rootWarning && (
        <p
          data-testid="member-os-user-root-capable"
          role="note"
          style={rootWarningStyle}
        >
          {i18n.rich("settings.osUser.rootCapable", {
            name: <Data>{view.osUser?.name ?? ""}</Data>,
          })}
        </p>
      )}
      {sharedWith.length > 0 && sharedName && (
        <p
          data-testid="member-os-user-shared"
          role="note"
          style={{ fontSize: 12, margin: "4px 0", color: "var(--text-muted)" }}
        >
          {i18n.rich("settings.osUser.shared", {
            members: nameValues(
              sharedWith.map((member) => member.name),
              i18n.language,
            ),
            name: <Data>{sharedName}</Data>,
          })}
        </p>
      )}
      {view.publicApps && <OsUserPublicApps apps={view.publicApps} />}
      {picking && !running && (
        <div style={pickRowStyle}>
          <label style={hintStyle}>
            {t("settings.osUser.pick")}
            <select
              data-testid="member-os-user-pick"
              value={pick}
              onChange={(event) => setPick(event.target.value)}
              style={pickStyle}
            >
              <option value="office">
                {view.officeOsUser
                  ? t("settings.osUser.pickOffice", {
                      name: view.officeOsUser,
                    })
                  : t("settings.osUser.pickOfficeUnnamed")}
              </option>
              {view.candidates?.map((candidate) => (
                <option
                  key={candidate.name}
                  value={`${EXISTING}${candidate.name}`}
                >
                  {candidate.members?.length
                    ? t("settings.osUser.pickShared", {
                        name: candidate.name,
                        members: new Intl.ListFormat(i18n.language, {
                          type: "conjunction",
                        }).format(candidate.members.map((m) => m.name)),
                      })
                    : candidate.name}
                </option>
              ))}
              <option value="new">{t("settings.osUser.pickNew")}</option>
              {view.candidates && (
                <option value="other">{t("settings.osUser.pickOther")}</option>
              )}
            </select>
          </label>
          {pick === "new" && (
            <input
              data-testid="member-os-user-new-name"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={t("settings.osUser.newName")}
              placeholder={t("settings.osUser.newName")}
              value={newUserName}
              onChange={(event) => setNewName(event.target.value)}
              style={{
                ...dialogInput,
                display: "block",
                maxWidth: 340,
                marginTop: 6,
              }}
            />
          )}
          {pick === "other" && (
            <input
              data-testid="member-os-user-existing-name"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={t("settings.osUser.existingName")}
              placeholder={t("settings.osUser.existingName")}
              value={otherName}
              onChange={(event) => setOtherName(event.target.value)}
              style={{
                ...dialogInput,
                display: "block",
                maxWidth: 340,
                marginTop: 6,
              }}
            />
          )}
        </div>
      )}
      {commands.filter((c) => c !== enableCommand).map(commandBlock)}
      {runError && (
        <p
          data-testid="member-os-user-run-error"
          role="alert"
          style={{ fontSize: 12, margin: "4px 0", color: "var(--red-text)" }}
        >
          {runError}
        </p>
      )}
      {view.commandHint === "container_name" && commands.length > 0 && (
        <p data-testid="member-os-user-command-hint" style={hintStyle}>
          {t("settings.osUser.containerName")}
        </p>
      )}
    </div>
  );
}

// The rows that HeldSection holds have one style with it.
const stateLineStyle: CSSProperties = {
  fontSize: 13,
  margin: "6px 0",
  color: "var(--text-primary)",
};
const reasonLineStyle: CSSProperties = {
  fontSize: 12,
  margin: "6px 0",
  color: "var(--text-muted)",
};
const nameFieldStyle: CSSProperties = {
  ...dialogInput,
  display: "block",
  maxWidth: 340,
  marginTop: 8,
  opacity: 0.6,
  cursor: "not-allowed",
};
const rootWarningStyle: CSSProperties = {
  fontSize: 12,
  margin: "4px 0",
  color: "var(--red-text)",
};
const pickRowStyle: CSSProperties = { marginTop: 8 };
const pickStyle: CSSProperties = {
  ...dialogInput,
  display: "block",
  maxWidth: 340,
  marginTop: 4,
};
const commandHintStyle: CSSProperties = { marginTop: 8 };
const commandRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 6,
  marginTop: 4,
};
const commandStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflowWrap: "anywhere",
  fontSize: 12,
  padding: "6px 8px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--bg-base)",
};

function SectionTitle() {
  const { t } = useI18n();
  return (
    <h4 className="agent-settings-group-title">{t("settings.osUser.title")}</h4>
  );
}

// The shape an answer leaves for the next visit; null for one that passes (a
// command that runs, a move, a runner that is gone, a damaged record).
function settledLayout(view: MemberOsUserWire): OsUserLayout | null {
  if (!view.support) return null;
  const office = {
    run: view.run,
    command: view.commands?.disable.split(" ").map((word) => word.length),
    commandHint: view.commandHint && (true as const),
  };
  if (!view.support.ok) return { shape: "unsupported", ...office };
  if (view.attempt?.status === "running") return null;
  if (view.state === "off") return { shape: "off", ...office };
  if (view.state !== "on") return null;
  return view.rootCapable
    ? { shape: "on", ...office, root: true }
    : { shape: "on", ...office };
}

// As long as the words of the installer's disable command, and as a name in a
// line.
const HELD_COMMAND = [4, 34, 7, 8];
const HELD_NAME = "0".repeat(8);

// The section before its first answer: what does not depend on it, and the
// controls and lines of the last shape, with no value and out of use.
function HeldSection({
  layout: { shape, run, root, command = HELD_COMMAND, commandHint },
  hintStyle,
}: {
  layout: OsUserLayout;
  hintStyle: CSSProperties;
}) {
  const { t, rich } = useI18n();
  return (
    <div data-testid="member-os-user" data-held={shape} aria-busy>
      <SectionTitle />
      {shape === "unsupported" ? (
        <>
          <input
            type="text"
            readOnly
            disabled
            value=""
            aria-label={t("settings.osUser.title")}
            style={nameFieldStyle}
          />
          <Reserved dim>
            <p style={reasonLineStyle}>
              <HeldText>
                {t("settings.osUser.unsupported.noSystemInstall")}
              </HeldText>
            </p>
          </Reserved>
        </>
      ) : (
        <>
          {!root && (
            <p data-testid="member-os-user-hint" style={hintStyle}>
              {t("settings.osUser.hint")}
            </p>
          )}
          <p style={stateLineStyle}>
            <Data>
              <LoadingDots />
            </Data>
          </p>
        </>
      )}
      {shape === "off" && (
        <div style={pickRowStyle}>
          <label style={hintStyle}>
            {t("settings.osUser.pick")}
            <select
              disabled
              style={{ ...pickStyle, opacity: 0.6, cursor: "not-allowed" }}
            >
              <option />
            </select>
          </label>
        </div>
      )}
      {shape === "on" && (
        <Reserved dim>
          {root && (
            <p style={rootWarningStyle}>
              <HeldText>
                {rich("settings.osUser.rootCapable", { name: HELD_NAME })}
              </HeldText>
            </p>
          )}
          <p style={{ ...hintStyle, ...commandHintStyle }}>
            <HeldText>
              {rich("settings.osUser.disableHint", {
                name: HELD_NAME,
                office: HELD_NAME,
              })}
            </HeldText>
          </p>
          <div style={commandRowStyle}>
            <code style={commandStyle}>
              <HeldText>
                {command.map((length) => "0".repeat(length)).join(" ")}
              </HeldText>
            </code>
            <CopyButton getText={() => ""} />
          </div>
          {run && <RunControl held withPassword={run === "password"} />}
          {commandHint && (
            <p style={hintStyle}>
              <HeldText>{t("settings.osUser.containerName")}</HeldText>
            </p>
          )}
        </Reserved>
      )}
    </div>
  );
}

// A bar in place of a text that is not known yet, on each line that a text of
// this length takes at this width.
function HeldText({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        color: "transparent",
        background: "color-mix(in srgb, var(--text-muted) 40%, transparent)",
        borderRadius: 3,
        userSelect: "none",
      }}
    >
      {children}
    </span>
  );
}

// Run beside a command: a password field where sudo asks for one, masked as
// the sudo card's (MaskedInput), so no browser offers to save it. The
// password is sent once and never kept: the field is cleared after a start.
// `held`: the look alone, in HeldSection.
function RunControl({
  withPassword,
  ...rest
}: {
  withPassword: boolean;
} & (
  | { held: true }
  | { held?: false; onRun: (password: string | null) => Promise<boolean> }
)) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [sending, setSending] = useState(false);
  const disabled = rest.held || sending || (withPassword && password === "");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (rest.held || disabled) return;
        setSending(true);
        void rest.onRun(withPassword ? password : null).then((started) => {
          setSending(false);
          if (started) setPassword("");
        });
      }}
      style={{ display: "flex", gap: 6, marginTop: 6 }}
    >
      {withPassword && (
        <MaskedInput
          data-testid={rest.held ? undefined : "member-os-user-password"}
          disabled={rest.held}
          aria-label={t("cards.sudoRequest.password")}
          placeholder={t("cards.sudoRequest.password")}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          style={{ ...dialogInput, flex: 1, minWidth: 0 }}
        />
      )}
      <button
        data-testid={rest.held ? undefined : "member-os-user-run"}
        type="submit"
        disabled={disabled}
        style={dialogSaveBtn}
      >
        {sending ? t("cards.sudoRequest.running") : t("cards.sudoRequest.run")}
      </button>
    </form>
  );
}

// A Run refusal in words: a wrong password says sudo's line and the tries
// left; a lock says when to try again. Also the member-os-user ask card's.
export function runErrorLine(err: unknown, t: T): string {
  if (!(err instanceof ApiError)) return t("cards.sudoRequest.runFailed");
  const detail = err.detail ?? {};
  switch (err.code) {
    case "not_started":
      return t("cards.sudoRequest.notStarted", {
        attempts: String(
          typeof detail.attemptsLeft === "number" ? detail.attemptsLeft : 0,
        ),
        reason: typeof detail.reason === "string" ? detail.reason : "",
      });
    case "locked_out":
      return t("settings.osUser.runLocked", {
        minutes: String(
          Math.max(1, Math.ceil(Number(detail.retryAfterS ?? 900) / 60)),
        ),
      });
    case "invalid_password":
      return t("cards.sudoRequest.invalidPassword");
    case "run_in_progress":
      return t("settings.osUser.runInProgress");
    default:
      // The server's message is English: a refusal without its own line
      // gets the sudo card's, as SudoAskCard does.
      return t("cards.sudoRequest.runFailed");
  }
}

// The OS user that Run and the command name for the pick.
interface OsUserTarget {
  osUser: string;
  existing: boolean;
}

interface OsUserCommand {
  // The words over the command; null: the state line has them.
  hint: ReactNode;
  line: string;
  action: "enable" | "disable";
  noRun?: boolean;
  target?: OsUserTarget;
}

const EXISTING = "existing:";

// The pick's target, or null: the office's user, or a name that the root
// command does not take.
function pickTarget(
  pick: string,
  names: { newName: string; otherName: string },
): OsUserTarget | null {
  const named = (osUser: string, existing: boolean) =>
    OS_USER_NAME_PATTERN.test(osUser) ? { osUser, existing } : null;
  if (pick.startsWith(EXISTING))
    return named(pick.slice(EXISTING.length), true);
  if (pick === "new") return named(names.newName, false);
  if (pick === "other") return named(names.otherName, true);
  return null;
}

const UNSUPPORTED_KEY = {
  not_linux: "settings.osUser.unsupported.notLinux",
  kubernetes: "settings.osUser.unsupported.kubernetes",
  render: "settings.osUser.unsupported.render",
  no_system_install: "settings.osUser.unsupported.noSystemInstall",
  no_command: "settings.osUser.unsupported.noCommand",
} as const satisfies Record<MemberUserUnsupported, string>;

// What can change while the page waits: the state, the OS user, the attempt.
function stateKey(view: MemberOsUserWire): string {
  return JSON.stringify([
    view.state,
    view.osUser?.name ?? null,
    view.attempt?.status ?? null,
    view.attempt?.at ?? null,
  ]);
}

type I18n = ReturnType<typeof useI18n>;
type T = I18n["t"];

// The OS user names in a line show as values, not as body text.
function stateLine(view: MemberOsUserWire, { t, rich }: I18n): ReactNode {
  const name = <Data>{view.osUser?.name ?? ""}</Data>;
  switch (view.state) {
    case "off":
      return view.officeOsUser
        ? rich("settings.osUser.offAs", {
            name: <Data>{view.officeOsUser}</Data>,
          })
        : t("settings.osUser.off");
    case "on":
      return rich("settings.osUser.on", { name });
    case "moving":
      return t("settings.osUser.moving");
    case "not_ready":
      if (view.movedIn) return t("settings.osUser.movedIn");
      return view.unfinished
        ? rich("settings.osUser.unfinished", { name })
        : t("settings.osUser.notReady");
    case "broken":
      return t("settings.osUser.broken", { reason: view.reason ?? "" });
  }
}

// The line above a disable command, for a member who did not come with an
// office move: what it does. An adopted account stays as it was; a user the
// command made is locked. The record does not tell a made user from one
// whose mark was lost (disable leaves that account as it was), so a lost mark
// also gets the made line.
function disableHintFor(
  view: MemberOsUserWire,
  { rich, language }: I18n,
): ReactNode {
  const name = <Data>{view.osUser?.name ?? ""}</Data>;
  // Task 12c796b2: other members still run as the user, so the command
  // leaves it as it is.
  if (view.sharedWith?.length)
    return rich("settings.osUser.disableHintShared", {
      name,
      members: nameValues(
        view.sharedWith.map((member) => member.name),
        language,
      ),
    });
  if (!view.officeOsUser)
    return rich(
      view.adopted
        ? "settings.osUser.disableHintAdoptedOfficeUnnamed"
        : "settings.osUser.disableHintOfficeUnnamed",
      { name },
    );
  return rich(
    view.adopted
      ? "settings.osUser.disableHintAdopted"
      : "settings.osUser.disableHint",
    { name, office: <Data>{view.officeOsUser}</Data> },
  );
}

const GOING_ON = {
  color: "var(--text-muted)",
  border: "var(--border)",
  dot: "var(--accent)",
};
const STATUS_COLORS = {
  running: GOING_ON,
  waiting: GOING_ON,
  failed: {
    color: "var(--red-text)",
    border: "var(--red-text)",
    dot: "var(--red-text)",
  },
  warning: {
    color: "var(--orange-text)",
    border: "var(--orange-border)",
    dot: "var(--orange)",
  },
};

// A status row: a dot (pulsing while it runs) and the line.
function StatusRow({
  kind,
  text,
  children,
}: {
  kind: "running" | "waiting" | "failed" | "warning";
  text: ReactNode;
  children?: ReactNode;
}) {
  const { color, border, dot } = STATUS_COLORS[kind];
  return (
    <div
      data-testid="member-os-user-status"
      data-kind={kind}
      role={kind === "failed" ? "alert" : "status"}
      style={{
        margin: "6px 0",
        padding: "6px 10px",
        borderRadius: 6,
        border: `1px solid ${border}`,
        background: "var(--bg-base)",
        fontSize: 13,
        color,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <span
          aria-hidden
          className="os-user-status-dot"
          data-pulse={
            kind === "running" || kind === "waiting" ? "true" : undefined
          }
          style={{
            flex: "none",
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: dot,
          }}
        />
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{text}</span>
      </div>
      {children}
    </div>
  );
}

// The member's public apps that turning this on would make private: an app that
// moves to another OS user does not stay public. On the page and on the ask card.
export function OsUserPublicApps({ apps }: { apps: string[] }) {
  const { rich, language } = useI18n();
  return (
    <p
      data-testid="member-os-user-public-apps"
      role="note"
      style={{ fontSize: 12, margin: "4px 0", color: "var(--red-text)" }}
    >
      {rich("settings.osUser.publicApps", {
        apps: nameValues(apps, language),
      })}
    </p>
  );
}

// A failed or stopped command: the first reason, the whole message folded
// when it says more. Also on the member-os-user ask card.
export function FailureRow({
  attempt,
}: {
  attempt: NonNullable<MemberOsUserWire["attempt"]>;
}) {
  const { t } = useI18n();
  // Re-render on a recording switch: the reason is cut on the shown text.
  useRecordingRedactor();
  if (attempt.status === "stopped")
    return <StatusRow kind="failed" text={t("settings.osUser.stopped")} />;
  const { short, folded, check } = splitFailure(attempt.message ?? "");
  if (!short)
    return <StatusRow kind="failed" text={t("settings.osUser.failed")} />;
  return (
    <StatusRow
      kind="failed"
      text={
        check
          ? t(CHECK_SENTENCE[check])
          : t("settings.osUser.failedWith", { message: short })
      }
    >
      {folded !== null && (
        <FoldedLines>
          {folded.map((reason, i) => (
            <div key={i}>{reason}</div>
          ))}
        </FoldedLines>
      )}
    </StatusRow>
  );
}

// The lines a row folds: what the command itself said.
function FoldedLines({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <details
      data-testid="member-os-user-attempt-details"
      style={{ marginTop: 4, marginLeft: 16 }}
    >
      <summary style={{ cursor: "pointer", fontSize: 12 }}>
        {t("settings.osUser.failedDetails")}
      </summary>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          marginTop: 4,
          maxHeight: 200,
          overflow: "auto",
          overflowWrap: "anywhere",
          fontFamily: "monospace",
          fontSize: 11,
          color: "var(--text-muted)",
        }}
      >
        {children}
      </div>
    </details>
  );
}

// The warning of the root command (deploy/isomux-member-user.sh) that the
// owner must not miss: programs of the OS user outlived the command.
const STILL_RUNNING = /^some processes of (\S+) are still running$/;

// The warnings of a Run that succeeded: programs that still run, and each
// conversation that stayed, in plain words in the open. Every line but the
// one about programs folds as the command printed it: a conversation's line
// has the reason and the path. Also the member-os-user ask card's.
export function WarningRow({ warnings }: { warnings: string[] }) {
  const { rich, t, tn } = useI18n();
  const important = warnings.find((warning) => STILL_RUNNING.test(warning));
  const name = important?.match(STILL_RUNNING)?.[1];
  const folded = warnings.filter((warning) => warning !== important);
  const open: ReactNode[] = [];
  if (name)
    open.push(
      rich("settings.osUser.stillRunning", { name: <Data>{name}</Data> }),
    );
  for (const warning of warnings) {
    const stayed = parseMoveLeftLine(warning);
    if (!stayed) continue;
    const { agent, side } = stayed;
    open.push(
      <span data-testid="member-os-user-stayed">
        {agent === null
          ? t(`settings.osUser.stayed.${side}Unnamed`)
          : rich(`settings.osUser.stayed.${side}`, {
              agent: <Data>{agent}</Data>,
            })}
      </span>,
    );
  }
  const [title, ...more] = open;
  return (
    <StatusRow
      kind="warning"
      text={title ?? tn("settings.osUser.warned", warnings.length)}
    >
      {more.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            marginTop: 2,
            marginBottom: -2,
            marginLeft: 16,
            // The scroll box cuts what a name's chip draws past its line.
            paddingBlock: 2,
            maxHeight: 200,
            overflow: "auto",
            overflowWrap: "anywhere",
          }}
        >
          {more.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}
      {folded.length > 0 && (
        <FoldedLines>
          {folded.map((warning, i) => (
            <div key={i} data-testid="member-os-user-warning">
              {warning}
            </div>
          ))}
        </FoldedLines>
      )}
    </StatusRow>
  );
}

// A failed trusted check in plain words: its id and path stay in Details.
const CHECK_SENTENCE: Record<CheckId, PlainMessageKey> = {
  "private-agent-write": "settings.osUser.check.write",
  "share-agent-write": "settings.osUser.check.write",
  "private-owner": "settings.osUser.check.owner",
  "share-owner": "settings.osUser.check.owner",
  "share-group": "settings.osUser.check.owner",
  "share-setgid": "settings.osUser.check.owner",
  "share-entry-type": "settings.osUser.check.owner",
  "office-home-closed": "settings.osUser.check.open",
  "state-root-closed": "settings.osUser.check.open",
  "agent-not-root": "settings.osUser.check.root",
  "agent-not-server": "settings.osUser.check.office",
  "server-group-private": "settings.osUser.check.group",
  "member-privileged-group": "settings.osUser.check.admin",
  "member-group-private": "settings.osUser.check.primaryGroup",
  missing: "settings.osUser.check.unchecked",
  "acl-unreadable": "settings.osUser.check.unchecked",
  "agent-user": "settings.osUser.check.unchecked",
};

// The root command and the trusted checks join their reasons with "; " or
// new lines (server/member-hosts.ts): the short reason is the first one,
// clipped to FAILURE_CLIP characters; folded is every reason, or null when
// the short reason says it all. check: the trusted check the first reason
// names, whose plain sentence replaces it, so folded is then always there.
const FAILURE_CLIP = 200;
function splitFailure(message: string): {
  short: string;
  folded: string[] | null;
  check: CheckId | null;
} {
  const reasons = message
    .split(/\n|; /)
    .map((reason) => reason.trim())
    .filter((reason) => reason !== "");
  const first = reasons[0] ?? "";
  const short = shorten(first, FAILURE_CLIP + 1);
  // The whole reason as shown: short === whole when nothing was clipped.
  const whole = shorten(first, Infinity);
  const check = failureCheckId(first);
  return {
    short,
    folded:
      check === null && reasons.length === 1 && short === whole
        ? null
        : reasons,
    check,
  };
}
