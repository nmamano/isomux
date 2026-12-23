// Asks end to end on the real server (internal-docs/asks-design.md):
// an agent opens one through its token, only the member it is for sees and
// answers it, and the answer reaches the agent as that member's message,
// linked to the ask. FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { type TestServer } from "./harness.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";
import {
  ASK_SIMPLIFY_TEXT,
  type AskEntry,
  type AskRef,
} from "../../shared/types.ts";
import type { AskClosedWire } from "../../shared/contract-shapes.ts";
import {
  type Res,
  agentOf,
  call,
  open,
  restart,
  sentTexts,
  sleep,
  stopWorld,
  waitUntil,
  world,
} from "./asks-world-fixture.ts";

afterEach(stopWorld);

describe("the agent's own list", () => {
  it("opens one for its manager from a text/plain body, and lists, reads, edits and deletes it", async () => {
    const w = await world();
    const created = await open(w, "Pull the spend breakdown?");
    // The heredoc's last line break is not part of the prompt.
    expect(created.prompt).toBe("Pull the spend breakdown?");
    expect(created.memberUserId).toBe(w.ownerId);
    expect(created.member).toBe(w.owner.username);

    const base = `/api/agents/${w.asker.id}/asks`;
    const listed = await call(w.srv, "GET", base, w.as(w.asker.id));
    expect((listed.body as AskEntry[]).map((e) => e.id)).toEqual([created.id]);
    const edited = await call(
      w.srv,
      "PATCH",
      `${base}/${created.id}`,
      w.as(w.asker.id),
      { text: "Pull it per agent?" },
    );
    expect(edited.status).toBe(200);
    expect((edited.body as AskEntry).prompt).toBe("Pull it per agent?");
    const read = await call(
      w.srv,
      "GET",
      `${base}/${created.id}`,
      w.as(w.asker.id),
    );
    expect((read.body as AskEntry).prompt).toBe("Pull it per agent?");

    const deleted = await call(
      w.srv,
      "DELETE",
      `${base}/${created.id}`,
      w.as(w.asker.id),
    );
    expect(deleted.status).toBe(204);
    // Closed, not gone: the agent reads it with how it closed.
    const gone = await call(
      w.srv,
      "GET",
      `${base}/${created.id}`,
      w.as(w.asker.id),
    );
    expect([gone.status, (gone.body as AskClosedWire).closed?.outcome]).toEqual(
      [200, "withdrawn"],
    );
    expect((await call(w.srv, "GET", base, w.as(w.asker.id))).body).toEqual([]);
  });

  it("never lets one agent's token reach another agent's asks", async () => {
    const w = await world();
    const created = await open(w, "Mine only?");
    const theirs = `/api/agents/${w.asker.id}/asks`;
    // Through the owner's path: the guard refuses a token that is not :id.
    for (const [method, path, body] of [
      ["GET", theirs, undefined],
      ["POST", theirs, { text: "spoof" }],
      ["GET", `${theirs}/${created.id}`, undefined],
      ["PATCH", `${theirs}/${created.id}`, { text: "spoof" }],
      ["DELETE", `${theirs}/${created.id}`, undefined],
    ] as const) {
      const r = await call(w.srv, method, path, w.as(w.other.id), body);
      expect(`${method} ${r.status} ${r.code}`).toBe(`${method} 403 forbidden`);
    }
    // Through its own path with the other agent's id: not its entry.
    const own = `/api/agents/${w.other.id}/asks/${created.id}`;
    for (const [method, body] of [
      ["GET", undefined],
      ["PATCH", { text: "spoof" }],
      ["DELETE", undefined],
    ] as const) {
      const r = await call(w.srv, method, own, w.as(w.other.id), body);
      expect(`${method} ${r.status} ${r.code}`).toBe(`${method} 404 not_found`);
    }
    const listed = await call(
      w.srv,
      "GET",
      `/api/agents/${w.other.id}/asks`,
      w.as(w.other.id),
    );
    expect(listed.body).toEqual([]);
    // The entry is untouched.
    const read = await call(
      w.srv,
      "GET",
      `${theirs}/${created.id}`,
      w.as(w.asker.id),
    );
    expect((read.body as AskEntry).prompt).toBe("Mine only?");
  });

  it("refuses an empty prompt and an unknown member", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const empty = await call(w.srv, "POST", base, w.as(w.asker.id), {
      text: "  ",
    });
    expect([empty.status, empty.code]).toEqual([400, "invalid_text"]);
    const unknown = await call(
      w.srv,
      "POST",
      `${base}?member=nobody`,
      w.as(w.asker.id),
      { text: "For whom?" },
    );
    expect(unknown.code).toBe("unknown_member");
  });

  // An agent that holds one ask per item waiting for its member, such as the
  // Sign-off Scout, has a backlog of hundreds; the bound is only a sanity
  // check (task 7a1d93c4). The backlog is seeded in asks.json and reloaded,
  // so the test does not pay for hundreds of route calls.
  it("holds a backlog of 500 open asks and refuses the next one", async () => {
    const w = await world();
    const first = await open(w, "Sign off item 0?");
    const file = join(w.srv.stateRoot, "asks.json");
    const stored = JSON.parse(readFileSync(file, "utf-8")) as AskEntry[];
    expect(stored.map((e) => e.id)).toEqual([first.id]);
    const backlog = Array.from({ length: 498 }, (_, i) => ({
      ...stored[0],
      id: `${first.id}-${i + 1}`,
      prompt: `Sign off item ${i + 1}?`,
    }));
    writeFileSync(file, JSON.stringify([...stored, ...backlog]));
    const server = await restart(w);
    const base = `/api/agents/${w.asker.id}/asks`;
    const as = { bearer: getAgentTokenRaw(w.asker.id)! };
    const listed = await call(server, "GET", base, as);
    expect((listed.body as AskEntry[]).length).toBe(499);

    const last = await call(server, "POST", base, as, {
      text: "Sign off item 499?",
    });
    expect(last.status).toBe(201);
    const full = await call(server, "POST", base, as, { text: "One more?" });
    expect([full.status, full.code]).toEqual([429, "too_many_asks"]);
    const after = await call(server, "GET", base, as);
    expect((after.body as AskEntry[]).length).toBe(500);
  });
});

