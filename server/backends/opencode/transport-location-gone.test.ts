// A resumed session whose folder is gone (task e3d8c811). A model can move
// its OpenCode session into another folder (2.4.4's session.move tool). When
// that folder is deleted and the server restarts, 2.4.4 answers the session's
// prompt, and only the prompt, with HTTP 404 and
// {"_tag":"LocationNotFoundError","location":{"directory":<gone>}} (measured
// on the real `opencode serve`, 2026-12-09). The transport moves the session
// back to the agent's folder and sends the prompt once more, so the agent
// keeps its context. When OpenCode refuses that, the failed turn names the
// session in sessionNotFound, and the manager starts a new conversation
// (agent-manager recoverGoneSession; see transport-session-gone.test.ts).
//
// What each test pins, and the mutant it was seen red on, is named above it.
import { afterEach, describe, expect, it } from "bun:test";
import { OpenCodeTransport } from "./transport.ts";
import {
  FAKE_CWD,
  FAKE_SESSION,
  failure,
  fakeOpenCode,
  fakeSupervisor,
  fixtureTurn,
  type FakeOptions,
} from "./fake-opencode-v2.ts";
import type { NormalizedEvent } from "../types.ts";

type Completion = Extract<NormalizedEvent, { kind: "turn_completed" }>;

const GONE = "/work/worktrees/t-gone";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(condition: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await Bun.sleep(2);
}

// OpenCode 2.4.4's answer for a session whose folder is gone, as measured.
const locationGone = (status = 404, extra: Record<string, unknown> = {}) =>
  Response.json(
    {
      _tag: "LocationNotFoundError",
      location: { directory: GONE },
      message: `Location not found: ${GONE}`,
      ...extra,
    },
    { status },
  );

// A transport that resumes FAKE_SESSION, with one scripted turn, and its
// first turn started.
function resumed(
  override: FakeOptions["override"],
  options: Omit<FakeOptions, "override" | "turns"> = {},
) {
  const fake = fakeOpenCode({
    turns: [fixtureTurn("text-reasoning")],
    override,
    ...options,
  });
  cleanups.push(fake.restore);
  const lease = fakeSupervisor();
  const transport = new OpenCodeTransport({
    cwd: FAKE_CWD,
    model: "provider/model",
    effort: "high",
    systemPrompt: "system",
    supervisor: lease.supervisor,
    sessionId: FAKE_SESSION,
  });
  cleanups.push(() => transport.close());
  const events: NormalizedEvent[] = [];
  void transport
    .send([{ type: "text", text: "go" }], (event) => events.push(event))
    .catch(() => undefined);
  const moves = () =>
    fake.calls("POST", new RegExp(`/session/${FAKE_SESSION}/move$`));
  const ended = async () => {
    await until(() => events.some((e) => e.kind === "turn_completed"));
    return events.find((e): e is Completion => e.kind === "turn_completed");
  };
  return { fake, transport, events, moves, ended };
}

// The first prompt meets the gone folder; later ones go to the fake.
function firstPromptGone(): FakeOptions["override"] {
  let prompts = 0;
  return (route) =>
    route === "prompt" && ++prompts === 1 ? locationGone() : undefined;
}

