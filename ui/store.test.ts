// Unit tests for the store reducer's `log_entries_batch` action (Phase 3d slice
// 2b). This is the first transport slice that changes transcript delivery from
// per-entry `log_entry` event replay to a single fetched batch, so the merge is
// the correctness core: a fetched historical batch and the live entries that
// arrive during an active run share ONE stream (keyed by `entry.agentId =
// cronjobRunStreamId(runId)`) and ONE id-dedupe map (`logEntryIds`). The batch
// must be equivalent to replaying each entry as a `log_entry` - append unseen
// ids, skip already-seen ones - so overlapping live entries are neither dropped
// nor duplicated. (cron.getRun's REST shape + 404 are covered server-side.)

import { describe, it, expect } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reducer, initialState, StateCtx, type AppState } from "./store.tsx";
import { EMPTY_ROOM_CHAT } from "./room-chats-reducer.ts";
import { LOBBY_ROOM_ID } from "../shared/types.ts";
import type { DraftAttachment } from "./log-view/draft-attachments.ts";
import { ChoiceInteractionCard } from "./log-view/LogView.tsx";
import {
  ProviderSignInCard,
  signOutButtonLabel,
} from "./components/ProviderSignInCard.tsx";
import { translatorFor } from "../shared/i18n/translate.ts";
import { UpdatePane } from "./components/UpdatePane.tsx";
import { UserSettingsView } from "./components/UserSettingsView.tsx";
import { RoomTabBar } from "./office/RoomTabBar.tsx";
import type {
  AgentInfo,
  AgentState,
  AppWire,
  AskEntry,
  CronjobListWire,
  CronjobRun,
  LogEntry,
  MembersChatMessage,
  TaskItem,
} from "../shared/types.ts";
import type { AskAgentWire } from "../shared/contract-shapes.ts";

function entry(id: string, agentId: string, timestamp: number): LogEntry {
  return { id, agentId, timestamp, kind: "text", content: `content-${id}` };
}

describe("reducer: log_entries_batch", () => {
  const S = "cronrun-run1";

  it("merges a historical batch into the live stream without dropping or duplicating", () => {
    // A live entry arrived first (the active-run `log_entry` compat bridge).
    const live = entry("live-1", S, 100);
    const seeded = reducer(initialState, { type: "log_entry", entry: live });

    // The fetched batch overlaps the live entry and adds two historical ones.
    const merged = reducer(seeded, {
      type: "log_entries_batch",
      entries: [
        entry("hist-1", S, 50),
        live, // same id as the live entry - must be deduped, not duplicated
        entry("hist-2", S, 75),
      ],
    });

    const stream = merged.logs.get(S) ?? [];
    // Unseen entries appended in batch order; the duplicate live id is skipped.
    expect(stream.map((e) => e.id)).toEqual(["live-1", "hist-1", "hist-2"]);
    // The live entry object is preserved by reference (not dropped/replaced).
    expect(stream.find((e) => e.id === "live-1")).toBe(live);
    // The dedupe set tracks every id now in the stream.
    const seen = merged.logEntryIds.get(S);
    expect(seen?.has("live-1")).toBe(true);
    expect(seen?.has("hist-1")).toBe(true);
    expect(seen?.has("hist-2")).toBe(true);
    expect(seen?.size).toBe(3);
  });

  it("is a no-op (returns the same state) when every entry is already seen", () => {
    const live = entry("live-1", S, 100);
    const seeded = reducer(initialState, { type: "log_entry", entry: live });
    const after = reducer(seeded, {
      type: "log_entries_batch",
      entries: [live],
    });
    // Referential equality - a duplicate-only batch must not clone state.
    expect(after).toBe(seeded);
  });

  it("routes entries to their own streams by agentId", () => {
    const T = "cronrun-run2";
    const merged = reducer(initialState, {
      type: "log_entries_batch",
      entries: [entry("a", S, 1), entry("b", T, 2), entry("c", S, 3)],
    });
    expect((merged.logs.get(S) ?? []).map((e) => e.id)).toEqual(["a", "c"]);
    expect((merged.logs.get(T) ?? []).map((e) => e.id)).toEqual(["b"]);
  });
});

describe("ProviderSignInCard", () => {
  const en = translatorFor("en");
  const accounts = [
    {
      provider: "claude" as const,
      scope: "office" as const,
      accountStatus: "unavailable" as const,
      loginStatus: "idle" as const,
      shared: true,
      canBrowserLogin: true,
    },
    {
      provider: "claude" as const,
      scope: "personal" as const,
      accountStatus: "unavailable" as const,
      loginStatus: "idle" as const,
      shared: false,
      canBrowserLogin: true,
    },
  ];

  it("presents both account scopes and the sign-in", () => {
    const html = renderToStaticMarkup(
      createElement(ProviderSignInCard, { provider: "claude", accounts }),
    );
    expect(html).toContain(en.t("settings.signIn.scopeOffice"));
    expect(html).toContain(en.t("settings.signIn.scopePersonal"));
    expect(html).toContain(en.t("settings.signIn.personalHint"));
    expect(html).toContain(en.t("settings.signIn.signIn"));
  });

  it("uses the generic waiting copy for the Claude code step", () => {
    const waiting = [
      {
        provider: "claude" as const,
        scope: "office" as const,
        accountStatus: "not_connected" as const,
        loginStatus: "waiting_external" as const,
        shared: false,
        canBrowserLogin: true,
      },
    ];
    const html = renderToStaticMarkup(
      createElement(ProviderSignInCard, {
        provider: "claude",
        accounts: waiting,
      }),
    );
    expect(html).toContain(en.t("settings.signIn.waiting"));
  });

  it("does not call an account disconnected before its row loads", () => {
    const html = renderToStaticMarkup(
      createElement(ProviderSignInCard, { provider: "claude", accounts: [] }),
    );
    expect(html).toContain(en.t("settings.signIn.checking"));
    expect(html).not.toContain(en.t("settings.signIn.notConnected"));
  });

  it("renders the provider error when a sign-in fails", () => {
    const html = renderToStaticMarkup(
      createElement(ProviderSignInCard, {
        provider: "claude",
        accounts: [
          {
            provider: "claude",
            scope: "office",
            accountStatus: "not_connected",
            loginStatus: "failed",
            canBrowserLogin: true,
            error: "Claude rejected this sign-in.",
          },
        ],
      }),
    );
    expect(html).toContain("Claude rejected this sign-in.");
  });

  it("shows the shared-machine warning only for an external CLI account", () => {
    for (const provider of ["claude", "codex"] as const) {
      const title = provider === "claude" ? "Claude" : "Codex";
      const account = {
        provider,
        scope: "office" as const,
        accountStatus: "connected" as const,
        loginStatus: "idle" as const,
        canBrowserLogin: true,
      };
      const warning = en.t("settings.signIn.externalWarning", {
        provider: title,
      });
      const external = renderToStaticMarkup(
        createElement(ProviderSignInCard, {
          provider,
          accounts: [{ ...account, externalCli: true }],
        }),
      );
      const managed = renderToStaticMarkup(
        createElement(ProviderSignInCard, {
          provider,
          accounts: [{ ...account, externalCli: false }],
        }),
      );
      expect(external).toContain(warning);
      expect(managed).not.toContain(warning);
    }
  });

  it("labels the slow confirm action while sign-out is pending", () => {
    expect(signOutButtonLabel(en, false)).toBe(
      en.t("settings.signIn.confirmSignOut"),
    );
    expect(signOutButtonLabel(en, true)).toBe(
      en.t("settings.signIn.signingOut"),
    );
  });

  it("replaces a failed in-chat account wire with the successful push", () => {
    const failed = {
      provider: "codex" as const,
      scope: "office" as const,
      accountStatus: "not_connected" as const,
      loginStatus: "failed" as const,
      canBrowserLogin: true,
      error: "Codex did not report a connected account.",
    };
    const succeeded = {
      ...failed,
      accountStatus: "connected" as const,
      loginStatus: "succeeded" as const,
      accountLabel: "signed-in@example.com",
      error: undefined,
    };
    const before = reducer(initialState, {
      type: "provider_accounts_updated",
      accounts: [failed],
    });
    const after = reducer(before, {
      type: "provider_accounts_updated",
      accounts: [succeeded],
    });
    const html = renderToStaticMarkup(
      createElement(ProviderSignInCard, {
        provider: "codex",
        accounts: after.providerAccounts,
      }),
    );
    // The account shows as Data in the connected line (task ea76bd44).
    expect(html).toMatch(
      /data-provider-account-state="connected".*<span data-integrations-data=""[^>]*>signed-in@example\.com<\/span>/s,
    );
    expect(html).not.toContain("Codex did not report a connected account.");
  });
});

describe("reducer: clear_logs", () => {
  it("clears the agent's unread (needsAttention) dot along with its logs", () => {
    // The dot is per-client state; the server-broadcast clear_logs (fired by
    // new-conversation and every other conversation boundary) is what makes
    // ALL clients drop it - task 8d763325. Seed dots for two agents; the
    // cleared one loses its dot, the other keeps it.
    const seeded = {
      ...reducer(initialState, {
        type: "log_entry",
        entry: entry("e1", "agent-1", 100),
      }),
      needsAttention: new Set(["agent-1", "agent-2"]),
    };
    const after = reducer(seeded, { type: "clear_logs", agentId: "agent-1" });
    expect(after.logs.get("agent-1")).toEqual([]);
    expect(after.needsAttention.has("agent-1")).toBe(false);
    expect(after.needsAttention.has("agent-2")).toBe(true);
  });

  it("keeps the dot on a rollback clear (failed edit-fork restores the prior timeline)", () => {
    const seeded = {
      ...reducer(initialState, {
        type: "log_entry",
        entry: entry("e1", "agent-1", 100),
      }),
      needsAttention: new Set(["agent-1"]),
    };
    const after = reducer(seeded, {
      type: "clear_logs",
      agentId: "agent-1",
      rollback: true,
    });
    // Logs still clear (the server replays the restored entries right after)…
    expect(after.logs.get("agent-1")).toEqual([]);
    // …but the unseen-result dot survives: nothing was semantically retired.
    expect(after.needsAttention.has("agent-1")).toBe(true);
  });
});

// --- Task board deltas (task b13445e2) --------------------------------------
// A mutation used to re-send the whole board; it now arrives as one task. The
// reducer is where "one task" becomes "the row the user sees", so the two arms
// have to cover the cases the server can legitimately produce: an edit to a task
// we hold, a task becoming visible for the FIRST time (a re-file into a room we
// can access - there is no row to update yet), and a task going away.

function boardTask(id: string, title: string, roomId?: string): TaskItem {
  return {
    id,
    title,
    status: "open",
    createdBy: "Morgan",
    createdAt: 1,
    ...(roomId ? { roomId } : {}),
    version: "v1",
  };
}

