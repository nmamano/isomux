// The envelope's path (task 57e942cd), as the pitch video flies it: an eased
// arc from the sender to the receiver, lifted at most LIFT_CAP scene units
// (a third of the distance on a short hop), fading in and out at the ends.

import { describe, it, expect } from "bun:test";
import { flightPoint, LIFT_CAP } from "./message-flight.ts";

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

describe("flightPoint", () => {
  const from = { x: 100, y: 300 };
  const far = { x: 900, y: 500 };

  it("starts at the sender and ends at the receiver, invisible at both ends", () => {
    for (const [k, at] of [
      [0, from],
      [1, far],
    ] as const) {
      const p = flightPoint(from, far, k);
      expect({
        k,
        x: near(p.x, at.x),
        y: near(p.y, at.y),
        o: p.opacity,
      }).toEqual({ k, x: true, y: true, o: 0 });
    }
    // Past the ends too.
    expect(flightPoint(from, far, -0.2).opacity).toBe(0);
    expect(flightPoint(from, far, 1.2).opacity).toBe(0);
  });

  it("is fully visible mid-flight and fades near the ends", () => {
    expect(flightPoint(from, far, 0.5).opacity).toBe(1);
    const early = flightPoint(from, far, 0.05).opacity;
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(1);
    expect(near(flightPoint(from, far, 0.95).opacity, early)).toBe(true);
  });

  it("peaks halfway, LIFT_CAP above the straight line on a long flight, upwards in either direction", () => {
    for (const [a, b] of [
      [from, far],
      [far, from],
    ]) {
      const mid = flightPoint(a, b, 0.5);
      expect(near(mid.x, (a.x + b.x) / 2)).toBe(true);
      expect(near(mid.y, (a.y + b.y) / 2 - LIFT_CAP)).toBe(true);
    }
  });

  it("lifts a short hop by about a third of its length, under the cap", () => {
    const a = { x: 0, y: 0 };
    const dist = LIFT_CAP; // a hop so short its third is under the cap
    const b = { x: dist, y: 0 };
    const lift = -flightPoint(a, b, 0.5).y;
    expect(lift).toBeGreaterThan(dist * 0.3);
    expect(lift).toBeLessThan(dist * 0.4);
    expect(lift).toBeLessThan(LIFT_CAP);
  });

  it("moves forward all the way, slow at the ends and fast in the middle (eased)", () => {
    const xs = Array.from(
      { length: 21 },
      (_, i) => flightPoint(from, far, i / 20).x,
    );
    for (let i = 1; i < xs.length; i++)
      expect(xs[i]).toBeGreaterThan(xs[i - 1]);
    const firstStep = xs[1] - xs[0];
    const midStep = xs[11] - xs[10];
    expect(midStep).toBeGreaterThan(firstStep * 3);
  });
});
