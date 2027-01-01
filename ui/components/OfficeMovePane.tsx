// Settings > Housekeeping > Move office (task 78733adf, slice 2c-2): the owner
// moves this office to another machine (the move-out card) or moves an
// office here (the move-in card). ui/office-move.ts holds the logic;
// internal-docs/office-move-design.md describes the flow.
//
// The move routes emit nothing, so each card polls its GET while something
// runs. A poll that a locked server answers (the old office after its lock,
// a failed swap here) reloads the page, so the owner sees that server's page.

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiFetch, ApiError } from "../api.ts";
import { errorReason, reasonText, type ErrorReason } from "../error-text.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "./Data.tsx";
import { useAppState } from "../store.tsx";
import {
  getMoveInLayout,
  setMoveInLayout,
  type MoveInLayout,
} from "../device-settings.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { keepLastInput } from "../member-input.ts";
import { reloadBrowser } from "../reload-browser.ts";
import { absoluteTime } from "../../shared/i18n/time.ts";
import { formatNumber } from "../../shared/i18n/number.ts";
import type {
  MintMoveCodeRes,
  MoveBoxInfo,
  MoveInCancelRes,
  MoveInFolderBlock,
  MoveInReport,
  MoveInStartBlocker,
  MoveInStatus,
  MoveKind,
  MoveMemberBlock,
  MoveOutsideLeftReason,
  OfficeMoveRes,
} from "../../shared/office-move.ts";
import {
  MOVE_IN_POLL_MS,
  MOVE_LIST_MAX,
  copiedBytes,
  finishAllowed,
  leftBehindLines,
  listHead,
  membersBlocked,
  moveInPollDecision,
  moveOutPollDecision,
  phaseView,
  type LeftBehindLine,
  type LiveView,
  type MemberLine,
  type MoveInView,
  type OutsideFolderLine,
  type PollDecision,
  type PollOutcome,
  type PreflightView,
} from "../office-move.ts";
import {
  MintedSecretBox,
  cardStyle,
  hint,
  smallBtn,
} from "./access-shared.tsx";
import { sizeText } from "./StoragePane.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { armedConfirmLook, dialogSaveBtn } from "./dialog-styles.ts";

// ---- polling ----

/** Polls `path` and hands each outcome and decision to `onOutcome`. `decide`
 *  and `onOutcome` are read at each poll, so they may change per render. */
function useStatusPoll<S>(
  path: string,
  decide: (o: PollOutcome<S>) => PollDecision,
  onOutcome: (o: PollOutcome<S>, d: PollDecision) => void,
): () => void {
  const decideRef = useRef(decide);
  const onOutcomeRef = useRef(onOutcome);
  useLayoutEffect(() => {
    decideRef.current = decide;
    onOutcomeRef.current = onOutcome;
  });
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // A newer poll (a refresh after a write) wins over one in flight.
    let generation = 0;
    const run = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const gen = ++generation;
      let outcome: PollOutcome<S>;
      try {
        outcome = { kind: "status", status: await apiFetch<S>("GET", path) };
      } catch (error) {
        outcome =
          error instanceof ApiError && error.locked
            ? { kind: "locked" }
            : { kind: "error", error };
      }
      if (!alive || gen !== generation) return;
      const d = decideRef.current(outcome);
      onOutcomeRef.current(outcome, d);
      if (d.kind === "reload") {
        keepLastInput();
        reloadBrowser();
      } else if (d.kind !== "stop")
        timer = setTimeout(
          () => void run(),
          d.kind === "wait" ? d.ms : MOVE_IN_POLL_MS,
        );
    };
    refreshRef.current = () => void run();
    void run();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [path]);

  return useCallback(() => refreshRef.current(), []);
}

// ---- shared bits ----

interface CardError {
  reason: ErrorReason;
  detail?: Record<string, unknown>;
}

const toCardError = (e: unknown): CardError => ({
  reason: errorReason(e),
  ...(e instanceof ApiError && e.detail ? { detail: e.detail } : {}),
});

const text: React.CSSProperties = {
  fontSize: 12,
  color: "var(--text-primary)",
  lineHeight: 1.45,
  margin: "6px 0 0",
};
const warning: React.CSSProperties = { ...text, color: "var(--red-text)" };
const heading: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  margin: 0,
  color: "var(--text-primary)",
};
// Keeps a held line at its height: an empty element collapses.
const BLANK = "\u00a0";
const list: React.CSSProperties = {
  ...text,
  paddingLeft: 18,
  wordBreak: "break-all",
};
const mono: React.CSSProperties = {
  fontFamily: "'JetBrains Mono', monospace",
  fontSize: 11,
};
// A list of values in a sentence: each value its own Data, plain commas
// between them (AGENTS.md "UI rules").
function dataList(items: ReactNode[]): ReactNode {
  return items.map((item, i) => (
    <Fragment key={i}>
      {i > 0 && ", "}
      {item}
    </Fragment>
  ));
}
const values = (names: string[]) =>
  dataList(names.map((n) => <Data>{n}</Data>));
const row: React.CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  marginTop: 10,
  alignItems: "center",
};
const primaryBtn: React.CSSProperties = { ...dialogSaveBtn };
const secondaryBtn: React.CSSProperties = {
  ...smallBtn,
  padding: "6px 12px",
  fontSize: 12,
};

// A caught error, or one that the move's status names in the server's words.
function ErrorLine({
  error,
}: {
  error: CardError | { message: string } | null;
}) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <p data-testid="move-error" role="alert" style={warning}>
      {"reason" in error ? reasonText(t, error.reason) : error.message}
    </p>
  );
}

// ---- the pane ----

export function OfficeMovePane({
  onOpenCopySetup,
}: {
  /** Opens the page of what a copy still needs. */
  onOpenCopySetup?: () => void;
}): React.ReactElement {
  const { t } = useI18n();
  const { users, apps, tasks } = useAppState();
  // Until the move-in status answers, the card shows the start form or the
  // not-fresh blocker as this device saw last. On a first visit, a guess from
  // what a new office never has (the seed agents do not count against it)
  // (task 69c5f413).
  const [held] = useState(() => {
    // No users yet means the list has not loaded, not a new office.
    const reasons = [users.size > 1, apps.length > 0, tasks.length > 0];
    const count = reasons.filter(Boolean).length;
    return getMoveInLayout({ blocked: count > 0, reasons: count });
  });
  // The move-in card's phase decides the order: it comes first on a new
  // office and while a move-in runs or is done (the report on top).
  const [inFirst, setInFirst] = useState(!held.blocked);
  return (
    <div>
      <h3 className="agent-settings-group-title">{t("officeMove.title")}</h3>
      <p style={{ ...hint, margin: "6px 0 0" }}>{t("officeMove.intro")}</p>
      {/* Keyed, so a reorder moves the cards and keeps their state. */}
      {(inFirst ? ["in", "out"] : ["out", "in"]).map((card) =>
        card === "in" ? (
          <MoveInCard
            key="in"
            held={held}
            onFirst={setInFirst}
            onOpenCopySetup={onOpenCopySetup}
          />
        ) : (
          <OutCards key="out" />
        ),
      )}
    </div>
  );
}

// ---- move out, or copy (the old office) ----