describe("reducer: cronjobs", () => {
  // canManage false: a member of the job's room.
  const row = (id: string, canManage = true): CronjobListWire =>
    ({ id, name: id, canManage }) as CronjobListWire;
  const run = (cronjobId: string) =>
    ({ id: `run-${cronjobId}`, cronjobId }) as CronjobRun;

  it("added and updated are one idempotent upsert by id", () => {
    let state: AppState = { ...initialState, cronjobs: [] };
    state = reducer(state, { type: "cronjob_added", cronjob: row("a", false) });
    state = reducer(state, { type: "cronjob_added", cronjob: row("a", false) });
    expect(state.cronjobs.map((c) => c.id)).toEqual(["a"]);
    // A job moved into a visible room arrives as an update for an unknown row.
    state = reducer(state, {
      type: "cronjob_updated",
      cronjob: row("b", false),
    });
    expect(state.cronjobs.map((c) => c.id)).toEqual(["a", "b"]);
    state = reducer(state, {
      type: "cronjob_updated",
      cronjob: row("a"),
    });
    expect(state.cronjobs.map((c) => [c.id, c.canManage])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  const stream = (jobId: string) => `cronrun-run-${jobId}`;
  const withRunsAndLogs = (jobIds: string[]): AppState => ({
    ...initialState,
    cronjobRunsByJob: new Map(jobIds.map((id) => [id, [run(id)]])),
    logs: new Map(
      jobIds.map((id) => [stream(id), [entry("e", stream(id), 1)]]),
    ),
    logEntryIds: new Map(jobIds.map((id) => [stream(id), new Set(["e"])])),
  });

  it("a re-projection drops the transcripts of runs it drops and keeps the rest", () => {
    const state = reducer(withRunsAndLogs(["kept", "now-hidden"]), {
      type: "cronjobs_state",
      cronjobs: [row("kept")],
      cronjobsPrompt: null,
    });
    expect([...state.logs.keys()]).toEqual([stream("kept")]);
    expect([...state.logEntryIds.keys()]).toEqual([stream("kept")]);
  });

  it("a delete drops the job's runs and transcripts and voids run fetches in flight", () => {
    const before = withRunsAndLogs(["gone", "other"]);
    const seq = before.cronjobsStateSeq;
    const state = reducer(before, { type: "cronjob_deleted", id: "gone" });
    expect([...state.cronjobRunsByJob.keys()]).toEqual(["other"]);
    expect(state.logs.has(stream("gone"))).toBe(false);
    expect(state.logs.has(stream("other"))).toBe(true);
    expect(state.cronjobsStateSeq).toBe(seq + 1);
  });

  // A transcript cached for a run with no row in any run list: a run view
  // opened on a run the list never loaded.
  const unindexed = (state: AppState): AppState =>
    reducer(state, {
      type: "log_entries_batch",
      entries: [entry("u1", "cronrun-unlisted", 1)],
    });

  it("a delete and a re-projection drop a transcript that no run row ties to a job", () => {
    const before = unindexed(withRunsAndLogs(["other"]));
    expect(before.logs.has("cronrun-unlisted")).toBe(true);
    const afterDelete = reducer(before, { type: "cronjob_deleted", id: "x" });
    expect(afterDelete.logs.has("cronrun-unlisted")).toBe(false);
    expect(afterDelete.logs.has(stream("other"))).toBe(true);
    const afterState = reducer(before, {
      type: "cronjobs_state",
      cronjobs: [row("other")],
      cronjobsPrompt: null,
    });
    expect(afterState.logs.has("cronrun-unlisted")).toBe(false);
    expect(afterState.logs.has(stream("other"))).toBe(true);
  });

  it("an older run-list answer keeps a run that arrived live, and the job's delete still drops its transcript", () => {
    // Reviewer 6's sequence: live run, its transcript, then an older answer
    // with no runs for that job.
    let state = reducer(initialState, {
      type: "cronjob_run_updated",
      run: run("job"),
    });
    state = reducer(state, {
      type: "log_entries_batch",
      entries: [entry("t1", stream("job"), 1)],
    });
    state = reducer(state, {
      type: "cronjob_runs_loaded",
      jobs: [{ cronjobId: "job", runs: [] }],
      seq: state.cronjobsStateSeq,
    });
    expect(state.cronjobRunsByJob.get("job")?.map((r) => r.id)).toEqual([
      run("job").id,
    ]);
    const deleted = reducer(state, { type: "cronjob_deleted", id: "job" });
    expect(deleted.logs.has(stream("job"))).toBe(false);
  });

  it("a re-projection also drops a dropped transcript from a reconnect replay in flight", () => {
    const before: AppState = {
      ...withRunsAndLogs([]),
      logsReplay: {
        logs: new Map([
          ["cronrun-unlisted", [entry("r1", "cronrun-unlisted", 1)]],
        ]),
        logEntryIds: new Map([["cronrun-unlisted", new Set(["r1"])]]),
        seq: 1,
      },
    };
    const state = reducer(before, {
      type: "cronjobs_state",
      cronjobs: [],
      cronjobsPrompt: null,
    });
    expect(state.logsReplay?.logs.has("cronrun-unlisted")).toBe(false);
    expect(state.logsReplay?.logEntryIds.has("cronrun-unlisted")).toBe(false);
  });

  it("a fetched run replaces the cached copy with its id", () => {
    let state = reducer(initialState, {
      type: "cronjob_run_updated",
      run: { ...run("job"), status: "running" },
    });
    state = reducer(state, {
      type: "cronjob_runs",
      cronjobId: "job",
      runs: [{ ...run("job"), status: "completed" }],
      seq: state.cronjobsStateSeq,
    });
    expect(state.cronjobRunsByJob.get("job")?.map((r) => r.status)).toEqual([
      "completed",
    ]);
  });

  it("a run-list answer to a fetch made before the last re-projection is dropped", () => {
    let state: AppState = { ...initialState, cronjobRunsByJob: new Map() };
    const staleSeq = state.cronjobsStateSeq;
    state = reducer(state, {
      type: "cronjobs_state",
      cronjobs: [],
      cronjobsPrompt: null,
    });
    state = reducer(state, {
      type: "cronjob_runs_loaded",
      jobs: [{ cronjobId: "x", runs: [run("x")] }],
      seq: staleSeq,
    });
    state = reducer(state, {
      type: "cronjob_runs",
      cronjobId: "y",
      runs: [run("y")],
      seq: staleSeq,
    });
    expect(state.cronjobRunsByJob.size).toBe(0);
    state = reducer(state, {
      type: "cronjob_runs_loaded",
      jobs: [{ cronjobId: "x", runs: [run("x")] }],
      seq: state.cronjobsStateSeq,
    });
    expect([...state.cronjobRunsByJob.keys()]).toEqual(["x"]);
  });

  it("a re-projection keeps cached runs only for jobs the viewer still sees", () => {
    let state: AppState = {
      ...initialState,
      cronjobRunsByJob: new Map([
        ["kept", [run("kept")]],
        ["room-viewer", [run("room-viewer")]],
        ["now-hidden", [run("now-hidden")]],
        ["deleted", [run("deleted")]],
      ]),
    };
    const seq = state.cronjobsStateSeq;
    state = reducer(state, {
      type: "cronjobs_state",
      cronjobs: [row("kept"), row("room-viewer", false)],
      cronjobsPrompt: null,
    });
    expect([...state.cronjobRunsByJob.keys()]).toEqual(["kept", "room-viewer"]);
    expect(state.cronjobsStateSeq).toBe(seq + 1);
  });
});

describe("reducer: task deltas", () => {
  const hydrated = () =>
    reducer(initialState, {
      type: "tasks",
      tasks: [boardTask("t1", "first"), boardTask("t2", "second")],
    });

  it("task_upserted REPLACES a task we already hold, in place", () => {
    const after = reducer(hydrated(), {
      type: "task_upserted",
      task: { ...boardTask("t1", "renamed"), status: "done" },
    });
    expect(after.tasks.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(after.tasks[0].title).toBe("renamed");
    expect(after.tasks[0].status).toBe("done");
  });

  it("task_upserted APPENDS a task we've never seen (first-time visibility)", () => {
    const after = reducer(hydrated(), {
      type: "task_upserted",
      task: boardTask("t3", "newly visible", "room-a"),
    });
    expect(after.tasks.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
  });

  it("task_deleted drops the row", () => {
    const after = reducer(hydrated(), { type: "task_deleted", taskId: "t1" });
    expect(after.tasks.map((t) => t.id)).toEqual(["t2"]);
  });

  // Not a no-op since the summary board (task 9ebe887d): a closed task the
  // store does not hold yet can be in a fetch that is in flight, and the
  // delete must still win over it.
  it("task_deleted for an id we don't hold keeps the rows and still wins over a fetch in flight", () => {
    const before = hydrated();
    const seqAtRequest = before.taskDeltaSeq;
    const after = reducer(before, { type: "task_deleted", taskId: "nope" });
    expect(after.tasks).toEqual(before.tasks);
    const fetched = reducer(after, {
      type: "tasks_fetched",
      tasks: [boardTask("nope", "deleted meanwhile")],
      epoch: after.tasksEpoch,
      seqAtRequest,
      closed: true,
    });
    expect(fetched.tasks.map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("a whole-board `tasks` push still replaces everything (hydration/reconnect)", () => {
    const seeded = reducer(hydrated(), {
      type: "task_upserted",
      task: boardTask("t3", "delta-added"),
    });
    const rehydrated = reducer(seeded, {
      type: "tasks",
      tasks: [boardTask("t9", "only this")],
    });
    expect(rehydrated.tasks.map((t) => t.id)).toEqual(["t9"]);
    expect(rehydrated.tasksLoaded).toBe(true);
  });
});

// --- The summary board (task 9ebe887d) ---------------------------------------
// A summary `tasks` frame holds the open and in-progress rows without their
// descriptions. GET /api/tasks results (tasks_fetched) fill them in and add
// closed rows. A result loses to a delta that landed after its request
// started, and a result from before the last frame is dropped: `version` is a
// hash, not an order, so the delta seq decides.
describe("reducer: the summary board", () => {
  const full = (id: string, extra: Partial<TaskItem> = {}): TaskItem => ({
    ...boardTask(id, `title ${id}`),
    description: `about ${id}`,
    ...extra,
  });
  const stripped = (t: TaskItem): TaskItem => {
    const { description: _description, ...rest } = t;
    return rest;
  };
  const summaryFrame = (state: AppState, rows: TaskItem[]) =>
    reducer(state, { type: "tasks", tasks: rows.map(stripped), summary: true });
  const fetched = (
    state: AppState,
    tasks: TaskItem[],
    at: { epoch?: number; seq?: number; closed?: true } = {},
  ) =>
    reducer(state, {
      type: "tasks_fetched",
      tasks,
      epoch: at.epoch ?? state.tasksEpoch,
      seqAtRequest: at.seq ?? state.taskDeltaSeq,
      ...(at.closed ? { closed: true as const } : {}),
    });
  const row = (state: AppState, id: string) =>
    state.tasks.find((t) => t.id === id);
  const summaryIds = (state: AppState) => [...state.summaryTaskIds].sort();

  it("a summary frame marks every row as a summary and the closed tasks as not loaded; a full frame is complete", () => {
    const summary = summaryFrame(initialState, [full("t1"), full("t2")]);
    expect(summary.tasksLoaded).toBe(true);
    expect(summary.tasksEpoch).toBe(initialState.tasksEpoch + 1);
    expect(summaryIds(summary)).toEqual(["t1", "t2"]);
    expect(summary.closedTasksLoaded).toBe(false);

    // The demo shim and a server without the flag send the whole board.
    const whole = reducer(summary, {
      type: "tasks",
      tasks: [full("t1"), full("t9", { status: "done" })],
    });
    expect(whole.tasksEpoch).toBe(summary.tasksEpoch + 1);
    expect(summaryIds(whole)).toEqual([]);
    expect(whole.closedTasksLoaded).toBe(true);
  });

  it("a fetch fills in the descriptions and adds closed rows; closed: true marks the closed tasks loaded", () => {
    let state = summaryFrame(initialState, [full("t1"), full("t2")]);
    state = fetched(state, [full("t1"), full("t2")]);
    expect(row(state, "t1")?.description).toBe("about t1");
    expect(summaryIds(state)).toEqual([]);
    expect(state.closedTasksLoaded).toBe(false);

    // A chip lookup adds a closed row without claiming every closed task.
    state = fetched(state, [full("d1", { status: "done" })]);
    expect(row(state, "d1")?.status).toBe("done");
    expect(state.closedTasksLoaded).toBe(false);

    state = fetched(state, [full("d2", { status: "obsolete" })], {
      closed: true,
    });
    expect(row(state, "d2")?.status).toBe("obsolete");
    expect(state.closedTasksLoaded).toBe(true);
  });

  it("a delta that lands during the fetch wins over the fetched row; a delta from before the request does not", () => {
    let state = summaryFrame(initialState, [full("t1"), full("t2")]);
    // Before the request: t2 is renamed. The fetch started after it, so its
    // row is the newer one.
    state = reducer(state, {
      type: "task_upserted",
      task: full("t2", { title: "renamed before", version: "v2" }),
    });
    const seqAtRequest = state.taskDeltaSeq;
    // During the request: t1 is renamed.
    state = reducer(state, {
      type: "task_upserted",
      task: full("t1", { title: "renamed during", version: "v2" }),
    });
    // A delta is a full row: t1 is no summary any more.
    expect(summaryIds(state)).toEqual([]);
    state = fetched(
      state,
      [
        full("t1", { title: "stale", version: "v1" }),
        full("t2", { title: "fetched", version: "v3" }),
      ],
      { seq: seqAtRequest },
    );
    expect(row(state, "t1")?.title).toBe("renamed during");
    expect(row(state, "t2")?.title).toBe("fetched");
  });

  it("a task deleted during the fetch stays deleted", () => {
    let state = summaryFrame(initialState, [full("t1"), full("t2")]);
    const seqAtRequest = state.taskDeltaSeq;
    state = reducer(state, { type: "task_deleted", taskId: "t2" });
    state = fetched(state, [full("t1"), full("t2")], { seq: seqAtRequest });
    expect(state.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(summaryIds(state)).toEqual([]);
  });

  it("a fetch from before the last frame is dropped", () => {
    let state = summaryFrame(initialState, [full("t1")]);
    const oldEpoch = state.tasksEpoch;
    state = summaryFrame(state, [full("t1", { version: "v2" })]);
    const before = state;
    state = fetched(state, [full("t1"), full("d1", { status: "done" })], {
      epoch: oldEpoch,
      closed: true,
    });
    expect(state.tasks).toEqual(before.tasks);
    expect(summaryIds(state)).toEqual(["t1"]);
    expect(state.closedTasksLoaded).toBe(false);
  });

  // A reconnect sends a new summary frame. A row whose version did not
  // change keeps the description the store has, so a lossy link does not
  // fetch every description again at each reconnect.
  it("a new summary frame keeps the stored row of an unchanged version and drops the closed rows", () => {
    let state = summaryFrame(initialState, [full("t1"), full("t2")]);
    state = fetched(state, [full("t1"), full("t2")]);
    state = fetched(state, [full("d1", { status: "done" })], { closed: true });
    expect(state.closedTasksLoaded).toBe(true);

    state = summaryFrame(state, [
      full("t1"),
      full("t2", { title: "changed", description: "new", version: "v2" }),
    ]);
    expect(row(state, "t1")?.description).toBe("about t1");
    expect(row(state, "t2")?.title).toBe("changed");
    expect(row(state, "t2")?.description).toBeUndefined();
    expect(summaryIds(state)).toEqual(["t2"]);
    expect(row(state, "d1")).toBeUndefined();
    expect(state.closedTasksLoaded).toBe(false);
  });
});

// --- Chats that load when they open (task 9ebe887d slice 2) -----------------
// A lazy socket loads one chat per open_log. The replay frames carry the
// request id and land in the stream's buffer; live entries that come meanwhile
// show at once and are kept apart; log_open_done swaps replay ++ live in,
// replacing what the chat showed (a clear missed across a disconnect must not
// join two conversations). A full_state on the same socket is a
// re-projection: the streams stay.
describe("reducer: chats that load when they open", () => {
  const A = "agent-a";
  const B = "agent-b";
  type FullState = Extract<
    Parameters<typeof reducer>[1],
    { type: "full_state" }
  >;
  const lazyFullState = (agentIds: string[], socketGen: number): FullState =>
    ({
      type: "full_state",
      agents: agentIds.map((id) => ({ id, name: id, roomId: "r1" })),
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [{ id: "r1", name: "Room" }],
      killedAgents: [],
      interactions: [],
      logsOnOpen: true,
      socketGen,
    }) as unknown as FullState;
  const ids = (state: AppState, agentId: string) =>
    (state.logs.get(agentId) ?? []).map((e) => e.id);
  const replayed = (id: string, agentId: string, requestId: string) =>
    ({
      type: "log_entry",
      entry: entry(id, agentId, 1),
      requestId,
    }) as const;
  const live = (id: string, agentId: string) =>
    ({ type: "log_entry", entry: entry(id, agentId, 2) }) as const;
  const run = (state: AppState, actions: Parameters<typeof reducer>[1][]) =>
    actions.reduce(reducer, state);

  // A lazy store that shows `held` for agent A, on socket 1.
  function shown(held: string[] = []): AppState {
    return run(reducer(initialState, lazyFullState([A, B], 1)), [
      ...held.map((id) => live(id, A)),
    ]);
  }

  it("a load keeps the chat on screen and buffers its replay; a frame of another request is ignored", () => {
    let s = shown(["h1"]);
    s = reducer(s, { type: "log_open_sent", agentId: A, requestId: "r1" });
    expect(s.logStreams.get(A)?.state).toBe("loading");
    s = run(s, [replayed("e1", A, "r1"), replayed("x1", A, "r0")]);
    expect(ids(s, A)).toEqual(["h1"]);
    expect(s.logStreams.get(A)?.replay.map((e) => e.id)).toEqual(["e1"]);
  });

  it("a live entry during the load shows at once, and log_open_done swaps in replay then live, once each, replacing what was shown", () => {
    let s = shown(["h1"]);
    s = run(s, [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("e1", A, "r1"),
      live("e3", A),
      replayed("e2", A, "r1"),
      // The same entry as a live frame and in the replay (a rollback re-sends
      // the old log live): one copy, at its replay place.
      live("e2", A),
    ]);
    expect(ids(s, A)).toEqual(["h1", "e3", "e2"]);
    s = reducer(s, { type: "log_open_done", agentId: A, requestId: "r1" });
    // h1 is not in the server's log any more: replaced, not merged.
    expect(ids(s, A)).toEqual(["e1", "e2", "e3"]);
    const stream = s.logStreams.get(A)!;
    expect(stream.state).toBe("complete");
    expect(stream.replay).toEqual([]);
    expect(stream.live).toEqual([]);
    // After the load, a live entry appends as before.
    s = reducer(s, live("e4", A));
    expect(ids(s, A)).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("a load with a tail ends recent; a done of another request is ignored", () => {
    let s = run(shown(), [
      { type: "log_open_sent", agentId: A, requestId: "r1", tail: 100 },
      replayed("e9", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r0" },
    ]);
    expect(s.logStreams.get(A)?.state).toBe("loading");
    s = reducer(s, {
      type: "log_open_done",
      agentId: A,
      requestId: "r1",
      tail: 100,
    });
    expect(s.logStreams.get(A)?.state).toBe("recent");
    expect(ids(s, A)).toEqual(["e9"]);
  });

  it("a clear during the load empties both buffers and the chat, and the load goes on", () => {
    let s = run(shown(["h1"]), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("old1", A, "r1"),
      live("old2", A),
      { type: "clear_logs", agentId: A },
    ]);
    const stream = s.logStreams.get(A)!;
    expect(stream.state).toBe("loading");
    expect(stream.replay).toEqual([]);
    expect(stream.live).toEqual([]);
    expect(ids(s, A)).toEqual([]);
    s = run(s, [
      replayed("new1", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r1" },
    ]);
    expect(ids(s, A)).toEqual(["new1"]);
  });

  it("a refused load drops the stream and the chat's entries; a close drops the stream", () => {
    let s = run(shown(["h1"]), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      {
        type: "log_open_done",
        agentId: A,
        requestId: "r1",
        refused: true,
      },
    ]);
    expect(s.logStreams.has(A)).toBe(false);
    expect(ids(s, A)).toEqual([]);

    s = run(s, [
      { type: "log_open_sent", agentId: B, requestId: "r2" },
      { type: "log_close_sent", agentId: B, requestId: "r2" },
    ]);
    expect(s.logStreams.has(B)).toBe(false);
  });

  it("a full_state on the same socket keeps every stream and chat of an agent still listed, and drops the others", () => {
    let s = run(shown(), [
      { type: "log_open_sent", agentId: A, requestId: "r1" },
      replayed("a1", A, "r1"),
      { type: "log_open_done", agentId: A, requestId: "r1" },
      { type: "log_open_sent", agentId: B, requestId: "r2", tail: 100 },
      replayed("b1", B, "r2"),
      { type: "log_open_done", agentId: B, requestId: "r2", tail: 100 },
    ]);
    // Neither chat is focused: a reconnect would keep at most the focused one.
    expect(s.focusedAgentId).toBeNull();
    s = reducer(s, lazyFullState([A], 1));
    expect(s.logStreams.get(A)?.state).toBe("complete");
    expect(ids(s, A)).toEqual(["a1"]);
    expect(s.logStreams.has(B)).toBe(false);
    expect(ids(s, B)).toEqual([]);
  });
});

// --- Recent then complete (task 9ebe887d slice 3) ----------------------------
// logsComplete names the agents whose rendered entries are the whole log, so a
// chat on screen reopens whole after a reconnect. Only a whole log_open_done
// sets it; anything that replaces or drops the entries drops it.
describe("reducer: which chats show their whole log", () => {
  const A = "agent-a";
  const B = "agent-b";
  type FullState = Extract<
    Parameters<typeof reducer>[1],
    { type: "full_state" }
  >;
  const lazyFullState = (agentIds: string[], socketGen: number): FullState =>
    ({
      type: "full_state",
      agents: agentIds.map((id) => ({ id, name: id, roomId: "r1" })),
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [{ id: "r1", name: "Room" }],
      killedAgents: [],
      interactions: [],
      logsOnOpen: true,
      socketGen,
    }) as unknown as FullState;
  const run = (state: AppState, actions: Parameters<typeof reducer>[1][]) =>
    actions.reduce(reducer, state);
  // A whole load of `agentId` (request `rid`), or one with a tail.
  const load = (agentId: string, rid: string, tail?: number) =>
    [
      {
        type: "log_open_sent",
        agentId,
        requestId: rid,
        ...(tail !== undefined ? { tail } : {}),
      },
      {
        type: "log_entry",
        entry: entry(`${rid}-e`, agentId, 1),
        requestId: rid,
      },
      {
        type: "log_open_done",
        agentId,
        requestId: rid,
        ...(tail !== undefined ? { tail } : {}),
      },
    ] as Parameters<typeof reducer>[1][];
  const start = () => reducer(initialState, lazyFullState([A, B], 1));

  it("a whole load marks the chat whole; a load with a tail does not, and drops the mark", () => {
    let s = run(start(), load(A, "r1", 100));
    expect(s.logsComplete.has(A)).toBe(false);
    s = run(s, load(A, "r2"));
    expect(s.logsComplete.has(A)).toBe(true);
    // A prefetch after a reconnect replaces the whole log with its tail.
    s = run(s, load(A, "r3", 100));
    expect(s.logsComplete.has(A)).toBe(false);
  });

  it("a load with a tail that the server says holds the whole log ends complete and marks the chat", () => {
    let s = run(start(), [
      { type: "log_open_sent", agentId: A, requestId: "r1", tail: 100 },
      {
        type: "log_open_done",
        agentId: A,
        requestId: "r1",
        tail: 100,
        whole: true,
      } as Parameters<typeof reducer>[1],
    ]);
    expect(s.logStreams.get(A)?.state).toBe("complete");
    expect(s.logsComplete.has(A)).toBe(true);
    // Without the flag, the same load ends recent.
    s = run(s, load(A, "r2", 100));
    expect(s.logStreams.get(A)?.state).toBe("recent");
    expect(s.logsComplete.has(A)).toBe(false);
  });

  it("a load in flight does not drop the mark; its whole end keeps it", () => {
    let s = run(start(), load(A, "r1"));
    s = reducer(s, { type: "log_open_sent", agentId: A, requestId: "r2" });
    expect(s.logsComplete.has(A)).toBe(true);
    s = reducer(s, { type: "log_open_done", agentId: A, requestId: "r2" });
    expect(s.logsComplete.has(A)).toBe(true);
  });

  it("a refusal, a clear and a removed agent drop the mark, and leave the other agents' marks", () => {
    const both = () => run(start(), [...load(A, "r1"), ...load(B, "r2")]);
    // Enabling condition: both chats are whole.
    expect([...both().logsComplete].sort()).toEqual([A, B].sort());

    let s = run(both(), [
      { type: "log_open_sent", agentId: A, requestId: "r3" },
      { type: "log_open_done", agentId: A, requestId: "r3", refused: true },
    ]);
    expect([...s.logsComplete]).toEqual([B]);

    s = reducer(both(), { type: "clear_logs", agentId: A });
    expect([...s.logsComplete]).toEqual([B]);

    s = reducer(both(), {
      type: "agent_removed",
      agentId: A,
      roomId: "r1",
    } as Parameters<typeof reducer>[1]);
    expect([...s.logsComplete]).toEqual([B]);
  });

  it("a new socket keeps the marks of the agents it lists, and drops the others", () => {
    let s = run(start(), [...load(A, "r1"), ...load(B, "r2")]);
    s = reducer(s, lazyFullState([A], 2));
    // The streams go with the old socket; the mark stays for A.
    expect(s.logStreams.has(A)).toBe(false);
    expect([...s.logsComplete]).toEqual([A]);
  });
});

describe("reducer: reconnect replay window (full_state → log_replay_complete)", () => {
  const A = "agent-1";
  const B = "agent-2";

  function fullState(): Extract<
    Parameters<typeof reducer>[1],
    { type: "full_state" }
  > {
    return {
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [],
      killedAgents: [],
      interactions: [],
    };
  }

  // Every WS reconnect sends full_state and then replays each visible agent's
  // cached transcript one log_entry frame at a time. Clearing `logs` on
  // full_state is what blanked the conversation on a mobile app switch.
  // Focused, because only the focused agent's transcript is on screen and so
  // only that one is held across the window.
  function seeded() {
    return {
      ...reducer(initialState, { type: "log_entry", entry: entry("e1", A, 1) }),
      focusedAgentId: A,
    };
  }

  it("keeps rendering the cached transcript instead of blanking it", () => {
    const after = reducer(seeded(), fullState());
    expect((after.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect(after.logsReplay).not.toBeNull();
  });

  it("buffers the replay away from the rendered logs, then swaps atomically", () => {
    let s = reducer(seeded(), fullState());
    // The replay re-sends the entry we already have plus one that landed
    // while we were disconnected.
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "log_entry", entry: entry("e2", A, 2) });
    // Mid-replay the view still shows exactly the pre-reconnect transcript.
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect((s.logsReplay?.logs.get(A) ?? []).map((e) => e.id)).toEqual([
      "e1",
      "e2",
    ]);
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(s.logsReplay).toBeNull();
    // The dedupe map travels with the swap, so a later live entry with a
    // replayed id is still recognized as a duplicate.
    expect(s.logEntryIds.get(A)?.has("e2")).toBe(true);
  });

  it("REPLACES on commit, so entries the server no longer has are dropped", () => {
    // The case the old wipe existed for: the client was away across a /clear
    // and never saw the clear_logs, so a merge would concatenate the two
    // conversations. The replayed set is the server's and wins outright.
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("fresh", A, 9) });
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["fresh"]);
    expect(s.logEntryIds.get(A)?.has("e1")).toBe(false);
  });

  it("commits an agent to empty when the replay carried nothing for it", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.get(A) ?? []).toEqual([]);
  });

  it("opens no window when no agent is open (nothing on screen to protect)", () => {
    const unfocused = {
      ...reducer(initialState, { type: "log_entry", entry: entry("e1", A, 1) }),
      focusedAgentId: null,
    };
    const after = reducer(unfocused, fullState());
    expect(after.logsReplay).toBeNull();
    expect(after.logs.size).toBe(0);
  });

  it("holds only the focused agent's transcript, not every visible agent's", () => {
    // Transcripts run to megabytes; nothing renders the other streams, so
    // holding them across the window would double the client's peak for free.
    let s = reducer(seeded(), { type: "log_entry", entry: entry("b1", B, 2) });
    s = reducer(s, fullState());
    expect([...s.logs.keys()]).toEqual([A]);
  });

  it("opens no window on a cold connect (nothing cached to protect)", () => {
    const after = reducer(initialState, fullState());
    expect(after.logsReplay).toBeNull();
    // …and entries then paint straight through, as before.
    const painted = reducer(after, {
      type: "log_entry",
      entry: entry("e1", A, 1),
    });
    expect((painted.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
  });

  it("lets a clear_logs mid-replay stick instead of being undone by the commit", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "clear_logs", agentId: A });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.get(A) ?? []).toEqual([]);
  });

  it("lets an agent_removed mid-replay stick instead of being undone", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "agent_removed", agentId: A, roomId: "r1" });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.has(A)).toBe(false);
  });

  it("buffers a log_entries_batch too, and keeps streams separate", () => {
    let s = reducer(seeded(), fullState());
    s = reducer(s, {
      type: "log_entries_batch",
      entries: [entry("e1", A, 1), entry("b1", B, 5)],
    });
    expect((s.logs.get(B) ?? []).map((e) => e.id)).toEqual([]);
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
    expect((s.logs.get(B) ?? []).map((e) => e.id)).toEqual(["b1"]);
  });

  it("commit outside a window is a no-op, same state object", () => {
    const before = seeded();
    expect(reducer(before, { type: "log_replay_complete" })).toBe(before);
  });

  it("a second full_state mid-window starts a fresh buffer, not a merge", () => {
    // Two reconnects in quick succession (flaky link). The second must not
    // inherit the first's half-arrived replay, and must restart both deadlines
    // (seq bumps, tick resets to 0).
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("partial", A, 7) });
    const firstSeq = s.logsReplay?.seq ?? 0;
    s = reducer(s, fullState());
    expect(s.logsReplay?.logs.size).toBe(0);
    expect(s.logsReplay?.seq).toBe(firstSeq + 1);
    // The view still shows the pre-reconnect transcript, not the partial one.
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1"]);
  });

  it("keeps a live entry that lands right behind the replay burst", () => {
    // The server's send loop is synchronous, so a live emit follows the cached
    // replay rather than interleaving with it. Both must survive the swap.
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "log_entry", entry: entry("live", A, 2) });
    s = reducer(s, { type: "log_replay_complete" });
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["e1", "live"]);
  });

  it("routes entries normally again once the window has closed", () => {
    // Anything arriving after the fence must append to the rendered logs, not
    // to a buffer that is no longer there.
    let s = reducer(seeded(), fullState());
    s = reducer(s, { type: "log_replay_complete" });
    s = reducer(s, { type: "log_entry", entry: entry("after", A, 3) });
    expect(s.logsReplay).toBeNull();
    expect((s.logs.get(A) ?? []).map((e) => e.id)).toEqual(["after"]);
    // A second commit can't resurrect the buffer it already consumed.
    const settled = s;
    expect(reducer(settled, { type: "log_replay_complete" })).toBe(settled);
  });

  it("drops a cron run transcript at commit, as full_state already did", () => {
    // The server's reconnect replay is agent-only, so an open cron run's
    // fetched transcript is never in the replayed set. The old full_state wipe
    // dropped it outright; this drops it at the same point (the hold keeps only
    // the focused agent's stream). Pinned so the drop stays deliberate: the
    // repair lives in CronjobRunView, which refetches the transcript on every
    // hydration (task 461fe250) rather than once per mount, so the run view
    // refills instead of staying blank. The bump it keys on is asserted below.
    const RUN = "cronrun-run1";
    let s = reducer(seeded(), {
      type: "log_entries_batch",
      entries: [entry("r1", RUN, 4)],
    });
    s = reducer(s, fullState());
    expect(s.logs.has(RUN)).toBe(false);
    s = reducer(s, { type: "log_entry", entry: entry("e1", A, 1) });
    s = reducer(s, { type: "log_replay_complete" });
    expect(s.logs.has(RUN)).toBe(false);
  });

  it("bumps hydrationEpoch on every full_state", () => {
    // The signal a view refetches on. It has to move on EVERY full_state, not
    // just the ones preceded by a disconnect: ws.ts's onVisible() reconnects a
    // frozen mobile socket without ever signalling `connected` false, so an
    // edge on that flag is not something every reconnect produces.
    let s = reducer(initialState, fullState());
    expect(s.hydrationEpoch).toBe(1);
    s = reducer(s, { type: "connected" });
    s = reducer(s, fullState());
    expect(s.hydrationEpoch).toBe(2);
    // Still connected the whole way through - the epoch moved anyway.
    expect(s.connected).toBe(true);
  });
});

