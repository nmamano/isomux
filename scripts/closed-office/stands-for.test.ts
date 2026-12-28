import { describe, expect, test } from "bun:test";
import { standsFor, type Office, type Standing } from "./stands-for.ts";
import type { Break, Rule, RuleGroup, SourceRoute } from "./types.ts";

const rule = (id: string, group: RuleGroup): Rule => ({
  id,
  group,
  side: group === "outside" ? "outsider" : "insider",
  breaks: ["read", "write"],
  opIds: [],
});
const route = (
  opId: string,
  method: string,
  area: SourceRoute["area"],
  guard: string,
): SourceRoute => ({
  opId,
  method,
  path: "/",
  public: false,
  area,
  guard,
  audited: true,
});

const OFFICE: Office = {
  source: {
    routes: [
      route("notes.get", "GET", { name: "agents", level: "read" }, "reader"),
      // A POST that only reads.
      route("notes.find", "POST", { name: "agents", level: "read" }, "finder"),
      route("notes.set", "PUT", { name: "manage", level: "write" }, "writer"),
      route("other.get", "GET", { name: "agents", level: "read" }, "unused"),
    ],
  },
  rules: [
    rule("outside:hook", "outside"),
    rule("pack-area:agents:none", "pack-area"),
    rule("pack-area:agents:read", "pack-area"),
    rule("token-area:manage:read", "token-area"),
    rule("rooms:token", "rooms"),
    rule("os-user", "os-user"),
    rule("guard:reader", "guard"),
    rule("guard:finder", "guard"),
    rule("guard:writer", "guard"),
    rule("guard:unused", "guard"),
    rule("no-area", "no-area"),
    { ...rule("terminal", "terminal"), opIds: ["terminal.open"] },
  ],
  openRoom: "open",
};
const NOTES: Standing = {
  proof: "text",
  roomId: "open",
  read: { area: "agents", userId: null },
  write: { area: "manage", userId: null },
  opIds: ["notes.get", "notes.find", "notes.set"],
};
const rulesOf = (over: Partial<Standing>, how: Break) =>
  standsFor(OFFICE, { ...NOTES, ...over }, how).sort();

describe("standsFor", () => {
  test("a read and a write each have their own area and guards, and every door", () => {
    expect(rulesOf({}, "read")).toEqual([
      "guard:finder",
      "guard:reader",
      "outside:hook",
      "pack-area:agents:none",
    ]);
    expect(rulesOf({}, "write")).toEqual([
      "guard:writer",
      "outside:hook",
      "token-area:manage:read",
    ]);
  });

  test("the room rules only for an item in a room that the roles do not reach", () => {
    const has = (roomId: string | null) =>
      rulesOf({ roomId }, "read").includes("rooms:token");
    expect([has("closed"), has("open"), has(null)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("the OS user rule for the kind that is personal", () => {
    const over = { write: { area: "manage", userId: "keeper" } };
    expect(rulesOf(over, "write")).toContain("os-user");
    expect(rulesOf(over, "read")).not.toContain("os-user");
  });

  test("the OS user rule for the kind that only the office's user has", () => {
    const over = {
      write: { area: "manage", userId: null, officeUserOnly: true as const },
    };
    expect(rulesOf(over, "write")).toContain("os-user");
    expect(rulesOf(over, "read")).not.toContain("os-user");
  });

  test("an area at read stops a read only of what needs write", () => {
    const has = (level?: Break) =>
      rulesOf({ read: { area: "agents", userId: null, level } }, "read").filter(
        (id) => id.startsWith("pack-area:"),
      );
    expect(has()).toEqual(["pack-area:agents:none"]);
    expect(has("write")).toEqual([
      "pack-area:agents:none",
      "pack-area:agents:read",
    ]);
  });

  test("an item that only the audit log proves: no read, and nothing of an outsider", () => {
    const acts: Partial<Standing> = {
      proof: "acts",
      roomId: "closed",
      opIds: ["notes.set", "terminal.open"],
    };
    expect(rulesOf(acts, "read")).toEqual([]);
    expect(rulesOf(acts, "write")).toEqual([
      "guard:writer",
      "rooms:token",
      "terminal",
      "token-area:manage:read",
    ]);
  });

  test("the terminal rule only for a write: a read of any text would else break it", () => {
    const over = { opIds: ["notes.get", "terminal.open"] };
    expect(rulesOf(over, "write")).toContain("terminal");
    expect(rulesOf(over, "read")).not.toContain("terminal");
  });

  test("a route that does not exist is an error, not a gap", () => {
    expect(() => rulesOf({ opIds: ["notes.gone"] }, "read")).toThrow(
      "notes.gone",
    );
  });
});
