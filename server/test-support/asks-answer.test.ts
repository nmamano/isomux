// The member's answer to an ask, and a request to simplify it, end to end on
// the real server: what reaches the agent, when, and who may send it.
// FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { getUserByName, updateUserById } from "../users.ts";
import { askReplyNote } from "../ask-wire.ts";
import {
  ASK_DISMISSED_TEXT,
  ASK_SIMPLIFY_TEXT,
  ASK_SIMPLIFY_UNDO_TEXT,
  type AskEntry,
  type AskMemberWire,
} from "../../shared/types.ts";
import type {
  AskAgentWire,
  AskClosedWire,
} from "../../shared/contract-shapes.ts";
import {
  agentOf,
  call,
  open,
  sentTexts,
  sleep,
  stopWorld,
  waitUntil,
  world,
} from "./asks-world-fixture.ts";

afterEach(stopWorld);

describe("the member's answer", () => {
  it("reaches the agent as the member's message, linked to the ask, and closes it", async () => {
    const w = await world();
    const created = await open(w, "Pull the spend breakdown?");
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "yes, per agent" } },
    );
    expect(r.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes("per agent")),
      "reply delivered",
    );
    const sent = sentTexts(w.srv, w.asker.id).find((t) =>
      t.includes("per agent"),
    )!;
    // The member's label, then the note naming the ask, then the words.
    expect(sent).toBe(
      `[${w.owner.username}] ${askReplyNote(created)}yes, per agent`,
    );
    const entry = w.srv.agentManager
      .getAgentLogs(w.asker.id)
      .find(
        (e) => e.kind === "user_message" && e.content === "yes, per agent",
      )!;
    // answerId (task 3d7c839e): the answer's id, which a boot looks for.
    expect(entry.metadata?.ask).toEqual({
      id: created.id,
      prompt: "Pull the spend breakdown?",
      answerId: expect.any(String),
    });
    expect(entry.metadata?.username).toBe(w.owner.username);
    const after = await call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
    );
    expect([
      after.status,
      (after.body as AskClosedWire).closed?.outcome,
    ]).toEqual([200, "replied"]);
  });

  it("keeps the ask's options and recommended one on the answer, so the chat can show them", async () => {
    const w = await world();
    const r = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/asks?option=Tonight&option=Tomorrow&recommended=Tomorrow`,
      w.as(w.asker.id),
      { text: "Ship the release?\n" },
    );
    expect(r.status).toBe(201);
    const created = r.body as AskEntry;
    // Hold the agent, so the answer waits in the queue first.
    const hold = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "hold on" } },
    );
    expect(hold.status).toBe(200);
    await waitUntil(
      () => w.srv.fakeBackend.sessionForAgent(w.asker.id) !== undefined,
      "session",
    );
    const reply = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "Tomorrow" } },
    );
    expect(reply.status).toBe(204);
    const ask = {
      id: created.id,
      prompt: "Ship the release?",
      options: ["Tonight", "Tomorrow"],
      recommended: "Tomorrow",
    };
    const queued = agentOf(w.srv, w.asker.id).queue ?? [];
    expect(queued.map((m) => m.ask)).toEqual([
      { ...ask, answerId: expect.any(String) },
    ]);

    w.srv.fakeBackend.sessionForAgent(w.asker.id)!.completeTurn({ text: "ok" });
    await waitUntil(
      () =>
        w.srv.agentManager
          .getAgentLogs(w.asker.id)
          .some((e) => e.kind === "user_message" && e.content === "Tomorrow"),
      "answer delivered",
    );
    const entry = w.srv.agentManager
      .getAgentLogs(w.asker.id)
      .find((e) => e.kind === "user_message" && e.content === "Tomorrow")!;
    expect(entry.metadata?.ask).toEqual({
      ...ask,
      answerId: expect.any(String),
    });
  });

  it("sends the text the member typed with a dismiss, still marked as dismissed", async () => {
    const w = await world();
    const created = await open(w, "Book the room?");
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/dismiss`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "We moved it to Friday." } },
    );
    expect(r.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes(created.id)),
      "dismiss delivered",
    );
    const sent = sentTexts(w.srv, w.asker.id).find((t) =>
      t.includes(created.id),
    )!;
    const dismissNote = askReplyNote({ ...created, dismissed: true });
    // The typed text takes the place of the bare word, under the dismiss note.
    expect(sent).toBe(
      `[${w.owner.username}] ${dismissNote}We moved it to Friday.`,
    );
    const entry = w.srv.agentManager
      .getAgentLogs(w.asker.id)
      .find((e) => e.kind === "user_message")!;
    expect(entry.content).toBe("We moved it to Friday.");
    expect(entry.metadata?.ask).toEqual({
      id: created.id,
      prompt: "Book the room?",
      dismissed: true,
      answerId: expect.any(String),
    });
  });

  it("refuses a dismiss text that is not a string and leaves the ask open; no text or a blank one is a bare dismiss", async () => {
    const w = await world();
    const created = await open(w, "Book the room?");
    const dismiss = (id: string, json: unknown) =>
      call(
        w.srv,
        "POST",
        `/api/asks/${id}/dismiss`,
        { rawSessionId: w.owner.rawSessionId },
        { json },
      );
    const refused = await dismiss(created.id, { text: 5 });
    expect([refused.status, refused.code]).toEqual([400, "invalid_text"]);
    const still = await call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
    );
    expect(still.status).toBe(200);
    expect(sentTexts(w.srv, w.asker.id)).toEqual([]);

    // No text, then a blank one: each sends the bare word under the dismiss
    // note.
    const second = await open(w, "Book the hall?");
    expect((await dismiss(created.id, {})).status).toBe(204);
    expect((await dismiss(second.id, { text: " \n " })).status).toBe(204);
    const bare = (ask: AskEntry) =>
      `[${w.owner.username}] ${askReplyNote({ ...ask, dismissed: true })}${ASK_DISMISSED_TEXT}`;
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).length === 2,
      "both dismisses delivered",
    );
    expect(sentTexts(w.srv, w.asker.id)).toEqual([bare(created), bare(second)]);
  });

  it("is never read as the answer to a pending permission prompt, and waits for it", async () => {
    const w = await world();
    const created = await open(w, "Proceed?");
    // Park the agent on a permission prompt inside a held turn.
    const start = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "hold on" } },
    );
    expect(start.status).toBe(200);
    await waitUntil(
      () => w.srv.fakeBackend.sessionForAgent(w.asker.id) !== undefined,
      "session",
    );
    const session = w.srv.fakeBackend.sessionForAgent(w.asker.id)!;
    session.push({
      kind: "approval_request",
      approvalId: "ap-1",
      toolName: "Bash",
      input: { command: "ls" },
    });
    await waitUntil(
      () => agentOf(w.srv, w.asker.id).pendingPrompt === "permission",
      "parked",
    );
    // "1" would allow the tool if it were read as the prompt's answer.
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "1" } },
    );
    expect(r.status).toBe(204);
    expect(session.approvals).toEqual([]);
    expect(agentOf(w.srv, w.asker.id).pendingPrompt).toBe("permission");
    const queued = agentOf(w.srv, w.asker.id).queue ?? [];
    expect(queued.map((m) => m.ask?.id)).toEqual([created.id]);

    // The member answers the prompt, and the turn ends: the reply goes out,
    // with its note, on the flush that follows.
    await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "1" } },
    );
    await waitUntil(() => session.approvals.length === 1, "approved");
    session.completeTurn({ text: "done" });
    const delivered = `[${w.owner.username}] ${askReplyNote(created)}1`;
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes(delivered)),
      "reply flushed after the prompt",
    );
  });

  it("is never read as a pick on an idle /model prompt, and waits for it", async () => {
    const w = await world();
    const created = await open(w, "Which model?");
    const start = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "/model" } },
    );
    expect(start.status).toBe(200);
    await waitUntil(
      () => agentOf(w.srv, w.asker.id).pendingPrompt === "model",
      "parked on the model pick",
    );
    const before = agentOf(w.srv, w.asker.id).modelFamily;
    // "1" picks the first model if it is read as the prompt's answer.
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "1" } },
    );
    expect(r.status).toBe(204);
    await sleep(100);
    expect(agentOf(w.srv, w.asker.id).pendingPrompt).toBe("model");
    expect(agentOf(w.srv, w.asker.id).modelFamily).toBe(before);
    const queued = agentOf(w.srv, w.asker.id).queue ?? [];
    expect(queued.map((m) => m.ask?.id)).toEqual([created.id]);

    // The member picks a model. The flow ends on an idle agent, and the reply
    // goes out with no other message needed.
    const pick = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "1" } },
    );
    expect(pick.status).toBe(200);
    const delivered = `[${w.owner.username}] ${askReplyNote(created)}1`;
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes(delivered)),
      "reply flushed after the pick",
    );
    expect(agentOf(w.srv, w.asker.id).queue ?? []).toEqual([]);
  });

  it("sends a reply that starts with a slash as text, not as a command", async () => {
    const w = await world();
    const created = await open(w, "Which command?");
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "/clear" } },
    );
    expect(r.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.endsWith("/clear")),
      "slash text delivered",
    );
    expect(
      w.srv.agentManager
        .getAgentLogs(w.asker.id)
        .some(
          (e) =>
            e.kind === "user_message" &&
            e.content === "/clear" &&
            !!e.metadata?.ask,
        ),
    ).toBe(true);
  });

  it("wakes a released agent, as a typed message does", async () => {
    const w = await world();
    const created = await open(w, "Still awake?");
    await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "wake" } },
    );
    await waitUntil(
      () => agentOf(w.srv, w.asker.id).state === "waiting_for_response",
      "first turn done",
    );
    expect(await w.srv.agentManager.demoteToLazy(w.asker.id)).toBe(true);
    expect(agentOf(w.srv, w.asker.id).dormant).toBe(true);
    const r = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "yes" } },
    );
    expect(r.status).toBe(204);
    const delivered = `[${w.owner.username}] ${askReplyNote(created)}yes`;
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).includes(delivered),
      "reply woke the agent",
    );
    expect(agentOf(w.srv, w.asker.id).dormant ?? false).toBe(false);
  });

  it("is refused where a typed message is, with the same reason, and stays open", async () => {
    const w = await world();
    const created = await open(w, "Full?");
    await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "hold on" } },
    );
    await waitUntil(
      () => agentOf(w.srv, w.asker.id).state === "thinking",
      "busy",
    );
    // Fill the busy agent's queue.
    for (let i = 0; ; i++) {
      const r = w.srv.agentManager.enqueueMessage(w.asker.id, {
        sender: {
          kind: "agent",
          agentId: w.other.id,
          agentName: "Other",
          roomName: "r",
        },
        text: `filler ${i}`,
      });
      if (!r.ok) break;
    }
    const typed = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "typed" } },
    );
    expect(typed.status).toBe(429);
    const reply = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "yes" } },
    );
    expect([reply.status, reply.code]).toEqual([typed.status, typed.code]);
    // A simplify request too, and the ask is not marked.
    const simplify = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/simplify`,
      { rawSessionId: w.owner.rawSessionId },
      { json: {} },
    );
    expect([simplify.status, simplify.code]).toEqual([
      typed.status,
      typed.code,
    ]);
    const still = await call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
    );
    expect(still.status).toBe(200);
    expect((still.body as AskAgentWire).simplifyRequestedAt).toBeUndefined();
  });

  it("is only for the member it names: anyone else gets 404 and sees nothing", async () => {
    const w = await world();
    const created = await open(w, "Only for Nil?");
    // Pat reaches the agent's room, so only the ask's member refuses Pat.
    const other = await w.srv.seedMember("Pat");
    const patId = getUserByName(other.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: other.rawSessionId,
    });
    expect(listed.body).toEqual([]);
    // A request waits, so a withdrawal by Pat would have one to withdraw.
    const asked = await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/simplify`,
      { rawSessionId: w.owner.rawSessionId },
      { json: {} },
    );
    expect(asked.status).toBe(204);
    for (const verb of ["reply", "dismiss", "simplify", "simplify/undo"]) {
      const r = await call(
        w.srv,
        "POST",
        `/api/asks/${created.id}/${verb}`,
        { rawSessionId: other.rawSessionId },
        { json: verb === "reply" ? { text: "done" } : {} },
      );
      expect(`${verb} ${r.status} ${r.code}`).toBe(`${verb} 404 not_found`);
    }
    const mine = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect((mine.body as AskEntry[]).map((e) => e.id)).toEqual([created.id]);
    expect(typeof (mine.body as AskEntry[])[0].simplifyRequestedAt).toBe(
      "number",
    );
  });

  it("names the opening session when the reply reaches a later one", async () => {
    const w = await world();
    const sessionOf = () => w.srv.agentManager.getCurrentSessionId(w.asker.id);
    const reply = async (id: string, text: string) => {
      const r = await call(
        w.srv,
        "POST",
        `/api/asks/${id}/reply`,
        { rawSessionId: w.owner.rawSessionId },
        { json: { text } },
      );
      expect(r.status).toBe(204);
      await waitUntil(
        () => sentTexts(w.srv, w.asker.id).some((t) => t.endsWith(text)),
        `reply ${text} delivered`,
      );
      return sentTexts(w.srv, w.asker.id).find((t) => t.endsWith(text))!;
    };
    const start = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      w.as(w.other.id),
      { text: "start a session" },
    );
    expect(start.status).toBe(200);
    await waitUntil(() => sessionOf() !== null, "first session");
    const opener = sessionOf()!;

    const same = await open(w, "Answered in the same session?");
    // The opening session stays server-side.
    expect("sessionId" in same).toBe(false);
    const stored = JSON.parse(
      readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
    ) as AskEntry[];
    expect(stored.find((e) => e.id === same.id)?.sessionId).toBe(opener);
    expect(await reply(same.id, "same session")).not.toContain(opener);

    const later = await open(w, "Answered after a clear?");
    const cleared = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/new-conversation`,
      w.as(w.asker.id),
      { json: {} },
    );
    expect(cleared.status).toBe(204);
    await waitUntil(() => sessionOf() !== opener, "session cleared");
    const sent = await reply(later.id, "after the clear");
    expect(sent).toContain(opener);
    expect(sent).toContain("Answered after a clear?");
  });

  it("keeps the opening session off the member's list and pushes", async () => {
    const w = await world();
    const start = await call(
      w.srv,
      "POST",
      `/api/agents/${w.asker.id}/messages`,
      w.as(w.other.id),
      { text: "start a session" },
    );
    expect(start.status).toBe(200);
    await waitUntil(
      () => w.srv.agentManager.getCurrentSessionId(w.asker.id) !== null,
      "first session",
    );
    const ws = await w.srv.connectWs(w.owner.rawSessionId);
    const pushes = () =>
      (ws.messages as { type?: string; entry: AskMemberWire }[]).filter(
        (m) => m.type === "ask_upserted",
      );

    // The store keeps the session, so each surface below has one to leak.
    const storedSession = (id: string) =>
      (
        JSON.parse(
          readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
        ) as AskEntry[]
      ).find((e) => e.id === id)?.sessionId;

    const created = await open(w, "Which session opened me?");
    expect(storedSession(created.id)).toBeString();

    await waitUntil(() => pushes().length === 1, "push on create");
    expect(pushes()[0].entry.id).toBe(created.id);
    expect("sessionId" in pushes()[0].entry).toBe(false);

    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    const entries = listed.body as AskMemberWire[];
    expect(entries.map((e) => e.id)).toEqual([created.id]);
    expect("sessionId" in entries[0]).toBe(false);

    const edited = await call(
      w.srv,
      "PATCH",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
      { text: "Which session edited me?" },
    );
    expect(edited.status).toBe(200);
    expect(storedSession(created.id)).toBeString();
    await waitUntil(() => pushes().length === 2, "push on edit");
    expect(pushes()[1].entry.prompt).toBe("Which session edited me?");
    expect("sessionId" in pushes()[1].entry).toBe(false);
  });
});

describe("a simplify request (task 30915188)", () => {
  const simplify = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    call(
      w.srv,
      "POST",
      `/api/asks/${id}/simplify`,
      { rawSessionId: w.owner.rawSessionId },
      { json: {} },
    );
  const agentRead = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks/${id}`,
      w.as(w.asker.id),
    );
  const rewrite = (
    w: Awaited<ReturnType<typeof world>>,
    id: string,
    json: Record<string, unknown>,
  ) =>
    call(
      w.srv,
      "PATCH",
      `/api/agents/${w.asker.id}/asks/${id}`,
      w.as(w.asker.id),
      { json },
    );

  it("sends the agent the fixed words under a simplify note, keeps the ask open and marked for the member and the agent, and pushes the change", async () => {
    const w = await world();
    const ws = await w.srv.connectWs(w.owner.rawSessionId);
    const created = await open(w, "Merge t-1 after the CI on f00d?");
    const r = await simplify(w, created.id);
    expect(r.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).some((t) => t.includes(created.id)),
      "simplify delivered",
    );
    expect(sentTexts(w.srv, w.asker.id)).toEqual([
      `[${w.owner.username}] ${askReplyNote({ ...created, simplify: true })}${ASK_SIMPLIFY_TEXT}`,
    ]);
    const logged = w.srv.agentManager
      .getAgentLogs(w.asker.id)
      .find((e) => e.kind === "user_message")!;
    expect(logged.content).toBe(ASK_SIMPLIFY_TEXT);
    expect(logged.metadata?.ask).toEqual({
      id: created.id,
      prompt: "Merge t-1 after the CI on f00d?",
      simplify: true,
      answerId: expect.any(String),
    });

    // Still open: the agent and the member read the request.
    const read = await agentRead(w, created.id);
    expect(read.status).toBe(200);
    expect((read.body as AskClosedWire).closed).toBeUndefined();
    expect(typeof (read.body as AskAgentWire).simplifyRequestedAt).toBe(
      "number",
    );
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    const [mine] = listed.body as AskMemberWire[];
    expect([mine.id, typeof mine.simplifyRequestedAt]).toEqual([
      created.id,
      "number",
    ]);
    await waitUntil(
      () =>
        ws.messages.some((m) => {
          const msg = m as { type?: string; entry?: AskEntry };
          return (
            msg.type === "ask_upserted" &&
            msg.entry?.id === created.id &&
            typeof msg.entry.simplifyRequestedAt === "number"
          );
        }),
      "the mark is pushed to the member",
    );

    // Waiting for the rewrite: a second request sends nothing.
    const again = await simplify(w, created.id);
    expect([again.status, again.code]).toEqual([409, "simplify_pending"]);
    await sleep(50);
    expect(sentTexts(w.srv, w.asker.id)).toHaveLength(1);
  });

  it("is cleared by the agent's rewrite in place, which keeps the first prompt across two rounds; the agent cannot set either field; the history names who asked", async () => {
    const w = await world();
    const first = "Merge t-1 after the CI on f00d?";
    const created = await open(w, first);
    expect((await simplify(w, created.id)).status).toBe(204);

    // Same prompt, and the server's fields in the body: ignored, still
    // waiting.
    const same = await rewrite(w, created.id, {
      text: first,
      simplifyRequestedAt: null,
      originalPrompt: "Spoofed?",
    });
    expect(same.status).toBe(200);
    const stillPending = (await agentRead(w, created.id)).body as AskAgentWire;
    expect(typeof stillPending.simplifyRequestedAt).toBe("number");
    expect(stillPending.originalPrompt).toBeUndefined();

    const rewritten = await rewrite(w, created.id, {
      text: "Merge the fix now?",
    });
    expect(rewritten.status).toBe(200);
    const after = (await agentRead(w, created.id)).body as AskAgentWire;
    expect([
      after.prompt,
      after.originalPrompt,
      after.simplifyRequestedAt,
    ]).toEqual(["Merge the fix now?", first, undefined]);
    // The member sees the original on the card.
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect((listed.body as AskMemberWire[])[0].originalPrompt).toBe(first);

    expect((await simplify(w, created.id)).status).toBe(204);
    expect((await rewrite(w, created.id, { text: "Merge it?" })).status).toBe(
      200,
    );
    expect(
      ((await agentRead(w, created.id)).body as AskAgentWire).originalPrompt,
    ).toBe(first);

    const deleted = await call(
      w.srv,
      "DELETE",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
    );
    expect(deleted.status).toBe(204);
    const closed = (await agentRead(w, created.id)).body as AskClosedWire;
    const requests = closed.events.filter(
      (e) => e.kind === "simplify_requested",
    );
    expect(requests).toEqual([
      {
        kind: "simplify_requested",
        at: expect.any(Number),
        by: w.owner.username,
      },
      {
        kind: "simplify_requested",
        at: expect.any(Number),
        by: w.owner.username,
      },
    ]);
    expect(JSON.stringify(closed.events)).not.toContain(w.ownerId);
  });
});