describe("reducer: room_order_updated", () => {
  // An order-only view change (task 49bebe8d). full_state would drop every
  // stream but the focused one and clear the unread badges; this frame
  // carries only the rooms, so nothing else may move.
  it("replaces the rooms and leaves transcripts, badges and the rest as they were", () => {
    const room = (id: string) => ({
      id,
      name: id,
      type: "office" as const,
      prompt: null,
      canCloseWhenEmpty: false,
    });
    let s = reducer(initialState, {
      type: "log_entry",
      entry: entry("a1", "agent-a", 1),
    });
    s = reducer(s, { type: "log_entry", entry: entry("b1", "agent-b", 2) });
    const before: AppState = {
      ...s,
      rooms: [room("r1"), room("r2")],
      currentRoomId: "r2",
      focusedAgentId: "agent-a",
      needsAttention: new Set(["agent-b"]),
      slashCommands: new Map([["agent-b", { commands: [], skills: [] }]]),
      stateChangedAt: new Map([["agent-b", 5]]),
      hydrationEpoch: 3,
      roomChats: { [LOBBY_ROOM_ID]: { ...EMPTY_ROOM_CHAT, loaded: true } },
    };
    const after = reducer(before, {
      type: "room_order_updated",
      rooms: [room("r2"), room("r1")],
    });
    expect(after.rooms.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(after.currentRoomId).toBe("r2");
    for (const key of [
      "logs",
      "logEntryIds",
      "logsReplay",
      "needsAttention",
      "slashCommands",
      "stateChangedAt",
      "hydrationEpoch",
      "roomChats",
      "focusedAgentId",
    ] as const) {
      expect(after[key]).toBe(before[key]);
    }
    expect([...after.logs.keys()].sort()).toEqual(["agent-a", "agent-b"]);
  });
});

describe("reducer: structured choice interactions", () => {
  const interaction = {
    id: "interaction-1",
    agentId: "agent-1",
    kind: "model" as const,
    title: "Switch model",
    instruction: "Choose or cancel.",
    choices: [{ value: "sonnet", label: "Sonnet" }],
  };

  it("hydrates and applies the add and remove lifecycle", () => {
    let state = reducer(initialState, {
      type: "interaction_added",
      interaction,
    });
    expect(state.interactions).toEqual([interaction]);
    state = reducer(state, {
      type: "interaction_removed",
      interactionId: interaction.id,
      agentId: interaction.agentId,
    });
    expect(state.interactions).toEqual([]);
  });

  it("falls back cleanly when an older server omits interactions", () => {
    const state = reducer(initialState, {
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [],
      killedAgents: [],
      interactions: undefined as never,
    });
    expect(state.interactions).toEqual([]);
  });

  it("renders each received choice with its typed position", () => {
    const choices = [
      { value: "opus", label: "Opus" },
      { value: "fable", label: "Fable", current: true },
      { value: "sonnet", label: "Sonnet" },
    ];
    const html = renderToStaticMarkup(
      createElement(ChoiceInteractionCard, {
        interaction: { ...interaction, choices },
      }),
    );

    for (let index = 0; index < choices.length; index++) {
      expect(html).toContain(`${index + 1}. ${choices[index].label}`);
    }
  });
});

// --- Apps slice (S3) --------------------------------------------------------
// The Apps tab holds server data that full_state does NOT replay, so two
// invariants matter here: the deltas patch by NAME (an app has no other id),
// and a rehydrate must not silently empty the list - the tab re-fetches on
// hydrationEpoch instead.

function appWire(name: string, over: Partial<AppWire> = {}): AppWire {
  return {
    name,
    hostLabel: name,
    hostGen: 1,
    port: 21000,
    command: "bun run serve.ts",
    cwd: "/home/alice/app",
    dataDir: `/state/apps/data/${name}`,
    userId: "u-alice",
    username: "alice",
    createdBy: "Agent1",
    createdAt: 1,
    state: "running",
    restartCount: 0,
    ...over,
  };
}

describe("reducer: apps", () => {
  const seeded = reducer(initialState, {
    type: "apps_loaded",
    apps: [appWire("alpha"), appWire("beta")],
    revision: 0,
  });

  it("apps_loaded REPLACES the slice, so a vanished app does not linger", () => {
    // This is the poll result. A merge would keep showing an app somebody
    // deleted from another tab if its delta was missed.
    const next = reducer(seeded, {
      type: "apps_loaded",
      apps: [appWire("beta", { state: "stopped" })],
      revision: seeded.appsRevision,
    });
    expect(next.apps.map((a) => a.name)).toEqual(["beta"]);
    expect(next.apps[0].state).toBe("stopped");
    expect(next.appsLoaded).toBe(true);
  });

  it("app_upserted REPLACES a known app in place, keyed by name", () => {
    const next = reducer(seeded, {
      type: "app_upserted",
      app: appWire("alpha", { state: "failed", restartCount: 3 }),
    });
    expect(next.apps.map((a) => a.name)).toEqual(["alpha", "beta"]);
    expect(next.apps[0].state).toBe("failed");
    expect(next.apps[0].restartCount).toBe(3);
  });

  it("app_upserted APPENDS an app we have never seen", () => {
    const next = reducer(seeded, {
      type: "app_upserted",
      app: appWire("gamma"),
    });
    expect(next.apps.map((a) => a.name)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("app_deleted drops the app, and a repeat leaves the list alone", () => {
    const gone = reducer(seeded, { type: "app_deleted", name: "alpha" });
    expect(gone.apps.map((a) => a.name)).toEqual(["beta"]);
    // A delta racing the tab's first fetch must not throw or clear the list.
    // The rows are untouched, but the revision still moves: otherwise an
    // in-flight GET that DOES carry that app would be accepted and resurrect
    // it, since the row is missing here, not everywhere.
    const again = reducer(gone, { type: "app_deleted", name: "alpha" });
    expect(again.apps).toBe(gone.apps);
    expect(again.appsRevision).toBe(gone.appsRevision + 1);
  });

  // THE RACE: a list GET is a snapshot of the moment it was issued. If a delta
  // lands while it is in flight, the snapshot is older than what we hold, and
  // applying it would undo the delta - resurrecting a deleted app or reverting
  // a stopped one until the next poll.
  it("refuses a list response that a delta overtook while it was in flight", () => {
    const revisionAtRequest = seeded.appsRevision;
    // The delta wins the race.
    const afterDelta = reducer(seeded, {
      type: "app_deleted",
      name: "alpha",
    });
    expect(afterDelta.apps.map((a) => a.name)).toEqual(["beta"]);
    // The older snapshot - which still lists alpha - now arrives.
    const afterStale = reducer(afterDelta, {
      type: "apps_loaded",
      apps: [appWire("alpha"), appWire("beta")],
      revision: revisionAtRequest,
    });
    expect(afterStale.apps.map((a) => a.name)).toEqual(["beta"]);
    // Still counts as loaded: the fetch succeeded, and pinning the tab to its
    // loading state over a won race would be its own bug.
    expect(afterStale.appsLoaded).toBe(true);
  });

  it("refuses a stale snapshot that would revert an upsert", () => {
    const revisionAtRequest = seeded.appsRevision;
    const afterDelta = reducer(seeded, {
      type: "app_upserted",
      app: appWire("alpha", { state: "stopped" }),
    });
    const afterStale = reducer(afterDelta, {
      type: "apps_loaded",
      apps: [appWire("alpha", { state: "running" }), appWire("beta")],
      revision: revisionAtRequest,
    });
    expect(afterStale.apps.find((a) => a.name === "alpha")!.state).toBe(
      "stopped",
    );
  });

  it("full_state leaves the apps slice untouched", () => {
    // The reconnect trap: full_state does not carry apps, so if it cleared
    // them the tab would go blank on a rehydrate. It re-fetches on
    // hydrationEpoch instead, which this proves is the bumped signal.
    const after = reducer(seeded, {
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: [],
      killedAgents: [],
    } as never);
    expect(after.apps.map((a) => a.name)).toEqual(["alpha", "beta"]);
    expect(after.hydrationEpoch).toBe(seeded.hydrationEpoch + 1);
  });
});

// The settings page's panes and the mechanism that routes a door to one of
// them. Neither had any coverage: a mutation that disabled the pane routing
// left the whole scoped gate green, because nothing rendered these at all.
describe("settings page: panes and initialTarget routing", () => {
  const pageProps = {
    onSwitchUser: () => {},
    onClose: () => {},
    onOpenOfficeSettings: () => {},
    modalOpen: false,
  };

  it("Updates pane says the office is up to date when there is nothing to report", () => {
    // The sidebar row is permanent where the old pill only appeared when an
    // update existed, so the quiet state is reachable and must say something.
    const html = renderToStaticMarkup(
      createElement(UpdatePane, { onClose: () => {} }),
    );
    const en = translatorFor("en");
    expect(html).toContain(en.t("settings.update.upToDate"));
    expect(html).not.toContain(en.t("settings.update.newRelease"));
  });

  it("initialTarget mounts the named pane, not the default selection", () => {
    // Every door into the page rides this one mechanism - the bar's Theme and
    // Device buttons, the update pill, a room tab. If it stops resolving,
    // every entry point lands on the wrong row at once.
    const theme = renderToStaticMarkup(
      createElement(UserSettingsView, {
        ...pageProps,
        initialTarget: { kind: "section", section: "theme" },
      }),
    );
    const en = translatorFor("en");
    expect(theme).toContain(en.t("settings.theme.intro"));

    const device = renderToStaticMarkup(
      createElement(UserSettingsView, {
        ...pageProps,
        initialTarget: { kind: "section", section: "deviceLabel" },
      }),
    );
    expect(device).toContain(
      en.t("settings.device.intro").replaceAll('"', "&quot;"),
    );
    expect(device).not.toContain(en.t("settings.theme.intro"));
  });

  it("hides owner-only rows from a member but keeps Office and Usage", () => {
    // The member read-only path: Office settings has always been readable by
    // members and Usage is deliberately ungated, while Access, Invites,
    // Sessions and Storage are owner-only and match server-side gating.
    const html = renderToStaticMarkup(
      createElement(
        StateCtx.Provider,
        {
          value: {
            ...initialState,
            sessionContext: {
              username: "Member",
              userId: "u2",
              role: "member",
              connectionId: "c2",
            },
          } as typeof initialState,
        },
        createElement(UserSettingsView, { ...pageProps }),
      ),
    );
    const en = translatorFor("en");
    // The Office group opens on its General row (task f8c0bb03).
    expect(html).toMatch(
      new RegExp(
        `>${en.t("settings.sidebar.office")}</div><button[^>]*>${en.t("settings.sidebar.general")}</button>`,
      ),
    );
    expect(html).toContain(`>${en.t("settings.sidebar.usage")}</button>`);
    for (const key of [
      "settings.sidebar.access",
      "settings.sidebar.invites",
      "settings.sidebar.sessions",
      "settings.sidebar.storage",
    ] as const) {
      expect(html).not.toContain(`>${en.t(key)}</button>`);
    }
  });

  it("renders the sidebar grouped by the owner of each setting", () => {
    // Needs a session: the groups are gated on one, and an unauthenticated
    // static render shows only the roster header.
    const html = renderToStaticMarkup(
      createElement(
        StateCtx.Provider,
        {
          value: {
            ...initialState,
            rooms: [
              {
                id: "r1",
                name: "Conference Room",
                prompt: null,
                canCloseWhenEmpty: false,
              },
            ],
            sessionContext: {
              username: "Morgan",
              userId: "u1",
              role: "owner",
              connectionId: "c1",
            },
          } as typeof initialState,
        },
        createElement(UserSettingsView, { ...pageProps }),
      ),
    );
    const en = translatorFor("en");
    for (const group of [
      en.t("settings.sidebar.office"),
      en.t("common.you"),
      en.t("common.device"),
      en.t("settings.sidebar.housekeeping"),
    ]) {
      expect(html).toContain(`>${group}</div>`);
    }
    // Rooms and Members have a header that opens them, and start collapsed
    // (task db800fd8): a server render has no device to remember an open one.
    for (const group of ["rooms", "members"])
      expect(html).toMatch(
        new RegExp(
          `<button[^>]*(data-sidebar-group-toggle="${group}"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-sidebar-group-toggle="${group}")`,
        ),
      );
    expect(html).not.toContain("Conference Room");
    // The renamed rows, which the old labels would silently survive.
    expect(html).toContain(en.t("settings.sidebar.signInLinks"));
  });
});

// The lobby's room chat (task 5b055cf3), once the members chat.
const lobbyChat = (s: AppState) =>
  s.roomChats[LOBBY_ROOM_ID] ?? EMPTY_ROOM_CHAT;

describe("reducer: room chat slice (the lobby's)", () => {
  const msg = (id: string, userId = "u-other"): MembersChatMessage => ({
    id,
    kind: "user",
    userId,
    userName: userId,
    timestamp: 1,
    content: id,
    attachments: [],
  });
  const withMe: AppState = {
    ...initialState,
    // full_state's lobby summary landed: the lobby chat has an entry.
    roomChats: { [LOBBY_ROOM_ID]: EMPTY_ROOM_CHAT },
    sessionContext: {
      userId: "u-me",
      username: "Me",
      role: "member",
      currentSessionPrefix: "x",
      connectionId: "c",
    } as unknown as AppState["sessionContext"],
  };

  it("updates held messages only while normal arrivals still raise unread", () => {
    const first = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("held"),
    });
    const update = {
      ...msg("held"),
      thumbsUp: [
        { kind: "agent" as const, userId: "u-me", userName: "Worker" },
      ],
    };
    const replaced = reducer(first, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: update,
      updateOnly: true,
    });
    expect(lobbyChat(replaced).messages).toEqual([update]);
    expect(lobbyChat(replaced).unread).toBe(1);
    const ignored = reducer(replaced, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("unheld"),
      updateOnly: true,
    });
    expect(lobbyChat(ignored).messages).toEqual([update]);
    expect(lobbyChat(ignored).unread).toBe(1);
    const arrived = reducer(ignored, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("new"),
    });
    expect(lobbyChat(arrived).messages).toEqual([update, msg("new")]);
    expect(lobbyChat(arrived).unread).toBe(2);
  });

  it("a fresh page replaces the slice but keeps a live message that arrived after it was built", () => {
    const live = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000009"),
    });
    expect(lobbyChat(live).unread).toBe(1);
    const paged = reducer(live, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202609-00000001"), msg("202609-00000002")],
      hasMore: true,
      readPointer: "202609-00000001",
      unread: 1,
      prepend: false,
    });
    expect(lobbyChat(paged).messages.map((m) => m.id)).toEqual([
      "202609-00000001",
      "202609-00000002",
      "202609-00000009",
    ]);
    expect(lobbyChat(paged).loaded).toBe(true);
    expect(lobbyChat(paged).readPointer).toBe("202609-00000001");
  });

  it("replaces request-time cache but retains a lower-ID arrival during a fresh fetch", () => {
    const old = msg("202609-ffffffff");
    const liveMessage = msg("202609-00000001");
    const state = {
      ...withMe,
      roomChats: {
        [LOBBY_ROOM_ID]: { ...EMPTY_ROOM_CHAT, messages: [old, liveMessage] },
      },
    };
    const result = reducer(state, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      prepend: false,
      messages: [msg("202609-eeeeeeee")],
      heldAtRequest: [old.id],
      hasMore: true,
      readPointer: null,
      unread: 1,
    });
    expect(lobbyChat(result).messages.map((message) => message.id)).toEqual([
      "202609-eeeeeeee",
      "202609-00000001",
    ]);
  });

  it("an older page goes above what is held, without duplicates", () => {
    const base = reducer(withMe, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202609-00000005"), msg("202609-00000006")],
      hasMore: true,
      readPointer: null,
      unread: 2,
      prepend: false,
    });
    const older = reducer(base, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [msg("202608-00000001"), msg("202609-00000005")],
      hasMore: false,
      readPointer: null,
      unread: 2,
      prepend: true,
    });
    expect(lobbyChat(older).messages.map((m) => m.id)).toEqual([
      "202608-00000001",
      "202609-00000005",
      "202609-00000006",
    ]);
    expect(lobbyChat(older).hasMore).toBe(false);
  });

  it("upserts an edit in place, appends a new message, and counts only others' as unread", () => {
    const one = reducer(withMe, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000001", "u-me"),
    });
    expect(lobbyChat(one).unread).toBe(0);
    const two = reducer(one, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: msg("202609-00000002"),
    });
    expect(lobbyChat(two).unread).toBe(1);
    const edited = reducer(two, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: { ...msg("202609-00000001", "u-me"), content: "edited" },
    });
    expect(lobbyChat(edited).messages.map((m) => m.content)).toEqual([
      "edited",
      "202609-00000002",
    ]);
    expect(lobbyChat(edited).unread).toBe(1);
    const gone = reducer(edited, {
      type: "room_chat_deleted",
      roomId: LOBBY_ROOM_ID,
      id: "202609-00000002",
    });
    expect(lobbyChat(gone).messages.map((m) => m.id)).toEqual([
      "202609-00000001",
    ]);
    expect(
      reducer(gone, {
        type: "room_chat_deleted",
        roomId: LOBBY_ROOM_ID,
        id: "nope",
      }),
    ).toBe(gone);
    const read = reducer(gone, {
      type: "room_chat_read",
      roomId: LOBBY_ROOM_ID,
      readPointer: "202609-00000001",
      unread: 0,
    });
    expect(lobbyChat(read).readPointer).toBe("202609-00000001");
    expect(lobbyChat(read).unread).toBe(0);
  });

  // The panel holds the pinned bar's place from this count until the page
  // fills pinned (task 133710db).
  it("takes the pin count from full_state's summary and replaces it on the next one", () => {
    const fullState = (lobby?: {
      readPointer: string | null;
      unread: number;
      pins?: number;
    }) =>
      ({
        type: "full_state",
        agents: [],
        recentCwds: [],
        office: { prompt: null, name: null },
        rooms: [],
        killedAgents: [],
        interactions: [],
        ...(lobby ? { roomChats: { [LOBBY_ROOM_ID]: lobby } } : {}),
      }) as unknown as Parameters<typeof reducer>[1];
    const first = reducer(
      withMe,
      fullState({ readPointer: null, unread: 3, pins: 2 }),
    );
    expect(lobbyChat(first).pinCount).toBe(2);
    expect(lobbyChat(first).unread).toBe(3);
    const next = reducer(
      first,
      fullState({ readPointer: null, unread: 3, pins: 0 }),
    );
    expect(lobbyChat(next).pinCount).toBe(0);
    // An older server sends no count: nothing to hold a place for.
    const older = reducer(withMe, fullState({ readPointer: null, unread: 1 }));
    expect(lobbyChat(older).unread).toBe(1);
    expect(lobbyChat(older).pinCount).toBeUndefined();
  });
});

