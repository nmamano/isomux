// Enterprise seats: an office that leaves an account frees its seats there
// (task a252fbca). The uncheck and a paste of another account's secret send
// members 0 to the old account. When that call does not get through (no
// answer, 429), the office keeps the old secret and sends the 0 again at each
// check-in until the account answers; a refusal of the secret ends it. Driven
// through createEnterpriseSeats with a fake fetch and a temp state root.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  createEnterpriseSeats,
  type EnterpriseSeats,
} from "./enterprise-seats.ts";

const A = "isx_ent_accountA_mac";
const B = "isx_ent_accountB_mac";
const ANSWER = {
  company: "Acme Corp",
  kind: "standard",
  seats: 18,
  inUse: 7,
  offices: 3,
} as const;
const HEX32 = /^[0-9a-f]{32}$/;
const TIMEOUT_MS = 50;

// 200 is ok; another number is that HTTP status; "hang" never answers.
type Answer = number | "hang";
interface Sent {
  secret: string;
  office: string;
  members: number;
  add: boolean;
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// One office state root, and a seat service that answers per secret.
function office(members = 2) {
  const root = mkdtempSync(join(tmpdir(), "enterprise-leaving-"));
  roots.push(root);
  const sent: Sent[] = [];
  const answers = new Map<string, Answer>();
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const secret = String(
      (init?.headers as Record<string, string>).Authorization,
    ).replace(/^Bearer /, "");
    const body = JSON.parse(String(init?.body)) as Omit<Sent, "secret">;
    sent.push({ secret, ...body });
    const a = answers.get(secret) ?? 200;
    if (a === "hang") return new Promise<Response>(() => {});
    if (a === 200) return Response.json(ANSWER);
    return Response.json({ error: "x" }, { status: a });
  }) as typeof fetch;
  const open = (): EnterpriseSeats =>
    createEnterpriseSeats({
      stateRoot: root,
      countMembers: () => members,
      installKind: "self-hosted",
      publicOrigin: () => null,
      url: "http://seats.invalid/",
      timeoutMs: TIMEOUT_MS,
      fetchImpl,
    });
  return {
    root,
    sent,
    open,
    answer(secret: string, a: Answer) {
      answers.set(secret, a);
    },
    // The calls sent since index `from`.
    since(from: number) {
      return sent.slice(from);
    },
  };
}

async function connect(seats: EnterpriseSeats, secret = A) {
  await seats.setEnabled(true);
  const r = await seats.pasteSecret(secret);
  expect(r.ok).toBe(true);
}

// Every file under the root that holds `needle`.
function filesHolding(root: string, needle: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((p) => readFileSync(p, "utf8").includes(needle));
}

const keyFile = (root: string) => join(root, "secrets", "enterprise-seats.key");