interface OutState {
  status: OfficeMoveRes | null;
  /** The code of the mint just made: shown once, kept in memory only. */
  minted: { kind: MoveKind; res: MintMoveCodeRes } | null;
  action: { kind: MoveKind; what: "mint" | "cancel" } | null;
  error: { kind: MoveKind; error: CardError } | null;
  /** The last poll's error; the next status clears it. */
  pollError: CardError | null;
}

// The office has one code at a time, so its two cards share one state.
function OutCards() {
  const [state, setState] = useState<OutState>({
    status: null,
    minted: null,
    action: null,
    error: null,
    pollError: null,
  });
  const refresh = useStatusPoll<OfficeMoveRes>(
    "/api/office/move",
    moveOutPollDecision,
    (o) => {
      if (o.kind === "status")
        setState((s) => ({ ...s, status: o.status, pollError: null }));
      // After the lock, errors are the old office's restart.
      else if (o.kind === "error")
        setState((s) =>
          s.status?.state === "move"
            ? s
            : { ...s, pollError: toCardError(o.error) },
        );
    },
  );

  async function write(
    kind: MoveKind,
    what: "mint" | "cancel",
    run: () => Promise<OutState["minted"]>,
  ) {
    setState((s) => ({ ...s, action: { kind, what }, error: null }));
    try {
      const minted = await run();
      setState((s) => ({ ...s, minted, action: null }));
    } catch (e) {
      const error = { kind, error: toCardError(e) };
      setState((s) => ({ ...s, action: null, error }));
    }
    refresh();
  }

  const card = (kind: MoveKind) => (
    <OutCard
      kind={kind}
      state={state}
      onMint={() =>
        void write(kind, "mint", async () => ({
          kind,
          res: await apiFetch<MintMoveCodeRes>(
            "POST",
            "/api/office/move/code",
            kind === "copy" ? { copy: true } : undefined,
          ),
        }))
      }
      onCancel={() =>
        void write(kind, "cancel", async () => {
          await apiFetch("DELETE", "/api/office/move");
          return null;
        })
      }
    />
  );
  return (
    <>
      {card("move")}
      {card("copy")}
    </>
  );
}

const OUT_COPY = {
  move: {
    heading: "officeMove.out.heading",
    steps: "officeMove.out.steps",
    what: "officeMove.out.signIns",
    mint: "officeMove.out.mint",
    codeLabel: "officeMove.out.codeLabel",
    codeHint: "officeMove.out.codeHint",
    copyTitle: "officeMove.out.copyTitle",
    waiting: "officeMove.out.waiting",
    paired: "officeMove.out.paired",
    served: "officeMove.out.served",
    cancel: "officeMove.out.cancel",
  },
  copy: {
    heading: "officeMove.copy.heading",
    steps: "officeMove.copy.steps",
    what: "officeMove.copy.what",
    mint: "officeMove.copy.mint",
    codeLabel: "officeMove.copy.codeLabel",
    codeHint: "officeMove.copy.codeHint",
    copyTitle: "officeMove.copy.copyTitle",
    waiting: "officeMove.copy.waiting",
    paired: "officeMove.copy.paired",
    served: "officeMove.copy.served",
    cancel: "officeMove.copy.cancel",
  },
} as const;

function OutCard({
  kind,
  state,
  onMint,
  onCancel,
}: {
  kind: MoveKind;
  state: OutState;
  onMint: () => void;
  onCancel: () => void;
}) {
  const { t, rich, language } = useI18n();
  const confirm = useConfirmStep();
  const copy = OUT_COPY[kind];
  const { status, action, pollError } = state;
  const current = status?.state ?? null;
  // The code or the pairing of the other card: this one waits.
  const other =
    current !== null && current !== "none" && (status?.kind ?? "move") !== kind;
  const moveState = other ? "none" : current;
  const minted =
    !other && state.minted?.kind === kind ? state.minted.res : null;
  const error = state.error?.kind === kind ? state.error.error : null;
  const time = (ts: number) => absoluteTime(language, ts);
  const testId = (name: string) => (kind === "copy" ? `copy-${name}` : name);
  return (
    <section
      data-testid={kind === "copy" ? "copy-out" : "move-out"}
      style={{ ...cardStyle, marginTop: 16 }}
    >
      <h4 style={heading}>{t(copy.heading)}</h4>
      {kind === "copy" && <p style={text}>{t("officeMove.copy.stays")}</p>}
      <p style={text}>{t(copy.steps)}</p>
      <p style={text}>{t("officeMove.out.needs")}</p>
      <p style={text}>{t(copy.what)}</p>
      {minted?.loopbackOrigin && (
        <p data-testid={testId("move-loopback-warning")} style={warning}>
          {rich("officeMove.out.loopback", {
            origin: <Data>{minted.origin}</Data>,
          })}
        </p>
      )}
      {minted && (
        <div data-testid={testId("move-code")}>
          <MintedSecretBox
            value={minted.code}
            label={t(copy.codeLabel)}
            hint={t(copy.codeHint, { time: time(minted.expiresAt) })}
            blocked={t("officeMove.out.clipboardBlocked")}
            copyTitle={t(copy.copyTitle)}
          />
        </div>
      )}
      {moveState === "code" && typeof status?.expiresAt === "number" && (
        <p style={text}>{t(copy.waiting, { time: time(status.expiresAt) })}</p>
      )}
      {moveState === "paired" && <p style={text}>{t(copy.paired)}</p>}
      {/* Slice 4: the new machine copies while this office runs. */}
      {moveState === "paired" && typeof status?.servedAt === "number" && (
        <p data-testid={testId("move-out-served")} style={text}>
          {t(copy.served, { time: time(status.servedAt) })}
        </p>
      )}
      {moveState === "move" && <p style={text}>{t("officeMove.out.locked")}</p>}
      <ErrorLine error={error ?? (kind === "move" ? pollError : null)} />
      <div style={row}>
        {/* Before the first status, the start button shows disabled. */}
        {(moveState === null ||
          moveState === "none" ||
          moveState === "code") && (
          <button
            data-testid={testId("move-mint")}
            disabled={moveState === null || other || action !== null}
            onClick={onMint}
            style={moveState === "code" ? secondaryBtn : primaryBtn}
          >
            {t(moveState === "code" ? "officeMove.out.mintAgain" : copy.mint)}
          </button>
        )}
        {(moveState === "code" || moveState === "paired") && (
          <button
            data-testid={testId("move-out-cancel")}
            {...confirm.bind("cancel")}
            disabled={action !== null}
            onClick={() => confirm.confirm("cancel", onCancel)}
            style={{
              ...secondaryBtn,
              ...(confirm.armed === "cancel" ? armedConfirmLook : {}),
            }}
          >
            {t(
              confirm.armed === "cancel"
                ? "common.confirmQuestion"
                : copy.cancel,
            )}
          </button>
        )}
      </div>
    </section>
  );
}

const versionOf = (box: { release: string | null; commit: string | null }) =>
  box.release ?? (box.commit ? box.commit.slice(0, 12) : "?");

// ---- move in (the new office) ----

