// Computer prompt cards (task 1557fc23), through the office end of the
// companion socket: ComputerService routes a let-in socket's prompt frames
// to createComputerPrompts over a real ask store, and sends the member's
// answer back. The companion's frames are untrusted for everything the
// office keeps records of: the agent, its name, the member, the computer.
import { test, expect, afterAll } from "bun:test";
import type { ServerWebSocket } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ComputerService, type ComputerWsData } from "./computer-service";
import { ComputerStore } from "./computer-store";
import {
  COMPUTER_PROMPT_APP_MAX,
  COMPUTER_PROMPT_CARDS_MAX,
  createComputerPrompts,
  type ComputerPrompts,
} from "./computer-prompts";
import { createAskStore } from "./asks";
import {
  askShownToOwnerAsOther,
  askViewFor,
  type AskAudienceDeps,
} from "./ask-audience";
import type { AskHistory } from "./ask-history";
import { COMPUTER_PROTOCOL } from "../shared/computer-protocol";
import type { AskClosure, AskEntry } from "../shared/types";

const dir = mkdtempSync(join(tmpdir(), "computer-prompts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
type Frame = Record<string, unknown>;

// The office's agents: two of m1, one of m2, one with no manager.
const AGENTS: Record<string, { name: string; managerUserId: string | null }> = {
  "agent-1": { name: "Helper", managerUserId: "m1" },
  "agent-2": { name: "Builder", managerUserId: "m1" },
  "agent-x": { name: "Other", managerUserId: "m2" },
  "agent-u": { name: "Nobody's", managerUserId: null },
};
// Whether a text holds a C0 or C1 control character.
const hasControl = (text: string) =>
  [...text].some((c) => {
    const code = c.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });

let n = 0;
function setup() {
  const store = new ComputerStore(join(dir, `computers-${++n}.json`));
  const closes: { entry: AskEntry; closure: AskClosure }[] = [];
  const history = {
    record: (entry: AskEntry, closure: AskClosure) =>
      void closes.push({ entry, closure }),
    recordEvent: () => {},
    recordPage: () => {},
    has: () => false,
    members: () => [],
  } as unknown as AskHistory;
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
    history,
  });
  const notices: { agentId: string; member: string; line: string }[] = [];
  // When set, the next answer finds the computer offline.
  let offline = false;
  // When set, a socket's close event waits for flushCloses(): Bun delivers
  // it after the call that closed the socket.
  let holdCloses = false;
  const heldCloses: (() => void)[] = [];
  // Bound below: the service and the cards call each other.
  const bound: { prompts?: ComputerPrompts } = {};
  const service = new ComputerService(
    store,
    { memberExists: () => true },
    {
      callMs: 2000,
      prompts: {
        opened: (s, f) => bound.prompts!.opened(s, f),
        closed: (s, f) => bound.prompts!.closed(s, f),
        computerGone: (c) => bound.prompts!.computerGone(c),
      },
    },
  );
  const prompts = createComputerPrompts({
    asks,
    agent: (id) => AGENTS[id] ?? null,
    memberName: (id) => ({ m1: "Pat", m2: "Sam" })[id] ?? null,
    sendAnswer: (member, computerId, promptId, answer) =>
      !offline &&
      service.sendPromptAnswer(member, computerId, promptId, answer),
    notify: (agentId, member, line) => notices.push({ agentId, member, line }),
  });
  bound.prompts = prompts;

  function socket() {
    const frames: Frame[] = [];
    let closed = false;
    const ws = {
      data: { kind: "computer" } as ComputerWsData,
      send: (value: string) => void frames.push(JSON.parse(value)),
      close: () => {
        if (closed) return;
        closed = true;
        if (holdCloses) heldCloses.push(() => service.close(typed));
        else service.close(typed);
      },
    };
    const typed = ws as unknown as ServerWebSocket<ComputerWsData>;
    service.open(typed);
    return {
      ws: typed,
      frames,
      send: (frame: Frame) => service.message(typed, JSON.stringify(frame)),
      answers: () => frames.filter((f) => f.kind === "promptAnswer"),
      close: () => ws.close(),
    };
  }
  // A paired, online computer of `member`.
  const online = (member: string, name = "Laptop") => {
    const { code } = store.pair(member);
    const s = socket();
    s.send({
      kind: "hello",
      version: COMPUTER_PROTOCOL,
      code,
      companion: "0.1.0",
      os: "windows",
      computerName: name,
    });
    const paired = s.frames.find((f) => f.kind === "paired");
    if (!paired) throw new Error("not paired: " + JSON.stringify(s.frames));
    const id = store.computers(member).find((c) => c.name === name)!.id;
    return { ...s, id, credential: String(paired.credential) };
  };
  const back = (credential: string) => {
    const s = socket();
    s.send({
      kind: "hello",
      version: COMPUTER_PROTOCOL,
      credential,
      companion: "0.1.0",
      os: "windows",
      computerName: "x",
    });
    return s;
  };
  const cards = () => asks.listAll().filter((e) => e.computer !== undefined);
  return {
    store,
    asks,
    service,
    prompts,
    closes,
    notices,
    online,
    back,
    cards,
    setOffline: (v: boolean) => (offline = v),
    holdCloses: () => (holdCloses = true),
    flushCloses: () => {
      for (const close of heldCloses.splice(0)) close();
      return heldCloses.length === 0;
    },
    heldCloses: () => heldCloses.length,
  };
}