// Room chats by room (task 5b055cf3): each room's chat is its own slice; a
// hidden room's slice lives in the store but counts nowhere; an open room chat
// closes when its room leaves the member's reach.
describe("reducer: room chats by room", () => {
  const post = (
    id: string,
    over: Partial<MembersChatMessage> = {},
  ): MembersChatMessage => ({
    id,
    kind: "user",
    userId: "u-other",
    userName: "Other",
    timestamp: 1,
    content: id,
    attachments: [],
    ...over,
  });
  const room = (id: string) => ({
    id,
    name: id.toUpperCase(),
    prompt: null,
    canCloseWhenEmpty: true,
  });
  const fullState = (
    rooms: string[],
    summaries: Record<string, number> | undefined,
  ) =>
    ({
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: null },
      rooms: rooms.map(room),
      killedAgents: [],
      interactions: [],
      ...(summaries
        ? {
            roomChats: Object.fromEntries(
              Object.entries(summaries).map(([id, unread]) => [
                id,
                { readPointer: null, unread },
              ]),
            ),
          }
        : {}),
    }) as unknown as Parameters<typeof reducer>[1];
  const me = {
    userId: "u-me",
    username: "Me",
    role: "member",
    currentSessionPrefix: "x",
    connectionId: "c",
  } as unknown as AppState["sessionContext"];
  // Rooms a and b, both reached; the member is u-me.
  const landed = (): AppState => ({
    ...reducer(initialState, fullState(["a", "b"], { lobby: 0, a: 0, b: 0 })),
    sessionContext: me,
  });
  const unreadOf = (st: AppState) =>
    Object.fromEntries(
      Object.entries(st.roomChats).map(([id, c]) => [id, c.unread]),
    );
  const arrive = (
    st: AppState,
    roomId: string,
    message: MembersChatMessage,
    updateOnly?: boolean,
  ) =>
    reducer(st, {
      type: "room_chat_message",
      roomId,
      message,
      ...(updateOnly ? { updateOnly } : {}),
    });

  it("an event for one room leaves the other rooms' chats as they were", () => {
    const st = landed();
    const after = arrive(st, "a", post("p1"));
    expect(unreadOf(after)).toEqual({ lobby: 0, a: 1, b: 0 });
    expect(after.roomChats.b).toBe(st.roomChats.b);
    expect(after.roomChats.lobby).toBe(st.roomChats.lobby);
    const deleted = reducer(after, {
      type: "room_chat_deleted",
      roomId: "b",
      id: "p1",
    });
    expect(deleted.roomChats.a.messages.map((m) => m.id)).toEqual(["p1"]);
    const read = reducer(after, {
      type: "room_chat_read",
      roomId: "b",
      readPointer: "x",
      unread: 0,
    });
    expect(read.roomChats.a).toBe(after.roomChats.a);
  });

  it("counts a post from someone else or from my agent, not my own or my token's", () => {
    const st = landed();
    const cases: Array<[string, Partial<MembersChatMessage>, number]> = [
      ["someone else", {}, 1],
      ["me", { userId: "u-me" }, 0],
      ["my token", { userId: "u-me", kind: "api" }, 0],
      ["my agent", { userId: "u-me", kind: "agent", agentId: "ag-1" }, 1],
    ];
    for (const [label, over, unread] of cases)
      expect({
        label,
        unread: arrive(st, "a", post("p", over)).roomChats.a.unread,
      }).toEqual({ label, unread });
  });

  it("a new post in a room with no slice makes one; an edit or a pin there is no news", () => {
    const st = landed();
    const edit = arrive(st, "c", post("p1"), true);
    expect(edit).toBe(st);
    // A pinned post's update (a pin, or an edit of a pinned post) for a room
    // the store does not hold (pruned at room_closed or a lost access) makes
    // no slice either.
    const pin = arrive(st, "c", post("p1", { pinnedAt: 5 }), true);
    expect(Object.keys(pin.roomChats).sort()).toEqual(["a", "b", "lobby"]);
    const fresh = arrive(st, "c", post("p2"));
    expect({
      unread: fresh.roomChats.c?.unread,
      ids: fresh.roomChats.c?.messages.map((m) => m.id),
    }).toEqual({ unread: 1, ids: ["p2"] });
  });

  it("full_state sets each summary, keeps held posts unloaded, and drops a room it leaves out", () => {
    let st = landed();
    st = arrive(st, "a", post("p1"));
    st = reducer(st, {
      type: "room_chat_page",
      roomId: "a",
      messages: [post("p1")],
      hasMore: false,
      readPointer: null,
      unread: 1,
    } as Parameters<typeof reducer>[1]);
    expect(st.roomChats.a.loaded).toBe(true);
    const next = reducer(st, fullState(["a"], { lobby: 2, a: 5 }));
    expect({
      keys: Object.keys(next.roomChats).sort(),
      unread: unreadOf(next),
      held: next.roomChats.a.messages.map((m) => m.id),
      loaded: next.roomChats.a.loaded,
    }).toEqual({
      keys: ["a", "lobby"],
      unread: { lobby: 2, a: 5 },
      held: ["p1"],
      loaded: false,
    });
  });

  it("a closed room's chat goes", () => {
    const st = landed();
    const closed = reducer(st, { type: "room_closed", roomId: "b" });
    expect(Object.keys(closed.roomChats).sort()).toEqual(["a", "lobby"]);
  });

  it("an open room chat closes when its room leaves the member's reach, and stays while it is reached", () => {
    const open = (st: AppState, roomId: string) =>
      reducer(st, {
        type: "open_human_chat",
        chat: { kind: "room", roomId },
      });
    const inA = open(landed(), "a");
    expect(inA.openHumanChat).toEqual({ kind: "room", roomId: "a" });
    // A post elsewhere keeps it open.
    expect(arrive(inA, "b", post("p")).openHumanChat).toEqual({
      kind: "room",
      roomId: "a",
    });
    const cases: Array<[string, AppState]> = [
      ["room closed", reducer(inA, { type: "room_closed", roomId: "a" })],
      ["access lost", reducer(inA, fullState(["b"], { lobby: 0, b: 0 }))],
      // Hidden: the room left state.rooms, its summary is still sent.
      ["room hidden", reducer(inA, fullState(["b"], { lobby: 0, a: 0, b: 0 }))],
    ];
    for (const [label, st] of cases)
      expect({ label, open: st.openHumanChat }).toEqual({ label, open: null });
    // The lobby's chat stays open across a full_state.
    const lobby = open(landed(), "lobby");
    expect(
      reducer(lobby, fullState(["a"], { lobby: 0, a: 0 })).openHumanChat,
    ).toEqual({ kind: "room", roomId: "lobby" });
    // A room you never reached does not open.
    expect(open(landed(), "zzz").openHumanChat).toBeNull();
  });
});

