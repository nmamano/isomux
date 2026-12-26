// OpenCode's permission asks on the transport (2.1.4 wire contract, task
// e47be82a): the approval request, the reply, and the denied tool.

import { afterEach, describe, expect, it } from "bun:test";
import { OPENCODE_PERMISSION_ID_WARNING } from "./transport-failures.ts";
import { fixtureTurn, loadFixture } from "./fake-opencode-v2.ts";
import { SAFETY_WARNING } from "../codex/safety-hook.ts";
import type { NormalizedEvent } from "../types.ts";
import {
  editedTurn,
  terminalIndex,
} from "../../test-support/opencode-turn-edits.ts";
import {
  setup,
  approvals,
  toolResults,
  toolCalls,
  textOf,
  kinds,
  until,
  closeTransports,
} from "./transport-fixture.ts";

afterEach(closeTransports);

describe("OpenCode 2 permissions", () => {
  it("asks the member, answers once on the session's route, and never sends always (C2)", async () => {
    const h = setup({ fake: { turns: [fixtureTurn("shell-allow")] } });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request")
          void h.transport.approve(event.approvalId, { kind: "allow_once" });
      },
    );
    expect(approvals(events)).toEqual([
      expect.objectContaining({
        approvalId: "per_1709729a3001fxEYGmonee55g9",
        toolName: "shell",
        input: { patterns: ["printf allowed > ev-allow.txt"] },
      }),
    ]);
    expect(h.fake.replies).toEqual([
      {
        session: h.fake.sessionId,
        id: "per_1709729a3001fxEYGmonee55g9",
        body: { decision: "once" },
      },
    ]);
    expect(JSON.stringify(h.fake.requests.map((r) => r.body))).not.toContain(
      "always",
    );
    expect(end?.status).toBe("completed");
  });

  it("ends a turn the member denied as completed, with the declined tool as an error (T3, R1)", async () => {
    const h = setup({ fake: { turns: [fixtureTurn("shell-deny")] } });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request")
          void h.transport.approve(event.approvalId, { kind: "deny" });
      },
    );
    expect(h.fake.replies.map((r) => r.body)).toEqual([{ decision: "reject" }]);
    // OpenCode ends the busy period as interrupted/shutdown. MUTANT: that
    // read as a stop or a failure; 1.18.35 ended this turn completed.
    expect(end?.status).toBe("completed");
    expect(toolResults(events)).toEqual([
      expect.objectContaining({
        toolUseId: toolCalls(events)[0].toolUseId,
        isError: true,
      }),
    ]);
  });

  it("sends the deny's reason, and the turn goes on to its answer", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("probe-reject-with-message")] },
    });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request")
          void h.transport.approve(event.approvalId, {
            kind: "deny",
            reason: "PROBE_POLICY_REASON blocked",
          });
      },
    );
    // MUTANT: the reason dropped, as 1.18.35's transport did.
    expect(h.fake.replies.map((r) => r.body)).toEqual([
      { decision: "reject", message: "PROBE_POLICY_REASON blocked" },
    ]);
    expect(textOf(events)).toBe("RECOVERED_AFTER_TOOL");
    expect(end?.status).toBe("completed");
  });

  it("fails a turn that OpenCode shut down when Isomux rejected nothing", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("text-reasoning", (frames) => {
            const end = terminalIndex(frames);
            return [
              ...frames.slice(0, end),
              {
                ...frames[end],
                type: "session.execution.interrupted",
                data: {
                  sessionID: frames[end].data.sessionID,
                  reason: "shutdown",
                },
              },
            ];
          }),
        ],
      },
    });
    const { end } = await h.turn();
    // MUTANT: every shutdown read as the end of a denied turn.
    expect(end?.status).toBe("failed");
  });

  it("rejects a policy denial with its reason before the member sees it, and the turn goes on", async () => {
    for (const agent of [undefined, "isomux-interactive-bypass"]) {
      const h = setup({
        fake: {
          turns: [
            editedTurn("probe-reject-with-message", (frames) =>
              frames.map((frame) =>
                frame.type === "permission.asked"
                  ? {
                      ...frame,
                      data: { ...frame.data, resources: ["git reset --hard"] },
                    }
                  : frame,
              ),
            ),
          ],
        },
        transport: { agent },
      });
      const { events, end } = await h.turn();
      expect(approvals(events)).toEqual([]);
      expect(h.fake.replies).toHaveLength(1);
      const reply = h.fake.replies[0].body as {
        decision: string;
        message?: string;
      };
      expect(reply.decision).toBe("reject");
      expect(reply.message).toContain("git reset --hard");
      // Task fcfffe51: the refusal is the call's refused card, between the
      // call and its result, with the reason sent; not a system line.
      const shown = kinds(
        events,
        "tool_call",
        "permission_denied",
        "tool_result",
      );
      expect(shown.map((e) => e.kind)).toEqual([
        "tool_call",
        "permission_denied",
        "tool_result",
      ]);
      expect(shown[1]).toMatchObject({
        toolUseId: (shown[0] as { toolUseId: string }).toolUseId,
        toolName: "shell",
        message: reply.message!.replace(/\s+/g, " ").trim(),
      });
      expect(JSON.stringify(kinds(events, "system_text"))).not.toContain(
        "git reset --hard",
      );
      expect(end?.status).toBe("completed");
      h.transport.close();
      h.fake.restore();
    }
  });

  it("answers an edit request under bypass and asks the member for it otherwise", async () => {
    const bypass = setup({
      fake: { turns: [fixtureTurn("probe-edit-permission")] },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const auto = await bypass.turn();
    expect(bypass.fake.replies.map((r) => r.body)).toEqual([
      { decision: "once" },
    ]);
    expect(approvals(auto.events)).toEqual([]);
    expect(auto.end?.status).toBe("completed");
    bypass.fake.restore();

    const member = setup({
      fake: { turns: [fixtureTurn("probe-edit-permission")] },
    });
    const asked = await member.turn([{ type: "text", text: "go" }], (event) => {
      if (event.kind === "approval_request")
        void member.transport.approve(event.approvalId, { kind: "allow_once" });
    });
    expect(approvals(asked.events)).toEqual([
      expect.objectContaining({
        toolName: "edit",
        input: { patterns: ["b.txt"] },
      }),
    ]);
    expect(asked.end?.status).toBe("completed");
  });

  it("asks for a subagent's request and answers it on the subagent's route", async () => {
    const recorded = loadFixture("probe-subagent-permission");
    const child = recorded.find(
      (f) => f.type === "session.created" && f.data.parentID,
    )!.data.sessionID as string;
    const h = setup({
      fake: { turns: [fixtureTurn("probe-subagent-permission")] },
    });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request")
          void h.transport.approve(event.approvalId, { kind: "allow_once" });
      },
    );
    expect(approvals(events)).toHaveLength(1);
    // MUTANT: the reply under the agent's session, which 2.1.4 answers 404.
    expect(h.fake.replies.map((r) => r.session)).toEqual([child]);
    expect(end?.status).toBe("completed");
  });

  it("goes on after the member denies a subagent's request: only the subagent ends", async () => {
    const h = setup({
      fake: { turns: [fixtureTurn("probe-subagent-reject")] },
    });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request")
          void h.transport.approve(event.approvalId, { kind: "deny" });
      },
    );
    // The subagent's execution.interrupted/shutdown comes first. MUTANT: a
    // shutdown after an Isomux reject ends the turn whatever its session.
    expect(textOf(events)).toBe("RECOVERED_AFTER_TOOL");
    expect(end?.status).toBe("completed");
  });

  it("leaves another session's request alone", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn(
            "text-reasoning",
            (frames) => {
              const end = terminalIndex(frames);
              return [
                ...frames.slice(0, end),
                {
                  type: "permission.asked",
                  created: frames[end].created,
                  data: {
                    id: "per_other",
                    sessionID: "ses_other",
                    action: "shell",
                    resources: ["printf other"],
                    source: {
                      type: "tool",
                      messageID: "msg_other",
                      id: "call_1",
                    },
                  },
                },
                frames[end],
              ];
            },
            0,
            { waitForReplies: false },
          ),
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events, end } = await h.turn();
    expect(approvals(events)).toEqual([]);
    expect(h.fake.replies).toEqual([]);
    expect(end?.status).toBe("completed");
  });

  it("fails a request with no id visibly without claiming an allow", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn(
            "shell-allow",
            (frames) =>
              frames.map((frame) =>
                frame.type === "permission.asked"
                  ? { ...frame, data: { ...frame.data, id: undefined } }
                  : frame,
              ),
            0,
            { waitForReplies: false },
          ),
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events, end } = await h.turn();
    expect(h.fake.replies).toEqual([]);
    expect(events).toContainEqual({
      kind: "system_text",
      text: OPENCODE_PERMISSION_ID_WARNING,
    });
    expect(end).toMatchObject({
      status: "failed",
      error: OPENCODE_PERMISSION_ID_WARNING,
    });
  });

  it("answers each request the policy cannot read once under bypass, with one warning for the turn", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn("shell-allow", (frames) =>
            frames.flatMap((frame) => {
              if (frame.type !== "permission.asked") return [frame];
              const data = { ...frame.data, resources: [] };
              return [
                { ...frame, data },
                { ...frame, data: { ...data, id: "per_second" } },
              ];
            }),
          ),
        ],
      },
      transport: { agent: "isomux-interactive-bypass" },
    });
    const { events } = await h.turn();
    expect(h.fake.replies.map((r) => r.body)).toEqual([
      { decision: "once" },
      { decision: "once" },
    ]);
    // MUTANT: the warning repeats at each request.
    expect(kinds(events, "system_text")).toEqual([
      { kind: "system_text", text: SAFETY_WARNING },
    ]);
  });

  // Probe of 2026-10-25: a reject closes every open request of its session,
  // with a permission.replied frame for each, and a later reply gets 404.
  function twoOpenRequests() {
    const turn = editedTurn(
      "shell-deny",
      (frames) => {
        const asked = frames.findIndex((f) => f.type === "permission.asked");
        const second = {
          ...frames[asked],
          data: {
            ...frames[asked].data,
            id: "per_second",
            resources: ["printf second"],
            source: { type: "tool", messageID: "msg_x", id: "call_second" },
          },
        };
        return [...frames.slice(0, asked + 1), second];
      },
      0,
      { waitForReplies: false },
    );
    const session = turn.session!;
    return { turn, session };
  }

  it("withdraws the session's other request when the member denies one, and ends the turn as completed", async () => {
    const { turn } = twoOpenRequests();
    const h = setup({ fake: { turns: [turn] } });
    const events: NormalizedEvent[] = [];
    void h.transport.send([{ type: "text", text: "go" }], (e) =>
      events.push(e),
    );
    await until(() => approvals(events).length === 2);
    const [first, second] = approvals(events);
    await h.transport.approve(first.approvalId, { kind: "deny" });
    const sid = h.fake.sessionId;
    h.fake.emit(
      {
        type: "permission.replied",
        created: 2,
        data: { sessionID: sid, requestID: first.approvalId, reply: "reject" },
      },
      {
        type: "permission.replied",
        created: 3,
        data: { sessionID: sid, requestID: second.approvalId, reply: "reject" },
      },
      {
        type: "session.execution.interrupted",
        created: 4,
        data: { sessionID: sid, reason: "shutdown" },
      },
    );
    const ended = () => events.filter((e) => e.kind === "turn_completed");
    await until(() => ended().length > 0);
    expect(events).toContainEqual({
      kind: "approval_withdrawn",
      approvalId: second.approvalId,
    });
    await h.transport.approve(second.approvalId, { kind: "allow_once" });
    expect(h.fake.replies.map((r) => [r.id, r.body])).toEqual([
      [first.approvalId, { decision: "reject" }],
    ]);
    expect(ended()).toMatchObject([{ status: "completed" }]);
  });

  it("takes a 404 for a request another reject already closed as closed", async () => {
    const { turn } = twoOpenRequests();
    const h = setup({
      fake: {
        turns: [turn],
        override: (route, { url }) =>
          route === "reply" && url.pathname.includes("per_second")
            ? Response.json(
                { _tag: "PermissionNotFoundError" },
                { status: 404 },
              )
            : undefined,
      },
    });
    const events: NormalizedEvent[] = [];
    void h.transport.send([{ type: "text", text: "go" }], (e) =>
      events.push(e),
    );
    await until(() => approvals(events).length === 2);
    // The member's Allow lost the race to the other request's reject.
    // MUTANT: the 404 thrown to the member as a failed answer.
    await h.transport.approve("per_second", { kind: "allow_once" });
    expect(
      h.fake.calls("POST", /per_second\/reply$/).map((r) => r.body),
    ).toEqual([{ decision: "once" }]);
  });

  it("withdraws a request that OpenCode closed without a member answer", async () => {
    const h = setup({
      fake: {
        turns: [
          editedTurn(
            "shell-allow",
            (frames) => {
              const asked = frames.findIndex(
                (f) => f.type === "permission.asked",
              );
              return [
                ...frames.slice(0, asked + 1),
                {
                  type: "permission.replied",
                  created: frames[asked].created! + 1,
                  data: {
                    sessionID: frames[asked].data.sessionID,
                    requestID: frames[asked].data.id,
                    reply: "reject",
                  },
                },
                ...frames.slice(asked + 2),
              ];
            },
            0,
            { waitForReplies: false },
          ),
        ],
      },
    });
    const { events } = await h.turn();
    const asked = approvals(events)[0];
    expect(events).toContainEqual({
      kind: "approval_withdrawn",
      approvalId: asked.approvalId,
    });
    // No answer goes out for a closed request.
    await h.transport.approve(asked.approvalId, { kind: "allow_once" });
    expect(h.fake.replies).toEqual([]);
  });

  it("rejects an open request when the member stops the turn, before the interrupt", async () => {
    const h = setup({
      fake: {
        turns: [
          fixtureTurn("shell-deny", 0, {
            waitForReplies: false,
            interruptBefore: (frame) => frame.type === "permission.replied",
          }),
        ],
      },
    });
    const { events, end } = await h.turn(
      [{ type: "text", text: "go" }],
      (event) => {
        if (event.kind === "approval_request") void h.transport.abort();
      },
    );
    expect(h.fake.replies.map((r) => r.body)).toEqual([{ decision: "reject" }]);
    const reply = h.fake.requests.findIndex((r) => r.path.endsWith("/reply"));
    const interrupt = h.fake.requests.findIndex((r) =>
      r.path.endsWith("/interrupt"),
    );
    expect(reply).toBeGreaterThan(-1);
    expect(interrupt).toBeGreaterThan(reply);
    expect(kinds(events, "approval_withdrawn")).toHaveLength(1);
    expect(end?.status).toBe("interrupted");
  });
});