interface InState {
  status: MoveInStatus | null;
  action:
    | "start"
    | "lock"
    | "preflight"
    | "live"
    | "finish"
    | "pull"
    | "cancel"
    | null;
  error: CardError | null;
  /** The check the confirm card showed when `error` came: a status with
   *  another check drops the error, which the new check makes moot. */
  errorCheck: string | null;
  /** The code field. */
  code: string;
  /** "Finish anyway" on an incomplete copy. */
  acceptMissing: boolean;
  /** The last cancel's answer: says whether the old office stays locked. */
  cancelled: MoveInCancelRes | null;
  /** finishing/swapping with no answer for the cap. */
  lost: boolean;
  /** The last poll's error outside the restart; the next status clears it. */
  pollError: CardError | null;
}

const RESTART_PHASES = new Set<MoveInStatus["phase"]>([
  "finishing",
  "swapping",
]);

function MoveInCard({
  held,
  onFirst,
  onOpenCopySetup,
}: {
  held: MoveInLayout;
  onFirst: (first: boolean) => void;
  onOpenCopySetup?: () => void;
}) {
  const { t, tn, rich, language } = useI18n();
  const [state, setState] = useState<InState>({
    status: null,
    action: null,
    error: null,
    errorCheck: null,
    code: "",
    acceptMissing: false,
    cancelled: null,
    lost: false,
    pollError: null,
  });
  const confirm = useConfirmStep();
  // When the pane first saw the restart; the cap counts from it.
  const restartingSince = useRef<number | null>(null);

  const take = (status: MoveInStatus) => {
    if (!RESTART_PHASES.has(status.phase)) restartingSince.current = null;
    else restartingSince.current ??= Date.now();
    setState((s) => {
      const newCheck =
        s.errorCheck !== null &&
        status.phase === "confirm" &&
        status.preflightId !== s.errorCheck;
      return {
        ...s,
        status,
        lost: false,
        pollError: null,
        ...(newCheck ? { error: null, errorCheck: null } : {}),
      };
    });
  };

  const refresh = useStatusPoll<MoveInStatus>(
    "/api/office/move-in",
    (o) =>
      moveInPollDecision(o, {
        restartingSince: restartingSince.current,
        now: Date.now(),
      }),
    (o, d) => {
      if (o.kind === "status") take(o.status);
      else if (d.kind === "lost") setState((s) => ({ ...s, lost: true }));
      // Errors during finishing and swapping are the restart.
      else if (o.kind === "error" && restartingSince.current === null) {
        const pollError = toCardError(o.error);
        setState((s) => ({ ...s, pollError }));
      }
    },
  );

  const status = state.status;
  const view: MoveInView | null = status ? phaseView(status) : null;
  const first =
    status === null
      ? !held.blocked
      : status.phase !== "none" || status.blocker === null;
  useEffect(() => onFirst(first), [first, onFirst]);
  // The start view is what a later visit holds.
  const blocker = status?.phase === "none" ? status.blocker : undefined;
  useEffect(() => {
    if (blocker === undefined) return;
    setMoveInLayout({
      blocked: blocker !== null,
      reasons: blocker ? (notFreshReasons(blocker)?.length ?? 0) : 0,
    });
  }, [blocker]);

  async function write(
    action: NonNullable<InState["action"]>,
    method: "POST" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    setState((s) => ({ ...s, action, error: null, errorCheck: null }));
    try {
      const answer = await apiFetch<unknown>(method, path, body);
      setState((s) => ({ ...s, action: null }));
      return answer;
    } catch (e) {
      setState((s) => ({
        ...s,
        action: null,
        error: toCardError(e),
        // The card the click came from: a poll may have moved the status on
        // while the write was in flight.
        errorCheck: view?.kind === "confirm" ? view.preflightId : null,
      }));
      return null;
    } finally {
      refresh();
    }
  }

  async function start() {
    setState((s) => ({ ...s, cancelled: null }));
    const answer = await write("start", "POST", "/api/office/move-in", {
      code: state.code.trim(),
    });
    if (answer) setState((s) => ({ ...s, code: "" }));
  }

  async function cancel() {
    const answer = (await write(
      "cancel",
      "DELETE",
      "/api/office/move-in",
    )) as MoveInCancelRes | null;
    if (answer) setState((s) => ({ ...s, cancelled: answer }));
  }

  async function finish() {
    const accept = view?.kind === "incomplete" && state.acceptMissing;
    const answer = await write(
      "finish",
      "POST",
      "/api/office/move-in/finish",
      accept ? { acceptMissing: true } : {},
    );
    if (answer) restartingSince.current ??= Date.now();
  }

  const busy = state.action !== null;
  // The status names a copy from the pairing on.
  const copied = status !== null && "kind" in status && status.kind === "copy";
  // At the armed cancel and after it; a failure with an unclear lock says it
  // at once.
  const viewLocked =
    view !== null && "oldOfficeLocked" in view && view.oldOfficeLocked;
  const locked =
    confirm.armed === "cancel" ||
    (view?.kind === "failed" && viewLocked === "maybe")
      ? viewLocked
      : (state.cancelled?.oldOfficeLocked ?? false);
  // The status names the same failure as the answer to the click: once.
  const shownError =
    state.error &&
    view !== null &&
    "error" in view &&
    view.error &&
    view.error.code === state.error.detail?.code
      ? null
      : state.error;

  const cancelButton = (
    <button
      data-testid="move-in-cancel"
      {...confirm.bind("cancel")}
      disabled={busy}
      onClick={() => confirm.confirm("cancel", () => void cancel())}
      style={{
        ...secondaryBtn,
        ...(confirm.armed === "cancel" ? armedConfirmLook : {}),
      }}
    >
      {t(
        confirm.armed === "cancel"
          ? "common.confirmQuestion"
          : copied
            ? "officeMove.copy.cancel"
            : "officeMove.in.cancel",
      )}
    </button>
  );

  const size = (bytes: number) => sizeText(language, t, bytes);
  const count = (n: number) => formatNumber(language, n);
  const time = (ts: number) => absoluteTime(language, ts);

  return (
    <section
      data-testid="move-in"
      {...(view ? { "data-view": view.kind } : {})}
      style={{ ...cardStyle, marginTop: 16 }}
    >
      <h4 style={heading}>
        {t(
          view?.kind !== "report"
            ? "officeMove.in.heading"
            : view.report.copy
              ? "officeMove.copy.report.heading"
              : "officeMove.report.heading",
        )}
      </h4>
      {/* The report names the old office in its first line. */}
      {view && view.kind !== "start" && view.kind !== "report" && (
        <p style={{ ...hint, margin: "4px 0 0" }}>
          {rich("officeMove.in.from", {
            origin: <Data>{view.oldOrigin}</Data>,
          })}
        </p>
      )}
      {/* Before the first status, the start controls show disabled. */}
      {(view === null || view.kind === "start") && (
        <StartView
          blocker={view?.blocker ?? null}
          held={view === null ? held : null}
          loading={view === null}
          code={state.code}
          busy={busy}
          onCode={(code) => setState((s) => ({ ...s, code }))}
          onStart={() => void start()}
        />
      )}
      {view?.kind === "working" && (
        <>
          <p style={text}>
            {t(
              !copied
                ? `officeMove.in.step.${view.step}`
                : view.step === "manifest"
                  ? "officeMove.copy.in.manifest"
                  : "officeMove.in.step.pairing",
            )}
          </p>
          <div style={row}>{cancelButton}</div>
        </>
      )}
      {view?.kind === "confirm" && (
        <>
          <ConfirmView
            preflight={view.preflight}
            outside={view.outside}
            members={view.members}
            size={size}
            time={time}
          />
          {view.live && <LiveLine live={view.live} size={size} time={time} />}
          <div style={row}>
            {/* After a refusal for an old or changed check, a new check
                comes first. */}
            {state.error?.detail?.code === "preflight_stale" ||
            state.error?.detail?.code === "turns_changed" ||
            state.error?.detail?.code === "folders_changed" ? (
              <>
                <CheckAgain busy={busy} onClick={() => void checkAgain()} />
                <LockButton
                  view={view}
                  busy={busy}
                  onLock={() => void lock(view.preflightId)}
                />
              </>
            ) : (
              <>
                <LockButton
                  view={view}
                  busy={busy}
                  onLock={() => void lock(view.preflightId)}
                />
                <CheckAgain busy={busy} onClick={() => void checkAgain()} />
              </>
            )}
            {view.live?.copyAgain && (
              <button
                data-testid="move-copy-again"
                disabled={busy}
                onClick={() =>
                  void write("live", "POST", "/api/office/move-in/live")
                }
                style={secondaryBtn}
              >
                {t("officeMove.in.copyAgain")}
              </button>
            )}
            {cancelButton}
          </div>
        </>
      )}
      {view?.kind === "copying" && (
        <>
          <p style={text}>
            {view.checking
              ? t("officeMove.in.checking")
              : view.progress
                ? t("officeMove.in.copying", {
                    done: size(copiedBytes(view.progress)),
                    total: size(view.progress.totalBytes),
                  })
                : t("officeMove.in.copyingStart")}
          </p>
          {view.fraction !== null && (
            <progress
              value={view.fraction}
              max={1}
              style={{ width: "100%", marginTop: 6 }}
            />
          )}
          {!view.checking && (view.progress?.filesKept ?? 0) > 0 && (
            <p data-testid="move-kept" style={hint}>
              {tn("officeMove.in.kept", view.progress!.filesKept!, {
                size: size(view.progress!.bytesKept ?? 0),
              })}
            </p>
          )}
          <div style={row}>{cancelButton}</div>
        </>
      )}
      {(view?.kind === "staged" || view?.kind === "incomplete") &&
        view.outdated && (
          <>
            <p data-testid="move-copy-outdated" style={warning}>
              {t("officeMove.in.outdated")}
            </p>
            <div style={row}>
              <button
                data-testid="move-retry"
                disabled={busy}
                onClick={() => void pullAgain()}
                style={primaryBtn}
              >
                {t("officeMove.in.copyAgain")}
              </button>
              {cancelButton}
            </div>
          </>
        )}
      {(view?.kind === "staged" || view?.kind === "incomplete") &&
        !view.outdated && (
          <>
            {view.kind === "staged" ? (
              <p style={text}>
                {t("officeMove.in.staged", {
                  files: count(view.result.files),
                  size: size(view.result.bytes),
                })}
              </p>
            ) : (
              <>
                {view.result.missing.length > 0 && (
                  <>
                    <p style={warning}>
                      {tn(
                        "officeMove.in.incomplete",
                        view.result.missing.length,
                      )}
                    </p>
                    <PathList items={view.result.missing} />
                  </>
                )}
                {view.result.changed.length > 0 && (
                  <>
                    <p style={warning}>
                      {tn("officeMove.in.changed", view.result.changed.length)}
                    </p>
                    <ChangedList
                      paths={view.result.changed}
                      testId="move-changed"
                    />
                  </>
                )}
                <label style={{ ...text, display: "flex", gap: 6 }}>
                  <input
                    data-testid="move-accept-missing"
                    type="checkbox"
                    checked={state.acceptMissing}
                    onChange={(e) => {
                      const acceptMissing = e.currentTarget.checked;
                      setState((s) => ({ ...s, acceptMissing }));
                    }}
                  />
                  {t("officeMove.in.acceptMissing")}
                </label>
              </>
            )}
            {view.error && <ErrorLine error={view.error} />}
            <p style={text}>
              {t(
                copied
                  ? "officeMove.copy.in.finishWarning"
                  : "officeMove.in.finishWarning",
              )}
            </p>
            <div style={row}>
              <button
                data-testid="move-finish"
                {...confirm.bind("finish")}
                disabled={busy || !finishAllowed(view, state.acceptMissing)}
                onClick={() => confirm.confirm("finish", () => void finish())}
                style={{
                  ...primaryBtn,
                  ...(confirm.armed === "finish" ? armedConfirmLook : {}),
                }}
              >
                {t(
                  confirm.armed === "finish"
                    ? "common.confirmQuestion"
                    : copied
                      ? "officeMove.copy.in.finish"
                      : "officeMove.in.finish",
                )}
              </button>
              {cancelButton}
            </div>
          </>
        )}
      {view?.kind === "failed" && (
        <>
          <p style={warning}>
            {t(copied ? "officeMove.copy.in.failed" : "officeMove.in.failed")}
          </p>
          {/* With the folder checks, the blocked folders (why and the fix)
              replace the server's message, which is stale once they are
              fixed. */}
          {view.members.length > 0 ? (
            <>
              <p style={text}>{t("officeMove.in.members.fixFirst")}</p>
              <MemberList lines={view.members} />
            </>
          ) : view.outside.length > 0 ? (
            <BlockedFolders lines={view.outside} />
          ) : (
            <ErrorLine error={view.error} />
          )}
          <div style={row}>
            {view.retryable && (
              <button
                data-testid="move-retry"
                disabled={busy}
                onClick={() => void pullAgain()}
                style={primaryBtn}
              >
                {t("officeMove.in.tryAgain")}
              </button>
            )}
            {cancelButton}
          </div>
        </>
      )}
      {view?.kind === "restarting" && (
        <>
          <p style={text}>{t("officeMove.in.restarting")}</p>
          {state.lost && (
            <div data-testid="move-lost" style={row}>
              <span style={warning}>{t("officeMove.in.lost")}</span>
              <button onClick={() => reloadBrowser()} style={secondaryBtn}>
                {t("officeMove.in.reload")}
              </button>
            </div>
          )}
        </>
      )}
      {view?.kind === "report" && (
        <ReportView
          view={view}
          armed={confirm.armed === "aside"}
          onOpenCopySetup={onOpenCopySetup}
          size={size}
          time={time}
          deleteButton={
            <button
              data-testid="move-aside-delete"
              {...confirm.bind("aside")}
              disabled={busy}
              onClick={() => confirm.confirm("aside", () => void cancel())}
              style={{
                ...secondaryBtn,
                ...(confirm.armed === "aside" ? armedConfirmLook : {}),
              }}
            >
              {t(
                confirm.armed === "aside"
                  ? "common.confirmQuestion"
                  : "officeMove.report.asideDelete",
              )}
            </button>
          }
        />
      )}
      {locked === true && (
        <p data-testid="move-locked-note" style={warning}>
          {t("officeMove.in.lockedNote")}
        </p>
      )}
      {locked === "maybe" && (
        <p data-testid="move-maybe-locked-note" style={warning}>
          {t("officeMove.in.maybeLockedNote")}
        </p>
      )}
      {/* Restart errors are the restart itself, not a failure. */}
      {view?.kind !== "restarting" && (
        <ErrorLine error={shownError ?? state.pollError} />
      )}
      {state.error && <BoxesLine detail={state.error.detail} />}
    </section>
  );

  async function lock(preflightId: string) {
    await write("lock", "POST", "/api/office/move-in/lock", { preflightId });
  }
  async function pullAgain() {
    await write("pull", "POST", "/api/office/move-in/pull");
  }
  async function checkAgain() {
    await write("preflight", "POST", "/api/office/move-in/preflight");
  }
}