describe("reducer: the Lobby tab", () => {
  const fullState = (rooms: { id: string; name: string }[]) =>
    ({
      type: "full_state",
      agents: [],
      recentCwds: [],
      office: { prompt: null, name: "The Demo" },
      rooms: rooms.map((r) => ({ ...r, prompt: null })),
      killedAgents: [],
      interactions: [],
    }) as unknown as Parameters<typeof reducer>[1];

  it("opens on a full_state with no visible room, and stays put otherwise", () => {
    const landed = reducer(initialState, fullState([]));
    expect(landed.lobbyOpen).toBe(true);
    const withRoom = reducer(
      initialState,
      fullState([{ id: "r1", name: "A" }]),
    );
    expect(withRoom.lobbyOpen).toBe(false);
    const reconnect = reducer(
      { ...withRoom, lobbyOpen: true },
      fullState([{ id: "r1", name: "A" }]),
    );
    expect(reconnect.lobbyOpen).toBe(true);
  });

  it("opens the lobby when the user's last visible room closes", () => {
    const withRoom = reducer(
      initialState,
      fullState([{ id: "r1", name: "A" }]),
    );
    const selected = reducer(withRoom, {
      type: "set_current_room",
      roomId: "r1",
    });
    expect(selected.lobbyOpen).toBe(false);
    const closed = reducer(selected, { type: "room_closed", roomId: "r1" });
    expect(closed.rooms).toEqual([]);
    expect(closed.currentRoomId).toBeNull();
    expect(closed.lobbyOpen).toBe(true);
  });

  it("selecting a room closes it; set_lobby_open is a no-op when unchanged", () => {
    const open = reducer(initialState, { type: "set_lobby_open", open: true });
    expect(open.lobbyOpen).toBe(true);
    expect(reducer(open, { type: "set_lobby_open", open: true })).toBe(open);
    const room = reducer(open, { type: "set_current_room", roomId: "r1" });
    expect(room.lobbyOpen).toBe(false);
    expect(room.currentRoomId).toBe("r1");
  });
});

