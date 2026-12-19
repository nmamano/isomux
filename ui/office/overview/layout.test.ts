// The office overview's building plan (task 6edb6b07, Nil's look feedback,
// agreed with the worker): the Lobby at the top, then the rooms as a snake
// through the rows of a near-square grid, each row the other way round from
// the one before, and the floor plate only under the taken cells.
//
// Cell (i, j): i runs down-right on screen, j down-left, so a cell's screen
// position is x ~ i - j, y ~ i + j (the mock's place(), commit 730ff070b).

import { describe, expect, it } from "bun:test";
import { overviewRoomOrder, placeBuilding, type Cell } from "./layout.ts";
import type { RoomWire } from "../../../shared/types.ts";

const key = ([i, j]: Cell) => `${i},${j}`;
const COUNTS = [0, 1, 2, 3, 4, 7, 8, 9, 14, 15, 23, 24, 35];

describe("placeBuilding", () => {
  it("puts the Lobby at the top of the screen, the first place of the plate", () => {
    for (const n of COUNTS) {
      const plan = placeBuilding(n);
      expect({ n, lobby: key(plan.lobby), first: key(plan.plate[0]) }).toEqual({
        n,
        lobby: "0,0",
        first: "0,0",
      });
    }
  });

  it("gives every room its own cell, in plate order after the Lobby", () => {
    for (const n of COUNTS) {
      const plan = placeBuilding(n);
      expect({ n, cells: plan.cells.length }).toEqual({ n, cells: n });
      expect(plan.plate.map(key)).toEqual([plan.lobby, ...plan.cells].map(key));
      expect({ n, unique: new Set(plan.plate.map(key)).size }).toEqual({
        n,
        unique: n + 1,
      });
    }
  });

  it("walks as a snake: each two places one after the other share a wall", () => {
    for (const n of COUNTS) {
      const { plate } = placeBuilding(n);
      for (let p = 1; p < plate.length; p++) {
        const [a, b] = [plate[p - 1], plate[p]];
        const step = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
        expect({ n, from: key(a), to: key(b), step }).toEqual({
          n,
          from: key(a),
          to: key(b),
          step: 1,
        });
      }
    }
  });

  it("stays close to a square: as many rows as columns, or one fewer", () => {
    for (const n of COUNTS) {
      const { plate } = placeBuilding(n);
      const cols = Math.max(...plate.map(([i]) => i)) + 1;
      const rows = Math.max(...plate.map(([, j]) => j)) + 1;
      expect({ n, cols, near: rows === cols || rows === cols - 1 }).toEqual({
        n,
        cols: Math.ceil(Math.sqrt(n + 1)),
        near: true,
      });
      for (const [i, j] of plate)
        expect({ n, cell: key([i, j]), inside: i >= 0 && j >= 0 }).toEqual({
          n,
          cell: key([i, j]),
          inside: true,
        });
    }
  });

  it("puts the Lobby and one room side by side, not corner to corner", () => {
    expect(placeBuilding(1).plate.map(key)).toEqual(["0,0", "1,0"]);
  });

  it("leaves the plate off the cells of a short last row", () => {
    // 5 rooms and the Lobby: two rows of three, the second walked back.
    expect(placeBuilding(5).plate.map(key)).toEqual([
      "0,0",
      "1,0",
      "2,0",
      "2,1",
      "1,1",
      "0,1",
    ]);
    // 4 rooms: the second row is short, so (0, 1) stays bare.
    const plate = placeBuilding(4).plate.map(key);
    expect(plate).toEqual(["0,0", "1,0", "2,0", "2,1", "1,1"]);
    expect(plate.includes("0,1")).toBe(false);
  });

  it("with no room, the plate is the Lobby's cell alone", () => {
    const plan = placeBuilding(0);
    expect(plan.cells).toEqual([]);
    expect(plan.plate.map(key)).toEqual([key(plan.lobby)]);
  });
});

describe("overviewRoomOrder", () => {
  const room = (id: string): RoomWire => ({
    id,
    name: id,
    prompt: null,
    canCloseWhenEmpty: true,
  });
  it("draws the tabs in tab order, then the tucked rooms in the member's order", () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map(room);
    // The member's order is d, a, c, b, e; c and e are tucked, so the tabs
    // are d, a, b.
    const order = overviewRoomOrder({
      tabs: [d, a, b],
      rooms: [d, a, c, b, e],
    });
    expect(order.map((r) => r.id)).toEqual(["d", "a", "b", "c", "e"]);
  });
});
