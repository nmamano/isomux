// The home looks' shared furniture (task ec4180a0): the kitchen's long table
// per column and the living room's two-seat sofa are drawn in sections, one
// per place. A section whose neighbour place is empty must still be whole
// furniture: a table with legs at both ends, a sofa with an arm at both ends.
// RoomScene passes the filled neighbours; the wiring case is in
// ui/office/room-skin-room.dom.test.tsx.

import { describe, expect, it } from "bun:test";
import {
  homeJoins,
  kitchenTable,
  sofaArms,
  type HomeJoins,
} from "./HomeSpot.tsx";

// One row of the desk grid is 120 units along the column (v) in the iso
// frame the furniture draws in (ui/office/grid.ts isoXY, row step).
const ROW_V = 120;
// A leg is 4 wide; a pair "at an end" stands within this many units of it.
const NEAR_END = 10;
const LEG = 4;

const joins = (before: boolean, after: boolean): HomeJoins => ({
  before,
  after,
});

describe("homeJoins", () => {
  it("finds the filled places one row back and one row forward in the same column", () => {
    // Column 0 is desks 0, 2, 4, 6; column 1 is 1, 3, 5, 7.
    expect(homeJoins(2, new Set([0, 4]))).toEqual(joins(true, true));
    expect(homeJoins(2, new Set([0]))).toEqual(joins(true, false));
    expect(homeJoins(2, new Set([4]))).toEqual(joins(false, true));
    expect(homeJoins(3, new Set([1, 5]))).toEqual(joins(true, true));
    // The other column's places beside it never join.
    expect(homeJoins(3, new Set([0, 2, 4, 6]))).toEqual(joins(false, false));
    expect(homeJoins(4, new Set([1, 3, 5, 7]))).toEqual(joins(false, false));
    // Two rows away is not a neighbour.
    expect(homeJoins(0, new Set([4, 6]))).toEqual(joins(false, false));
  });

  it("gives the back row nothing before it and the front row nothing after it", () => {
    const all = new Set([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(homeJoins(0, all)).toEqual(joins(false, true));
    expect(homeJoins(1, all)).toEqual(joins(false, true));
    expect(homeJoins(6, all)).toEqual(joins(true, false));
    expect(homeJoins(7, all)).toEqual(joins(true, false));
  });
});

describe("kitchenTable", () => {
  /** The leg pairs of a section, as "back" / "front" by the end they
   *  stand at; a pair at neither end reads as "middle". */
  function legEnds(row: number, j: HomeJoins) {
    const {
      run: [v0, v1],
      legsAt,
    } = kitchenTable(row, j);
    const len = v1 - v0;
    return legsAt.map((o) => {
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o + LEG).toBeLessThanOrEqual(len);
      if (o <= NEAR_END) return "back";
      if (o + LEG >= len - NEAR_END) return "front";
      return "middle";
    });
  }

  it("stands a place alone on a whole table: a leg pair at both ends, clear of the empty neighbours' halves", () => {
    for (const row of [0, 1, 2, 3]) {
      expect(legEnds(row, joins(false, false)).sort()).toEqual([
        "back",
        "front",
      ]);
      const [v0, v1] = kitchenTable(row, joins(false, false)).run;
      // The place sits at v = 0; the halves of the rows around it start at
      // +-60, so an unjoined end stops short of them.
      expect(v0).toBeGreaterThan(-ROW_V / 2);
      expect(v0).toBeLessThan(0);
      expect(v1).toBeGreaterThan(0);
      expect(v1).toBeLessThan(ROW_V / 2);
    }
  });

  it("keeps the fruit bowl on the table when its place is alone", () => {
    // KitchenFront: the bowl is a cylinder of radius 9 at v = 40, on desks
    // 0 and 4 (rows 0 and 2).
    for (const row of [0, 2])
      expect(kitchenTable(row, joins(false, false)).run[1]).toBeGreaterThan(
        40 + 9,
      );
  });

  it("draws no legs at a joined end, and the joined sections meet exactly", () => {
    // Every pattern of filled places in one column.
    for (let mask = 0; mask < 16; mask++) {
      const filled = [0, 1, 2, 3].map((r) => (mask >> r) & 1) as number[];
      for (const row of [0, 1, 2, 3]) {
        if (!filled[row]) continue;
        const j = joins(
          row > 0 && filled[row - 1] === 1,
          row < 3 && filled[row + 1] === 1,
        );
        const ends = legEnds(row, j);
        expect(ends.includes("back")).toBe(!j.before);
        expect(ends.includes("front")).toBe(!j.after);
        expect(ends).not.toContain("middle");
        if (j.after) {
          const end = kitchenTable(row, j).run[1];
          const nextStart = kitchenTable(
            row + 1,
            joins(true, row + 1 < 3 && filled[row + 2] === 1),
          ).run[0];
          expect(end).toBe(nextStart + ROW_V);
        }
      }
    }
  });

  it("draws a full column as the one long table it was, legs only at its two ends", () => {
    const sections = [0, 1, 2, 3].map((row) =>
      kitchenTable(row, joins(row > 0, row < 3)),
    );
    expect(sections.map((s) => s.run)).toEqual([
      [-24, 60],
      [-60, 60],
      [-60, 60],
      [-60, 42],
    ]);
    expect(sections.map((s) => s.legsAt)).toEqual([[3], [], [], [95]]);
  });
});

describe("sofaArms", () => {
  // Rows 0-1 share one sofa and rows 2-3 another: the partner of an even
  // row is the row after it, of an odd row the row before.
  it("gives a place without its sofa partner an arm at both ends", () => {
    for (const row of [0, 1, 2, 3])
      for (const other of [false, true]) {
        // The neighbour on the far side is another sofa: it changes nothing.
        const j =
          row % 2 === 0
            ? joins(other && row > 0, false)
            : joins(false, other && row < 3);
        expect(sofaArms(row, j)).toEqual({ back: true, front: true });
      }
  });

  it("keeps one outer arm per place when both places of the sofa are filled", () => {
    expect(sofaArms(0, joins(false, true))).toEqual({
      back: true,
      front: false,
    });
    expect(sofaArms(1, joins(true, false))).toEqual({
      back: false,
      front: true,
    });
    expect(sofaArms(2, joins(true, true))).toEqual({
      back: true,
      front: false,
    });
    expect(sofaArms(3, joins(true, false))).toEqual({
      back: false,
      front: true,
    });
  });
});
