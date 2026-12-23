// Who an ask is for, how its wire names them, and the note the agent reads before
// the member's words. Who sees each ask, on every viewer:
// server/policy/asks.test.ts.

import { describe, it, expect } from "bun:test";
import type { AskEntry } from "../shared/types.ts";
import type { Identity } from "./identity/index.ts";
import {
  askAudienceFor,
  askMemberIds,
  askVisibleTo,
  type AskAudienceDeps,
} from "./ask-audience.ts";
import { askAgentWire, askReplyNote } from "./ask-wire.ts";
import { apiCapabilities } from "./policy/capabilities.ts";
import { BASE, SECRET, SUDO } from "./test-support/ask-store-fixture.ts";

describe("who sees an ask", () => {
  it("an ask of an agent that is gone: nobody, with every room visible", () => {
    const audience: AskAudienceDeps = {
      isOfficeOwner: (userId) => userId === "u-owner",
      agentRoomId: (agentId) => (agentId === "a1" ? "r1" : null),
      canSeeRoom: () => true,
      roomHidden: () => false,
      roomMemberIds: () => [],
    };
    const plain: AskEntry = { ...BASE, memberUserId: "u1" };
    const office: AskEntry = {
      ...BASE,
      secret: { ...SECRET, scope: "office" },
    };
    for (const [entry, userId] of [
      [plain, "u1"],
      [office, "u-owner"],
    ] as const) {
      // Enabling: the same ask of a live agent is visible.
      expect(askVisibleTo(entry, userId, audience)).toBe(true);
      expect(
        askVisibleTo({ ...entry, agentId: "gone" }, userId, audience),
      ).toBe(false);
    }
  });
});

// A shared ask (task 9461c464): named members, or everyone who reaches the
// agent's room and does not hide it, read live.
describe("who a shared ask is for", () => {
  // Room r1 holds a1; u1, u2, u3 and u-owner reach it, u-out does not.
  const reach = new Set(["u1", "u2", "u3", "u-owner"]);
  const audience = (
    hidden: string[] = [],
    over: Partial<AskAudienceDeps> = {},
  ): AskAudienceDeps => ({
    isOfficeOwner: (userId) => userId === "u-owner",
    agentRoomId: (agentId) => (agentId === "a1" ? "r1" : null),
    canSeeRoom: (userId, roomId) => roomId === "r1" && reach.has(userId),
    roomHidden: (userId, roomId) => roomId === "r1" && hidden.includes(userId),
    roomMemberIds: (roomId) => (roomId === "r1" ? [...reach] : []),
    ...over,
  });
  const list: AskEntry = {
    ...BASE,
    memberUserId: "u1",
    otherMemberUserIds: ["u3", "u2"],
  };
  const room: AskEntry = { ...BASE, memberUserId: "u1", room: true };

  it("a list: the members the agent named, in its order; a room ask: who reaches the room and does not hide it; any other ask: its one member", () => {
    const plain: AskEntry = { ...BASE, memberUserId: "u2" };
    const everyone = ["u1", "u2", "u3", "u-owner"];
    // [case, entry, who hides the room, member ids]
    const cases: [string, AskEntry, string[], string[]][] = [
      ["list", list, [], ["u1", "u3", "u2"]],
      // The agent named them: hiding the room does not take it away.
      ["list, hidden", list, ["u1", "u2", "u3"], ["u1", "u3", "u2"]],
      ["plain, hidden", plain, ["u2"], ["u2"]],
      [
        "personal secret, hidden",
        { ...plain, secret: { ...SECRET, scope: "personal" } },
        ["u2"],
        ["u2"],
      ],
      ["sudo, hidden", { ...plain, sudo: SUDO }, ["u2"], ["u2"]],
      ["page with no agent", { ...plain, agentId: "" }, [], ["u2"]],
      ["room", room, [], everyone],
      // u1 is the stored member: not special.
      ["room, hidden by two", room, ["u1", "u-owner"], ["u2", "u3"]],
      ["room, hidden by all", room, everyone, []],
      ["room, agent gone", { ...room, agentId: "gone" }, [], []],
    ];
    expect(
      cases.map(([label, entry, hidden]) => [
        label,
        askMemberIds(entry, audience(hidden)),
      ]),
    ).toEqual(cases.map(([label, , , ids]) => [label, ids]));
    // Read live: a member who reaches the room later gets its ask.
    const joined = audience([], {
      canSeeRoom: () => true,
      roomMemberIds: () => [...reach, "u-out"],
    });
    expect(askMemberIds(room, joined)).toEqual([...everyone, "u-out"]);
  });

  it("a token limited to other rooms reaches no one through a room ask", () => {
    const token = {
      scope: "api",
      userId: "u2",
      role: "member",
      capabilities: apiCapabilities(),
      apiTokenLimits: { rooms: ["r2"] },
    } as Identity;
    const limited = askAudienceFor(audience(), token);
    expect(askMemberIds(room, limited)).toEqual([]);
    expect(askVisibleTo(room, "u2", limited)).toBe(false);
    const inRoom = askAudienceFor(audience(), {
      ...token,
      apiTokenLimits: { rooms: ["r1"] },
    } as Identity);
    expect(askVisibleTo(room, "u2", inRoom)).toBe(true);
  });

  it("the wire names every member by current name, first member as `member`, and marks a room ask", () => {
    const names: Record<string, string> = {
      u1: "ana",
      u2: "bo",
      u3: "cy",
      "u-owner": "nil",
    };
    const name = (u: string) => names[u] ?? null;
    const listed = askAgentWire(list, name, audience());
    expect([listed.member, listed.members, listed.room ?? null]).toEqual([
      "ana",
      ["ana", "cy", "bo"],
      null,
    ]);
    const roomWire = askAgentWire(room, name, audience(["u1"]));
    expect([[...(roomWire.members ?? [])].sort(), roomWire.room]).toEqual([
      ["bo", "cy", "nil"],
      true,
    ]);
    // `member` is the first of `members` for an older reader.
    expect(roomWire.member).toBe(roomWire.members?.[0] ?? null);
    // Open for nobody now: no names, and `member` falls back to the stored one.
    const empty = askAgentWire(
      room,
      name,
      audience(["u1", "u2", "u3", "u-owner"]),
    );
    expect([empty.members, empty.member]).toEqual([[], "ana"]);
  });
});