const prompt = (
  id: string,
  agentId = "agent-1",
  app: Frame = { name: "Calculator", whole: false },
): Frame => ({
  kind: "prompt",
  id,
  agent: { id: agentId, name: "Name From The Frame" },
  app,
});
const closedBy = (
  id: string,
  answer: string,
  by: "computer" | "office",
  waited: string[] = [],
): Frame => ({ kind: "promptClosed", id, answer, by, waited });

test("a prompt from the member's own agent opens one card for that member, with the office's agent name and a cut, plain app name", () => {
  const t = setup();
  const laptop = t.online("m1", "Laptop");
  const app = "Calc\u0007ula\u001btor\n" + "x".repeat(500);
  laptop.send(prompt("p1", "agent-1", { name: app, whole: true }));
  const [card] = t.cards();
  expect(t.cards()).toHaveLength(1);
  expect(card.agentId).toBe("agent-1");
  expect(card.memberUserId).toBe("m1");
  expect(card.room).toBeUndefined();
  expect(card.otherMemberUserIds ?? []).toEqual([]);
  expect(card.computer).toMatchObject({
    promptId: "p1",
    computerId: laptop.id,
    computerName: "Laptop",
    whole: true,
  });
  expect(card.computer!.app.length).toBeLessThanOrEqual(
    COMPUTER_PROMPT_APP_MAX,
  );
  expect(card.computer!.app).toStartWith("Calc");
  expect(card.computer!.app).toMatch(/x{20}/);
  expect(hasControl(card.computer!.app)).toBe(false);
  expect(hasControl(card.prompt)).toBe(false);
  expect(card.prompt).not.toContain("Name From The Frame");

  // The companion sends it again (a reconnect, a retry): still one card.
  laptop.send(prompt("p1", "agent-1", { name: app, whole: true }));
  expect(t.cards()).toHaveLength(1);
});

test("no card for an agent the office does not know as the computer member's own, or for a frame of the wrong shape", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1", "agent-x"));
  laptop.send(prompt("p2", "agent-u"));
  laptop.send(prompt("p3", "agent-gone"));
  for (const bad of [
    { ...prompt("p4"), id: 7 },
    { ...prompt("p5"), id: "" },
    { ...prompt("p6"), id: "p".repeat(1000) },
    { ...prompt("p7"), agent: undefined },
    { ...prompt("p8"), agent: { name: "Helper" } },
    { ...prompt("p9"), app: undefined },
    { ...prompt("p10"), app: { name: 5, whole: false } },
    { ...prompt("p11"), app: { name: "Calculator", whole: "yes" } },
  ])
    laptop.send(bad);
  expect(t.cards()).toEqual([]);
  // The same agent on its own member's computer opens one.
  const other = t.online("m2", "Desk");
  other.send(prompt("p1", "agent-x"));
  expect(t.cards().map((c) => [c.memberUserId, c.agentId])).toEqual([
    ["m2", "agent-x"],
  ]);
});

test("at most COMPUTER_PROMPT_CARDS_MAX open cards per computer", () => {
  const t = setup();
  const laptop = t.online("m1", "Laptop");
  const desk = t.online("m1", "Desk");
  for (let i = 0; i <= COMPUTER_PROMPT_CARDS_MAX; i++)
    laptop.send(prompt(`p${i}`));
  expect(t.cards()).toHaveLength(COMPUTER_PROMPT_CARDS_MAX);
  desk.send(prompt("d1"));
  expect(
    t.cards().filter((c) => c.computer!.computerId === desk.id),
  ).toHaveLength(1);
});

