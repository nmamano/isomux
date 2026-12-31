// A room-order ask (task e45ae707), through the real server: rooms put first
// among the manager's room tabs, in the order the agent gave. Every other
// room keeps its place after them, a hidden or tucked one included. Apply
// saves the member's whole order as the page does. The ask closes when the
// tabs start with those rooms, by the card or by hand.
//
// Seam: startTestServer(); the order is read from the member's record.

import { describe, expect, it } from "bun:test";
import { actionAskOffice, outcome } from "./action-ask-office.ts";
import { getUserById } from "../users.ts";
import { LOBBY_ROOM_ID } from "../../shared/types.ts";

const start = actionAskOffice();

// Morgan reaches the rooms a, b, c and d, in that order in the office; Casey
// reaches a.
async function office() {
  const o = await start();
  const { Morgan } = o.members;
  const a = o.room;
  const [b, c, d] = ["Garden", "Attic", "Den"].map((name) =>
    o.srv.agentManager.createRoom(name),
  );
  const put = async (path: string, body: unknown) => {
    const res = await o.asSession(
      Morgan.session,
      "PUT",
      `/api/me/view/${path}`,
      body,
    );
    expect(res.status).toBe(204);
  };
  return {
    ...o,
    a,
    b,
    c,
    d,
    setOrder: (...order: string[]) => put("order", { order }),
    hide: (...rooms: string[]) =>
      put("shown", { shown: [a, b, c, d].filter((id) => !rooms.includes(id)) }),
    tuck: (...tucked: string[]) => put("tucked", { tucked }),
    close: async (id: string) => {
      const res = await o.asSession(
        Morgan.session,
        "DELETE",
        `/api/rooms/${id}`,
      );
      expect(res.status).toBeLessThan(300);
    },
    order: () => [...getUserById(Morgan.id)!.order],
  };
}

const first = (...rooms: unknown[]) => ({ kind: "room-order", rooms });

describe("a room-order ask at create", () => {
  it("opens for the manager with the rooms as given, and moves nothing", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setOrder(o.c, o.b, o.a, o.d);
    const entry = await o.opened(asker.id, first(o.d, o.a));
    expect(entry.step as unknown).toEqual(first(o.d, o.a));
    await o.staysOpen(asker.id, entry.id);
    expect(o.order()).toEqual([o.c, o.b, o.a, o.d]);
  });

  it("refuses a step that is not well formed, or for a member who is not the manager: 400 invalid_request", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const bad: [string, Record<string, unknown>][] = [
      ["no rooms", { kind: "room-order" }],
      ["an empty list", first()],
      ["a room twice", first(o.b, o.a, o.b)],
      ["a room that is not text", first(o.b, 7)],
      ["not a list", { kind: "room-order", rooms: o.b }],
      ["an extra key", { ...first(o.b), on: true }],
    ];
    for (const [label, step] of bad)
      expect({ label, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        label,
        status: 400,
        code: "invalid_request",
      });
    const caseys = await o.spawn("CaseyAgent", "Casey");
    expect(
      outcome(await o.ask(caseys.id, first(o.a), o.members.Morgan.name)),
    ).toEqual({ status: 400, code: "invalid_request" });
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("refuses a room that has no place among the tabs: one out of reach as one that does not exist (422 unknown_room), the lobby (422 lobby_first), a hidden one (409 room_hidden) and a tucked one (409 room_tucked)", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const caseys = await o.spawn("CaseyAgent", "Casey");
    const missing = await o.ask(caseys.id, first("room-none"));
    expect(outcome(missing)).toEqual({ status: 422, code: "unknown_room" });
    expect(await o.ask(caseys.id, first(o.b))).toEqual(missing);
    await o.hide(o.c);
    await o.tuck(o.d);
    const cases: [string, number, string][] = [
      [LOBBY_ROOM_ID, 422, "lobby_first"],
      [o.c, 409, "room_hidden"],
      [o.d, 409, "room_tucked"],
    ];
    for (const [room, status, code] of cases)
      // Also after a room that has a place.
      for (const step of [first(room), first(o.b, room)])
        expect({ step, ...outcome(await o.ask(asker.id, step)) }).toEqual({
          step,
          status,
          code,
        });
  });

  it("is done (409 step_done) when the tabs start with the rooms in that order, a hidden or tucked room before them left out", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    // No order of their own: the office's.
    expect(outcome(await o.ask(asker.id, first(o.a, o.b)))).toEqual({
      status: 409,
      code: "step_done",
    });
    await o.opened(asker.id, first(o.b, o.a));
    await o.setOrder(o.d, o.c, o.a, o.b);
    await o.hide(o.d);
    await o.tuck(o.c);
    expect(outcome(await o.ask(asker.id, first(o.a)))).toEqual({
      status: 409,
      code: "step_done",
    });
    await o.opened(asker.id, first(o.b));
  });
});

describe("a room-order ask at run", () => {
  it("Apply puts the rooms first and keeps every other room's place after them, hidden and tucked ones too", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setOrder(o.d, o.c, o.b, o.a);
    await o.hide(o.d);
    await o.tuck(o.c);
    const entry = await o.opened(asker.id, first(o.a));
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    expect(o.order()).toEqual([o.a, o.d, o.c, o.b]);
    const user = getUserById(o.members.Morgan.id)!;
    expect([user.hidden, user.tucked]).toEqual([[o.d], [o.c]]);
    await o.closesDone(asker.id, entry.id);
    expect(o.stepLines(asker.id).length).toBe(1);
  });

  it("closes when the member drags the tabs into that order, and not at another order", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const entry = await o.opened(asker.id, first(o.c, o.b));
    await o.setOrder(o.c, o.a, o.b, o.d);
    await o.staysOpen(asker.id, entry.id);
    await o.setOrder(o.c, o.b, o.a, o.d);
    await o.closesDone(asker.id, entry.id);
  });

  it("leaves out a room that lost its place since the create, and Apply still orders the others", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await o.setOrder(o.b, o.a, o.c, o.d);
    const entry = await o.opened(asker.id, first(o.c, o.d, o.a));
    await o.close(o.c);
    await o.hide(o.d);
    await o.staysOpen(asker.id, entry.id);
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    const tabs = o.order().filter((id) => id === o.a || id === o.b);
    expect(tabs).toEqual([o.a, o.b]);
    await o.closesDone(asker.id, entry.id);
  });

  it("is not done when no room of the step has a place any more: it stays open, and Apply says why", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const closed = await o.opened(asker.id, first(o.b));
    const hidden = await o.opened(asker.id, first(o.c));
    const tucked = await o.opened(asker.id, first(o.d));
    await o.close(o.b);
    await o.hide(o.c);
    await o.tuck(o.d);
    const before = o.order();
    for (const [entry, status, code] of [
      [closed, 422, "unknown_room"],
      [hidden, 409, "room_hidden"],
      [tucked, 409, "room_tucked"],
    ] as const) {
      await o.staysOpen(asker.id, entry.id);
      expect(outcome(await o.apply("Morgan", entry.id))).toEqual({
        status,
        code,
      });
    }
    expect(o.order()).toEqual(before);
  });
});

describe("a room-order ask from /mcp", () => {
  it("open_ask keeps the rooms and their order", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const open = await o.mcpAsk(asker.id);
    expect(await open(first(o.d, o.b))).toEqual(first(o.d, o.b));
  });
});
