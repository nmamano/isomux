// The check of each OpenCode agent's model against OpenCode's model list
// (task 73951c9f). The list holds only connected providers' models, so a
// model is gone only when its provider is in the list without it.

import { describe, expect, it } from "bun:test";
import {
  checkOpenCodeModels,
  goneMarkChange,
  modelFindings,
  type OpenCodeModelCheckAgent,
  type OpenCodeModelStatus,
} from "./opencode-model-check.ts";

const agent = (
  id: string,
  modelFamily: string,
  userId: string | null = "user-a",
  cwd = "/work",
): OpenCodeModelCheckAgent => ({ id, userId, cwd, modelFamily });

const models = (...ids: string[]) => ids.map((id) => ({ id }));

describe("checkOpenCodeModels", () => {
  it("calls a model gone only when the list has its provider without it", async () => {
    const result = await checkOpenCodeModels(
      [
        agent("listed", "opencode/kept"),
        agent("gone", "opencode/removed"),
        // No anthropic model in the list: the provider is not connected now.
        agent("disconnected", "anthropic/claude"),
        // Only the Go twin is listed: another provider, not this model.
        agent("twin", "zen/model"),
      ],
      async () =>
        models("opencode/kept", "opencode-go/removed", "zen-go/model"),
    );
    expect(Object.fromEntries(result)).toEqual({
      listed: "listed",
      gone: "gone",
      disconnected: "unknown",
      twin: "unknown",
    });
  });

  it("says unknown for every agent of a listing that fails, and goes on with the next", async () => {
    const result = await checkOpenCodeModels(
      [
        agent("failed", "opencode/kept", "user-a"),
        agent("other-user", "opencode/removed", "user-b"),
      ],
      async (userId) => {
        if (userId === "user-a") throw new Error("OpenCode did not start");
        return models("opencode/kept");
      },
    );
    expect(Object.fromEntries(result)).toEqual({
      failed: "unknown",
      "other-user": "gone",
    });
  });

  it("lists once per manager and folder, one listing at a time", async () => {
    const calls: Array<[string | null, string]> = [];
    let running = 0;
    let most = 0;
    const result = await checkOpenCodeModels(
      [
        agent("a1", "opencode/kept", "user-a", "/one"),
        agent("a2", "opencode/kept", "user-a", "/one"),
        agent("a3", "opencode/kept", "user-a", "/two"),
        agent("b1", "opencode/kept", "user-b", "/one"),
        // An agent with no manager lists with the office environment.
        agent("n1", "opencode/kept", null, "/one"),
      ],
      async (userId, cwd) => {
        calls.push([userId, cwd]);
        running++;
        most = Math.max(most, running);
        await Bun.sleep(1);
        running--;
        // A project opencode.json can add models in one folder only.
        return cwd === "/two" && userId === "user-a"
          ? models("opencode/other")
          : models("opencode/kept");
      },
    );
    expect(calls).toHaveLength(4);
    expect(new Set(calls.map((call) => call.join("|")))).toEqual(
      new Set(["user-a|/one", "user-a|/two", "user-b|/one", "|/one"]),
    );
    expect(most).toBe(1);
    // Each agent reads its own group's list.
    expect(Object.fromEntries(result)).toEqual({
      a1: "listed",
      a2: "listed",
      a3: "gone",
      b1: "listed",
      n1: "listed",
    });
  });

  // Tasks 462b9891 and 54416fed (GitHub #130): without OPENCODE_API_KEY, or
  // with a key that cannot pay, OpenCode lists only the free models of its own
  // providers, so that list says nothing about a paid model. The check goes by
  // the list, not by the env: the list comes from the server that runs, which
  // can be older than a saved key.
  it("does not call a model gone from a list that has only free models of OpenCode's own provider", async () => {
    const free = (id: string) => ({ id, isFree: true });
    const result = await checkOpenCodeModels(
      [
        agent("free-only", "opencode/unlisted", "free"),
        // The office seeded this agent on a free model, so it is gone.
        {
          ...agent("known-free", "opencode/unlisted", "free"),
          knownFree: true,
        },
        // The key does not serve this provider: its free models are a list.
        agent("other-provider", "gate/unlisted", "free"),
        agent("paid-listed", "opencode/unlisted", "paid"),
      ],
      async (userId) => [
        free("opencode/free"),
        free("gate/free"),
        // A paid model of another provider does not count.
        { id: "other/paid" },
        ...(userId === "paid" ? [{ id: "opencode/paid" }] : []),
      ],
    );
    expect(Object.fromEntries(result)).toEqual({
      "free-only": "unknown",
      "known-free": "gone",
      "other-provider": "gone",
      "paid-listed": "gone",
    });
  });
});

// One card per member and model covers every folder, and a project's
// opencode.json can add or take a model in one folder only.
describe("modelFindings", () => {
  const found = (
    ...agents: [status: OpenCodeModelStatus, userId?: string][]
  ) => {
    const items = agents.map(([, userId = "ana"], n) =>
      agent(`a${n}`, "opencode/model", userId, `/${n}`),
    );
    const statuses = new Map(
      agents.map(([status], n) => [`a${n}`, status] as const),
    );
    return modelFindings(items, statuses).map(
      ({ userId, status }) => `${userId} ${status}`,
    );
  };

  it("says gone when one folder says it, and listed only when all do", () => {
    expect(found(["listed"], ["listed"])).toEqual(["ana listed"]);
    expect(found(["gone"], ["listed"])).toEqual(["ana gone"]);
    expect(found(["listed"], ["gone"])).toEqual(["ana gone"]);
    expect(found(["unknown"], ["gone"])).toEqual(["ana gone"]);
    expect(found(["gone"], ["unknown"])).toEqual(["ana gone"]);
    expect(found(["listed"], ["unknown"])).toEqual([]);
    expect(found(["unknown"], ["listed"])).toEqual([]);
  });

  it("keeps members and models apart, and says nothing on an item with no status", () => {
    expect(found(["gone", "ana"], ["listed", "ben"]).sort()).toEqual([
      "ana gone",
      "ben listed",
    ]);
    expect(
      modelFindings(
        [agent("one", "opencode/one"), agent("two", "opencode/two")],
        new Map([["two", "listed"]]),
      ),
    ).toEqual([{ userId: "user-a", model: "opencode/two", status: "listed" }]);
  });
});

describe("goneMarkChange", () => {
  it("clears only a mark from before the check: a turn that failed since knows better", () => {
    const MARK = "opencode/model";
    expect(goneMarkChange("listed", MARK)).toBe("clear");
    expect(goneMarkChange("listed", null)).toBeNull();
    for (const mark of [MARK, null]) {
      expect(goneMarkChange("gone", mark)).toBe("set");
      expect(goneMarkChange("unknown", mark)).toBeNull();
      expect(goneMarkChange(undefined, mark)).toBeNull();
    }
  });
});
