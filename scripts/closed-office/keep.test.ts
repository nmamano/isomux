import { describe, expect, test } from "bun:test";
import { onlyEntries } from "./keep.ts";

describe("onlyEntries", () => {
  const closed = { id: "s1", roomId: "room-closed", prompt: "canary" };
  const open = { id: "s2", roomId: "room-open", prompt: "hello" };

  test("keeps the entries of the room or the agent, from a bare list and from a list in an answer", () => {
    const byAgent = { id: "s3", target: { agentId: "agent-1" } };
    expect(
      onlyEntries([open, closed, byAgent], ["room-closed", "agent-1"]),
    ).toEqual([closed, byAgent]);
    expect(
      onlyEntries({ total: 2, list: [open, closed] }, ["room-closed"]),
    ).toEqual([closed]);
  });

  // A tester can write the id of another room into the text of an own entry.
  test("an entry that only names the room in a text is not of that room", () => {
    const names = { ...open, prompt: "mark for room-closed" };
    expect(onlyEntries([names, closed], ["room-closed"])).toEqual([closed]);
    const whole = { ...open, prompt: "mark", name: "room-closed" };
    expect(onlyEntries([whole, closed], ["room-closed"])).toEqual([closed]);
  });

  test("an answer with no list has no entries", () => {
    expect(onlyEntries({ error: "room-closed" }, ["room-closed"])).toEqual([]);
    expect(onlyEntries("room-closed", ["room-closed"])).toEqual([]);
  });
});