function StartView({
  blocker,
  held,
  loading,
  code,
  busy,
  onCode,
  onStart,
}: {
  blocker: MoveInStartBlocker | null;
  /** No status yet: the view this device saw last, or the guess. */
  held: MoveInLayout | null;
  /** No status yet: the controls show disabled. */
  loading: boolean;
  code: string;
  busy: boolean;
  onCode: (code: string) => void;
  onStart: () => void;
}) {
  const { t, tn } = useI18n();
  if (held?.blocked)
    return (
      <div aria-busy="true" style={{ opacity: 0.45 }}>
        <p style={text}>{t("officeMove.in.blocked")}</p>
        {held.reasons > 0 && (
          <ul style={list}>
            {Array.from({ length: held.reasons }, (_, i) => (
              <li key={i}>{BLANK}</li>
            ))}
          </ul>
        )}
      </div>
    );
  if (blocker) {
    const reasons = notFreshReasons(blocker);
    return (
      <div data-testid="move-blocker">
        {reasons ? (
          <>
            <p style={text}>{t("officeMove.in.blocked")}</p>
            <ul style={list}>
              {reasons.map((r) => (
                <li key={r.kind}>
                  {tn(`officeMove.in.reason.${r.kind}`, r.count)}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p style={text}>{blocker.message}</p>
        )}
      </div>
    );
  }
  return (
    <>
      <p style={text}>{t("officeMove.in.body")}</p>
      <form
        style={row}
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim() && !busy && !loading) onStart();
        }}
      >
        <input
          data-testid="move-in-code"
          aria-label={t("officeMove.in.codeLabel")}
          placeholder={t("officeMove.in.codeLabel")}
          autoComplete="off"
          spellCheck={false}
          disabled={loading}
          value={code}
          onChange={(e) => onCode(e.currentTarget.value)}
          style={{
            ...mono,
            flex: "1 1 240px",
            minWidth: 0,
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg-base)",
            color: "var(--text-primary)",
          }}
        />
        <button
          data-testid="move-in-start"
          type="submit"
          disabled={loading || busy || !code.trim()}
          style={primaryBtn}
        >
          {t("officeMove.in.start")}
        </button>
      </form>
    </>
  );
}