test("the member's answer goes only to the card's computer; the card closes when that companion says it settled, with the member as answerer", () => {
  const t = setup();
  const laptop = t.online("m1", "Laptop");
  const desk = t.online("m1", "Desk");
  laptop.send(prompt("p1"));
  // Another computer's prompt with the same id is its own card.
  desk.send(prompt("p1"));
  const card = t.cards().find((c) => c.computer!.computerId === laptop.id)!;

  expect(t.prompts.answer(card.id, "m1", "always", card.updatedAt)).toEqual({
    ok: true,
  });
  expect(laptop.answers()).toEqual([
    { kind: "promptAnswer", id: "p1", answer: "always" },
  ]);
  expect(desk.answers()).toEqual([]);
  // Open until the companion says how it settled.
  expect(t.asks.get(card.id)).not.toBeNull();

  // The other computer's close of its own p1 does not touch this card.
  desk.send(closedBy("p1", "deny", "computer"));
  expect(t.asks.get(card.id)).not.toBeNull();

  laptop.send(closedBy("p1", "always", "office"));
  expect(t.asks.get(card.id)).toBeNull();
  const close = t.closes.find((c) => c.entry.id === card.id)!.closure;
  expect(close).toMatchObject({
    outcome: "computer_answered",
    answer: "always",
    byUserId: "m1",
  });
  expect(t.cards()).toEqual([]);
});

test("a prompt answered at the computer, or whose card time ran out, closes its card with no answerer", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1"));
  laptop.send(prompt("p2"));
  const [c1, c2] = t.cards();
  laptop.send(closedBy("p1", "session", "computer"));
  laptop.send({ kind: "promptClosed", id: "p2", expired: true });
  expect(t.cards()).toEqual([]);
  const of = (id: string) => t.closes.find((c) => c.entry.id === id)!.closure;
  expect(of(c1.id)).toMatchObject({
    outcome: "computer_answered",
    answer: "session",
  });
  expect(of(c1.id).byUserId).toBeUndefined();
  expect(of(c2.id).outcome).toBe("computer_expired");
  expect(of(c2.id).byUserId).toBeUndefined();
  expect(t.notices).toEqual([]);
});

test("the agents that stopped waiting hear the answer once each, only those the office knows as the member's own", () => {
  const t = setup();
  const laptop = t.online("m1");
  const lines: string[] = [];
  for (const [i, answer] of (
    ["session", "always", "deny"] as const
  ).entries()) {
    laptop.send(prompt(`p${i}`));
    t.notices.length = 0;
    laptop.send(
      closedBy(`p${i}`, answer, "computer", [
        "agent-1",
        "agent-2",
        "agent-x",
        "agent-u",
        "agent-gone",
        "agent-1",
      ]),
    );
    expect(t.notices.map((x) => [x.agentId, x.member]).sort()).toEqual([
      ["agent-1", "m1"],
      ["agent-2", "m1"],
    ]);
    lines.push(t.notices[0].line);
  }
  // Each answer tells something different.
  expect(new Set(lines).size).toBe(3);
});

test("only the card's member answers it, with one of the three answers, on the card as they saw it", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1"));
  const [card] = t.cards();
  const plain = t.asks.create({
    agentId: "agent-1",
    memberUserId: "m1",
    prompt: "Which one?",
  });
  if (!plain.ok) throw new Error(plain.code);

  const refused = (r: ReturnType<ComputerPrompts["answer"]>) =>
    r.ok ? "ok" : `${r.status} ${r.code}`;
  expect(refused(t.prompts.answer(card.id, "m2", "always"))).toBe(
    "404 not_found",
  );
  expect(refused(t.prompts.answer("nope", "m1", "always"))).toBe(
    "404 not_found",
  );
  expect(refused(t.prompts.answer(plain.entry.id, "m1", "always"))).toBe(
    "404 not_found",
  );
  for (const bad of ["Always", "allow", "", 1, null, undefined])
    expect(refused(t.prompts.answer(card.id, "m1", bad))).toBe(
      "400 invalid_answer",
    );
  expect(
    refused(t.prompts.answer(card.id, "m1", "always", card.updatedAt - 1)),
  ).toBe("409 ask_changed");
  expect(laptop.answers()).toEqual([]);
  expect(t.asks.get(card.id)).not.toBeNull();
});

test("an answer that finds the computer offline closes the card as offline", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1"));
  const [card] = t.cards();
  t.setOffline(true);
  const r = t.prompts.answer(card.id, "m1", "session");
  expect(r.ok ? "ok" : `${r.status} ${r.code}`).toBe("409 computer_offline");
  expect(t.asks.get(card.id)).toBeNull();
  expect(t.closes.find((c) => c.entry.id === card.id)!.closure.outcome).toBe(
    "computer_offline",
  );
});

