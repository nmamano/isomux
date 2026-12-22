// The paged history of a Codex thread, and the fork of an edited message. The
// tests drive the real session or backend; the fake transport is in
// test-support/codex-session-fixture.ts.

import { describe, expect, it } from "bun:test";
import { expectRejection } from "../../test-support/expect-rejection.ts";
import { forkThreadBeforeItem, readThreadTurns } from "./thread-history.ts";

describe("Codex paged thread history", () => {
  it("uses explicit ascending pages and joins items across a page boundary", async () => {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        const cursor = (params as { cursor?: string | null })?.cursor ?? null;
        if (method === "thread/turns/list") {
          return (
            cursor === null
              ? { data: [{ id: "t1" }, { id: "t2" }], nextCursor: null }
              : { data: [], nextCursor: null }
          ) as T;
        }
        return (
          cursor === null
            ? {
                data: [{ turnId: "t1", item: { id: "i1" } }],
                nextCursor: "items-2",
              }
            : {
                data: [
                  { turnId: "t1", item: { id: "i2" } },
                  { turnId: "t2", item: { id: "i3" } },
                ],
                nextCursor: null,
              }
        ) as T;
      },
    };
    expect(await readThreadTurns(client, "thread-1")).toEqual([
      { id: "t1", items: [{ id: "i1" }, { id: "i2" }] },
      { id: "t2", items: [{ id: "i3" }] },
    ]);
    for (const request of requests) {
      expect(request.params).toMatchObject({ sortDirection: "asc" });
    }
    expect(requests.some((request) => request.method === "thread/read")).toBe(
      false,
    );
  });

  // Without the check a repeated cursor costs THREAD_HISTORY_PAGE_CAP list
  // calls before the cap error; with it, one.
  it("rejects a repeated pagination cursor", async () => {
    const client = {
      async request<T>(method: string): Promise<T> {
        return {
          data: method === "thread/turns/list" ? [{ id: "t1" }] : [],
          nextCursor: "same",
        } as T;
      },
    };
    await expectRejection(
      readThreadTurns(client, "thread-1"),
      /repeated cursor/,
    );
  });

  it("falls back to inline turn items when the thread has legacy history", async () => {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        if (method === "thread/items/list") {
          throw Object.assign(new Error("thread/items/list is not supported"), {
            code: -32601,
          });
        }
        const view = (params as { itemsView?: string }).itemsView;
        return {
          data: [
            {
              id: "t1",
              items: view === "full" ? [{ id: "i1" }, { id: "i2" }] : [],
            },
          ],
          nextCursor: null,
        } as T;
      },
    };
    expect(await readThreadTurns(client, "legacy-thread")).toEqual([
      { id: "t1", items: [{ id: "i1" }, { id: "i2" }] },
    ]);
    expect(
      requests
        .filter((r) => r.method === "thread/turns/list")
        .map((r) => (r.params as { itemsView?: string }).itemsView),
    ).toEqual(["notLoaded", "full"]);
  });

  it("does not fall back on other item-list errors", async () => {
    const client = {
      async request<T>(method: string): Promise<T> {
        if (method === "thread/items/list") {
          throw Object.assign(new Error("boom"), { code: -32000 });
        }
        return { data: [{ id: "t1" }], nextCursor: null } as T;
      },
    };
    await expectRejection(readThreadTurns(client, "thread-1"), /boom/);
  });
});

describe("Codex edit fork", () => {
  function historyClient() {
    const requests: Array<{ method: string; params?: unknown }> = [];
    const client = {
      async request<T>(method: string, params?: unknown): Promise<T> {
        requests.push({ method, params });
        if (method === "thread/turns/list")
          return {
            data: [{ id: "turn-1" }, { id: "turn-2" }],
            nextCursor: null,
          } as T;
        if (method === "thread/items/list")
          return {
            data: [
              { turnId: "turn-1", item: { id: "user-1" } },
              { turnId: "turn-2", item: { id: "user-2" } },
            ],
            nextCursor: null,
          } as T;
        if (method === "thread/fork") return { thread: { id: "child" } } as T;
        throw new Error(`unexpected ${method}`);
      },
    };
    return { client, requests };
  }

  it("forks before the turn that holds the edited message, with no rollback", async () => {
    const { client, requests } = historyClient();
    expect(await forkThreadBeforeItem(client, "parent", "user-2")).toBe(
      "child",
    );
    const fork = requests.find((r) => r.method === "thread/fork");
    expect(fork?.params).toMatchObject({
      threadId: "parent",
      beforeTurnId: "turn-2",
    });
    // Codex 0.160 removed thread/rollback.
    expect(requests.map((r) => r.method)).not.toContain("thread/rollback");
  });

  it("forks the whole history when the message never reached the thread", async () => {
    const { client, requests } = historyClient();
    expect(await forkThreadBeforeItem(client, "parent", null)).toBe("child");
    expect(requests.map((r) => r.method)).toEqual(["thread/fork"]);
    expect(requests[0].params).not.toHaveProperty("beforeTurnId");
  });

  it("refuses to fork when the message is not in the thread", async () => {
    const { client, requests } = historyClient();
    await expectRejection(
      forkThreadBeforeItem(client, "parent", "user-9"),
      /not found/,
    );
    expect(requests.map((r) => r.method)).not.toContain("thread/fork");
  });
});