type ReasonKind = "users" | "agents" | "apps" | "tasks";

/** The not-fresh reasons with counts, or null for another blocker. */
function notFreshReasons(
  blocker: MoveInStartBlocker,
): { kind: ReasonKind; count: number }[] | null {
  const raw = blocker.extra?.reasons;
  if (blocker.code !== "office_not_fresh" || !Array.isArray(raw)) return null;
  const out: { kind: ReasonKind; count: number }[] = [];
  for (const r of raw as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const { kind, count } = r as { kind?: unknown; count?: unknown };
    if (
      (kind === "users" ||
        kind === "agents" ||
        kind === "apps" ||
        kind === "tasks") &&
      typeof count === "number"
    )
      out.push({ kind, count });
  }
  return out.length > 0 ? out : null;
}

/** The copy while the old office still runs (slice 4), by phase. */
function LiveLine({
  live,
  size,
  time,
}: {
  live: LiveView;
  size: (bytes: number) => string;
  time: (ts: number) => string;
}) {
  const { t } = useI18n();
  return (
    <div data-testid="move-live" data-phase={live.phase}>
      {live.phase === "manifest" && (
        <p style={text}>{t("officeMove.in.live.manifest")}</p>
      )}
      {live.phase === "copying" && (
        <>
          <p style={text}>
            {live.progress
              ? t("officeMove.in.live.copying", {
                  done: size(copiedBytes(live.progress)),
                  total: size(live.progress.totalBytes),
                })
              : t("officeMove.in.live.manifest")}
          </p>
          {live.fraction !== null && (
            <progress
              value={live.fraction}
              max={1}
              style={{ width: "100%", marginTop: 6 }}
            />
          )}
        </>
      )}
      {(live.phase === "manifest" || live.phase === "copying") && (
        <p style={hint}>{t("officeMove.in.live.lockStops")}</p>
      )}
      {live.phase === "ready" && live.finishedAt !== null && (
        <p style={text}>
          {t("officeMove.in.live.ready", { time: time(live.finishedAt) })}
        </p>
      )}
      {live.phase === "stopped" && (
        <p style={text}>{t("officeMove.in.live.stopped")}</p>
      )}
      {live.phase === "failed" && (
        <>
          <p style={warning}>{t("officeMove.in.live.failed")}</p>
          <ErrorLine error={live.error} />
        </>
      )}
      {live.phase === "unsupported" && (
        <p style={text}>{t("officeMove.in.live.unsupported")}</p>
      )}
    </div>
  );
}

function LockButton({
  view,
  busy,
  onLock,
}: {
  view: Extract<MoveInView, { kind: "confirm" }>;
  busy: boolean;
  onLock: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      data-testid="move-lock"
      disabled={busy || !view.lockAllowed}
      onClick={onLock}
      style={primaryBtn}
    >
      {t("officeMove.in.lock")}
    </button>
  );
}

function CheckAgain({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      data-testid="move-check-again"
      disabled={busy}
      onClick={onClick}
      style={secondaryBtn}
    >
      {t("officeMove.in.checkAgain")}
    </button>
  );
}

