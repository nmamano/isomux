// An ask's options and its priority, end to end on the real server.
// FakeBackend only.

import { describe, it, expect, afterEach } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { type AskEntry } from "../../shared/types.ts";
import { call, open, restart, stopWorld, world } from "./asks-world-fixture.ts";

afterEach(stopWorld);

describe("options the member can tap", () => {
  const stored = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    (
      JSON.parse(
        readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
      ) as AskEntry[]
    ).find((e) => e.id === id);

  it("takes options on create and edit, trimmed, keeps them when an edit omits them, and removes them", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    // One option= each, in order, percent-encoded like any query value.
    const made = await call(
      w.srv,
      "POST",
      `${base}?option=${encodeURIComponent(" Jim ")}&option=Dwight&option=${encodeURIComponent("Both, a duet")}`,
      w.as(w.asker.id),
      { text: "Who gives the toast?\n" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    expect((made.body as AskEntry).options).toEqual([
      "Jim",
      "Dwight",
      "Both, a duet",
    ]);
    expect(stored(w, id)?.options).toEqual(["Jim", "Dwight", "Both, a duet"]);

    // An edit without options keeps them; a link change leaves them alone.
    const kept = await call(
      w.srv,
      "PATCH",
      `${base}/${id}?link=/tasks`,
      w.as(w.asker.id),
      { text: "Who gives the toast, then?" },
    );
    expect(kept.status).toBe(200);
    expect((kept.body as AskEntry).options).toEqual([
      "Jim",
      "Dwight",
      "Both, a duet",
    ]);

    // A JSON edit replaces them.
    const replaced = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { text: "Toast?", options: ["Pam", "Oscar"] } },
    );
    expect((replaced.body as AskEntry).options).toEqual(["Pam", "Oscar"]);
    expect(stored(w, id)?.options).toEqual(["Pam", "Oscar"]);

    // A lone option= removes the key, from the answer and the file.
    const cleared = await call(
      w.srv,
      "PATCH",
      `${base}/${id}?option=`,
      w.as(w.asker.id),
      { text: "Toast now?" },
    );
    expect(cleared.status).toBe(200);
    expect("options" in (cleared.body as object)).toBe(false);
    expect(stored(w, id)).toBeDefined();
    expect("options" in stored(w, id)!).toBe(false);

    // JSON options: [] removes them too.
    await call(w.srv, "PATCH", `${base}/${id}`, w.as(w.asker.id), {
      json: { text: "Toast?", options: ["Pam", "Oscar"] },
    });
    const emptied = await call(
      w.srv,
      "PATCH",
      `${base}/${id}`,
      w.as(w.asker.id),
      { json: { text: "Toast?", options: [] } },
    );
    expect(emptied.status).toBe(200);
    expect("options" in (emptied.body as object)).toBe(false);
    expect("options" in stored(w, id)!).toBe(false);

    // A JSON create carries them, and the member's list shows them.
    const json = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Ship it?", options: ["Yes", "No"] },
    });
    expect(json.status).toBe(201);
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, e.options ?? null]),
    ).toEqual([
      ["Toast?", null],
      ["Ship it?", ["Yes", "No"]],
    ]);
  });

  it("refuses options that break a rule, on create and on edit, and changes nothing", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const created = await open(w, "Which one?");
    // The rules' own table is checkOptions' in server/asks-changes.test.ts;
    // these prove both routes run it, and that null on an edit is not a removal.
    const bad: unknown[] = [["Same", " Same"], "A, B", null];
    for (const options of bad) {
      const label = JSON.stringify(options);
      const post = await call(w.srv, "POST", base, w.as(w.asker.id), {
        json: { text: "Which?", options },
      });
      expect(`${label} ${post.status} ${post.code}`).toBe(
        `${label} 422 invalid_options`,
      );
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${created.id}`,
        w.as(w.asker.id),
        { json: { text: "Which?", options } },
      );
      expect(`${label} ${patch.status} ${patch.code}`).toBe(
        `${label} 422 invalid_options`,
      );
    }
    // A create has nothing to remove: an empty list is too few.
    for (const [path, body] of [
      [`${base}?option=`, { text: "Which?" }],
      [base, { json: { text: "Which?", options: [] } }],
      [`${base}?option=A&option=`, { text: "Which?" }],
    ] as const) {
      const post = await call(w.srv, "POST", path, w.as(w.asker.id), body);
      expect(`${path} ${post.status} ${post.code}`).toBe(
        `${path} 422 invalid_options`,
      );
    }
    const listed = await call(w.srv, "GET", base, w.as(w.asker.id));
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, e.options ?? null]),
    ).toEqual([["Which one?", null]]);
  });

  // A step the member must do, then tell the agent (task d05f2968).
  it("takes a single option on create and on edit, as text/plain and as JSON, with it recommended", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const plain = await call(
      w.srv,
      "POST",
      `${base}?option=Done&recommended=Done`,
      w.as(w.asker.id),
      { text: "Reload the extension?" },
    );
    expect(plain.status).toBe(201);
    const plainId = (plain.body as AskEntry).id;
    expect([
      stored(w, plainId)?.options,
      stored(w, plainId)?.recommended,
    ]).toEqual([["Done"], "Done"]);
    const json = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Click Allow?", options: [" Done "] },
    });
    expect(json.status).toBe(201);
    expect(stored(w, (json.body as AskEntry).id)?.options).toEqual(["Done"]);
    // An ask with two options goes down to one on edit.
    const two = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Run it?", options: ["Ran it", "Skip"] },
    });
    const twoId = (two.body as AskEntry).id;
    const patch = await call(
      w.srv,
      "PATCH",
      `${base}/${twoId}`,
      w.as(w.asker.id),
      { json: { options: ["Ran it"] } },
    );
    expect(patch.status).toBe(200);
    expect(stored(w, twoId)?.options).toEqual(["Ran it"]);
  });

  it("takes as many options as a triage needs, at full length, from one option= each", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    // Ten distinct options of the full 80 characters each.
    const ten = Array.from({ length: 10 }, (_, i) => `${i} ${"x".repeat(78)}`);
    const query = (options: string[]) =>
      options.map((o) => `option=${encodeURIComponent(o)}`).join("&");
    const made = await call(
      w.srv,
      "POST",
      `${base}?${query(ten)}&recommended=${encodeURIComponent(ten[9])}`,
      w.as(w.asker.id),
      { text: "Which one?" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    expect(stored(w, id)?.options).toEqual(ten);
    expect(stored(w, id)?.recommended).toBe(ten[9]);
    // One more is refused, on create and on edit, and the ask keeps its ten.
    const eleven = [...ten, "one more"];
    const post = await call(
      w.srv,
      "POST",
      `${base}?${query(eleven)}`,
      w.as(w.asker.id),
      {
        text: "Which?",
      },
    );
    expect(`${post.status} ${post.code}`).toBe("422 invalid_options");
    const patch = await call(
      w.srv,
      "PATCH",
      `${base}/${id}?${query(eleven)}`,
      w.as(w.asker.id),
      { text: "Which?" },
    );
    expect(`${patch.status} ${patch.code}`).toBe("422 invalid_options");
    const listed = await call(w.srv, "GET", base, w.as(w.asker.id));
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, e.options ?? null]),
    ).toEqual([["Which one?", ten]]);
  });

  // The mark as the agent, the member's list and the file see it (the push
  // carries the stored entry).
  const mark = (e: unknown) => (e as AskEntry | undefined)?.recommended ?? null;

  it("marks one option as recommended on create and edit, and the mark goes with the options", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const agent = w.as(w.asker.id);
    // Text/plain: recommended= names an option, trimmed like one.
    const made = await call(
      w.srv,
      "POST",
      `${base}?option=Yes&option=No&recommended=${encodeURIComponent(" No ")}`,
      agent,
      { text: "Keep the verifier rule?\n" },
    );
    expect([made.status, made.code]).toEqual([201, undefined]);
    const id = (made.body as AskEntry).id;
    expect(mark(made.body)).toBe("No");
    expect(mark(stored(w, id))).toBe("No");
    const listed = await call(w.srv, "GET", "/api/asks", {
      rawSessionId: w.owner.rawSessionId,
    });
    expect((listed.body as AskEntry[]).map(mark)).toEqual(["No"]);

    const edit = async (
      query: string,
      body: { json?: unknown; text?: string },
    ) => {
      const r = await call(
        w.srv,
        "PATCH",
        `${base}/${id}${query}`,
        agent,
        body,
      );
      expect(`${query} ${r.status}`).toBe(`${query} 200`);
      expect(mark(r.body)).toBe(mark(stored(w, id)));
      return r.body as AskEntry;
    };
    // Neither sent: kept.
    expect(mark(await edit("", { text: "Keep it?" }))).toBe("No");
    // Kept options, a new mark among them.
    expect(mark(await edit("?recommended=Yes", { text: "Keep it?" }))).toBe(
      "Yes",
    );
    // New options with their own mark.
    const renamed = await edit("", {
      json: {
        text: "Keep it?",
        options: ["Keep", "Drop"],
        recommended: "Drop",
      },
    });
    expect([renamed.options, mark(renamed)]).toEqual([
      ["Keep", "Drop"],
      "Drop",
    ]);
    // New options without a mark clear it, even when the old one is among them.
    const unmarked = await edit("", {
      json: { text: "Keep it?", options: ["Keep", "Drop"] },
    });
    expect([unmarked.options, mark(unmarked)]).toEqual([
      ["Keep", "Drop"],
      null,
    ]);
    // A JSON mark on kept options, then recommended= removes it.
    expect(
      mark(await edit("", { json: { text: "Keep it?", recommended: "Keep" } })),
    ).toBe("Keep");
    // recommended= sent alone, with no prompt and no options, removes only
    // the mark (task 2f7ffc7b): as JSON, and as text/plain with an empty body.
    const fields = (e: unknown) => {
      const a = e as AskEntry | undefined;
      return [a?.prompt, a?.options, mark(a)];
    };
    const onlyMark = [
      ["Keep it?", ["Keep", "Drop"], null],
      ["Keep it?", ["Keep", "Drop"], null],
    ];
    const jsonAlone = await edit("", { json: { recommended: "" } });
    expect([fields(jsonAlone), fields(stored(w, id))]).toEqual(onlyMark);
    expect(mark(await edit("", { json: { recommended: "Keep" } }))).toBe(
      "Keep",
    );
    const textAlone = await edit("?recommended=", { text: "" });
    expect([fields(textAlone), fields(stored(w, id))]).toEqual(onlyMark);
    expect(mark(await edit("", { json: { recommended: "Keep" } }))).toBe(
      "Keep",
    );
    const cleared = await edit("?recommended=", { text: "Keep it?" });
    expect([cleared.options, mark(cleared)]).toEqual([["Keep", "Drop"], null]);
    // Removing the options removes the mark with them.
    await edit("?recommended=Keep", { text: "Keep it?" });
    const bare = await edit("?option=", { text: "Keep it?" });
    expect(["options" in bare, mark(bare)]).toEqual([false, null]);

    // A JSON create carries a mark too.
    const json = await call(w.srv, "POST", base, agent, {
      json: { text: "Ship it?", options: ["Yes", "No"], recommended: "Yes" },
    });
    expect(json.status).toBe(201);
    expect(mark(stored(w, (json.body as AskEntry).id))).toBe("Yes");
  });

  it("refuses a mark that is not one of the options, on create and on edit, and changes nothing", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const agent = w.as(w.asker.id);
    const plain = await open(w, "Which one?");
    const marked = await call(w.srv, "POST", base, agent, {
      json: { text: "Which?", options: ["A", "B"], recommended: "A" },
    });
    expect(marked.status).toBe(201);
    const markedId = (marked.body as AskEntry).id;
    const refused = async (
      method: string,
      path: string,
      body: { json?: unknown; text?: string },
    ) => {
      const label = `${method} ${path} ${JSON.stringify(body)}`;
      const r = await call(w.srv, method, path, agent, body);
      expect(`${label} ${r.status} ${r.code}`).toBe(
        `${label} 422 invalid_options`,
      );
    };
    // Create.
    for (const recommended of ["C", "", "a", 1, null])
      await refused("POST", base, {
        json: { text: "Which?", options: ["A", "B"], recommended },
      });
    await refused("POST", base, { json: { text: "Which?", recommended: "A" } });
    await refused("POST", `${base}?recommended=A`, { text: "Which?" });
    await refused("POST", `${base}?option=A&option=B&recommended=C`, {
      text: "Which?",
    });
    // Edit: not among the kept options, the new options, or no options.
    const at = `${base}/${markedId}`;
    await refused("PATCH", at, { json: { text: "Which?", recommended: "C" } });
    await refused("PATCH", `${at}?recommended=C`, { text: "Which?" });
    await refused("PATCH", at, {
      json: { text: "Which?", options: ["C", "D"], recommended: "A" },
    });
    await refused("PATCH", at, {
      json: { text: "Which?", options: [], recommended: "A" },
    });
    await refused("PATCH", `${at}?option=&recommended=A`, { text: "Which?" });
    await refused("PATCH", `${base}/${plain.id}?recommended=A`, {
      text: "Which?",
    });
    // Nothing changed: the agent's list and the file.
    const listed = await call(w.srv, "GET", base, agent);
    expect(
      (listed.body as AskEntry[]).map((e) => [
        e.prompt,
        e.options ?? null,
        mark(e),
      ]),
    ).toEqual([
      ["Which one?", null, null],
      ["Which?", ["A", "B"], "A"],
    ]);
    expect(mark(stored(w, markedId))).toBe("A");
    expect(mark(stored(w, plain.id))).toBe(null);
  });
});

// An ask's optional priority (task 995fc76a): the board's P0-P4 scale, so a
// member can sort and filter the Inbox by it. Absent on an ask that has none.
describe("a priority", () => {
  const stored = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    (
      JSON.parse(
        readFileSync(join(w.srv.stateRoot, "asks.json"), "utf-8"),
      ) as AskEntry[]
    ).find((e) => e.id === id);
  const priorityOf = (entry: unknown) =>
    entry && typeof entry === "object" && "priority" in entry
      ? (entry as AskEntry).priority
      : "absent";

  it("takes a priority on create and edit, keeps it when an edit omits it, removes it, and keeps it across a restart", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(
      w.srv,
      "POST",
      `${base}?priority=P1`,
      w.as(w.asker.id),
      { text: "Ship the beta?\n" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    expect(priorityOf(made.body)).toBe("P1");
    expect(priorityOf(stored(w, id))).toBe("P1");

    // An edit without a priority keeps it.
    const kept = await call(w.srv, "PATCH", `${base}/${id}`, w.as(w.asker.id), {
      text: "Ship the beta today?",
    });
    expect(kept.status).toBe(200);
    expect(priorityOf(kept.body)).toBe("P1");

    // Each removal form, each after a value that replaced the last one. The
    // key goes from the answer and the file, never as null or "".
    const removals: Array<[string, { json?: unknown; text?: string }]> = [
      ["?priority=", { text: "Ship it?" }],
      ["", { json: { text: "Ship it?", priority: null } }],
      ["", { json: { text: "Ship it?", priority: "" } }],
    ];
    for (const [i, [query, body]] of removals.entries()) {
      const level = `P${i * 2}`;
      const set = await call(
        w.srv,
        "PATCH",
        `${base}/${id}`,
        w.as(w.asker.id),
        { json: { text: "Ship it?", priority: level } },
      );
      expect(`${i} ${set.status} ${priorityOf(set.body)}`).toBe(
        `${i} 200 ${level}`,
      );
      expect(priorityOf(stored(w, id))).toBe(level);
      const cleared = await call(
        w.srv,
        "PATCH",
        `${base}/${id}${query}`,
        w.as(w.asker.id),
        body,
      );
      expect(`${i} ${cleared.status} ${priorityOf(cleared.body)}`).toBe(
        `${i} 200 absent`,
      );
      expect(stored(w, id)).toBeDefined();
      expect(priorityOf(stored(w, id))).toBe("absent");
    }

    // A JSON create carries one, and the agent's read and the member's list
    // show it.
    const json = await call(w.srv, "POST", base, w.as(w.asker.id), {
      json: { text: "Rename the repo?", priority: "P4" },
    });
    expect(json.status).toBe(201);
    const jsonId = (json.body as AskEntry).id;
    const read = await call(
      w.srv,
      "GET",
      `${base}/${jsonId}`,
      w.as(w.asker.id),
    );
    expect(priorityOf(read.body)).toBe("P4");
    const owner = { rawSessionId: w.owner.rawSessionId };
    const listed = await call(w.srv, "GET", "/api/asks", owner);
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, priorityOf(e)]),
    ).toEqual([
      ["Ship it?", "absent"],
      ["Rename the repo?", "P4"],
    ]);

    const server = await restart(w);
    const after = await call(server, "GET", "/api/asks", owner);
    expect(
      (after.body as AskEntry[]).map((e) => [e.prompt, priorityOf(e)]),
    ).toEqual([
      ["Ship it?", "absent"],
      ["Rename the repo?", "P4"],
    ]);
  });

  it("refuses a priority that is not P0 to P4, on create and on edit, and changes nothing", async () => {
    const w = await world();
    const base = `/api/agents/${w.asker.id}/asks`;
    const made = await call(
      w.srv,
      "POST",
      `${base}?priority=P2`,
      w.as(w.asker.id),
      { text: "Keep me?" },
    );
    expect(made.status).toBe(201);
    const id = (made.body as AskEntry).id;
    // The query form, also empty on a create (an edit reads it as removal).
    for (const level of ["P5", "p1", "P", "high"]) {
      const post = await call(
        w.srv,
        "POST",
        `${base}?priority=${encodeURIComponent(level)}`,
        w.as(w.asker.id),
        { text: "Which?" },
      );
      expect(`${level} ${post.status} ${post.code}`).toBe(
        `${level} 422 invalid_priority`,
      );
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${id}?priority=${encodeURIComponent(level)}`,
        w.as(w.asker.id),
        { text: "Changed?" },
      );
      expect(`${level} ${patch.status} ${patch.code}`).toBe(
        `${level} 422 invalid_priority`,
      );
    }
    const emptyPost = await call(
      w.srv,
      "POST",
      `${base}?priority=`,
      w.as(w.asker.id),
      { text: "Which?" },
    );
    expect(`${emptyPost.status} ${emptyPost.code}`).toBe(
      "422 invalid_priority",
    );
    // The JSON form: not a level, or not a string; null and "" on a create.
    for (const level of [1, true, ["P1"], "P9", null, ""]) {
      const post = await call(w.srv, "POST", base, w.as(w.asker.id), {
        json: { text: "Which?", priority: level },
      });
      expect(`${JSON.stringify(level)} ${post.status} ${post.code}`).toBe(
        `${JSON.stringify(level)} 422 invalid_priority`,
      );
    }
    for (const level of [1, true, ["P1"], "P9"]) {
      const patch = await call(
        w.srv,
        "PATCH",
        `${base}/${id}`,
        w.as(w.asker.id),
        { json: { text: "Changed?", priority: level } },
      );
      expect(`${JSON.stringify(level)} ${patch.status} ${patch.code}`).toBe(
        `${JSON.stringify(level)} 422 invalid_priority`,
      );
    }
    const listed = await call(w.srv, "GET", base, w.as(w.asker.id));
    expect(
      (listed.body as AskEntry[]).map((e) => [e.prompt, priorityOf(e)]),
    ).toEqual([["Keep me?", "P2"]]);
    expect(priorityOf(stored(w, id))).toBe("P2");
  });
});
