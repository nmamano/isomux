// Paired computers: single-use codes in memory, credentials saved only as a
// hash, revocation per computer and per member.
import { test, expect, afterAll } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMPUTER_NAME_MAX, ComputerStore } from "./computer-store";
import { credentialHash, PAIRING_CODE_MS } from "./device-pairing";

const dir = mkdtempSync(join(tmpdir(), "computer-store-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = () => join(dir, `computers-${++n}.json`);
const exists = () => true;

test("a code pairs once; the credential works by hash and survives a restart, unsaved", () => {
  const path = file();
  const store = new ComputerStore(path);
  const { code } = store.pair("m1");
  const paired = store.redeem(code, "Mom laptop", exists)!;
  expect(paired.member).toBe("m1");
  expect(store.redeem(code, "again", exists)).toBeUndefined();
  const found = store.computerForHash(credentialHash(paired.credential))!;
  expect(found).toMatchObject({
    member: "m1",
    computer: { id: paired.computer, name: "Mom laptop" },
  });
  const saved = readFileSync(path, "utf8");
  expect(saved).not.toContain(paired.credential);
  expect(statSync(path).mode & 0o077).toBe(0);
  const reopened = new ComputerStore(path);
  expect(reopened.computers("m1").map((c) => c.name)).toEqual(["Mom laptop"]);
  expect(
    reopened.computerForHash(credentialHash(paired.credential))?.member,
  ).toBe("m1");
  // Codes live in memory only: a restart voids an unused one.
  const pending = store.pair("m1").code;
  expect(new ComputerStore(path).redeem(pending, "x", exists)).toBeUndefined();
});

test("a code expires, a new code voids the member's previous one, a gone member cannot redeem", () => {
  let now = 1_000_000;
  const store = new ComputerStore(file(), () => now);
  const old = store.pair("m1").code;
  const fresh = store.pair("m1").code;
  expect(store.redeem(old, "x", exists)).toBeUndefined();
  now += PAIRING_CODE_MS + 1;
  expect(store.redeem(fresh, "x", exists)).toBeUndefined();
  const late = store.pair("m1").code;
  expect(store.redeem(late, "x", () => false)).toBeUndefined();
  expect(store.computers("m1")).toHaveLength(0);
  // Another member's code is theirs alone.
  const a = store.pair("m1").code;
  const b = store.pair("m2").code;
  expect(store.redeem(b, "B", exists)?.member).toBe("m2");
  expect(store.redeem(a, "A", exists)?.member).toBe("m1");
});

test("revoke one computer or all of a member's; the others stay", () => {
  const path = file();
  const store = new ComputerStore(path);
  const pairOne = (member: string, name: string) =>
    store.redeem(store.pair(member).code, name, exists)!;
  const a = pairOne("m1", "A");
  const b = pairOne("m1", "B");
  const c = pairOne("m2", "C");
  expect(store.revokeComputer("m2", a.computer)).toBeUndefined();
  expect(store.revokeComputer("m1", a.computer)).toBe(
    credentialHash(a.credential),
  );
  expect(store.computerForHash(credentialHash(a.credential))).toBeUndefined();
  expect(store.computers("m1").map((x) => x.name)).toEqual(["B"]);
  const pending = store.pair("m1").code;
  store.revoke("m1");
  expect(store.computers("m1")).toHaveLength(0);
  expect(store.computerForHash(credentialHash(b.credential))).toBeUndefined();
  expect(store.redeem(pending, "x", exists)).toBeUndefined();
  expect(store.computerForHash(credentialHash(c.credential))?.member).toBe(
    "m2",
  );
  expect(new ComputerStore(path).computers("m2")).toHaveLength(1);
});

test("a computer name from the companion is cleaned and bounded", () => {
  const store = new ComputerStore(file());
  for (const raw of ["", "   ", "x".repeat(500), "\u202eevil\u0000"]) {
    const { computer } = store.redeem(store.pair("m1").code, raw, exists)!;
    const name = store.computers("m1").find((c) => c.id === computer)!.name;
    expect(name.trim().length).toBeGreaterThan(0);
    expect(name.length).toBeLessThanOrEqual(COMPUTER_NAME_MAX);
    expect(
      [...name].some((ch) => ch.charCodeAt(0) < 0x20 || ch === "\u202e"),
    ).toBe(false);
  }
});

test("a damaged file loads as no computers and does not stop the office", () => {
  const path = file();
  writeFileSync(path, "{not json");
  const store = new ComputerStore(path);
  expect(store.computers("m1")).toHaveLength(0);
  expect(store.redeem(store.pair("m1").code, "A", exists)?.member).toBe("m1");
});

test("a re-pair that replaces an entry saves only the new one, and the old credential is gone after a restart", () => {
  const path = file();
  const store = new ComputerStore(path);
  const old = store.redeem(store.pair("m1").code, "Laptop", exists)!;
  const oldHash = credentialHash(old.credential);
  // Live: kept.
  const twin = store.redeem(
    store.pair("m1").code,
    "Laptop",
    exists,
    (hash) => hash === oldHash,
  )!;
  expect(twin.replaced).toEqual([]);
  expect(store.computers("m1")).toHaveLength(2);
  // Both offline now: the next pairing of that name replaces both.
  const fresh = store.redeem(
    store.pair("m1").code,
    "Laptop",
    exists,
    () => false,
  )!;
  expect([...fresh.replaced].sort()).toEqual(
    [old.computer, twin.computer].sort(),
  );
  for (const s of [store, new ComputerStore(path)]) {
    expect(s.computers("m1").map((c) => c.id)).toEqual([fresh.computer]);
    expect(s.computerForHash(oldHash)).toBeUndefined();
    expect(s.computerForHash(credentialHash(twin.credential))).toBeUndefined();
    expect(s.computerForHash(credentialHash(fresh.credential))?.member).toBe(
      "m1",
    );
  }
});
