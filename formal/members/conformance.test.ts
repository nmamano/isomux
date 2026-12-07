// The conformance block of Members.tla against the server.
//
// ROUTE_GUARDS: the guard of each route the model has, from the real route
// table.
//
// The seat part is driven through the real code, not read from its text:
// seatCall and createEnterpriseSeats with a fake fetchImpl and a temp state
// folder in each box state. A row passes only when the code does what the
// row says: which answers are which refusal (REFUSAL_BY_STATUS,
// SEAT_REFUSALS), which refusals mark the secret (SECRET_PROBLEMS), whether
// takeSeat calls and adds (TAKESEAT), the call each step sends (SEAT_CALLS),
// in which box states it sends it (STEP_CALLS_IN), that a failed uncheck
// still turns the box off (UNCHECK_ENDS_OFF), in which box states a paste
// then sends 0 with the old secret (PASTE_ZEROES_OLD_IN), and after which
// answers to a 0 with an old secret the office sends it again
// (LEAVING_KEEPS).
//
// INVITE_KINDS against the InviteKind type: KIND_KEYS below must name every
// kind (the type check fails otherwise), and the block must equal it.

import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

import type { InviteKind } from "../../shared/types.ts";
import {
  createEnterpriseSeats,
  seatCall,
  SEAT_REFUSALS as CODE_SEAT_REFUSALS,
  type EnterpriseSeats,
} from "../../server/enterprise-seats.ts";
import { API_ROUTES } from "../../server/routes/table.ts";
import {
  parseConformanceBlock,
  stringSet,
  type TlaValue,
} from "../tla-literal.ts";

const SPEC = readFileSync(join(import.meta.dir, "Members.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// A set of tuples of strings or numbers, as sorted JSON lines.
function tuples(name: string): string[][] {
  const v = def(name);
  if (v.kind !== "set") throw new Error(`${name}: expected a set`);
  return v.items.map((item) => {
    if (item.kind !== "seq") throw new Error(`${name}: expected <<..>>`);
    return item.items.map((x) => {
      if (x.kind === "string") return x.value;
      if (x.kind === "number") return String(x.value);
      throw new Error(`${name}: expected strings or numbers`);
    });
  });
}
const lines = (rows: string[][]) => rows.map((r) => JSON.stringify(r)).sort();

// --- ROUTE_GUARDS -------------------------------------------------------------

describe("Members.tla ROUTE_GUARDS", () => {
  it("is the guard of each modelled route in the route table", () => {
    const rows = tuples("ROUTE_GUARDS");
    expect(rows.length).toBeGreaterThan(0);
    const code = rows.map(([opId]) => {
      const route = API_ROUTES.find((r) => r.opId === opId);
      if (!route) throw new Error(`no route ${opId}`);
      if (route.auth.kind === "public") return [opId!, "public"];
      return [opId!, route.auth.guard];
    });
    expect(lines(code)).toEqual(lines(rows));
  });
});

// --- INVITE_KINDS -------------------------------------------------------------

// Every InviteKind, once: `satisfies` fails the type check on a kind missing
// here or one that is not a kind.
const KIND_KEYS = {
  owner: true,
  self: true,
  email: true,
  confirm: true,
} as const satisfies Record<InviteKind, true>;

describe("Members.tla INVITE_KINDS", () => {
  it("is the code's link kinds, and the modelled kinds are among them", () => {
    const kinds = stringSet(def("INVITE_KINDS"), "INVITE_KINDS");
    expect(kinds).toEqual(Object.keys(KIND_KEYS).sort());
    const modelled = stringSet(def("MODELED_KINDS"), "MODELED_KINDS");
    expect(modelled.filter((k) => !kinds.includes(k))).toEqual([]);
    expect(modelled).toEqual(["owner", "self"]);
  });
});

// --- The seat service answers -------------------------------------------------

const ANSWER = {
  company: "Acme",
  kind: "standard",
  seats: 5,
  inUse: 1,
  offices: 1,
} as const;

interface SentCall {
  members: number;
  add: boolean;
}

type Answer =
  | { kind: "status"; status: number; body?: unknown }
  | { kind: "throw" }
  | { kind: "hang" };

// A fetch that records each call's body (and in `secrets`, the secret it
// carried) and answers with `answer` for that secret.
function fakeFetch(
  answer: (secret: string) => Answer,
  sent: SentCall[],
  secrets: string[] = [],
): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as SentCall & {
      office: string;
    };
    const secret = String(
      (init?.headers as Record<string, string>).Authorization,
    ).replace(/^Bearer /, "");
    sent.push({ members: body.members, add: body.add });
    secrets.push(secret);
    const a = answer(secret);
    if (a.kind === "throw") throw new Error("network down");
    if (a.kind === "hang")
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("abort")),
        ),
      );
    return Response.json(a.body ?? {}, { status: a.status });
  }) as typeof fetch;
}