describe("an uncheck that does not get through", () => {
  for (const failure of [502, "hang", 429] as Answer[]) {
    it(`(${failure}) is sent again at each check-in until the account answers ok`, async () => {
      const o = office();
      const seats = o.open();
      await connect(seats);
      const officeId = o.sent[0]!.office;
      expect(officeId).toMatch(HEX32);

      o.answer(A, failure);
      const view = await seats.setEnabled(false);
      // The box is off as before: nothing accepted, no key file.
      expect([view.enabled, view.locked, view.connected]).toEqual([
        false,
        false,
        null,
      ]);
      expect(existsSync(keyFile(o.root))).toBe(false);

      const zeroToA = { secret: A, office: officeId, members: 0, add: false };
      let from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([zeroToA]);

      // Still no answer: kept for the next check-in.
      from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([zeroToA]);

      o.answer(A, 200);
      from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([zeroToA]);
      // The account took the 0: no more calls, and the old secret is off disk.
      from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([]);
      expect(filesHolding(o.root, A)).toEqual([]);
    });
  }

  for (const refusal of [401, 403, 400]) {
    it(`stops when the retry is refused (${refusal})`, async () => {
      const o = office();
      const seats = o.open();
      await connect(seats);
      o.answer(A, 502);
      await seats.setEnabled(false);
      o.answer(A, refusal);
      let from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from).map((c) => [c.secret, c.members])).toEqual([[A, 0]]);
      from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([]);
      expect(filesHolding(o.root, A)).toEqual([]);
    });
  }

  it("survives a restart in a 0600 file in a 0700 folder, and the retry runs then", async () => {
    const o = office();
    const seats = o.open();
    await connect(seats);
    const officeId = o.sent[0]!.office;
    o.answer(A, 502);
    await seats.setEnabled(false);
    const held = filesHolding(o.root, A);
    expect(held.length).toBe(1);
    expect(statSync(held[0]!).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(held[0]!)).mode & 0o777).toBe(0o700);

    const again = o.open();
    expect(again.view().enabled).toBe(false);
    const from = o.sent.length;
    await again.checkIn();
    expect(o.since(from)).toEqual([
      { secret: A, office: officeId, members: 0, add: false },
    ]);
  });

  it("sends the office id the account counted, even after the state file is damaged and the box is checked again", async () => {
    const o = office();
    const seats = o.open();
    await connect(seats);
    const officeId = o.sent[0]!.office;
    o.answer(A, 502);
    await seats.setEnabled(false);
    writeFileSync(join(o.root, "enterprise-seats.json"), "{not json");

    o.answer(A, 200);
    const again = o.open();
    // A new office id comes with the re-check; the account B counts that one.
    await connect(again, B);
    const newId = o.sent.at(-1)!.office;
    expect(newId).toMatch(HEX32);
    expect(newId).not.toBe(officeId);
    const from = o.sent.length;
    await again.checkIn();
    expect(o.since(from)).toEqual([
      { secret: A, office: officeId, members: 0, add: false },
      { secret: B, office: newId, members: 2, add: false },
    ]);
  });

  it("does not come back when the account answered the uncheck ok", async () => {
    const o = office();
    const seats = o.open();
    await connect(seats);
    await seats.setEnabled(false);
    expect(o.sent.at(-1)).toMatchObject({ secret: A, members: 0 });
    const from = o.sent.length;
    await seats.checkIn();
    expect(o.since(from)).toEqual([]);
    expect(filesHolding(o.root, A)).toEqual([]);
  });
});

describe("an uncheck refused for the secret", () => {
  for (const refusal of [401, 403, 400]) {
    it(`(${refusal}) is not sent again, and the secret is off disk`, async () => {
      const o = office();
      const seats = o.open();
      await connect(seats);
      o.answer(A, refusal);
      await seats.setEnabled(false);
      const from = o.sent.length;
      await seats.checkIn();
      await o.open().checkIn();
      expect(o.since(from)).toEqual([]);
      expect(filesHolding(o.root, A)).toEqual([]);
    });
  }
});

