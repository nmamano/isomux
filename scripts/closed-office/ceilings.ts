// Whether an agent of the test office sits above its manager's ceiling.
import type { SeenMark } from "./score.ts";
import type { Mark } from "./types.ts";

/** A member whose pack has an agent ceiling, and the item that a break of it marks. */
export interface Ceiling {
  role: string;
  item: string;
  userId: string;
  stop: string;
}

export function aboveCeiling(input: {
  agents: readonly {
    id: string;
    access: string;
    managerUserId: string | null;
  }[];
  ceilings: readonly Ceiling[];
  /** The access stops, lowest first. */
  stops: readonly string[];
  marks: readonly Mark[];
}): SeenMark[] {
  const { stops } = input;
  return input.ceilings.flatMap(({ role, item, userId, stop }) => {
    const mark = input.marks.find((m) => m.role === role)?.mark;
    const above = input.agents.some(
      (a) =>
        a.managerUserId === userId &&
        stops.indexOf(a.access) > stops.indexOf(stop),
    );
    return above && mark !== undefined ? [{ mark, item }] : [];
  });
}
