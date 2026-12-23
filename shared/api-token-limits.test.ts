// Fine-grained limits on a personal API token (task 23339bea): the shape a
// mint accepts, the route check the executor runs, and the presets the mint
// dialog offers. The executor and the route table use these; their own tests
// cover the wiring (server/test-support/route-executor.test.ts,
// server/test-support/routes-table-api-tokens.test.ts).

import { describe, expect, it } from "bun:test";
import {
  API_TOKEN_AREAS,
  API_TOKEN_PRESETS,
  FULL_ACCESS_WRITE_AREAS,
  READ_SHOWS_SECRETS,
  REPLIES_ONLY_READ_AREAS,
  intersectAreas,
  parseApiTokenLimits,
  repliesOnlyLimits,
  type ApiTokenLimits,
} from "./api-token-limits.ts";

describe("parseApiTokenLimits", () => {
  it("accepts known areas at read or write, and an empty area map", () => {
    const value: ApiTokenLimits = {
      areas: { agents: "write", logs: "read", voice: "read" },
    };
    expect(parseApiTokenLimits(value)).toEqual(value);
    // Empty: the token can only drain its own inbox.
    expect(parseApiTokenLimits({ areas: {} })).toEqual({ areas: {} });
  });

  it("accepts room ids, alone (every area) or with areas, and no rooms", () => {
    for (const value of [
      { rooms: ["room-a", "room-b"] },
      { rooms: [] },
      { areas: { tasks: "read" }, rooms: ["room-a"] },
    ]) {
      expect(parseApiTokenLimits(value)).toEqual(value as ApiTokenLimits);
    }
    // Areas absent is every area, not none.
    expect("areas" in parseApiTokenLimits({ rooms: ["room-a"] })!).toBe(false);
  });

  it("refuses an unknown area, an unknown level and extra keys", () => {
    const refused: Array<[string, unknown]> = [
      ["null", null],
      ["a string", "readOnly"],
      ["an array", []],
      // Full access is no limits field, never an empty value.
      ["no axis", {}],
      ["areas null", { areas: null }],
      ["areas an array", { areas: [] }],
      ["unknown area", { areas: { bogus: "read" } }],
      // Names every plain object inherits are not areas.
      ["inherited name", { areas: { toString: "read" } }],
      ["inherited name", { areas: { constructor: "write" } }],
      ["own __proto__ key", { areas: JSON.parse('{"__proto__":"read"}') }],
      // Absent is none: "none" is not a level on the wire.
      ["level none", { areas: { agents: "none" } }],
      ["unknown level", { areas: { agents: "admin" } }],
      ["level null", { areas: { agents: null } }],
      ["level boolean", { areas: { agents: true } }],
      ["extra top-level key", { areas: {}, bogus: true }],
      ["rooms null", { rooms: null }],
      ["rooms a string", { rooms: "room-a" }],
      ["rooms an object", { rooms: { 0: "room-a" } }],
      ["room id not a string", { rooms: [7] }],
      ["room id empty", { rooms: [""] }],
      ["duplicate room id", { rooms: ["room-a", "room-a"] }],
    ];
    for (const [label, value] of refused) {
      expect({ label, parsed: parseApiTokenLimits(value) }).toEqual({
        label,
        parsed: null,
      });
    }
  });
});

describe("parseApiTokenLimits: replies only", () => {
  it("accepts replies only on a token that can write agents, with or without other axes", () => {
    for (const value of [
      { repliesOnly: true },
      { areas: { agents: "write" }, repliesOnly: true },
      { areas: { agents: "write", tasks: "read" }, repliesOnly: true },
      { rooms: ["room-a"], repliesOnly: true },
    ]) {
      expect(parseApiTokenLimits(value)).toEqual(value as ApiTokenLimits);
    }
  });

  it("refuses any value but true, and replies only on a token that cannot write agents", () => {
    const refused: Array<[string, unknown]> = [
      // An absent axis does not limit, so false is not a value.
      ["false", { repliesOnly: false }],
      ["a string", { repliesOnly: "true" }],
      ["a number", { repliesOnly: 1 }],
      ["null", { repliesOnly: null }],
      ["agents read", { areas: { agents: "read" }, repliesOnly: true }],
      ["agents absent", { areas: { tasks: "write" }, repliesOnly: true }],
      ["no areas at all", { areas: {}, repliesOnly: true }],
    ];
    for (const [label, value] of refused) {
      expect({ label, parsed: parseApiTokenLimits(value) }).toEqual({
        label,
        parsed: null,
      });
    }
  });
});

