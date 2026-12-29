// The store reducer's parts that are too small for a file of their own. The
// others are in ui/store.*.test.ts, one file per part of the store.

import { describe, it, expect } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reducer, initialState, type AppState } from "./store.tsx";
import type { DraftAttachment } from "./log-view/draft-attachments.ts";
import { ChoiceInteractionCard } from "./log-view/ChoiceInteractionCard.tsx";
import type { AgentInfo, AgentState } from "../shared/types.ts";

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