describe("RoomTabBar: the Lobby tab", () => {
  const html = (overrides: Partial<AppState>) =>
    renderToStaticMarkup(
      createElement(
        StateCtx.Provider,
        {
          value: {
            ...initialState,
            rooms: [
              {
                id: "r1",
                name: "Alpha",
                prompt: null,
                canCloseWhenEmpty: true,
              },
            ],
            currentRoomId: "r1",
            ...overrides,
          },
        },
        createElement(RoomTabBar),
      ),
    );

  // The tabs' dots (task 5b055cf3): a room chat with unread posts lights its
  // room's tab, and the Lobby tab for the lobby's chat, never on the tab in
  // view. The colour rule is room-activity.test.ts.
  const beta = {
    id: "r2",
    name: "Beta",
    prompt: null,
    canCloseWhenEmpty: true,
  };
  const chats = (unread: Record<string, number>) => ({
    roomChats: Object.fromEntries(
      Object.entries(unread).map(([id, n]) => [
        id,
        { ...EMPTY_ROOM_CHAT, unread: n },
      ]),
    ),
  });
  // The room ids whose tab button holds a dot.
  const dotted = (markup: string) =>
    markup
      .split('data-room-tab-button="')
      .slice(1)
      .filter((part) => {
        const end = part.indexOf("data-room-tab-button");
        return (end === -1 ? part : part.slice(0, end)).includes(
          "data-room-tab-dot",
        );
      })
      .map((part) => part.slice(0, part.indexOf('"')));

  it("is first and takes the active style from the rooms", () => {
    const quiet = html({});
    expect(quiet.indexOf("Lobby")).toBeLessThan(quiet.indexOf("Alpha"));
    expect(quiet).toContain("data-active-room-tab");
    const open = html({ lobbyOpen: true });
    expect(open.indexOf("Lobby")).toBeLessThan(open.indexOf("Alpha"));
    expect(open).not.toContain("data-active-room-tab");
  });

  it("lights the tab of a room chat with unread posts, never the one in view", () => {
    const rooms = [
      { id: "r1", name: "Alpha", prompt: null, canCloseWhenEmpty: true },
      beta,
    ];
    const quiet = html({ rooms, ...chats({ lobby: 0, r1: 0, r2: 0 }) });
    expect({
      lobby: quiet.includes("data-lobby-tab-dot"),
      rooms: dotted(quiet),
    }).toEqual({ lobby: false, rooms: [] });
    // Alpha is in view.
    const unread = html({ rooms, ...chats({ lobby: 7, r1: 4, r2: 2 }) });
    expect({
      lobby: unread.includes("data-lobby-tab-dot"),
      rooms: dotted(unread),
    }).toEqual({ lobby: true, rooms: ["r2"] });
    // The lobby is in view: its tab has no dot, and Alpha's has.
    const inLobby = html({
      rooms,
      lobbyOpen: true,
      ...chats({ lobby: 7, r1: 4, r2: 0 }),
    });
    expect({
      lobby: inLobby.includes("data-lobby-tab-dot"),
      rooms: dotted(inLobby),
    }).toEqual({ lobby: false, rooms: ["r1"] });
    // The dot shows the chat's colour.
    expect(unread).toContain('data-room-tab-dot="var(--accent)"');
  });
});

describe("room chat pins outside the loaded page", () => {
  const pin = {
    id: "202608-00000001",
    kind: "user" as const,
    userId: "other",
    userName: "Sam",
    timestamp: 1,
    content: "old pin",
    attachments: [],
    pinnedAt: 10,
  };
  const start: AppState = {
    ...initialState,
    roomChats: {
      [LOBBY_ROOM_ID]: {
        ...EMPTY_ROOM_CHAT,
        loaded: true,
        messages: [],
        unread: 7,
        pinned: [],
      },
    },
  };
  it("updates an unloaded pin without appending a message or increasing unread, and deletes it", () => {
    const pinned = reducer(start, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: pin,
      updateOnly: true,
    });
    expect(lobbyChat(pinned).pinned).toEqual([pin]);
    expect(lobbyChat(pinned).messages).toEqual([]);
    expect(lobbyChat(pinned).unread).toBe(7);
    expect(lobbyChat(pinned).pinsStale).toBe(true);
    const edited = reducer(pinned, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: { ...pin, content: "edited" },
      updateOnly: true,
    });
    expect(lobbyChat(edited).pinned?.[0].content).toBe("edited");
    const removed = reducer(edited, {
      type: "room_chat_deleted",
      roomId: LOBBY_ROOM_ID,
      id: pin.id,
    });
    expect(lobbyChat(removed).pinned).toEqual([]);
    expect(lobbyChat(removed).unread).toBe(7);
  });
  it("unpins immediately and refuses stale HTTP pin snapshots", () => {
    const pinned = reducer(start, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: pin,
      updateOnly: true,
    });
    const { pinnedAt: _time, ...unpinned } = pin;
    const removed = reducer(pinned, {
      type: "room_chat_message",
      roomId: LOBBY_ROOM_ID,
      message: unpinned,
      updateOnly: true,
    });
    expect(lobbyChat(removed).pinned).toEqual([]);
    const stale = reducer(removed, {
      type: "room_chat_pins",
      roomId: LOBBY_ROOM_ID,
      pinned: [pin],
      pinsRevisionAtRequest: 1,
    });
    expect(lobbyChat(stale).pinned).toEqual([]);
    const stalePage = reducer(removed, {
      type: "room_chat_page",
      roomId: LOBBY_ROOM_ID,
      messages: [],
      pinned: [pin],
      hasMore: false,
      unread: 7,
      readPointer: null,
      prepend: false,
      pinsRevisionAtRequest: 1,
    });
    expect(lobbyChat(stalePage).pinned).toEqual([]);
    const refreshed = reducer(removed, {
      type: "room_chat_pins",
      roomId: LOBBY_ROOM_ID,
      pinned: [],
      pinsRevisionAtRequest: 2,
    });
    expect(lobbyChat(refreshed).pinsStale).toBe(false);
    expect(lobbyChat(refreshed).unread).toBe(7);
  });
});

// The office draws sweat on an agent that has worked for a long unbroken
// stretch, timed from workingSince. A turn flips between thinking and
// tool_executing many times, and none of those flips is a break.
describe("reducer: workingSince", () => {
  const A = "agent-1";
  const agent = (state: AgentState) => ({ id: A, state }) as AgentInfo;
  const fullState = (state: AgentState) => ({
    type: "full_state" as const,
    agents: [agent(state)],
    recentCwds: [],
    office: { prompt: null, name: null },
    rooms: [],
    killedAgents: [],
    interactions: [],
  });
  const update = (s: AppState, state: AgentState) =>
    reducer(s, { type: "agent_updated", agentId: A, changes: { state } });

  it("keeps one stretch across a turn's state flips and ends it on a break", () => {
    let s = reducer(initialState, fullState("idle"));
    expect(s.workingSince.has(A)).toBe(false);
    s = update(s, "thinking");
    const began = s.workingSince.get(A);
    expect(began).toBeNumber();
    for (const state of ["tool_executing", "thinking"] as const) {
      s = { ...s, workingSince: new Map([[A, 1]]) };
      s = update(s, state);
      expect(s.workingSince.get(A)).toBe(1);
    }
    for (const pause of [
      "waiting_for_response",
      "idle",
      "error",
      "stopped",
    ] as const) {
      const ended = update({ ...s, workingSince: new Map([[A, 1]]) }, pause);
      expect([pause, ended.workingSince.has(A)]).toEqual([pause, false]);
    }
  });

  it("keeps a still-working agent's stretch across a reconnect", () => {
    const before = { ...initialState, workingSince: new Map([[A, 1]]) };
    expect(
      reducer(before, fullState("tool_executing")).workingSince.get(A),
    ).toBe(1);
    expect(reducer(before, fullState("idle")).workingSince.has(A)).toBe(false);
  });
});