describe("a resumed OpenCode session whose folder is gone", () => {
  // MUTANTS: no move (the turn fails as a plain 404); a new input id on the
  // second prompt; the turn settled on the move's own busy period (decideEarly
  // takes a terminal frame while unarmed): it completes with no answer text.
  it("moves the session to the agent's folder and sends the prompt again", async () => {
    const t = resumed(firstPromptGone());
    const end = await t.ended();
    expect(end?.status).toBe("completed");
    expect(t.moves().map((r) => r.body)).toEqual([{ directory: FAKE_CWD }]);
    expect(t.fake.prompts()).toBe(2);
    // The 404 wrote no input, so the same input goes again.
    expect(t.fake.input(2)).toBe(t.fake.input(1));
    // The move came between the two prompts.
    const order = t.fake.requests
      .filter((r) => r.method === "POST")
      .map((r) => r.path.split("/").pop())
      .filter((p) => p === "prompt" || p === "move");
    expect(order).toEqual(["prompt", "move", "prompt"]);
    // The turn ended on the second prompt's run, not the move's: its answer
    // came before the completion.
    const completed = t.events.findIndex((e) => e.kind === "turn_completed");
    const answer = t.events.findIndex((e) => e.kind === "assistant_text");
    expect(answer).toBeGreaterThanOrEqual(0);
    expect(answer).toBeLessThan(completed);
    expect(t.events.filter((e) => e.kind === "turn_completed")).toHaveLength(1);
  });

  // MUTANTS: no notice; the notice after the completion; a notice that
  // names neither folder.
  it("tells the member, before the turn ends, which folder it continues in", async () => {
    const t = resumed(firstPromptGone());
    await t.ended();
    const completed = t.events.findIndex((e) => e.kind === "turn_completed");
    const notices = t.events
      .map((e, i) => ({ e, i }))
      .filter(
        ({ e }) =>
          e.kind === "system_text" &&
          JSON.stringify(e.text).includes(GONE) &&
          JSON.stringify(e.text).includes(FAKE_CWD),
      );
    expect(notices).toHaveLength(1);
    expect(notices[0].i).toBeLessThan(completed);
  });

  // MUTANT: a refused move ends the turn as a plain failure (no
  // sessionNotFound): every later message fails the same way.
  it("starts over when OpenCode refuses the move", async () => {
    const t = resumed((route) =>
      route === "prompt"
        ? locationGone()
        : route === "session.move"
          ? Response.json(
              {
                _tag: "InvalidRequestError",
                message: "Directory does not exist",
              },
              { status: 400 },
            )
          : undefined,
    );
    const end = await t.ended();
    expect(t.moves()).toHaveLength(1);
    expect(end?.status).toBe("failed");
    expect(end?.sessionNotFound).toBe(FAKE_SESSION);
    expect(t.fake.prompts()).toBe(1);
  });

  // MUTANTS: a loop of moves and prompts; a second failure as a plain 404.
  it("starts over when the prompt after the move meets the gone folder again", async () => {
    const t = resumed((route) =>
      route === "prompt" ? locationGone() : undefined,
    );
    const end = await t.ended();
    expect(end?.status).toBe("failed");
    expect(end?.sessionNotFound).toBe(FAKE_SESSION);
    expect(t.fake.prompts()).toBe(2);
    expect(t.moves()).toHaveLength(1);
  });

  // MUTANT: any move failure taken as a refusal. A move with no answer is a
  // server problem: the session keeps its id and its context.
  it("keeps the session when the move gets no answer", async () => {
    const t = resumed((route) =>
      route === "prompt"
        ? locationGone()
        : route === "session.move"
          ? Promise.reject(failure)
          : undefined,
    );
    const end = await t.ended();
    // The enabling condition: the move was sent.
    expect(t.moves()).toHaveLength(1);
    expect(end?.status).toBe("failed");
    expect(end?.sessionNotFound).toBeUndefined();
    expect(t.fake.prompts()).toBe(1);
  });

  // MUTANT: no stop check after the move.
  it("sends no second prompt after a stop during the move", async () => {
    const t = resumed(firstPromptGone(), {
      hold: { "session.move": "always" },
    });
    await until(() => t.fake.heldCount("session.move") === 1);
    expect(t.fake.heldCount("session.move")).toBe(1);
    await t.transport.abort();
    // A move that ignores the stop's signal still answers.
    t.fake.release("session.move");
    const end = await t.ended();
    expect(end?.status).toBe("interrupted");
    expect(t.fake.prompts()).toBe(1);
  });

  // MUTANT: promptSent stays true during the move. A steer admitted then is a
  // pending inbox row, which OpenCode runs before the prompt it should follow.
  it("refuses a steer during the move", async () => {
    const t = resumed(firstPromptGone(), {
      hold: { "session.move": "always" },
    });
    await until(() => t.fake.heldCount("session.move") === 1);
    expect(t.fake.heldCount("session.move")).toBe(1);
    expect(await t.transport.steer("and this", "steer-1")).toBe(false);
    t.fake.release("session.move");
    const end = await t.ended();
    expect(end?.status).toBe("completed");
    expect(t.fake.steerLog).toHaveLength(0);
  });

  // MUTANTS: the tag not checked; the status not checked; no size bound.
  for (const [why, answer] of [
    [
      "another error's 404",
      () =>
        Response.json(
          { _tag: "PermissionNotFoundError", location: { directory: GONE } },
          { status: 404 },
        ),
    ],
    ["the same body on a 500", () => locationGone(500)],
    [
      "a body over 4 KiB",
      () => locationGone(404, { padding: "x".repeat(5_000) }),
    ],
  ] as const)
    it(`does not move or start over for ${why}`, async () => {
      const t = resumed((route) => (route === "prompt" ? answer() : undefined));
      const end = await t.ended();
      // The enabling condition: the turn failed at that answer.
      expect(end?.status).toBe("failed");
      expect(end?.sessionNotFound).toBeUndefined();
      expect(t.moves()).toHaveLength(0);
      expect(t.fake.prompts()).toBe(1);
    });
});