// The answers that are no refusal and no ok: each must read "unreachable".
const UNREACHABLE: Answer[] = [
  { kind: "status", status: 500 },
  { kind: "status", status: 302 },
  { kind: "status", status: 404 },
  { kind: "status", status: 200, body: { company: "Acme" } },
  { kind: "throw" },
  { kind: "hang" },
];
const TIMEOUT_MS = 50;

describe("Members.tla REFUSAL_BY_STATUS and SEAT_REFUSALS", () => {
  it("maps each refusal status to its refusal, and every other answer to unreachable", async () => {
    const pairs = tuples("REFUSAL_BY_STATUS");
    const call = (a: Answer) =>
      seatCall({
        url: "http://seats.invalid/",
        secret: "s",
        office: "o",
        members: 1,
        add: true,
        timeoutMs: TIMEOUT_MS,
        fetchImpl: fakeFetch(() => a, []),
      });
    const code: string[][] = [];
    for (const [status] of pairs) {
      const r = await call({ kind: "status", status: Number(status) });
      code.push([status!, r.kind === "refused" ? r.reason : r.kind]);
    }
    expect(lines(code)).toEqual(lines(pairs));
    for (const a of UNREACHABLE)
      expect((await call(a)).kind).toBe("unreachable");
    expect(
      (await call({ kind: "status", status: 200, body: ANSWER })).kind,
    ).toBe("ok");
    // Each refusal is one status's, and the code's list is the block's.
    const refusals = stringSet(def("SEAT_REFUSALS"), "SEAT_REFUSALS");
    expect([...CODE_SEAT_REFUSALS].map(String).sort()).toEqual(refusals);
    expect(pairs.map(([, r]) => r!).sort()).toEqual(refusals);
  });
});

// --- The box ------------------------------------------------------------------