// The ask returns its text as `prompt`, so a JSON body takes `prompt` as an
// alias of `text`, with the same rules (task 26e78c4c).
describe("the fields of a JSON body", () => {
  const prompts = async (w: Awaited<ReturnType<typeof world>>) =>
    (
      (
        await call(
          w.srv,
          "GET",
          `/api/agents/${w.asker.id}/asks`,
          w.as(w.asker.id),
        )
      ).body as AskEntry[]
    ).map((e) => e.prompt);

  it("takes prompt in place of text on create and on edit", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const created = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { prompt: "Pull the spend breakdown?" },
    });
    expect(created.status).toBe(201);
    const id = (created.body as AskEntry).id;
    expect((created.body as AskEntry).prompt).toBe("Pull the spend breakdown?");
    const edited = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { prompt: "Pull it per agent?" } },
    );
    expect(edited.status).toBe(200);
    expect(await prompts(w)).toEqual(["Pull it per agent?"]);
  });

  it("refuses text and prompt together, also when they are equal, and changes nothing", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const both = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Same?", prompt: "Same?" },
    });
    expect([both.status, both.code]).toEqual([400, "invalid_text"]);
    expect(await prompts(w)).toEqual([]);

    const created = await open(w, "Keep me?");
    const edit = await call(
      w.srv,
      "PATCH",
      `${base}/${created.id}`,
      w.as(w.asker.id),
      { json: { text: "New text?", prompt: "New prompt?" } },
    );
    expect([edit.status, edit.code]).toEqual([400, "invalid_text"]);
    expect(await prompts(w)).toEqual(["Keep me?"]);
  });

  // An empty prompt on an edit keeps the prompt (task 5ed624d3): it is what
  // an empty text/plain body sends. A blank one is still refused.
  it("refuses an empty prompt as it refuses an empty text on create, and refuses a blank one on edit", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    for (const json of [{ prompt: "" }, { prompt: "  " }, { text: "" }, {}]) {
      const r = await call(w.srv, "POST", base, w.as(w.asker.id), { json });
      expect({ json, status: r.status, code: r.code }).toEqual({
        json,
        status: 400,
        code: "invalid_text",
      });
    }
    expect(await prompts(w)).toEqual([]);

    const created = await open(w, "Keep me?");
    for (const json of [
      { prompt: "  " },
      { text: "\n" },
      { text: "", prompt: "New?" },
      { text: "New?", prompt: "" },
    ]) {
      const r = await call(
        w.srv,
        "PATCH",
        `${base}/${created.id}`,
        w.as(w.asker.id),
        { json },
      );
      expect({ json, status: r.status, code: r.code }).toEqual({
        json,
        status: 400,
        code: "invalid_text",
      });
    }
    expect(await prompts(w)).toEqual(["Keep me?"]);
  });

  it("takes member in the body; member in the query needs the text/plain form", async () => {
    const w = await world();
    const pat = await w.srv.seedMember("Pat");
    const patId = getUserByName(pat.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    const base = `/api/agents/${w.asker.id}/asks`;

    // A query option is never merged with a JSON body, so the second
    // precedence rule a merge would need does not exist.
    const query = await call(
      w.srv,
      "POST",
      `${base}?member=${pat.username}`,
      w.as(w.asker.id),
      { json: { text: "For Pat?" } },
    );
    expect([query.status, query.code]).toEqual([422, "invalid_request"]);
    expect(await prompts(w)).toEqual([]);

    const created = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "For Pat?", member: pat.username },
    });
    expect(created.status).toBe(201);
    expect((created.body as AskEntry).memberUserId).toBe(patId);
  });
});