describe("a paste of another account's secret", () => {
  it("joins the new account first, then sends 0 to the old one", async () => {
    const o = office(5);
    const seats = o.open();
    await connect(seats, A);
    const officeId = o.sent[0]!.office;
    const from = o.sent.length;
    const r = await seats.pasteSecret(B);
    expect(r.ok).toBe(true);
    expect(o.since(from)).toEqual([
      { secret: B, office: officeId, members: 5, add: false },
      { secret: A, office: officeId, members: 0, add: false },
    ]);
    // The office now runs on B, and A is done with.
    const next = o.sent.length;
    await seats.checkIn();
    expect(o.since(next)).toEqual([
      { secret: B, office: officeId, members: 5, add: false },
    ]);
    expect(filesHolding(o.root, A)).toEqual([]);
  });

  for (const failure of [502, "hang", 429] as Answer[]) {
    it(`sends the 0 to the old account again at the next check-in when it did not get through (${failure}), before the check-in`, async () => {
      const o = office(5);
      const seats = o.open();
      await connect(seats, A);
      const officeId = o.sent[0]!.office;
      o.answer(A, failure);
      expect((await seats.pasteSecret(B)).ok).toBe(true);
      o.answer(A, 200);
      const from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([
        { secret: A, office: officeId, members: 0, add: false },
        { secret: B, office: officeId, members: 5, add: false },
      ]);
      const next = o.sent.length;
      await seats.checkIn();
      expect(o.since(next).map((c) => c.secret)).toEqual([B]);
    });
  }

  it("drops the old secret when the old account refuses it (a renewed secret)", async () => {
    const o = office(5);
    const seats = o.open();
    await connect(seats, A);
    o.answer(A, 401);
    expect((await seats.pasteSecret(B)).ok).toBe(true);
    const from = o.sent.length;
    await seats.checkIn();
    expect(o.since(from).map((c) => c.secret)).toEqual([B]);
    expect(filesHolding(o.root, A)).toEqual([]);
  });

  for (const failure of [401, 502] as Answer[]) {
    it(`that fails (${failure}) sends nothing to the old account and keeps it`, async () => {
      const o = office(5);
      const seats = o.open();
      await connect(seats, A);
      const officeId = o.sent[0]!.office;
      o.answer(B, failure);
      const from = o.sent.length;
      expect((await seats.pasteSecret(B)).ok).toBe(false);
      expect(o.since(from).map((c) => c.secret)).toEqual([B]);
      const next = o.sent.length;
      await seats.checkIn();
      expect(o.since(next)).toEqual([
        { secret: A, office: officeId, members: 5, add: false },
      ]);
    });
  }

  it("of the same secret sends no 0", async () => {
    const o = office(5);
    const seats = o.open();
    await connect(seats, A);
    const from = o.sent.length;
    expect((await seats.pasteSecret(A)).ok).toBe(true);
    await seats.checkIn();
    expect(o.since(from).map((c) => c.members)).toEqual([5, 5]);
  });

  it("of an account the office left before ends the retry to it", async () => {
    const o = office(5);
    const seats = o.open();
    await connect(seats, A);
    const officeId = o.sent[0]!.office;
    o.answer(A, 502);
    await seats.setEnabled(false);
    o.answer(A, 200);
    await connect(seats, A);
    const from = o.sent.length;
    await seats.checkIn();
    await o.open().checkIn();
    expect(o.since(from)).toEqual([
      { secret: A, office: officeId, members: 5, add: false },
      { secret: A, office: officeId, members: 5, add: false },
    ]);
  });
});

describe("the file of old secrets", () => {
  // A failed uncheck of A leaves A in that file; returns its path.
  async function leftA() {
    const o = office();
    const seats = o.open();
    await connect(seats, A);
    const officeId = o.sent[0]!.office;
    o.answer(A, 502);
    await seats.setEnabled(false);
    const [path] = filesHolding(o.root, A);
    expect(path).toBeDefined();
    return { o, path: path!, officeId };
  }

  it("when damaged, reads as empty and logs no part of it", async () => {
    const { o, path } = await leftA();
    const canary = "isx_ent_canary_text_9f3";
    // Bun's JSON.parse message quotes an unexpected identifier.
    writeFileSync(path, `[{"secret": ${canary}}]`);
    const lines: string[] = [];
    const spies = (["error", "warn", "log", "info"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      }),
    );
    try {
      const seats = o.open();
      const from = o.sent.length;
      await seats.checkIn();
      expect(o.since(from)).toEqual([]);
      // The office still works.
      await connect(seats, B);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(lines.filter((l) => l.includes("canary")).length).toBe(0);
  });

  it("keeps only entries that can go in a header with a valid office id", async () => {
    const { o, path, officeId } = await leftA();
    const other = "0123456789abcdef0123456789abcdef";
    writeFileSync(
      path,
      JSON.stringify([
        { secret: "has a space", office: other },
        { secret: B, office: "not-hex" },
        { secret: A, office: officeId },
      ]),
    );
    const seats = o.open();
    const from = o.sent.length;
    await seats.checkIn();
    expect(o.since(from)).toEqual([
      { secret: A, office: officeId, members: 0, add: false },
    ]);
  });
});
