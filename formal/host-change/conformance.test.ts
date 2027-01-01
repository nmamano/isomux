// The conformance block of HostChange.tla against the server: the doors that a
// move of an agent and a switch of a member's own OS user close. Each table is
// asked of the server's own functions for every pair of phases. The order of
// the steps has no table here: sources.json watches the code of both changes.

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  agentHostChanging,
  appMoving,
  createAgentHostWork,
  setAgentMovePhase,
  setMemberSwitchPhase,
  type AgentMovePhase,
} from "../../server/agent-host-work.ts";
import {
  parseConformanceBlock,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "HostChange.tla"), "utf8"),
);
const AGENT = "agent-host-change";
const MEMBER = "member-host-change";

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

const phases = strings(def("PHASES"), "PHASES");
const switchPhases = strings(def("SWITCH_PHASES"), "SWITCH_PHASES");

function rows(name: string): string[] {
  const table = def(name);
  if (table.kind !== "set") throw new Error(`${name} is not a set`);
  return table.items.map((row) => strings(row, name).join(" ")).sort();
}

// The pairs of phases that `allows` says yes to.
function asked(allows: () => boolean): string[] {
  const yes: string[] = [];
  for (const phase of phases)
    for (const switching of switchPhases) {
      setAgentMovePhase(
        AGENT,
        phase === "none" ? null : (phase as AgentMovePhase),
      );
      setMemberSwitchPhase(
        MEMBER,
        switching === "none" ? null : (switching as "moving" | "held"),
      );
      if (allows()) yes.push(`${phase} ${switching}`);
    }
  return yes.sort();
}

afterEach(() => {
  setAgentMovePhase(AGENT, null);
  setMemberSwitchPhase(MEMBER, null);
});

describe("the doors of a change of host", () => {
  const work = createAgentHostWork(() => MEMBER);

  it("a terminal, a command and a call start as MAY_START says", () => {
    const starts = () => {
      try {
        work.assertMayStart(AGENT);
        return true;
      } catch {
        return false;
      }
    };
    expect(asked(starts)).toEqual(rows("MAY_START"));
  });

  it("the engine starts as SESSION_MAY_START says", () => {
    expect(asked(() => work.sessionMayStart(AGENT))).toEqual(
      rows("SESSION_MAY_START"),
    );
  });

  it("the agent and its apps change as HOST_STAYS says", () => {
    const app = { createdByAgentId: AGENT, userId: MEMBER };
    expect(asked(() => !agentHostChanging(AGENT, MEMBER))).toEqual(
      rows("HOST_STAYS"),
    );
    expect(asked(() => !appMoving(app))).toEqual(rows("HOST_STAYS"));
  });
});