// An edit changes only the fields it sends (task 5ed624d3): with no prompt,
// or the empty one an empty text/plain body gives, it keeps the prompt.
describe("an edit that sends no prompt", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

  it("keeps the prompt, answers a waiting simplify request with its first change (task 1466ea8b), changes only the fields it sends, as JSON and as text/plain, and records no prompt change", async () => {
    const w = await world();
    const cwd = agentOf(w.srv, w.asker.id).cwd;
    writeFileSync(join(cwd, "before-after.png"), PNG);
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Ship it?", options: ["Yes", "No"], recommended: "Yes" },
    });
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    const simplified = await call(
      w.srv,
      "POST",
      `/api/asks/${id}/simplify`,
      { rawSessionId: w.owner.rawSessionId },
      { json: {} },
    );
    expect(simplified.status).toBe(204);
    expect(
      typeof (
        (await call(w.srv, "GET", `${base}/${id}`, w.as(w.asker.id)))
          .body as AskEntry
      ).simplifyRequestedAt,
    ).toBe("number");
    const patch = (query: string, body: { json?: unknown; text?: string }) =>
      call(w.srv, "PATCH", `${base}/${id}${query}`, w.as(w.asker.id), body);
    const shape = (e: AskEntry) => ({
      prompt: e.prompt,
      options: e.options ?? null,
      recommended: e.recommended ?? null,
      priority: e.priority ?? null,
      readFiles: e.readFiles?.map((f) => f.originalName) ?? null,
      simplifyPending: typeof e.simplifyRequestedAt === "number",
      originalPrompt: e.originalPrompt ?? null,
    });
    // The first step changes the pick: that answers the request, and with
    // the prompt kept there is no original to show.
    const kept = {
      prompt: "Ship it?",
      options: ["Yes", "No"],
      simplifyPending: false,
      originalPrompt: null,
    };

    const steps: [string, { json?: unknown; text?: string }, object][] = [
      ["", { json: { recommended: "No" } }, { recommended: "No" }],
      ["", { json: { priority: "P1" } }, { recommended: "No", priority: "P1" }],
      [
        "",
        { json: { readFiles: [join(cwd, "before-after.png")] } },
        {
          recommended: "No",
          priority: "P1",
          readFiles: ["before-after.png"],
        },
      ],
      // The text/plain form: an empty body and one field in the query.
      [
        "?recommended=Yes",
        { text: "" },
        {
          recommended: "Yes",
          priority: "P1",
          readFiles: ["before-after.png"],
        },
      ],
      [
        "",
        { json: { prompt: "" } },
        {
          recommended: "Yes",
          priority: "P1",
          readFiles: ["before-after.png"],
        },
      ],
      // Nothing sent: nothing changes.
      [
        "",
        { json: {} },
        {
          recommended: "Yes",
          priority: "P1",
          readFiles: ["before-after.png"],
        },
      ],
    ];
    for (const [query, body, fields] of steps) {
      const r = await patch(query, body);
      const read = await call(w.srv, "GET", `${base}/${id}`, w.as(w.asker.id));
      expect({
        body,
        status: r.status,
        ask: shape(read.body as AskEntry),
      }).toEqual({
        body,
        status: 200,
        ask: {
          ...kept,
          recommended: null,
          priority: null,
          readFiles: null,
          ...fields,
        },
      });
    }

    const deleted = await call(
      w.srv,
      "DELETE",
      `${base}/${id}`,
      w.as(w.asker.id),
    );
    expect(deleted.status).toBe(204);
    const closed = (await call(w.srv, "GET", `${base}/${id}`, w.as(w.asker.id)))
      .body as AskClosedWire;
    // One edited event per field change, none for the kept prompt or the
    // edits that changed nothing.
    expect(
      closed.events
        .filter((e) => e.kind === "edited")
        .map((e) => Object.keys((e as { before: object }).before)),
    ).toEqual([["recommended"], ["priority"], ["readFiles"], ["recommended"]]);
  });
});