// A member's reply draft lives in the store, keyed by ask, so it outlives the
// card (task b612b515). It goes when the ask closes, and only then.
describe("reducer: ask reply drafts", () => {
  const ask = (id: string): AskEntry => ({
    id,
    agentId: "a1",
    memberUserId: "u1",
    prompt: `${id}?`,
    createdAt: 1,
    updatedAt: 1,
  });
  // A cleared field is a draft too: the member removed the default.
  const drafted = (): AppState => ({
    ...initialState,
    asks: [ask("k1"), ask("k2")],
    askDrafts: new Map([
      ["k1", "not yet"],
      ["k2", ""],
    ]),
  });

  it("keeps a draft per ask, including a cleared field, and null forgets it", () => {
    let s: AppState = { ...initialState, asks: [ask("k1"), ask("k2")] };
    s = reducer(s, { type: "set_ask_draft", askId: "k1", text: "not yet" });
    s = reducer(s, { type: "set_ask_draft", askId: "k2", text: "" });
    expect([...s.askDrafts]).toEqual([
      ["k1", "not yet"],
      ["k2", ""],
    ]);
    const forgot = reducer(s, {
      type: "set_ask_draft",
      askId: "k1",
      text: null,
    });
    expect([...forgot.askDrafts]).toEqual([["k2", ""]]);
  });

  it("drops the draft of a closed ask and keeps the others", () => {
    const s = reducer(drafted(), { type: "ask_removed", id: "k1" });
    expect([...s.askDrafts]).toEqual([["k2", ""]]);
  });

  it("drops drafts for asks a fresh list no longer holds, but not on a refused snapshot", () => {
    const base = drafted();
    const fresh = reducer(base, {
      type: "asks_loaded",
      entries: [ask("k2")],
      revision: base.asksRevision,
    });
    expect(fresh.asks.map((e) => e.id)).toEqual(["k2"]);
    expect([...fresh.askDrafts]).toEqual([["k2", ""]]);
    // A snapshot issued before a delta is refused whole, drafts included.
    const stale = reducer(base, {
      type: "asks_loaded",
      entries: [],
      revision: base.asksRevision - 1,
    });
    expect(stale.asks.map((e) => e.id)).toEqual(["k1", "k2"]);
    expect([...stale.askDrafts]).toEqual([
      ["k1", "not yet"],
      ["k2", ""],
    ]);
  });

  it("keeps the draft when the ask is updated", () => {
    const s = reducer(drafted(), {
      type: "ask_upserted",
      entry: { ...ask("k1"), updatedAt: 2 },
    });
    expect(s.askDrafts.get("k1")).toBe("not yet");
  });
});

// An answer given on the Inbox leaves every count at once (answeredAsks), and
// a failed send keeps its error in the store so it outlives the card
// (askErrors; task ab332fb2). Both go with the ask.
describe("reducer: Inbox answers and send errors", () => {
  const ask = (id: string): AskEntry => ({
    id,
    agentId: "a1",
    memberUserId: "u1",
    prompt: `${id}?`,
    createdAt: 1,
    updatedAt: 1,
  });
  const open = (): AppState => ({
    ...initialState,
    asks: [ask("k1"), ask("k2"), ask("k3")],
  });

  it("moves an answer from undo to sending, and back to open on undo or on a failed send", () => {
    let s = reducer(open(), { type: "ask_answered", id: "k1", phase: "undo" });
    s = reducer(s, { type: "ask_answered", id: "k2", phase: "undo" });
    expect([...s.answeredAsks]).toEqual([
      ["k1", "undo"],
      ["k2", "undo"],
    ]);
    s = reducer(s, { type: "ask_undone", id: "k2" });
    s = reducer(s, { type: "ask_answered", id: "k1", phase: "sending" });
    expect([...s.answeredAsks]).toEqual([["k1", "sending"]]);
    s = reducer(s, {
      type: "ask_answer_failed",
      id: "k1",
      error: "busy",
      code: "ask_busy",
    });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askErrors]).toEqual([
      ["k1", { text: "busy", code: "ask_busy" }],
    ]);
    // The ask itself never left the slice.
    expect(s.asks.map((e) => e.id)).toEqual(["k1", "k2", "k3"]);
  });

  it("clears an ask's error when a new answer starts, on either path", () => {
    const failed = (): AppState => ({
      ...open(),
      askErrors: new Map([
        ["k1", { text: "ask_busy" }],
        ["k2", { text: "offline" }],
      ]),
    });
    // The chat stack sends at once and does not hide the ask.
    const started = reducer(failed(), { type: "ask_answer_started", id: "k1" });
    expect([...started.askErrors]).toEqual([["k2", { text: "offline" }]]);
    expect([...started.answeredAsks]).toEqual([]);
    const held = reducer(failed(), {
      type: "ask_answered",
      id: "k1",
      phase: "undo",
    });
    expect([...held.askErrors]).toEqual([["k2", { text: "offline" }]]);
    expect([...held.answeredAsks]).toEqual([["k1", "undo"]]);
  });

  it("drops both for a closed ask, and for asks a fresh list no longer holds", () => {
    const busy = (): AppState => ({
      ...open(),
      answeredAsks: new Map([
        ["k1", "sending"],
        ["k2", "undo"],
      ]),
      askErrors: new Map([
        ["k1", { text: "ask_busy" }],
        ["k3", { text: "offline" }],
      ]),
    });
    const closed = reducer(busy(), { type: "ask_removed", id: "k1" });
    expect([...closed.answeredAsks]).toEqual([["k2", "undo"]]);
    expect([...closed.askErrors]).toEqual([["k3", { text: "offline" }]]);
    const base = busy();
    const fresh = reducer(base, {
      type: "asks_loaded",
      entries: [ask("k2")],
      revision: base.asksRevision,
    });
    expect([...fresh.answeredAsks]).toEqual([["k2", "undo"]]);
    expect([...fresh.askErrors]).toEqual([]);
  });

  // The agent or another device closed the ask while this tab held an
  // answer; the card's flush then fails against an ask that is gone.
  it("records nothing for an ask the slice no longer holds", () => {
    const gone = reducer(open(), { type: "ask_removed", id: "k1" });
    let late = reducer(gone, {
      type: "ask_answered",
      id: "k1",
      phase: "sending",
    });
    late = reducer(late, {
      type: "ask_answer_failed",
      id: "k1",
      error: "not_found",
    });
    // The same two actions for an ask still open are recorded.
    late = reducer(late, { type: "ask_answered", id: "k2", phase: "sending" });
    expect([...late.answeredAsks]).toEqual([["k2", "sending"]]);
    late = reducer(late, {
      type: "ask_answer_failed",
      id: "k2",
      error: "offline",
    });
    expect([...late.answeredAsks]).toEqual([]);
    expect([...late.askErrors]).toEqual([["k2", { text: "offline" }]]);
  });

  // An answer with automate (task 2b814eda): the Inbox keeps the card in
  // place ("kept", out of every count like the other phases), and the sent
  // answer stays in the store from the tap until the pushed ask carries its
  // own, through the 204's ask_undone, so the card stays frozen whichever
  // comes first and whichever card draws it.
  it("an answer with automate: kept leaves the counts; the sent answer outlives ask_undone and goes with Undo, a failed send, a close, the pushed answer or a fresh list without the ask", async () => {
    const { openAsks } = await import("./asks-sync.ts");
    const sent = { outcome: "replied" as const, text: "Ship now", at: 5 };
    const withSent = (s: AppState, id: string) =>
      reducer(s, { type: "ask_sent_answer", id, answer: sent });
    let s = withSent(open(), "k1");
    s = reducer(s, { type: "ask_answered", id: "k1", phase: "kept" });
    expect([...s.answeredAsks]).toEqual([["k1", "kept"]]);
    expect(openAsks(s.asks, s.answeredAsks).map((e) => e.id)).toEqual([
      "k2",
      "k3",
    ]);
    // The 204 before the push: the ask counts again, the answer stays.
    s = reducer(s, { type: "ask_undone", id: "k1" });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askSentAnswers]).toEqual([["k1", sent]]);
    // A push without the answer (an unrelated edit) keeps it; the push with
    // the server's answer drops it.
    s = reducer(s, {
      type: "ask_upserted",
      entry: { ...ask("k1"), updatedAt: 2 },
    });
    expect([...s.askSentAnswers]).toEqual([["k1", sent]]);
    s = reducer(s, {
      type: "ask_upserted",
      entry: {
        ...ask("k1"),
        updatedAt: 3,
        automateRequest: { at: 6, words: "", answer: { ...sent, at: 6 } },
      },
    });
    expect([...s.askSentAnswers]).toEqual([]);

    // Each other way out, from a held answer.
    const held = () =>
      reducer(withSent(open(), "k2"), {
        type: "ask_answered",
        id: "k2",
        phase: "kept",
      });
    const outs: [string, AppState][] = [
      [
        "undo",
        reducer(held(), { type: "ask_sent_answer", id: "k2", answer: null }),
      ],
      [
        "failed",
        reducer(held(), { type: "ask_answer_failed", id: "k2", error: "x" }),
      ],
      ["removed", reducer(held(), { type: "ask_removed", id: "k2" })],
      [
        "fresh list",
        reducer(held(), {
          type: "asks_loaded",
          entries: [ask("k1")],
          revision: held().asksRevision,
        }),
      ],
    ];
    expect(outs.map(([how, r]) => [how, r.askSentAnswers.size])).toEqual([
      ["undo", 0],
      ["failed", 0],
      ["removed", 0],
      ["fresh list", 0],
    ]);
    // A fresh list that still holds the ask keeps the answer.
    const kept = held();
    const still = reducer(kept, {
      type: "asks_loaded",
      entries: [ask("k1"), ask("k2")],
      revision: kept.asksRevision,
    });
    expect([...still.askSentAnswers]).toEqual([["k2", sent]]);
  });
});

// Unread badge and turn-end sound (task 10d7ead6, Nil 2026-10-23): only for a
// turn this member started, from any device. Another member's turn, an
// agent's, an app's or a schedule's turn sets neither. The per-room sound
// switch and the lobby rule sit after the trigger (shared/notif-rooms.ts).
describe("reducer: Unread badge and turn-end sound", () => {
  const A = "agent-1";
  const ME = "u-me";
  const before = (
    turnMemberIds: string[],
    over: Partial<AppState> = {},
  ): AppState => ({
    ...initialState,
    agents: [
      { id: A, state: "thinking", roomId: "r1", turnMemberIds } as AgentInfo,
    ],
    sessionContext: {
      userId: ME,
      username: "Me",
    } as AppState["sessionContext"],
    ...over,
  });
  const end = (s: AppState, state: AgentState = "waiting_for_response") => {
    const after = reducer(s, {
      type: "agent_updated",
      agentId: A,
      changes: { state },
    });
    return {
      unread: after.needsAttention.has(A),
      sound: after.soundTrigger.seq - s.soundTrigger.seq,
    };
  };

  it("a turn I started sets Unread and sounds, whatever state it ends in", () => {
    for (const state of ["waiting_for_response", "idle", "error"] as const) {
      expect([state, end(before([ME]), state)]).toEqual([
        state,
        { unread: true, sound: 1 },
      ]);
    }
    // A batch that held my message and another member's is mine too.
    expect(end(before(["u-other", ME]))).toEqual({ unread: true, sound: 1 });
  });

  it("another member's turn, or one no member started, sets neither", () => {
    expect(end(before(["u-other"]))).toEqual({ unread: false, sound: 0 });
    // An agent, app, schedule or webhook started the turn.
    expect(end(before([]))).toEqual({ unread: false, sound: 0 });
  });

  it("no Unread on the agent I am looking at, but the sound still plays", () => {
    expect(end(before([ME], { focusedAgentId: A }))).toEqual({
      unread: false,
      sound: 1,
    });
  });

  it("before session_context arrives, nothing is mine", () => {
    expect(end(before([ME], { sessionContext: null }))).toEqual({
      unread: false,
      sound: 0,
    });
  });

  it("a step inside the turn sets neither", () => {
    expect(end(before([ME]), "tool_executing")).toEqual({
      unread: false,
      sound: 0,
    });
  });
});

