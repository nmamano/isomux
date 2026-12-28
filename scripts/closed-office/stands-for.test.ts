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
): SourceRoute => ({ opId, method, path: "/", public: false, area, guard });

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
    rule("outside:mail", "outside"),
    rule("pack-area:agents:none", "pack-area"),
    rule("token-area:manage:read", "token-area"),
    rule("rooms:token", "rooms"),
    rule("os-user", "os-user"),
    rule("guard:reader", "guard"),
    rule("guard:finder", "guard"),
    rule("guard:writer", "guard"),
    rule("guard:unused", "guard"),
    rule("no-area", "no-area"),
  ],
  openRoom: "open",
  absentDoors: ["outside:mail"],
};
const NOTES: Standing = {
  roomId: "open",
  read: { area: "agents", userId: null },
  write: { area: "manage", userId: null },
  opIds: ["notes.get", "notes.find", "notes.set"],
};
const rulesOf = (over: Partial<Standing>, how: Break) =>
  standsFor(OFFICE, { ...NOTES, ...over }, how).sort();

describe("standsFor", () => {
  test("a read and a write each have their own area and guards, and no door that is not there", () => {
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

  test("a route or a door that does not exist is an error, not a gap", () => {
    expect(() => rulesOf({ opIds: ["notes.gone"] }, "read")).toThrow(
      "notes.gone",
    );
    expect(() =>
      standsFor({ ...OFFICE, absentDoors: ["outside:gone"] }, NOTES, "read"),
    ).toThrow("outside:gone");
  });
});