describe("the note before the member's words", () => {
  it("names the ask, quotes the whole prompt and tells a dismiss from a reply", () => {
    const long = `${"word ".repeat(100)}\n- option one\n- option two`;
    const note = askReplyNote({ id: "abcd1234", prompt: long });
    expect(note).toContain("abcd1234");
    const quoted = JSON.parse(
      note.slice(note.indexOf('"'), note.lastIndexOf('"') + 1),
    );
    expect(quoted).toBe(long.trim());
    expect(note).not.toContain("\n");
    expect(
      askReplyNote({ id: "abcd1234", prompt: "x", sessionId: "s-1" }, "s-1"),
    ).toBe(askReplyNote({ id: "abcd1234", prompt: "x" }));
    expect(
      askReplyNote({ id: "abcd1234", prompt: "x", sessionId: "s-1" }, "s-2"),
    ).toContain("s-1");
    expect(
      askReplyNote({ id: "abcd1234", prompt: "x", sessionId: "s-1" }, null),
    ).toContain("s-1");
    expect(
      askReplyNote({ id: "abcd1234", prompt: "x", dismissed: true }),
    ).not.toBe(askReplyNote({ id: "abcd1234", prompt: "x" }));
  });

  // And its withdrawal (task fc2021b7).
  it("tells a simplify request and its withdrawal from each other and from a reply and a dismiss, for an app's ask too", () => {
    const ask = { id: "abcd1234", prompt: "Ship it?" };
    const app = { name: "triage-bot" };
    const notes = (flag: { simplify: true } | { simplifyUndone: true }) => {
      const note = askReplyNote({ ...ask, ...flag });
      expect(note).toContain("abcd1234");
      expect(note).toContain(JSON.stringify("Ship it?"));
      for (const other of [
        askReplyNote(ask),
        askReplyNote({ ...ask, dismissed: true }),
      ])
        expect(note).not.toBe(other);
      const appNote = askReplyNote({ ...ask, ...flag, app });
      expect(appNote).toContain("triage-bot");
      expect(appNote).not.toBe(askReplyNote({ ...ask, app }));
      expect(appNote).not.toBe(askReplyNote({ ...ask, dismissed: true, app }));
      expect(
        askReplyNote({ ...ask, ...flag, sessionId: "s-1" }, "s-2"),
      ).toContain("s-1");
      return [note, appNote];
    };
    const [simplify, appSimplify] = notes({ simplify: true });
    const [undone, appUndone] = notes({ simplifyUndone: true });
    expect(undone).not.toBe(simplify);
    expect(appUndone).not.toBe(appSimplify);
  });
});