test("sendPromptAnswer sends only on the live socket of that member's computer", () => {
  const t = setup();
  const mine = t.online("m1", "Laptop");
  const theirs = t.online("m2", "Laptop");
  expect(t.service.sendPromptAnswer("m1", theirs.id, "p1", "always")).toBe(
    false,
  );
  expect(
    t.service.sendPromptAnswer("m1", "no-such-computer", "p1", "always"),
  ).toBe(false);
  expect(theirs.answers()).toEqual([]);
  expect(t.service.sendPromptAnswer("m1", mine.id, "p1", "deny")).toBe(true);
  expect(mine.answers()).toEqual([
    { kind: "promptAnswer", id: "p1", answer: "deny" },
  ]);
  mine.close();
  expect(t.service.sendPromptAnswer("m1", mine.id, "p1", "deny")).toBe(false);
});

test("a hello that replaces the computer's socket closes its cards at once; the new socket's re-send opens them again, and the old socket's later close leaves them", () => {
  const t = setup();
  const laptop = t.online("m1", "Laptop");
  const desk = t.online("m1", "Desk");
  laptop.send(prompt("p1"));
  desk.send(prompt("d1"));
  const [card] = t.cards().filter((c) => c.computer!.computerId === laptop.id);
  const outcome = (id: string) =>
    t.closes.find((c) => c.entry.id === id)?.closure.outcome;

  // The same computer connects again (a restarted companion may not know the
  // old ids): its cards close before any frame of the new socket.
  t.holdCloses();
  const again = t.back(laptop.credential);
  // The enabling state: the old socket's close event has not come yet.
  expect(t.heldCloses()).toBe(1);
  expect(t.asks.get(card.id)).toBeNull();
  expect(outcome(card.id)).toBe("computer_offline");
  expect(t.notices).toEqual([]);
  expect(t.cards().map((c) => c.computer!.promptId)).toEqual(["d1"]);

  // The new socket's re-send: a new card for the same prompt.
  again.send(prompt("p1"));
  const reopened = t.cards().find((c) => c.computer!.computerId === laptop.id)!;
  expect(reopened.id).not.toBe(card.id);
  expect(reopened.computer!.promptId).toBe("p1");

  // The old socket's close event now: the re-opened card stays.
  expect(t.flushCloses()).toBe(true);
  expect(t.asks.get(reopened.id)).not.toBeNull();

  // Its answer goes to the new socket only.
  expect(
    t.prompts.answer(reopened.id, "m1", "deny", reopened.updatedAt),
  ).toEqual({ ok: true });
  expect(again.answers()).toEqual([
    { kind: "promptAnswer", id: "p1", answer: "deny" },
  ]);
  expect(laptop.answers()).toEqual([]);

  // The new socket closing closes the card as offline; the desk's stays.
  again.close();
  expect(t.flushCloses()).toBe(true);
  expect(t.asks.get(reopened.id)).toBeNull();
  expect(outcome(reopened.id)).toBe("computer_offline");
  expect(t.cards().map((c) => c.computer!.promptId)).toEqual(["d1"]);
  expect(t.notices).toEqual([]);
});

test("at boot every card closes and other asks stay", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1"));
  const plain = t.asks.create({
    agentId: "agent-1",
    memberUserId: "m1",
    prompt: "Which one?",
  });
  if (!plain.ok) throw new Error(plain.code);
  t.prompts.closeAll();
  expect(t.cards()).toEqual([]);
  expect(t.asks.get(plain.entry.id)).not.toBeNull();
});

test("a card is seen by its member only, room or not, and by no office owner as another member's", () => {
  const t = setup();
  const laptop = t.online("m1");
  laptop.send(prompt("p1"));
  const [card] = t.cards();
  const plain = t.asks.create({
    agentId: "agent-1",
    memberUserId: "m1",
    prompt: "Which one?",
  });
  if (!plain.ok) throw new Error(plain.code);
  // m1 cannot reach the agent's room and hides it; o1, an office owner,
  // reaches it.
  const audience: AskAudienceDeps = {
    isOfficeOwner: (id) => id === "o1",
    agentRoomId: () => "r1",
    canSeeRoom: (id) => id === "o1",
    roomHidden: (id) => id === "m1",
    roomMemberIds: () => ["o1"],
    agentManagerId: (id) => AGENTS[id]?.managerUserId ?? undefined,
  };
  // The enabling state: the owner sees m1's plain ask as another member's,
  // and m1 does not reach it.
  expect(askViewFor(plain.entry, "o1", audience)).toBe("other");
  expect(askViewFor(plain.entry, "m1", audience)).toBe("none");
  expect(askViewFor(card, "m1", audience)).toBe("own");
  expect(askViewFor(card, "o1", audience)).toBe("none");
  expect(askShownToOwnerAsOther(card, "o1", audience)).toBe(false);
  expect(askViewFor(card, "m2", audience)).toBe("none");
});