describe("a simplify request withdrawn (task fc2021b7)", () => {
  const post = (
    w: Awaited<ReturnType<typeof world>>,
    id: string,
    verb: "simplify" | "simplify/undo",
  ) =>
    call(
      w.srv,
      "POST",
      `/api/asks/${id}/${verb}`,
      { rawSessionId: w.owner.rawSessionId },
      { json: {} },
    );
  const agentRead = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks/${id}`,
      w.as(w.asker.id),
    );

  it("tells the agent under a withdrawal note, clears the mark for the member and the agent, pushes it, keeps the ask open, and the history names who withdrew", async () => {
    const w = await world();
    const ws = await w.srv.connectWs(w.owner.rawSessionId);
    const created = await open(w, "Merge t-1 after the CI on f00d?");
    const none = await post(w, created.id, "simplify/undo");
    expect([none.status, none.code]).toEqual([409, "simplify_not_pending"]);
    expect((await post(w, created.id, "simplify")).status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).length === 1,
      "simplify delivered",
    );

    const r = await post(w, created.id, "simplify/undo");
    expect(r.status).toBe(204);
    await waitUntil(
      () => sentTexts(w.srv, w.asker.id).length === 2,
      "withdrawal delivered",
    );
    const note = askReplyNote({ ...created, simplifyUndone: true });
    // Its own note: not the simplify request's, a reply's or a dismiss's.
    for (const other of [
      askReplyNote({ ...created, simplify: true }),
      askReplyNote(created),
      askReplyNote({ ...created, dismissed: true }),
    ])
      expect(note).not.toBe(other);
    expect(sentTexts(w.srv, w.asker.id)[1]).toBe(
      `[${w.owner.username}] ${note}${ASK_SIMPLIFY_UNDO_TEXT}`,
    );
    const logged = w.srv.agentManager
      .getAgentLogs(w.asker.id)
      .filter((e) => e.kind === "user_message");
    expect(logged[1].content).toBe(ASK_SIMPLIFY_UNDO_TEXT);
    expect(logged[1].metadata?.ask).toEqual({
      id: created.id,
      prompt: "Merge t-1 after the CI on f00d?",
      simplifyUndone: true,
      answerId: expect.any(String),
    });

    // Open and unmarked, for the agent and the member, and pushed.
    const read = (await agentRead(w, created.id)).body as AskClosedWire;
    expect(read.closed).toBeUndefined();
    expect([
      read.prompt,
      read.simplifyRequestedAt,
      read.originalPrompt,
    ]).toEqual(["Merge t-1 after the CI on f00d?", undefined, undefined]);
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    const [mine] = listed.body as AskMemberWire[];
    expect([mine.id, mine.simplifyRequestedAt]).toEqual([
      created.id,
      undefined,
    ]);
    const marks = () =>
      ws.messages.flatMap((m) => {
        const msg = m as { type?: string; entry?: AskEntry };
        return msg.type === "ask_upserted" && msg.entry?.id === created.id
          ? [typeof msg.entry.simplifyRequestedAt]
          : [];
      });
    // The mark, then its clearing, are the last pushes of the ask.
    await waitUntil(
      () => marks().slice(-2).join() === "number,undefined",
      "the cleared mark is pushed to the member",
    );

    // Nothing left to withdraw: no second message.
    const again = await post(w, created.id, "simplify/undo");
    expect([again.status, again.code]).toEqual([409, "simplify_not_pending"]);
    await sleep(50);
    expect(sentTexts(w.srv, w.asker.id)).toHaveLength(2);

    const deleted = await call(
      w.srv,
      "DELETE",
      `/api/agents/${w.asker.id}/asks/${created.id}`,
      w.as(w.asker.id),
    );
    expect(deleted.status).toBe(204);
    const closed = (await agentRead(w, created.id)).body as AskClosedWire;
    expect(closed.events.filter((e) => e.kind.startsWith("simplify_"))).toEqual(
      [
        {
          kind: "simplify_requested",
          at: expect.any(Number),
          by: w.owner.username,
        },
        {
          kind: "simplify_withdrawn",
          at: expect.any(Number),
          by: w.owner.username,
        },
      ],
    );
    expect(JSON.stringify(closed.events)).not.toContain(w.ownerId);
  });
});