function ConfirmView({
  preflight: p,
  outside,
  members,
  size,
  time,
}: {
  preflight: PreflightView;
  outside: OutsideFolderLine[];
  members: MemberLine[];
  size: (bytes: number) => string;
  time: (ts: number) => string;
}) {
  const { t, rich } = useI18n();
  // Slice 5b: the folders outside the home are copied too.
  const outsideBytes = outside.reduce((n, l) => n + (l.bytes ?? 0), 0);
  const sizePartial =
    p.sizes.kind === "total" &&
    (p.sizes.partial || outside.some((l) => l.bytes === null));
  return (
    <>
      <p style={{ ...text, fontWeight: 600 }}>
        {t("officeMove.in.confirm.heading")}
      </p>
      <p style={text}>{t("officeMove.in.confirm.body")}</p>
      {p.finishedAt !== null && (
        <p style={hint}>
          {t("officeMove.in.confirm.checkedAt", { time: time(p.finishedAt) })}
        </p>
      )}
      {p.restart.kind === "set" && p.restart.restart !== "always" && (
        <p style={warning}>
          {rich("officeMove.in.confirm.restartOff", {
            unit: <Data>{p.restart.unit}</Data>,
          })}
        </p>
      )}
      {p.restart.kind === "none" && (
        <p style={warning}>{t("officeMove.in.confirm.restartNone")}</p>
      )}
      {p.restart.kind === "unknown" && (
        <p style={warning}>{t("officeMove.in.confirm.restartUnknown")}</p>
      )}
      {p.memberOsUsers.kind === "list" && p.memberOsUsers.members === null && (
        <p data-testid="move-member-os-users" style={warning}>
          {rich("officeMove.in.confirm.memberOsUsers", {
            names: values(p.memberOsUsers.names),
          })}
        </p>
      )}
      {p.memberOsUsers.kind === "broken" && (
        <p data-testid="move-member-os-users" style={warning}>
          {t("officeMove.in.confirm.memberOsUsersBroken")}
        </p>
      )}
      <p style={text}>
        {p.turnsInFlight.kind === "unknown"
          ? t("officeMove.in.confirm.turnsUnknown")
          : p.turnsInFlight.agents.length === 0
            ? t("officeMove.in.confirm.noTurns")
            : rich("officeMove.in.confirm.turns", {
                names: dataList(
                  p.turnsInFlight.agents.map((a) =>
                    a.roomName ? (
                      <>
                        <Data>{a.name}</Data> (<Data>{a.roomName}</Data>)
                      </>
                    ) : (
                      <Data>{a.name}</Data>
                    ),
                  ),
                ),
              })}
      </p>
      {p.units.kind === "list" ? (
        p.units.units.length > 0 && (
          <p style={text}>
            {rich("officeMove.in.confirm.units", {
              names: values(p.units.units.map((u) => u.name)),
            })}
          </p>
        )
      ) : (
        <p style={text}>{t("officeMove.in.confirm.unitsUnknown")}</p>
      )}
      {p.hostRefs.kind === "list" && p.hostRefs.apps.length > 0 && (
        <>
          <p style={text}>{t("officeMove.in.confirm.hostRefs")}</p>
          <ul style={list}>
            {p.hostRefs.apps.map((a) => (
              <li key={a.app}>
                {a.app}: <span style={mono}>{a.paths.join(", ")}</span>
                {(a.truncated || a.timedOut) &&
                  ` ${t("officeMove.in.confirm.hostRefsMore")}`}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.sizes.kind === "total" && (
        <p style={text}>
          {t(
            sizePartial
              ? "officeMove.in.confirm.sizeAtLeast"
              : "officeMove.in.confirm.size",
            { size: size(p.sizes.bytes + outsideBytes) },
          )}
        </p>
      )}
      {outside.length > 0 && (
        <>
          <p style={text}>{t("officeMove.in.outside.heading")}</p>
          <FolderList testId="move-outside" lines={outside} size={size} />
          {outside.some((l) => !l.check.ok) && (
            <p style={warning}>{t("officeMove.in.outside.lockWaits")}</p>
          )}
        </>
      )}
      {p.outside.kind === "list" && p.outside.left.length > 0 && (
        <>
          <p style={text}>{t("officeMove.in.outside.left")}</p>
          <LeftFolders testId="move-outside-left" items={p.outside.left} />
        </>
      )}
      {members.length > 0 && (
        <>
          <p style={text}>{t("officeMove.in.members.heading")}</p>
          <MemberList lines={members} />
          {membersBlocked(members) && (
            <p style={warning}>{t("officeMove.in.members.lockWaits")}</p>
          )}
        </>
      )}
      {p.sudoPackages.kind === "list" ? (
        p.sudoPackages.packages.length > 0 && (
          <p style={text}>
            {rich("officeMove.in.confirm.sudo", {
              packages: values(p.sudoPackages.packages),
            })}
          </p>
        )
      ) : (
        <p style={hint}>{t("officeMove.in.confirm.sudoUnknown")}</p>
      )}
    </>
  );
}

/** Slice 5b: the folders outside the home, one item per folder with its
 *  size and, when it cannot land here, why and the root command. */
function FolderList({
  testId,
  lines,
  size,
}: {
  testId: string;
  lines: OutsideFolderLine[];
  size?: (bytes: number) => string;
}) {
  const { t, rich } = useI18n();
  // The cap never hides a folder that cannot land (the owner must see why):
  // it drops only folders that can, and keeps the checks' order.
  const blocked = lines.filter((l) => !l.check.ok).length;
  let room = Math.max(0, MOVE_LIST_MAX - blocked);
  const shown = lines.filter((l) => !l.check.ok || room-- > 0);
  const more = lines.length - shown.length;
  return (
    <ul data-testid={testId} style={list}>
      {shown.map((l) => (
        <li key={l.path} data-path={l.path}>
          <span style={mono}>{l.path}</span>
          {size &&
            ` (${l.bytes === null ? t("officeMove.in.outside.sizeUnknown") : size(l.bytes)})`}
          {!l.check.ok && (
            <>
              <div data-testid="move-outside-blocked" style={warning}>
                {rich(BLOCK_REASON_KEY[l.check.reason], {
                  at: <Data>{l.check.at}</Data>,
                })}
              </div>
              {l.check.command && <RootCommand command={l.check.command} />}
            </>
          )}
        </li>
      ))}
      {more > 0 && <li>{t("officeMove.in.more", { count: more })}</li>}
    </ul>
  );
}

function RootCommand({
  command,
  testId = "move-outside-command",
}: {
  command: string;
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <div style={{ margin: "4px 0" }}>
      <span style={hint}>{t("officeMove.in.outside.command")}</span>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <code
          data-testid={testId}
          style={{
            ...mono,
            flex: 1,
            minWidth: 0,
            overflowWrap: "anywhere",
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg-base)",
          }}
        >
          {command}
        </code>
        <CopyButton getText={() => command} />
      </div>
    </div>
  );
}

/** Slice 5c-3: the members with their own OS user, each with her home on
 *  the old machine and, when she cannot move yet, why: the old office's
 *  reason first, then this office's, both from their codes and fields only
 *  (never a detail: that is the server's English or a raw error). */
function MemberList({ lines }: { lines: MemberLine[] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { shown, more } = listHead(lines);
  return (
    <ul data-testid="move-members" style={list}>
      {shown.map((l) => {
        const here = hereReason(l);
        return (
          <li key={l.userId} data-user-id={l.userId}>
            {l.name}
            {l.osUser !== null && (
              <>
                {" ("}
                <span style={mono}>{l.osUser}</span>)
              </>
            )}
            {l.oldHome !== null && (
              <>
                {": "}
                <span style={mono}>{l.oldHome}</span>
              </>
            )}
            {l.oldBlock !== null && (
              <div
                data-testid="move-member-blocked"
                data-side="old"
                data-block={oldBlockKey(l.oldBlock) ? l.oldBlock : "unknown"}
                style={warning}
              >
                {t(
                  oldBlockKey(l.oldBlock) ??
                    "officeMove.in.members.old.unknown",
                )}
              </div>
            )}
            {here && (
              <div
                data-testid="move-member-blocked"
                data-side="here"
                data-block={here.block}
                style={warning}
              >
                {here.text(i18n)}
              </div>
            )}
          </li>
        );
      })}
      {more > 0 && <li>{t("officeMove.in.more", { count: more })}</li>}
    </ul>
  );
}

type I18n = ReturnType<typeof useI18n>;

/** Slice 5c-3: this office's reason for a member, from the check's fields;
 *  null when she can land here. A member with no check here waits for one. */
function hereReason(
  l: MemberLine,
): { block: string; text: (i18n: I18n) => ReactNode } | null {
  const c = l.here;
  if (c === null)
    return {
      block: "unchecked",
      text: ({ t }) => t("officeMove.in.members.here.unchecked"),
    };
  switch (c.block) {
    case null:
      return null;
    case "unsupported":
      return {
        block: c.block,
        text: ({ t }) => t("officeMove.in.members.here.unsupported"),
      };
    case "other_home":
      return {
        block: c.block,
        text: ({ rich }) =>
          rich("officeMove.in.members.here.otherHome", {
            home: <Data>{c.home ?? ""}</Data>,
            oldHome: <Data>{c.oldHome}</Data>,
          }),
      };
    case "name_taken":
      return {
        block: c.block,
        text: ({ rich }) =>
          rich("officeMove.in.members.here.nameTaken", {
            osUser: <Data>{c.osUser}</Data>,
          }),
      };
    case "home_exists":
      return {
        block: c.block,
        text: ({ rich }) =>
          rich("officeMove.in.members.here.homeExists", {
            home: <Data>{c.home ?? ""}</Data>,
          }),
      };
    default:
      return {
        block: "unknown",
        text: ({ t }) => t("officeMove.in.members.here.unknown"),
      };
  }
}

/** Slice 5c-3: the copy of each reason the old office cannot carry a
 *  member's home (MoveMemberBlock). */
const OLD_BLOCK_KEY = {
  broken: "officeMove.in.members.old.broken",
  unfinished: "officeMove.in.members.old.unfinished",
  busy: "officeMove.in.members.old.busy",
  moved_in: "officeMove.in.members.old.movedIn",
  adopted: "officeMove.in.members.old.adopted",
  shared_user: "officeMove.in.members.old.sharedUser",
  bad_home: "officeMove.in.members.old.badHome",
  runner_down: "officeMove.in.members.old.runnerDown",
  wrong_runner: "officeMove.in.members.old.wrongRunner",
  old_runtime: "officeMove.in.members.old.oldRuntime",
} as const satisfies Record<MoveMemberBlock, string>;

const oldBlockKey = (block: string) =>
  Object.hasOwn(OLD_BLOCK_KEY, block)
    ? OLD_BLOCK_KEY[block as MoveMemberBlock]
    : null;

/** Slice 5b: a pass failed for folders outside the home: the ones that
 *  cannot land here yet, until the owner fixes them. */
function BlockedFolders({ lines }: { lines: OutsideFolderLine[] }) {
  const { t } = useI18n();
  const blocked = lines.filter((l) => !l.check.ok);
  if (blocked.length === 0) return null;
  return (
    <>
      <p style={text}>{t("officeMove.in.outside.fixFirst")}</p>
      <FolderList testId="move-outside" lines={blocked} />
    </>
  );
}

/** Slice 5b: the copy of each reason a folder cannot land here. */
const BLOCK_REASON_KEY = {
  in_home: "officeMove.in.outside.reason.inHome",
  link: "officeMove.in.outside.reason.link",
  not_dir: "officeMove.in.outside.reason.notDir",
  owner: "officeMove.in.outside.reason.owner",
  unsafe_parent: "officeMove.in.outside.reason.unsafeParent",
  not_empty: "officeMove.in.outside.reason.notEmpty",
  no_write: "officeMove.in.outside.reason.noWrite",
} as const satisfies Record<MoveInFolderBlock, string>;

/** Slice 5b: the copy of each reason the old office leaves a folder. */
const LEFT_REASON_KEY = {
  temp: "officeMove.in.outside.leftReason.temp",
  link: "officeMove.in.outside.leftReason.link",
  office: "officeMove.in.outside.leftReason.office",
  owner: "officeMove.in.outside.leftReason.owner",
} as const satisfies Record<MoveOutsideLeftReason, string>;

const leftReasonKey = (reason: string) =>
  Object.hasOwn(LEFT_REASON_KEY, reason)
    ? LEFT_REASON_KEY[reason as MoveOutsideLeftReason]
    : null;

/** Slice 5b: the folders outside the home the old office leaves, with why
 *  (a reason this release does not name shows the path only). */
function LeftFolders({
  testId,
  items,
}: {
  testId: string;
  items: { path: string; reason: string }[];
}) {
  const { t } = useI18n();
  const { shown, more } = listHead(items);
  return (
    <ul data-testid={testId} style={list}>
      {shown.map((f) => {
        const reason = leftReasonKey(f.reason);
        return (
          <li key={f.path} data-path={f.path}>
            <span style={mono}>{f.path}</span>
            {reason !== null && ` (${t(reason)})`}
          </li>
        );
      })}
      {more > 0 && <li>{t("officeMove.in.more", { count: more })}</li>}
    </ul>
  );
}

/** Files that changed while they were copied. */
function ChangedList({ paths, testId }: { paths: string[]; testId: string }) {
  const { t } = useI18n();
  const { shown, more } = listHead(paths);
  return (
    <ul data-testid={testId} style={list}>
      {shown.map((path) => (
        <li key={path} data-path={path} style={mono}>
          {path}
        </li>
      ))}
      {more > 0 && <li>{t("officeMove.in.more", { count: more })}</li>}
    </ul>
  );
}

function PathList({ items }: { items: { path: string; reason: string }[] }) {
  const { t } = useI18n();
  const { shown, more } = listHead(items);
  return (
    <ul style={list}>
      {shown.map((m) => (
        <li key={m.path}>
          <span style={mono}>{m.path}</span> ({m.reason})
        </li>
      ))}
      {more > 0 && <li>{t("officeMove.in.more", { count: more })}</li>}
    </ul>
  );
}

function ReportView({
  view,
  armed,
  onOpenCopySetup,
  size,
  time,
  deleteButton,
}: {
  view: Extract<MoveInView, { kind: "report" }>;
  armed: boolean;
  onOpenCopySetup?: () => void;
  size: (bytes: number) => string;
  time: (ts: number) => string;
  deleteButton: React.ReactNode;
}) {
  const { t, tn, rich } = useI18n();
  const r = view.report;
  const aside = listHead(r.aside.entries);
  // Slice 5b: absent in a report of an earlier release.
  const outsideMoved = listHead(r.outsideMoved ?? []);
  // A copy leaves every sign-in and secret out: its own page asks for them.
  const leftBehind = r.copy ? [] : leftBehindLines(r);
  const leftBehindText = (line: LeftBehindLine): string => {
    switch (line.kind) {
      case "unit":
        return tn("officeMove.report.excludedItem", line.entries, {
          unit: line.unit,
        });
      case "secrets":
        return tn("officeMove.report.secrets", line.count);
      default:
        return t(`officeMove.report.leftBehind.${line.kind}`);
    }
  };
  return (
    <>
      <p style={text}>
        {rich(
          r.copy ? "officeMove.copy.report.from" : "officeMove.report.from",
          {
            origin: <Data>{view.oldOrigin}</Data>,
            time: time(r.swappedAt),
            name: <Data>{r.by.name ?? r.by.id}</Data>,
          },
        )}
      </p>
      {r.ownerRenamedTo && (
        <p style={text}>
          {rich("officeMove.report.renamed", {
            name: <Data>{r.ownerRenamedTo}</Data>,
          })}
        </p>
      )}
      {r.missing.length > 0 && (
        <>
          <p style={text}>
            {tn(
              r.copy
                ? "officeMove.copy.report.missing"
                : "officeMove.report.missing",
              r.missing.length,
            )}
          </p>
          <PathList items={r.missing} />
        </>
      )}
      {(r.changed?.length ?? 0) > 0 && (
        <>
          <p style={text}>
            {tn("officeMove.report.changed", r.changed!.length)}
          </p>
          <ChangedList paths={r.changed!} testId="move-report-changed" />
        </>
      )}
      {r.copy && <CopyReport copy={r.copy} onOpenSetup={onOpenCopySetup} />}
      {leftBehind.length > 0 && (
        <>
          <p style={text}>{t("officeMove.report.excluded")}</p>
          <ul data-testid="move-left-behind" style={list}>
            {leftBehind.map((line) => (
              <li key={line.kind === "unit" ? `unit:${line.unit}` : line.kind}>
                {leftBehindText(line)}
              </li>
            ))}
          </ul>
        </>
      )}
      {outsideMoved.shown.length > 0 && (
        <>
          <p style={text}>{t("officeMove.report.outsideMoved")}</p>
          <ul data-testid="move-report-outside-moved" style={list}>
            {outsideMoved.shown.map((path) => (
              <li key={path} data-path={path} style={mono}>
                {path}
              </li>
            ))}
            {outsideMoved.more > 0 && (
              <li>{t("officeMove.in.more", { count: outsideMoved.more })}</li>
            )}
          </ul>
        </>
      )}
      {r.members && r.members.length > 0 && (
        <>
          <p style={text}>{t("officeMove.report.members")}</p>
          <ul data-testid="move-report-members" style={list}>
            {r.members.map((m) => (
              <li key={m.userId} data-user-id={m.userId}>
                {m.name} (<span style={mono}>{m.osUser}</span>)
                {m.command !== null ? (
                  <RootCommand
                    command={m.command}
                    testId="move-member-command"
                  />
                ) : (
                  <div data-testid="move-member-settings" style={hint}>
                    {t("officeMove.report.memberSettings")}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p style={hint}>{t("officeMove.report.membersSettings")}</p>
        </>
      )}
      {r.outsideLeft && r.outsideLeft.length > 0 && (
        <>
          <p style={text}>{t("officeMove.report.outsideLeft")}</p>
          <LeftFolders
            testId="move-report-outside-left"
            items={r.outsideLeft}
          />
        </>
      )}
      {r.oldOfficeUnitSetAside && (
        <p style={text}>
          {rich("officeMove.report.unitSetAside", {
            name: <Data>{r.oldOfficeUnitSetAside}</Data>,
          })}
        </p>
      )}
      {r.copy ? null : r.units === null ? (
        <p style={text}>{t("officeMove.report.unitsPending")}</p>
      ) : (
        <>
          {r.units.restored.length > 0 && (
            <p style={text}>
              {rich("officeMove.report.unitsRestored", {
                names: values(r.units.restored),
              })}
            </p>
          )}
          {r.units.failed.map((f) => (
            <p key={f.name} style={warning}>
              {rich("officeMove.report.unitFailed", {
                name: <Data>{f.name}</Data>,
                reason: f.reason,
              })}
            </p>
          ))}
        </>
      )}
      <p style={text}>
        {rich("officeMove.report.aside", {
          path: (
            <span data-testid="move-aside-path">
              <Data>{view.asidePath}</Data>
            </span>
          ),
          size: size(r.aside.bytes),
        })}
      </p>
      <ul style={list}>
        {aside.shown.map((e) => (
          <li key={e} data-testid="move-aside-entry" style={mono}>
            {e}
          </li>
        ))}
        {aside.more > 0 && (
          <li data-testid="move-aside-more">
            {t("officeMove.in.more", { count: aside.more })}
          </li>
        )}
      </ul>
      {/* The warning comes after the button, so the armed button stays
          under the pointer for the second click. */}
      <div style={row}>{deleteButton}</div>
      {armed && (
        <p style={warning}>{t("officeMove.report.asideDeleteWarning")}</p>
      )}
    </>
  );
}

/** Task 63490736: what a copy starts without. */
function CopyReport({
  copy,
  onOpenSetup,
}: {
  copy: NonNullable<MoveInReport["copy"]>;
  onOpenSetup?: () => void;
}) {
  const { t } = useI18n();
  const setAside = copy.paused?.setAside ?? [];
  const paths = (testId: string, items: string[]) => (
    <ul data-testid={testId} style={list}>
      {listHead(items).shown.map((path) => (
        <li key={path} style={mono}>
          {path}
        </li>
      ))}
      {listHead(items).more > 0 && (
        <li>{t("officeMove.in.more", { count: listHead(items).more })}</li>
      )}
    </ul>
  );
  return (
    <>
      <p style={text}>{t("officeMove.copy.report.off")}</p>
      {onOpenSetup && (
        <div style={row}>
          <button
            data-testid="move-open-copy-setup"
            onClick={onOpenSetup}
            style={primaryBtn}
          >
            {t("copySetup.title")}
          </button>
        </div>
      )}
      {copy.openCodeSkipped.length > 0 && (
        <>
          <p style={text}>{t("officeMove.copy.report.openCode")}</p>
          {paths("copy-opencode-skipped", copy.openCodeSkipped)}
        </>
      )}
      {setAside.length > 0 && (
        <>
          <p style={text}>{t("officeMove.copy.report.setAside")}</p>
          {paths(
            "copy-set-aside",
            setAside.map((s) => s.aside),
          )}
        </>
      )}
    </>
  );
}

/** A refusal that carries both boxes (ours: the old office, theirs: this
 *  office) shows the values that differ. */
function BoxesLine({ detail }: { detail?: Record<string, unknown> }) {
  const { t } = useI18n();
  const old = asBox(detail?.ours);
  const here = asBox(detail?.theirs);
  if (!old || !here) return null;
  const parts = (b: MoveBoxInfo) =>
    [
      `${t("officeMove.in.boxHome")} ${b.homePath}`,
      `${t("officeMove.in.boxData")} ${b.stateRoot}`,
      `${t("officeMove.in.boxVersion")} ${versionOf(b)}`,
    ].join(", ");
  return (
    <p style={{ ...hint, ...mono }}>
      {t("officeMove.in.boxes", { old: parts(old), here: parts(here) })}
    </p>
  );
}

function asBox(v: unknown): MoveBoxInfo | null {
  if (typeof v !== "object" || v === null) return null;
  const b = v as Record<string, unknown>;
  return typeof b.homePath === "string" && typeof b.stateRoot === "string"
    ? {
        homePath: b.homePath,
        stateRoot: b.stateRoot,
        release: typeof b.release === "string" ? b.release : null,
        commit: typeof b.commit === "string" ? b.commit : null,
      }
    : null;
}
