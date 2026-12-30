// Turn ends for the turn-end push (server/turn-end-watch.ts).
//
// Pins: a change from a working state to idle, error or
// waiting_for_response ends a turn; it goes on with the members who started
// the turn, and a turn no member started goes nowhere; an agent seen for the
// first time in an attention state ends nothing; a removed agent starts over;
// a permission wait is no finished turn, and goes on by itself with its card
// and the members who started the turn (task e1479b89).

import { describe, it, expect } from "bun:test";
import { createTurnEndWatch, type TurnEndAgent } from "./turn-end-watch.ts";
import type { AgentEvent } from "./internal-types.ts";
import type { PermissionWait } from "./ask-rings.ts";

// null: the agent carries no turnMemberIds at all.
function setup(members: readonly string[] | null = ["u-morgan"]) {
  const ended: (TurnEndAgent & { memberIds: readonly string[] })[] = [];
  const watch = createTurnEndWatch({
    agent: (id) =>
      id === "a1"
        ? {
            id,
            name: "Bot",
            roomId: "room-a",
            ...(members ? { turnMemberIds: members } : {}),
          }
        : null,
    onTurnEnd: (agent) => ended.push(agent),
  });
  const state = (s: string) =>
    watch.observe({
      type: "agent_updated",
      agentId: "a1",
      changes: { state: s },
    } as AgentEvent);
  return { watch, ended, state };
}

describe("turn-end watch", () => {
  it("ends a turn when a working agent waits for a person", () => {
    for (const [from, to] of [
      ["thinking", "idle"],
      ["tool_executing", "waiting_for_response"],
      ["thinking", "error"],
    ]) {
      const { ended, state } = setup();
      state(from);
      state(to);
      expect(ended).toEqual([
        { id: "a1", name: "Bot", roomId: "room-a", memberIds: ["u-morgan"] },
      ]);
    }
  });

  it("passes on every member of the turn", () => {
    const { ended, state } = setup(["u-morgan", "u-mia"]);
    state("thinking");
    state("idle");
    expect(ended.map((e) => e.memberIds)).toEqual([["u-morgan", "u-mia"]]);
  });

  it("stays quiet for a turn that no member started", () => {
    for (const members of [[], null]) {
      const { ended, state } = setup(members);
      state("thinking");
      state("idle");
      expect(ended).toEqual([]);
    }
  });

  it("ends nothing between attention states, on a first sight, or after a removal", () => {
    const { watch, ended, state } = setup();
    state("idle");
    state("waiting_for_response");
    expect(ended).toEqual([]);
    state("thinking");
    watch.observe({
      type: "agent_removed",
      agentId: "a1",
      roomId: "room-a",
    });
    state("idle");
    expect(ended).toEqual([]);
    // Other changes than the state pass through.
    watch.observe({
      type: "agent_updated",
      agentId: "a1",
      changes: { name: "Bot 2" },
    });
    expect(ended).toEqual([]);
  });
});

describe("permission waits", () => {
  // The events in the order the agent manager sends them (updateState in
  // server/agent-manager.ts): the prompt, the cards, then the state. `agent`
  // is the live agent, which each event finds already changed.
  function parked() {
    const agent = {
      id: "a1",
      name: "Bot",
      roomId: "room-a",
      turnMemberIds: ["u-morgan"],
      pendingPrompt: null as "permission" | "model" | null,
    };
    const ended: string[][] = [];
    const waits: [string, PermissionWait | null][] = [];
    const watch = createTurnEndWatch({
      agent: (id) => (id === "a1" ? agent : null),
      onTurnEnd: (a) => ended.push([...a.memberIds]),
      onPermissionWait: (id, wait) => waits.push([id, wait]),
    });
    const update = (changes: Record<string, unknown>) =>
      watch.observe({
        type: "agent_updated",
        agentId: "a1",
        changes,
      } as AgentEvent);
    return {
      watch,
      ended,
      // What the last event left: the wait, null, or undefined for none told.
      wait: () => waits.at(-1)?.[1],
      state: (state: string) => update({ state }),
      prompt(kind: "permission" | "model" | null) {
        agent.pendingPrompt = kind;
        update({ pendingPrompt: kind });
      },
      card: (id: string, kind: "permission" | "model" = "permission") =>
        watch.observe({
          type: "interaction_added",
          interaction: { id, agentId: "a1", kind },
        } as AgentEvent),
      cardGone: (id: string) =>
        watch.observe({
          type: "interaction_removed",
          interactionId: id,
          agentId: "a1",
        }),
    };
  }
  const waitOf = (interactionId: string | null): PermissionWait => ({
    agentName: "Bot",
    roomId: "room-a",
    interactionId,
    memberIds: ["u-morgan"],
  });

  it("a wait is told with its card and ends no turn; the turn's real end does", () => {
    const w = parked();
    w.state("thinking");
    w.prompt("permission");
    w.card("p1");
    w.state("waiting_for_response");
    expect(w.wait()).toEqual(waitOf("p1"));
    expect(w.ended).toEqual([]);

    // Answered: the turn goes on, and asks again.
    w.prompt(null);
    w.cardGone("p1");
    expect(w.wait()).toBeNull();
    w.state("thinking");
    w.prompt("permission");
    w.card("p2");
    w.state("waiting_for_response");
    expect(w.wait()).toEqual(waitOf("p2"));
    w.prompt(null);
    w.cardGone("p2");
    w.state("thinking");
    expect(w.ended).toEqual([]);

    w.state("waiting_for_response");
    expect(w.wait()).toBeNull();
    expect(w.ended).toEqual([["u-morgan"]]);
  });

  it("the next request takes the place of an answered one with no change of the prompt", () => {
    const w = parked();
    w.state("thinking");
    w.prompt("permission");
    w.card("p1");
    w.state("waiting_for_response");
    w.cardGone("p1");
    w.card("p2");
    expect(w.wait()).toEqual(waitOf("p2"));
  });

  it("an engine that reads the answer in chat waits with no card", () => {
    const w = parked();
    w.state("thinking");
    w.prompt("permission");
    w.state("waiting_for_response");
    expect(w.wait()).toEqual(waitOf(null));
    expect(w.ended).toEqual([]);
  });

  it("another prompt is no permission wait, and a removed agent waits for nothing", () => {
    const w = parked();
    w.state("thinking");
    w.prompt("model");
    w.card("m1", "model");
    w.state("waiting_for_response");
    expect(w.wait() ?? null).toBeNull();
    expect(w.ended).toHaveLength(1);

    w.prompt("permission");
    w.card("p1");
    expect(w.wait()).toEqual(waitOf("p1"));
    w.watch.observe({
      type: "agent_removed",
      agentId: "a1",
      roomId: "room-a",
    });
    expect(w.wait()).toBeNull();
  });
});
