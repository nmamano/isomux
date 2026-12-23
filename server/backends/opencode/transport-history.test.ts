// A session's history, its fork and its delete on the transport.

import { afterEach, describe, expect, it } from "bun:test";
import { setup, closeTransports } from "./transport-fixture.ts";

afterEach(closeTransports);

describe("OpenCode 2 history, fork and delete", () => {
  const user = (id: string, text: string) => ({
    id,
    time: { created: 1 },
    type: "user",
    text,
  });
  const assistant = (id: string, text: string) => ({
    id,
    time: { created: 2, completed: 3 },
    type: "assistant",
    content: [
      { type: "reasoning", text: "PRIVATE_REASONING" },
      { type: "text", text },
      {
        type: "tool",
        id: "call_1",
        name: "shell",
        state: {
          status: "completed",
          content: [{ type: "text", text: "PRIVATE_OUTPUT" }],
        },
      },
    ],
    cost: 0,
  });

  it("reads every page, takes the member's and the model's messages, and drops OpenCode's own items", async () => {
    const items: unknown[] = [
      { id: "m0", time: { created: 0 }, type: "model-switched", model: {} },
      user("u1", "hello one"),
      assistant("a1", "answer one"),
      { id: "i1", time: { created: 4 }, type: "idle", outcome: "succeeded" },
      {
        id: "s1",
        time: { created: 5 },
        type: "system",
        text: "instruction update",
      },
    ];
    // More than one page of 200.
    for (let n = 0; n < 200; n++) items.push(user(`u-${n}`, `text ${n}`));
    items.push(assistant("a-last", "last answer"));
    const h = setup({
      fake: { messages: () => items },
      transport: { sessionId: "ses_history" },
    });
    const messages = await h.transport.getSessionMessages();
    expect(messages.slice(0, 2)).toEqual([
      { uuid: "u1", role: "user", text: "hello one" },
      { uuid: "a1", role: "assistant", text: "answer one" },
    ]);
    expect(messages).toHaveLength(203);
    expect(messages.at(-1)).toEqual({
      uuid: "a-last",
      role: "assistant",
      text: "last answer",
    });
    expect(JSON.stringify(messages)).not.toContain("PRIVATE_");
    const pages = h.fake.calls("GET", /\/message$/);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].query.get("order")).toBe("asc");
    // T7: 2.1.4 refuses a cursor together with an order.
    for (const page of pages.slice(1)) {
      expect(page.query.get("cursor")).not.toBeNull();
      expect(page.query.has("order")).toBe(false);
    }
  });

  it("forks before a message, or the whole session, and returns the new session", async () => {
    const h = setup({ transport: { sessionId: "ses_parent" } });
    expect(await h.transport.forkAtMessage("u2")).toBe("ses_parent_fork");
    expect(await h.transport.forkAtMessage(null)).toBe("ses_parent_fork");
    expect(
      h.fake
        .calls("POST", /^\/api\/session\/ses_parent\/fork$/)
        .map((r) => r.body ?? {}),
    ).toEqual([{ before: "u2" }, {}]);
  });

  it("deletes its session", async () => {
    const h = setup({ transport: { sessionId: "ses_gone" } });
    await h.transport.deleteSession();
    expect(h.fake.calls("DELETE", /^\/api\/session\/ses_gone$/)).toHaveLength(
      1,
    );
  });
});
