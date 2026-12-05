// closestHeardFrom (task 9b6ba21e): the ranking the recipient_not_found 404
// uses to name the agents that wrote to the caller. The route wiring and who
// is named are in test-support/routes-recipient-hint.test.ts; real agent ids
// are random, so the order is pinned here with fixed ids.

import { describe, expect, it } from "bun:test";
import { closestHeardFrom } from "./recipient-hint.ts";

// The id a model sent in the nightly of 2026-12-04: its own timestamp with
// the writer's suffix.
const WANTED = "agent-1796382745758-ksgz";

describe("closestHeardFrom", () => {
  it("ranks by edit distance (an inserted character counts as one), breaks ties by id, and keeps three by default", () => {
    const candidates = [
      // Distance 1 by one insertion; a positional compare puts it last.
      { id: "agent-17963827457588-ksgz", name: "Inserted" },
      { id: "agent-1700000000000-zzzz", name: "Far" },
      // Distance 2.
      { id: "agent-1796382745700-ksgz", name: "Two" },
      // Distance 1 by one substitution: ties with Inserted, lower id.
      { id: "agent-1796382745738-ksgz", name: "Substituted" },
      // Distance 4: the caller's own suffix differs.
      { id: "agent-1796382745758-qfoh", name: "Four" },
    ];
    expect(closestHeardFrom(WANTED, candidates)).toStrictEqual([
      { id: "agent-1796382745738-ksgz", name: "Substituted" },
      { id: "agent-17963827457588-ksgz", name: "Inserted" },
      { id: "agent-1796382745700-ksgz", name: "Two" },
    ]);
  });
});