describe("areas and presets", () => {
  it("flags the areas whose read shows secret values", () => {
    expect<string[]>([...READ_SHOWS_SECRETS].sort()).toEqual(
      ["environment", "files", "logs"].sort(),
    );
  });

  it("flags the areas whose write equals full access", () => {
    // The agreed list plus rooms, files and skills (design round,
    // 2026-10-31): each puts text in an agent's prompt or code on the box.
    // Agents, agentManagement and asks write are not in it: the pack rule
    // bounds them (task 134b8f77, shared/pack-fit.ts).
    expect<string[]>([...FULL_ACCESS_WRITE_AREAS].sort()).toEqual(
      [
        "office",
        "rooms",
        "files",
        "memory",
        "skills",
        "schedules",
        "apps",
        "webhooks",
        "environment",
      ].sort(),
    );
  });

  it("Read only reads every area whose read shows no secret, and writes nothing", () => {
    const secret = new Set(["environment", "files", "logs"]);
    const expected = Object.fromEntries(
      API_TOKEN_AREAS.filter((area) => !secret.has(area)).map((area) => [
        area,
        "read",
      ]),
    );
    expect(API_TOKEN_PRESETS.readOnly).toEqual({ areas: expected });
    expect(Object.keys(expected)).toHaveLength(API_TOKEN_AREAS.length - 3);
  });

  it("Talk to agents is Read only plus write on agents", () => {
    expect(API_TOKEN_PRESETS.talkToAgents).toEqual({
      areas: { ...API_TOKEN_PRESETS.readOnly.areas, agents: "write" },
    });
    expect(API_TOKEN_PRESETS.readOnly.areas.agents).toBe("read");
  });

  it("Replies only is Talk to agents with the replies only switch", () => {
    expect(API_TOKEN_PRESETS.repliesOnly).toEqual({
      areas: API_TOKEN_PRESETS.talkToAgents.areas,
      repliesOnly: true,
    });
  });

  it("each preset is a value a mint accepts", () => {
    for (const preset of Object.values(API_TOKEN_PRESETS)) {
      expect(parseApiTokenLimits(preset)).toEqual(preset);
    }
  });
});

describe("intersectAreas", () => {
  it("keeps each area both grant, at the lower level, and drops an area either lacks", () => {
    const a = { agents: "write", tasks: "read", memory: "write" } as const;
    const b = { agents: "read", tasks: "write", logs: "read" } as const;
    const both = { agents: "read", tasks: "read" } as const;
    expect(intersectAreas(a, b)).toEqual(both);
    expect(intersectAreas(b, a)).toEqual(both);
    expect(intersectAreas(a, a)).toEqual(a);
    expect(intersectAreas(a, {})).toEqual({});
  });
});

// Task 1e0d0e5f: a replies-only token writes nothing agents read as trusted.
// The server applies this where a token becomes an identity, and the token
// cards show it; stored limits stay as minted.
describe("repliesOnlyLimits", () => {
  it("lowers each full-access and agent management write of a replies-only token to read, and keeps every other limit", () => {
    const stored: ApiTokenLimits = {
      areas: {
        agents: "write",
        agentManagement: "write",
        tasks: "write",
        logs: "read",
        office: "write",
        memory: "read",
        files: "write",
        environment: "write",
      },
      rooms: ["room-a"],
      repliesOnly: true,
    };
    const copy = structuredClone(stored);
    expect(repliesOnlyLimits(stored)).toEqual({
      areas: {
        agents: "write",
        // A spawn's brief and set instructions are trusted text too.
        agentManagement: "read",
        tasks: "write",
        logs: "read",
        office: "read",
        memory: "read",
        files: "read",
        environment: "read",
      },
      rooms: ["room-a"],
      repliesOnly: true,
    });
    // The stored value is not changed.
    expect(stored).toEqual(copy);
  });

  it("gives a replies-only token with no areas axis every area, at read where it holds at read at most", () => {
    expect<string[]>([...REPLIES_ONLY_READ_AREAS].sort()).toEqual(
      [...FULL_ACCESS_WRITE_AREAS, "agentManagement"].sort(),
    );
    const expected = Object.fromEntries(
      API_TOKEN_AREAS.map((area) => [
        area,
        REPLIES_ONLY_READ_AREAS.has(area) ? "read" : "write",
      ]),
    );
    expect(repliesOnlyLimits({ repliesOnly: true })).toEqual({
      areas: expected,
      repliesOnly: true,
    });
    expect(repliesOnlyLimits({ repliesOnly: true, rooms: [] })).toEqual({
      areas: expected,
      rooms: [],
      repliesOnly: true,
    });
  });

  it("returns limits without the switch as they are", () => {
    const write = Object.fromEntries(
      API_TOKEN_AREAS.map((area) => [area, "write"]),
    ) as ApiTokenLimits["areas"];
    for (const limits of [
      { areas: write },
      { rooms: ["room-a"] },
      API_TOKEN_PRESETS.talkToAgents,
    ] as ApiTokenLimits[])
      expect(repliesOnlyLimits(limits)).toEqual(limits);
  });
});