type BoxState = "connected" | "noSecret" | "locked" | "off";
const BOX_STATES: BoxState[] = ["connected", "noSecret", "locked", "off"];
const OFFICE = "a".repeat(32);
const SECRET = "secret-1";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// A seat store started on a state folder written in `state`, as the code
// writes it, with a fake service.
function boxIn(
  state: BoxState,
  answer: (secret: string) => Answer,
  countMembers: () => number = () => 3,
) {
  const root = mkdtempSync(join(tmpdir(), "members-conformance-"));
  roots.push(root);
  if (state !== "off") {
    writeFileSync(
      join(root, "enterprise-seats.json"),
      JSON.stringify({
        enabled: true,
        officeId: OFFICE,
        accepted: state === "locked" ? null : { ...ANSWER, checkedAt: 1 },
        problem: null,
      }),
    );
  }
  if (state === "connected") {
    mkdirSync(join(root, "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, "secrets", "enterprise-seats.key"), SECRET);
  }
  const sent: SentCall[] = [];
  const secrets: string[] = [];
  const seats = createEnterpriseSeats({
    stateRoot: root,
    countMembers,
    installKind: "self-hosted",
    publicOrigin: () => null,
    url: "http://seats.invalid/",
    timeoutMs: TIMEOUT_MS,
    fetchImpl: fakeFetch(answer, sent, secrets),
  });
  // The fixture's state, as the code reads it.
  const view = seats.view();
  expect({
    state,
    enabled: view.enabled,
    locked: view.locked,
    connected: view.connected !== null,
    problem: view.problem,
  }).toEqual({
    state,
    enabled: state !== "off",
    locked: state === "locked",
    connected: state === "connected" || state === "noSecret",
    problem: state === "noSecret" ? "bad_secret" : null,
  });
  return { seats, sent, secrets, root };
}

const okAnswer = (): Answer => ({ kind: "status", status: 200, body: ANSWER });

// Wait until the serial chain has run a release (fire and forget): a step
// queued behind it settles after it. setEnabled(true) sends no call.
const drain = (seats: EnterpriseSeats) => seats.setEnabled(true);

// The answers a connected box can get, by the TAKESEAT case name.
function answersFor(c: string): Answer[] {
  if (c === "ok") return [okAnswer()];
  if (c === "unreachable") return UNREACHABLE;
  const status = tuples("REFUSAL_BY_STATUS").find(([, r]) => r === c)?.[0];
  if (!status) throw new Error(`TAKESEAT case ${c} has no answer`);
  return [{ kind: "status", status: Number(status) }];
}

describe("Members.tla TAKESEAT", () => {
  it("is whether takeSeat calls and runs the add, for each answer and box state", async () => {
    const rows = tuples("TAKESEAT");
    const cases = rows.map(([c]) => c!);
    // Every answer and every box state other than connected has a row.
    expect(cases.sort()).toEqual(
      [
        "ok",
        "unreachable",
        ...stringSet(def("SEAT_REFUSALS"), "SEAT_REFUSALS"),
        "noSecret",
        "locked",
        "off",
      ].sort(),
    );
    const code: string[][] = [];
    for (const [c] of rows) {
      const state: BoxState =
        c === "noSecret" || c === "locked" || c === "off" ? c : "connected";
      const answers = state === "connected" ? answersFor(c!) : [okAnswer()];
      const seen = new Set<string>();
      for (const a of answers) {
        const { seats, sent } = boxIn(state, () => a);
        let added = false;
        const r = await seats.takeSeat(() => {
          added = true;
          return "v";
        });
        expect(r.ok).toBe(added);
        seen.add(
          JSON.stringify([
            c,
            sent.length > 0 ? "call" : "noCall",
            added ? "add" : "noAdd",
          ]),
        );
      }
      // Every answer of one case does the same.
      expect(seen.size).toBe(1);
      code.push(JSON.parse([...seen][0]!) as string[]);
    }
    expect(lines(code)).toEqual(lines(rows));
  });
});

describe("Members.tla SECRET_PROBLEMS", () => {
  it("is the refusals of a takeSeat call that Settings then shows as the secret's problem", async () => {
    const marked: string[] = [];
    for (const reason of stringSet(def("SEAT_REFUSALS"), "SEAT_REFUSALS")) {
      const [a] = answersFor(reason);
      const { seats } = boxIn("connected", () => a!);
      await seats.takeSeat(() => "v");
      const problem = seats.view().problem;
      if (problem !== null) {
        expect(problem).toBe(reason as typeof problem);
        marked.push(reason);
      }
    }
    expect(marked.sort()).toEqual(
      stringSet(def("SECRET_PROBLEMS"), "SECRET_PROBLEMS"),
    );
  });
});

// --- The call of each step -------------------------------------------------

const PASTED = "secret-2";
type Step = "takeSeat" | "release" | "checkIn" | "paste" | "uncheck";
const STEPS: Step[] = ["takeSeat", "release", "checkIn", "paste", "uncheck"];

async function runStep(seats: EnterpriseSeats, step: Step): Promise<void> {
  if (step === "takeSeat") await seats.takeSeat(() => "v");
  else if (step === "release") {
    seats.release();
    await drain(seats);
  } else if (step === "checkIn") await seats.checkIn();
  else if (step === "paste") await seats.pasteSecret(PASTED);
  else await seats.setEnabled(false);
}

describe("Members.tla SEAT_CALLS and STEP_CALLS_IN", () => {
  it("is the call each step sends, and the box states in which it sends it", async () => {
    const shapes = new Map(
      tuples("SEAT_CALLS").map(([step, members, add]) => [
        step!,
        { members: members!, add: add! },
      ]),
    );
    expect([...shapes.keys()].sort()).toEqual([...STEPS].sort());
    const callsIn: string[][] = [];
    for (const step of STEPS) {
      for (const state of BOX_STATES) {
        const { seats, sent, secrets } = boxIn(state, okAnswer, () => 3);
        await runStep(seats, step);
        // A paste's call with the secret it replaces is PASTE_ZEROES_OLD_IN's.
        const own =
          step === "paste"
            ? sent.filter((_, i) => secrets[i] === PASTED)
            : sent;
        expect(own.length).toBeLessThanOrEqual(1);
        if (own.length > 0) callsIn.push([step, state]);
        for (const c of own) checkShape(step, c);
      }
    }
    expect(lines(callsIn)).toEqual(lines(tuples("STEP_CALLS_IN")));

    function checkShape(step: Step, c: SentCall) {
      const shape = shapes.get(step)!;
      const members =
        shape.members === "zero"
          ? 0
          : shape.members === "count"
            ? 3
            : shape.members === "countPlus1"
              ? 4
              : NaN;
      expect({ step, ...c }).toEqual({
        step,
        members,
        add: shape.add === "true",
      });
    }
  });

  it("reads the member count when the call is sent, not when the step is queued", async () => {
    // The first takeSeat holds the chain until `open`; every step queued
    // behind it must send the count of the moment it is sent.
    let count = 3;
    let open: () => void = () => {};
    const held = new Promise<void>((r) => (open = r));
    let first = true;
    const sent: SentCall[] = [];
    const root = mkdtempSync(join(tmpdir(), "members-conformance-"));
    roots.push(root);
    writeFileSync(
      join(root, "enterprise-seats.json"),
      JSON.stringify({
        enabled: true,
        officeId: OFFICE,
        accepted: { ...ANSWER, checkedAt: 1 },
        problem: null,
      }),
    );
    mkdirSync(join(root, "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, "secrets", "enterprise-seats.key"), SECRET);
    const record = fakeFetch(okAnswer, sent);
    const seats = createEnterpriseSeats({
      stateRoot: root,
      countMembers: () => count,
      installKind: "self-hosted",
      publicOrigin: () => null,
      url: "http://seats.invalid/",
      timeoutMs: 5_000,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        if (first) {
          first = false;
          await held;
        }
        return record(url, init);
      }) as typeof fetch,
    });
    const a = seats.takeSeat(() => "a");
    // a's call is out (its fetch waits on `held`) with the count of 3.
    for (let i = 0; i < 100 && first; i++) await Promise.resolve();
    expect(first).toBe(false);
    const b = seats.takeSeat(() => "b");
    seats.release();
    const c = seats.checkIn();
    count = 7;
    open();
    await Promise.all([a, b, c]);
    expect(sent).toEqual([
      { members: 4, add: true },
      { members: 8, add: true },
      { members: 7, add: false },
      { members: 7, add: false },
    ]);
  });
});

describe("Members.tla UNCHECK_ENDS_OFF", () => {
  it("is the answers to the uncheck after which the box is off with no secret", async () => {
    const answers: Record<string, Answer> = {
      ok: okAnswer(),
      refused: { kind: "status", status: 401 },
      unreachable: { kind: "status", status: 500 },
    };
    const off: string[] = [];
    for (const [name, a] of Object.entries(answers)) {
      const { seats, sent, root } = boxIn("connected", () => a);
      const view = await seats.setEnabled(false);
      expect(sent).toEqual([{ members: 0, add: false }]);
      // Off, nothing accepted, and the secret file the store wrote is gone.
      const keyKept = existsSync(join(root, "secrets", "enterprise-seats.key"));
      if (!view.enabled && view.connected === null && !keyKept) off.push(name);
    }
    expect(off.sort()).toEqual(
      stringSet(def("UNCHECK_ENDS_OFF"), "UNCHECK_ENDS_OFF"),
    );
  });
});

// --- Leaving an account -------------------------------------------------------

describe("Members.tla PASTE_ZEROES_OLD_IN", () => {
  it("is the box states in which an ok paste of another secret then sends members 0 with the old one", async () => {
    const zeroesIn: string[] = [];
    for (const state of BOX_STATES) {
      const { seats, sent, secrets } = boxIn(state, okAnswer);
      await seats.pasteSecret(PASTED);
      const other = sent.filter((_, i) => secrets[i] !== PASTED);
      // Any such call is members 0 with the secret the paste replaced.
      for (const [i, c] of sent.entries())
        if (secrets[i] !== PASTED)
          expect([state, secrets[i], c]).toEqual([
            state,
            SECRET,
            { members: 0, add: false },
          ]);
      if (other.length > 0) zeroesIn.push(state);
    }
    expect(zeroesIn.sort()).toEqual(
      stringSet(def("PASTE_ZEROES_OLD_IN"), "PASTE_ZEROES_OLD_IN"),
    );
  });
});

describe("Members.tla LEAVING_KEEPS", () => {
  // The answers to a call, by answer name: ok, unreachable, each refusal.
  function answersByName(): [string, Answer[]][] {
    return [
      ["ok", [okAnswer()]],
      ["unreachable", UNREACHABLE],
      ...stringSet(def("SEAT_REFUSALS"), "SEAT_REFUSALS").map(
        (r) => [r, answersFor(r)] as [string, Answer[]],
      ),
    ];
  }

  // Whether a check-in after `leave` sends members 0 with the old secret
  // once every call answers ok.
  async function keptAfter(
    leave: (
      seats: EnterpriseSeats,
      setAnswer: (a: Answer) => void,
    ) => Promise<void>,
  ): Promise<boolean> {
    let current: Answer = okAnswer();
    // Only the old secret gets `current`; the pasted one is always ok.
    const { seats, sent, secrets } = boxIn("connected", (secret) =>
      secret === SECRET ? current : okAnswer(),
    );
    await leave(seats, (a) => (current = a));
    current = okAnswer();
    const from = sent.length;
    await seats.checkIn();
    return sent
      .slice(from)
      .some(
        (c, i) => secrets[from + i] === SECRET && c.members === 0 && !c.add,
      );
  }

  const SITES: Record<
    string,
    (
      seats: EnterpriseSeats,
      setAnswer: (a: Answer) => void,
      a: Answer,
    ) => Promise<void>
  > = {
    uncheck: async (seats, setAnswer, a) => {
      setAnswer(a);
      await seats.setEnabled(false);
    },
    paste: async (seats, setAnswer, a) => {
      setAnswer(a);
      expect((await seats.pasteSecret(PASTED)).ok).toBe(true);
    },
    // An uncheck with no answer keeps the secret; the retry gets `a`.
    retry: async (seats, setAnswer, a) => {
      setAnswer({ kind: "status", status: 500 });
      await seats.setEnabled(false);
      setAnswer(a);
      await seats.checkIn();
    },
  };

  for (const [site, leave] of Object.entries(SITES)) {
    it(`is the answers to the ${site}'s members 0 call after which the next check-in sends it again`, async () => {
      const kept: string[] = [];
      for (const [name, answers] of answersByName()) {
        const seen = new Set<boolean>();
        for (const a of answers)
          seen.add(await keptAfter((seats, set) => leave(seats, set, a)));
        // Every answer of one name does the same.
        expect([name, seen.size]).toEqual([name, 1]);
        if (seen.has(true)) kept.push(name);
      }
      expect(kept.sort()).toEqual(
        stringSet(def("LEAVING_KEEPS"), "LEAVING_KEEPS"),
      );
    });
  }
});