describe("live and durable", () => {
  it("pushes a create and a close to the member's sockets only", async () => {
    const w = await world();
    // Pat reaches the agent's room, so only the ask's member keeps Pat out.
    const pat = await w.srv.seedMember("Pat");
    const patId = getUserByName(pat.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    const mine = await w.srv.connectWs(w.owner.rawSessionId);
    const second = await w.srv.connectWs(w.owner.rawSessionId);
    const theirs = await w.srv.connectWs(pat.rawSessionId);
    const created = await open(w, "Live?");
    for (const ws of [mine, second]) {
      const up = await ws.waitFor("ask_upserted");
      expect((up.entry as AskEntry).id).toBe(created.id);
    }
    await call(
      w.srv,
      "POST",
      `/api/asks/${created.id}/reply`,
      { rawSessionId: w.owner.rawSessionId },
      { json: { text: "done" } },
    );
    for (const ws of [mine, second]) {
      const removed = await ws.waitFor("ask_removed");
      expect(removed.id).toBe(created.id);
    }
    // Pat's socket is live and sees the room: the reply's chat line reaches
    // it after the create's push would have.
    await waitUntil(
      () =>
        theirs.messages.some((m) => {
          const e = (m as { type?: string; entry?: { content?: unknown } })
            .entry;
          return (
            (m as { type?: string }).type === "log_entry" &&
            e?.content === "done"
          );
        }),
      "Pat sees the reply in the chat",
    );
    expect(
      theirs.messages.some((m) =>
        String((m as { type?: string }).type).startsWith("ask_"),
      ),
    ).toBe(false);
  });

  it("keeps open asks across a restart, and drops them with their agent", async () => {
    const w = await world();
    const created = await open(w, "Still there?");
    const server = await restart(w);
    const owner = { rawSessionId: w.owner.rawSessionId };
    const after = await call(server, "GET", "/api/asks", owner);
    expect((after.body as AskEntry[]).map((e) => e.id)).toEqual([created.id]);
    await server.agentManager.kill(w.asker.id);
    const gone = await call(server, "GET", "/api/asks", owner);
    expect(gone.body).toEqual([]);
  });
});

// Task 3d7c839e (gap 5 of formal/asks): a server stop after the agent got
// an answer and before its ask closed leaves the ask's mark in asks.json.
// The boot settles each mark from the agent's chat and queue. The file a
// stop leaves is written here from a real answer: its message's answer id
// (on the chat entry), and the mark the store writes before the delivery
// (AskEntry.answering), on the asks as they were before the answer.
describe("a server stop with an answer on its way", () => {
  // MUTANTS: no boot settle (dies on A's close: the ask stays busy); a
  // settle that drops a reached mark (dies on A's second reply, which goes).
  it("the boot closes an ask whose answer the agent has, and frees one whose answer never went", async () => {
    const w = await world();
    const a = await open(w, "Ship it?");
    const b = await open(w, "Who locks up?");
    const owner = { rawSessionId: w.owner.rawSessionId };
    const file = join(w.srv.stateRoot, "asks.json");
    const beforeAnswer = JSON.parse(readFileSync(file, "utf8")) as AskEntry[];
    expect(beforeAnswer.map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
    const r = await call(w.srv, "POST", `/api/asks/${a.id}/reply`, owner, {
      json: { text: "yes, ship" },
    });
    expect(r.status).toBe(204);
    const answered = () =>
      w.srv.agentManager
        .getAgentLogs(w.asker.id)
        .filter((e) => e.kind === "user_message" && e.content === "yes, ship");
    await waitUntil(() => answered().length === 1, "the reply is in the chat");
    const answerId = (answered()[0].metadata?.ask as AskRef | undefined)
      ?.answerId;
    expect(typeof answerId).toBe("string");
    const mark = (id: string, answer: string) => ({
      id,
      at: Date.now(),
      then: {
        kind: "close",
        how: { outcome: "replied", byUserId: w.ownerId, answer },
      },
    });
    writeFileSync(
      file,
      JSON.stringify(
        beforeAnswer.map((e) =>
          e.id === a.id
            ? { ...e, answering: mark(answerId!, "yes, ship") }
            : { ...e, answering: mark("never-sent", "Kevin") },
        ),
      ),
    );
    const server = await restart(w);
    const srv = server;
    const agentRead = (id: string) =>
      call(
        srv,
        "GET",
        `/api/agents/${w.asker.id}/asks/${id}`,
        w.as(w.asker.id),
      );
    // Inside the test's 5 s, so a boot that never settles fails on the
    // close below, not on the timeout.
    const deadline = Date.now() + 2000;
    let readA = await agentRead(a.id);
    while (
      (readA.body as AskClosedWire | null)?.closed === undefined &&
      Date.now() < deadline
    ) {
      await sleep(20);
      readA = await agentRead(a.id);
    }
    expect([
      readA.status,
      (readA.body as AskClosedWire).closed?.outcome,
    ]).toEqual([200, "replied"]);
    const again = await call(srv, "POST", `/api/asks/${a.id}/reply`, owner, {
      json: { text: "yes, ship" },
    });
    const replyB = await call(srv, "POST", `/api/asks/${b.id}/reply`, owner, {
      json: { text: "Kevin" },
    });
    expect({ again: again.status, replyB: replyB.status }).toEqual({
      again: 404,
      replyB: 204,
    });
    await waitUntil(
      () =>
        srv.agentManager
          .getAgentLogs(w.asker.id)
          .some((e) => e.kind === "user_message" && e.content === "Kevin"),
      "B's reply is in the chat",
    );
    expect(
      srv.agentManager
        .getAgentLogs(w.asker.id)
        .filter((e) => e.kind === "user_message" && e.content === "yes, ship"),
    ).toHaveLength(1);
  });
});

describe("a secret request is an ask", () => {
  const VALUE = "ghp_FAKEaskrouteFAKEaskrouteFAKEaskroute0";
  const REQUEST = {
    name: "GH_TOKEN",
    hosts: ["api.github.com"],
    reason: "To open the pull request.",
  };

  async function request(
    srv: TestServer,
    agentId: string,
    body: Record<string, unknown> = REQUEST,
  ): Promise<string> {
    const r = await call(
      srv,
      "POST",
      `/api/agents/${agentId}/secret-requests`,
      { bearer: getAgentTokenRaw(agentId)! },
      { json: body },
    );
    expect(r.status).toBe(200);
    return (r.body as { requestId: string }).requestId;
  }

  const save = (
    srv: TestServer,
    agentId: string,
    requestId: string,
    rawSessionId: string,
  ) =>
    call(
      srv,
      "POST",
      `/api/agents/${agentId}/secret-requests/${requestId}/save`,
      { rawSessionId },
      { json: { value: VALUE } },
    );

  it("waits in the manager's asks; a reply, a dismiss and the agent's edit are refused, and a save closes it", async () => {
    const w = await world();
    const ws = await w.srv.connectWs(w.owner.rawSessionId);
    // A request takes no link and no options: the route refuses either key
    // rather than drop it, and opens nothing.
    for (const extra of [
      { link: "/integrations/secrets" },
      { options: ["Save", "Decline"] },
    ]) {
      const r = await call(
        w.srv,
        "POST",
        `/api/agents/${w.asker.id}/secret-requests`,
        w.as(w.asker.id),
        { json: { ...REQUEST, ...extra } },
      );
      expect({ extra, code: r.code }).toEqual({
        extra,
        code: "invalid_request",
      });
    }
    const requestId = await request(w.srv, w.asker.id);
    const owner = { rawSessionId: w.owner.rawSessionId };
    const listed = await call(w.srv, "GET", "/api/asks", owner);
    expect(listed.body).toHaveLength(1);
    const [entry] = listed.body as AskEntry[];
    expect(entry.secret?.requestId).toBe(requestId);
    expect(entry.prompt).toBe(REQUEST.reason);
    const up = await ws.waitFor("ask_upserted");
    expect((up.entry as AskEntry).id).toBe(entry.id);
    // The agent sees its request among its asks.
    const own = await call(
      w.srv,
      "GET",
      `/api/agents/${w.asker.id}/asks`,
      w.as(w.asker.id),
    );
    expect(own.body).toMatchObject([
      { id: entry.id, member: w.owner.username },
    ]);
    // A reply would carry what the member typed to the chat: refused, and
    // the request stays open.
    for (const [verb, json] of [
      ["reply", { text: VALUE }],
      ["dismiss", {}],
      ["simplify", {}],
      ["simplify/undo", {}],
      // Task 1466ea8b: a rewrite or a postpone would carry typed words too.
      ["rewrite", { text: VALUE }],
      ["postpone", { text: VALUE }],
    ] as const) {
      const r = await call(
        w.srv,
        "POST",
        `/api/asks/${entry.id}/${verb}`,
        owner,
        { json },
      );
      expect(`${verb} ${r.status} ${r.code}`).toBe(
        `${verb} 409 secret_request`,
      );
      expect(JSON.stringify(r.body)).not.toContain(VALUE);
    }
    expect(
      sentTexts(w.srv, w.asker.id).some((t) => t.includes(ASK_SIMPLIFY_TEXT)),
    ).toBe(false);
    const edit = await call(
      w.srv,
      "PATCH",
      `/api/agents/${w.asker.id}/asks/${entry.id}`,
      w.as(w.asker.id),
      { text: "Another reason" },
    );
    expect(`${edit.status} ${edit.code}`).toBe("409 secret_request");
    // An edit with no prompt is refused as a secret request too, not as a
    // missing prompt.
    const bare = await call(
      w.srv,
      "PATCH",
      `/api/agents/${w.asker.id}/asks/${entry.id}`,
      w.as(w.asker.id),
      { json: {} },
    );
    expect(`${bare.status} ${bare.code}`).toBe("409 secret_request");
    expect(sentTexts(w.srv, w.asker.id).some((t) => t.includes(VALUE))).toBe(
      false,
    );

    const saved = await save(
      w.srv,
      w.asker.id,
      requestId,
      w.owner.rawSessionId,
    );
    expect(saved.status).toBe(200);
    expect((await ws.waitFor("ask_removed")).id).toBe(entry.id);
    expect((await call(w.srv, "GET", "/api/asks", owner)).body).toEqual([]);
    // No log entry and no frame to the member holds the value.
    expect(
      JSON.stringify(w.srv.agentManager.getAgentLogs(w.asker.id)),
    ).not.toContain(VALUE);
    expect(JSON.stringify(ws.messages)).not.toContain(VALUE);
  });

  it("an office request goes to every owner who can reach the room, not to the agent's manager; the agent's delete withdraws one", async () => {
    const w = await world();
    const pat = await w.srv.seedMember("Pat");
    const patId = getUserByName(pat.username)!.id;
    expect(updateUserById(patId, { allowedRooms: [w.room.id] })).toBeTruthy();
    // Pat manages this agent.
    const info = await w.srv.agentManager.spawn(
      "Pats",
      w.srv.workDir,
      "default",
      undefined,
      undefined,
      w.room.id,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      patId,
    );
    const agentId = info!.id;
    const personal = await request(w.srv, agentId);
    const office = await request(w.srv, agentId, {
      ...REQUEST,
      name: "OFFICE_TOKEN",
      scope: "office",
    });
    const ids = async (rawSessionId: string) =>
      (
        (await call(w.srv, "GET", "/api/asks", { rawSessionId }))
          .body as AskEntry[]
      ).map((e) => e.secret?.requestId);
    expect(await ids(pat.rawSessionId)).toEqual([personal]);
    expect(await ids(w.owner.rawSessionId)).toEqual([office]);
    // The agent reads no member on the office request.
    const own = await call(w.srv, "GET", `/api/agents/${agentId}/asks`, {
      bearer: getAgentTokenRaw(agentId)!,
    });
    expect(
      (own.body as (AskEntry & { member: string | null })[]).map((e) => [
        e.secret?.requestId,
        e.member,
      ]),
    ).toEqual([
      [personal, pat.username],
      [office, null],
    ]);
    const outcome = async (r: Promise<Res>) => {
      const { status, code } = await r;
      return `${status} ${code}`;
    };
    expect(await outcome(save(w.srv, agentId, office, pat.rawSessionId))).toBe(
      "403 forbidden",
    );
    expect(
      await outcome(save(w.srv, agentId, personal, w.owner.rawSessionId)),
    ).toBe("403 forbidden");
    expect(
      await outcome(save(w.srv, agentId, office, w.owner.rawSessionId)),
    ).toBe("200 undefined");
    expect(await ids(w.owner.rawSessionId)).toEqual([]);
    // The agent's delete withdraws a secret request: a later save finds
    // nothing.
    const [left] = (
      await call(w.srv, "GET", `/api/agents/${agentId}/asks`, {
        bearer: getAgentTokenRaw(agentId)!,
      })
    ).body as AskEntry[];
    expect(left.secret?.requestId).toBe(personal);
    const deleted = await call(
      w.srv,
      "DELETE",
      `/api/agents/${agentId}/asks/${left.id}`,
      { bearer: getAgentTokenRaw(agentId)! },
    );
    expect(deleted.status).toBe(204);
    expect(
      await outcome(save(w.srv, agentId, personal, pat.rawSessionId)),
    ).toBe("404 not_found");
  });

  it("survives a restart: the member saves after it, and the agent is told", async () => {
    const w = await world();
    const requestId = await request(w.srv, w.asker.id);
    const server = await restart(w);
    const after = await call(server, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect((after.body as AskEntry[]).map((e) => e.secret?.requestId)).toEqual([
      requestId,
    ]);
    const saved = await save(
      server,
      w.asker.id,
      requestId,
      w.owner.rawSessionId,
    );
    expect(saved.status).toBe(200);
    // The restored agent wakes for the confirmation: it names the secret,
    // never its value.
    const srv = server;
    await waitUntil(
      () => sentTexts(srv, w.asker.id).some((t) => t.includes(REQUEST.name)),
      "the agent is told",
    );
    expect(sentTexts(srv, w.asker.id).some((t) => t.includes(VALUE))).toBe(
      false,
    );
  });
});
