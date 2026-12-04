// Route rules: a chat is one row, an agent must be the member's, and a route
// is never created from a string that is not a chat id.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createTelegramRoutes, type TelegramRoutesDeps } from "./routes.ts";
import { readRoutes } from "./store.ts";

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-telegram-routes-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const AGENTS: Record<
  string,
  { userId: string; access: "office" | "chat"; name: string }
> = {
  "agent-1": { userId: "u1", access: "office", name: "Rowan" },
  "agent-2": { userId: "u2", access: "office", name: "Other" },
  "agent-3": { userId: "u1", access: "chat", name: "Chat only" },
};

function harness() {
  const stateRoot = root();
  let seq = 0;
  const changes: string[] = [];
  const deps: TelegramRoutesDeps = {
    stateRoot,
    now: () => 1_000,
    newId: () => `r${++seq}`,
    agent: (id) => AGENTS[id] ?? null,
    isOfficeOwner: (id) => id === "u1",
    membersWithBots: () => ["u1", "u2"],
    onChange: (id) => changes.push(id),
  };
  return { routes: createTelegramRoutes(deps), stateRoot, changes };
}

describe("createTelegramRoutes", () => {
  test("adds a chat, and refuses the same chat twice", () => {
    const { routes, stateRoot } = harness();
    const first = routes.create("u1", {
      chat: "783915467",
      name: "Dmitri",
      agentId: "agent-1",
    });
    expect(first.ok).toBe(true);
    const again = routes.create("u1", {
      chat: "783915467",
      name: "Dmitri again",
      agentId: "agent-1",
    });
    expect(again).toEqual({
      ok: false,
      status: 409,
      error: "that chat already has a route",
    });
    expect(readRoutes(stateRoot, "u1")).toHaveLength(1);
  });

  test("refuses a chat id that is not one", () => {
    const { routes } = harness();
    const bad = routes.create("u1", {
      chat: "https://t.me/x",
      name: "x",
      agentId: "agent-1",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);
  });

  test("another member's agent is refused, and an office owner may reach it", () => {
    const { routes } = harness();
    const strangers = routes.create("u2", {
      chat: "1",
      name: "theirs",
      agentId: "agent-1",
    });
    expect(strangers.ok).toBe(false); // agent-1 belongs to u1, u2 is no owner
    const owners = routes.create("u1", {
      chat: "2",
      name: "mine",
      agentId: "agent-1",
    });
    expect(owners.ok).toBe(true);
  });

  test("a stopped agent cannot be a route", () => {
    const { routes } = harness();
    const result = routes.create("u1", {
      chat: "3",
      name: "stopped",
      agentId: "agent-3",
    });
    expect(result.ok).toBe(false);
  });

  test("update moves the agent, remove takes the row away", () => {
    const { routes } = harness();
    const created = routes.create("u1", {
      chat: "4",
      name: "four",
      agentId: "agent-1",
    });
    if (!created.ok) throw new Error("create failed");
    const updated = routes.update("u1", created.route.id, { name: "four!" });
    expect(updated.ok).toBe(true);
    expect(routes.forChat("u1", "4")?.name).toBe("four!");
    expect(routes.remove("u1", created.route.id)).toBe(true);
    expect(routes.forChat("u1", "4")).toBeNull();
  });

  test("a reply finds its member by route id", () => {
    const { routes } = harness();
    const created = routes.create("u1", {
      chat: "5",
      name: "five",
      agentId: "agent-1",
    });
    if (!created.ok) throw new Error("create failed");
    expect(routes.rowMember("agent-1", created.route.id)).toBe("u1");
    expect(routes.rowMember("agent-2", created.route.id)).toBeNull();
  });
});