// "Discuss in chat" on an ask (tasks 715ab3dd, 149064de): a card's button
// appends the ask's text to the end of the agent's chat draft, after a blank
// line as Cite does, and asks the composer to take focus with the caret at
// the end of the draft.
describe("reducer: an ask appended to the chat draft", () => {
  const P = 'About your ask "Ship it?": ';
  const append = (draft: string, text = P): AppState =>
    reducer(
      {
        ...initialState,
        drafts: draft ? new Map([["a1", draft]]) : new Map(),
      },
      { type: "append_ask_to_draft", agentId: "a1", text },
    );
  // The draft after the action, and the caret the composer is asked for.
  const result = (s: AppState) => ({
    draft: s.drafts.get("a1"),
    caret: s.pendingComposerFocus.get("a1"),
  });

  it("puts the text in an empty draft, with the caret after it", () => {
    expect(result(append(""))).toEqual({ draft: P, caret: P.length });
  });

  it("appends the text after a blank line to a typed draft, with the caret at the end", () => {
    const want = "and the tag?\n\n" + P;
    expect(result(append("and the tag?"))).toEqual({
      draft: want,
      caret: want.length,
    });
    // A draft that ends with a line break gets one more, not two: one blank
    // line between, as Cite.
    expect(result(append("and the tag?\n"))).toEqual({
      draft: want,
      caret: want.length,
    });
  });

  it("does not add the same text twice, also after the member typed after it, but still asks for focus at the end", () => {
    for (const draft of [P, "and the tag?\n\n" + P, "x\n\n" + P + "why?"]) {
      expect(result(append(draft))).toEqual({ draft, caret: draft.length });
    }
  });

  it("appends the text of a different ask after the first one", () => {
    const Q = 'About your ask "Tag it?": ';
    const want = P + "why?\n\n" + Q;
    expect(result(append(P + "why?", Q))).toEqual({
      draft: want,
      caret: want.length,
    });
  });

  it("forgets the focus request once the composer took it, or when the agent goes", () => {
    const s = reducer(initialState, {
      type: "append_ask_to_draft",
      agentId: "a1",
      text: P,
    });
    const handled = reducer(s, {
      type: "composer_focus_handled",
      agentId: "a1",
    });
    expect(handled.pendingComposerFocus.has("a1")).toBe(false);
    // The draft stays: only the request is gone.
    expect(handled.drafts.get("a1")).toBe(P);
    const removed = reducer(s, {
      type: "agent_removed",
      agentId: "a1",
      roomId: "r1",
    });
    expect(removed.pendingComposerFocus.has("a1")).toBe(false);
  });
});

// Other members' open asks, for an office owner (task a49856f7): their own
// slice, kept like the asks slice (a snapshot a delta overtook is refused and
// read again), and never touching the member's own asks.
describe("reducer: other members' asks", () => {
  const other = (id: string, member = "pat"): AskAgentWire => ({
    id,
    agentId: "a1",
    memberUserId: `u-${member}`,
    member,
    prompt: `${id}?`,
    createdAt: 1,
    updatedAt: 1,
  });
  const own: AskEntry = {
    id: "own",
    agentId: "a1",
    memberUserId: "u1",
    prompt: "own?",
    createdAt: 1,
    updatedAt: 1,
  };
  const ids = (s: AppState) => s.othersAsks.map((e) => e.id);

  it("loads a snapshot, upserts in place or appends, and removes, leaving the own slice alone", () => {
    let s: AppState = { ...initialState, asks: [own] };
    s = reducer(s, {
      type: "others_asks_loaded",
      entries: [other("o1"), other("o2")],
      revision: s.othersAsksRevision,
    });
    expect(ids(s)).toEqual(["o1", "o2"]);
    s = reducer(s, {
      type: "others_ask_upserted",
      entry: { ...other("o1"), prompt: "edited?" },
    });
    s = reducer(s, { type: "others_ask_upserted", entry: other("o3", "sam") });
    expect(s.othersAsks.map((e) => [e.id, e.prompt])).toEqual([
      ["o1", "edited?"],
      ["o2", "o2?"],
      ["o3", "o3?"],
    ]);
    s = reducer(s, { type: "others_ask_removed", id: "o2" });
    expect(ids(s)).toEqual(["o1", "o3"]);
    // An id the slice does not hold changes nothing on the other side.
    s = reducer(s, { type: "others_ask_removed", id: "own" });
    expect(s.asks.map((e) => e.id)).toEqual(["own"]);
    expect(ids(s)).toEqual(["o1", "o3"]);
  });

  it("refuses a snapshot a delta overtook and asks for another; the own slice's revision is not involved", () => {
    const base: AppState = {
      ...initialState,
      othersAsks: [other("o1")],
    };
    const issued = base.othersAsksRevision;
    const moved = reducer(base, {
      type: "others_ask_upserted",
      entry: other("o2"),
    });
    expect(moved.othersAsksRevision).not.toBe(issued);
    expect(moved.asksRevision).toBe(base.asksRevision);
    const stale = reducer(moved, {
      type: "others_asks_loaded",
      entries: [],
      revision: issued,
    });
    expect(ids(stale)).toEqual(["o1", "o2"]);
    expect(stale.othersAsksFetchSeq).toBe(moved.othersAsksFetchSeq + 1);
    expect(stale.asksFetchSeq).toBe(moved.asksFetchSeq);
    const removed = reducer(moved, { type: "others_ask_removed", id: "o1" });
    expect(removed.othersAsksRevision).not.toBe(moved.othersAsksRevision);
    const fresh = reducer(removed, {
      type: "others_asks_loaded",
      entries: [other("o9")],
      revision: removed.othersAsksRevision,
    });
    expect(ids(fresh)).toEqual(["o9"]);
  });

  // An owner answers another member's ask on the Inbox (task d555a32e): the
  // answer, its error and the draft are kept as for an own ask.
  it("marks an answer to another member's ask and its failure, and drops the mark, the error and the draft with the ask", () => {
    let s: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1"), other("o2")],
    };
    s = reducer(s, { type: "ask_answered", id: "o1", phase: "undo" });
    expect([...s.answeredAsks]).toEqual([["o1", "undo"]]);
    s = reducer(s, { type: "ask_answered", id: "o1", phase: "sending" });
    s = reducer(s, { type: "ask_answer_failed", id: "o1", error: "offline" });
    expect([...s.answeredAsks]).toEqual([]);
    expect([...s.askErrors]).toEqual([["o1", { text: "offline" }]]);
    s = reducer(s, { type: "set_ask_draft", askId: "o2", text: "later" });
    s = reducer(s, { type: "ask_answered", id: "o2", phase: "undo" });
    // The close of another member's ask, as the push brings it.
    s = reducer(s, { type: "others_ask_removed", id: "o2" });
    s = reducer(s, { type: "others_ask_removed", id: "o1" });
    expect({
      drafts: [...s.askDrafts],
      answered: [...s.answeredAsks],
      errors: [...s.askErrors],
    }).toEqual({ drafts: [], answered: [], errors: [] });
  });

  it("keeps a mark through a fresh list of either slice while its ask is open in the other, and drops it once its own slice no longer holds it", () => {
    const base: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1")],
      askDrafts: new Map([
        ["own", "mine"],
        ["o1", "theirs"],
      ]),
      answeredAsks: new Map([
        ["own", "undo"],
        ["o1", "undo"],
      ]),
      askErrors: new Map([
        ["own", { text: "offline" }],
        ["o1", { text: "offline" }],
      ]),
    };
    const marks = (s: AppState) =>
      [s.askDrafts, s.answeredAsks, s.askErrors].map((m) => [...m.keys()]);
    const ownFresh = reducer(base, {
      type: "asks_loaded",
      entries: [own],
      revision: base.asksRevision,
    });
    expect(marks(ownFresh)).toEqual([
      ["own", "o1"],
      ["own", "o1"],
      ["own", "o1"],
    ]);
    const othersFresh = reducer(base, {
      type: "others_asks_loaded",
      entries: [other("o1")],
      revision: base.othersAsksRevision,
    });
    expect(marks(othersFresh)).toEqual(marks(base));
    const othersClosed = reducer(base, {
      type: "others_asks_loaded",
      entries: [],
      revision: base.othersAsksRevision,
    });
    expect(marks(othersClosed)).toEqual([["own"], ["own"], ["own"]]);
    const ownClosed = reducer(base, {
      type: "asks_loaded",
      entries: [],
      revision: base.asksRevision,
    });
    expect(marks(ownClosed)).toEqual([["o1"], ["o1"], ["o1"]]);
  });

  // The answering card dispatches ask_removed once the POST lands, before
  // the others_ask_removed push may come.
  it("drops another member's ask on ask_removed, and a snapshot issued before cannot bring it back", () => {
    const base: AppState = {
      ...initialState,
      asks: [own],
      othersAsks: [other("o1"), other("o2")],
      answeredAsks: new Map([["o1", "sending"]]),
    };
    const issued = base.othersAsksRevision;
    const closed = reducer(base, { type: "ask_removed", id: "o1" });
    expect(ids(closed)).toEqual(["o2"]);
    expect([...closed.answeredAsks]).toEqual([]);
    expect(closed.asks.map((e) => e.id)).toEqual(["own"]);
    const stale = reducer(closed, {
      type: "others_asks_loaded",
      entries: [other("o1"), other("o2")],
      revision: issued,
    });
    expect(ids(stale)).toEqual(["o2"]);
  });
});

// Task 321e7b8e: the owners-only removed_members event replaces the list. A
// new session (another member on this device) fetches it again, as invites.
describe("removed members", () => {
  it("the event replaces the list, and a new session marks it unloaded", () => {
    const member = {
      user: { id: "u9", name: "Mia" },
      removedAt: 1,
      expiresAt: 2,
      removedBy: "Nil",
      heirName: null,
      passed: { agents: 0, apps: 0, schedules: 0, webhooks: 0 },
    } as unknown as AppState["removedMembers"][number];
    const loaded = reducer(initialState, {
      type: "removed_members",
      members: [member],
    });
    expect([loaded.removedMembers, loaded.removedMembersLoaded]).toEqual([
      [member],
      true,
    ]);
    const emptied = reducer(loaded, { type: "removed_members", members: [] });
    expect(emptied.removedMembers).toEqual([]);
    const next = reducer(loaded, {
      type: "session_context",
      context: {
        userId: "u1",
        username: "Nil",
        role: "owner",
        currentSessionPrefix: "00000000",
        connectionId: "c1",
      },
    });
    expect(next.removedMembersLoaded).toBe(false);
  });
});

// The attachments of an unsent chat draft live in the store, per agent, so
// they outlast the composer (task bd4caaa2). An upload's late answer must not
// bring back an item the member removed or sent.
describe("reducer: draft attachments", () => {
  const item = (id: string, uploading = false): DraftAttachment => ({
    id,
    filename: uploading ? "" : `${id}.png`,
    originalName: `${id}.png`,
    mediaType: "image/png",
    size: 10,
    uploading,
  });
  const ids = (s: AppState, agentId: string) =>
    s.draftAttachments.get(agentId)?.map((a) => a.id) ?? null;

  it("adds to the end of the agent's list, patches only the named item, and keeps agents apart", () => {
    let s: AppState = initialState;
    s = reducer(s, {
      type: "add_draft_attachments",
      agentId: "a1",
      items: [item("x", true)],
    });
    s = reducer(s, {
      type: "add_draft_attachments",
      agentId: "a1",
      items: [item("y")],
    });
    s = reducer(s, {
      type: "add_draft_attachments",
      agentId: "a2",
      items: [item("z")],
    });
    expect(ids(s, "a1")).toEqual(["x", "y"]);
    expect(ids(s, "a2")).toEqual(["z"]);
    s = reducer(s, {
      type: "patch_draft_attachment",
      agentId: "a1",
      id: "x",
      patch: { filename: "stored-x.png", uploading: false },
    });
    expect(s.draftAttachments.get("a1")).toEqual([
      { ...item("x"), filename: "stored-x.png" },
      item("y"),
    ]);
    expect(s.draftAttachments.get("a2")).toEqual([item("z")]);
  });

  it("ignores a patch for an item that is gone, and creates no entry for it", () => {
    let s: AppState = reducer(initialState, {
      type: "add_draft_attachments",
      agentId: "a1",
      items: [item("x", true), item("y")],
    });
    s = reducer(s, {
      type: "remove_draft_attachments",
      agentId: "a1",
      ids: ["x"],
    });
    const after = reducer(s, {
      type: "patch_draft_attachment",
      agentId: "a1",
      id: "x",
      patch: { filename: "late.png", uploading: false },
    });
    expect(ids(after, "a1")).toEqual(["y"]);
    // A late answer for an agent whose draft was sent.
    const cleared = reducer(after, {
      type: "clear_draft_attachments",
      agentId: "a1",
    });
    const late = reducer(cleared, {
      type: "patch_draft_attachment",
      agentId: "a1",
      id: "y",
      patch: { uploading: false },
    });
    expect(late.draftAttachments.has("a1")).toBe(false);
  });

  it("removes only the named ids, and an empty list deletes the agent's entry", () => {
    let s: AppState = reducer(initialState, {
      type: "add_draft_attachments",
      agentId: "a1",
      items: [item("x"), item("y"), item("w")],
    });
    s = reducer(s, {
      type: "add_draft_attachments",
      agentId: "a2",
      items: [item("z")],
    });
    s = reducer(s, {
      type: "remove_draft_attachments",
      agentId: "a1",
      ids: ["x", "w"],
    });
    expect(ids(s, "a1")).toEqual(["y"]);
    s = reducer(s, {
      type: "remove_draft_attachments",
      agentId: "a1",
      ids: ["y"],
    });
    expect(s.draftAttachments.has("a1")).toBe(false);
    s = reducer(s, { type: "clear_draft_attachments", agentId: "a2" });
    expect(s.draftAttachments.size).toBe(0);
  });
});
