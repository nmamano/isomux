// Fallback to the office's OpenCode key when the member's own key has no plan
// or no balance (task b353f52a, GitHub #133), and what ends a fallback of an
// OpenCode key. Seam as in provider-fallback.test.ts. Which refusals mark a
// stop with keyCannotPay: backends/opencode/transport-usage-limit.test.ts and
// transport-provider-failure.test.ts. Schedules:
// cronjob-sign-in-fallback.di.test.ts.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { STATE_ROOT } from "../config.ts";
import { writeManagedUserEnv } from "../user-env.ts";
import {
  keyFingerprint,
  OPENCODE_KEY_RETRY_MS,
  SIGN_IN_NOTICE_TEXT,
  type KeyCannotPay,
} from "../provider-fallback.ts";
import { getBackend } from "../backends/index.ts";
import type { OutageFailure } from "../opencode-outages.ts";
import { setTestManagedOfficeEnv } from "./managed-office-env.ts";
import { resetStateRoot } from "./temp-state.ts";
import { type FakeSession } from "./fake-backend.ts";
import { settle } from "./settle.ts";
import {
  BACK,
  HOUR,
  type Harness,
  MEMBER_KEY,
  OFFICE_CANNOT_PAY,
  OFFICE_KEY,
  STOPPED,
  TO_OFFICE,
  TO_OFFICE_CANNOT_PAY,
  accountOf,
  aliceId,
  atOf,
  blocksIn,
  cleanUpMember,
  continuesTo,
  endTurn,
  isContinue,
  lines,
  makeHarness,
  makeOffice,
  memberTurn,
  persisted,
  sentTo,
  sessionWith,
  sessionsOf,
  setUpMember,
  spawn,
  stateOf,
  waitUntil,
} from "./provider-fallback-fixture.ts";

beforeEach(() => {
  setUpMember();
  writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: MEMBER_KEY });
});
afterEach(cleanUpMember);
// As in provider-fallback-opencode.test.ts.
afterAll(() => resetStateRoot(STATE_ROOT));

const NEW_KEY = "new-member-opencode-key";
const PAID = "opencode/paid-model";
const REFUSAL = "Refused by OpenCode.";

const FREE = "opencode/free-model";

// `heard`: the failures that the shared cards got (opencode-outages.ts); they
// cover each one.
const openCodeHarness = (heard: OutageFailure[] = []) =>
  makeHarness(makeOffice(), [], {
    capabilities: getBackend("opencode").capabilities,
    deps: {
      openCodeOutages: {
        failed: (failure) => {
          heard.push(failure);
          return true;
        },
        works: () => {},
      },
    },
  });

type Stop = { keyCannotPay?: KeyCannotPay; resetsAtMs?: number };

// The running turn ends as the transport ends it. A hidden model list also
// marks the model, as a free model that is gone does.
function refuse(s: FakeSession, stop: Stop): void {
  s.push({ kind: "usage_limit_stop", ...stop });
  s.push({
    kind: "turn_completed",
    status: "failed",
    error: REFUSAL,
    ...(stop.keyCannotPay
      ? { outage: { reason: "key_cannot_pay" as const, freeModels: [FREE] } }
      : {}),
    ...(stop.keyCannotPay === "hidden"
      ? {
          pickModel: true as const,
          modelUnavailable: true as const,
          unlistedModel: s.opts.modelFamily,
        }
      : { providerRefusal: true as const }),
  });
}

const turn = (h: Harness, id: string, text: string) =>
  memberTurn(h, id, text, "claude", false);
const refusals = (h: Harness, id: string) =>
  h.logs.filter(
    (e) => e.agentId === id && e.kind === "error" && e.content === REFUSAL,
  );
const accounts = (h: Harness, id: string) =>
  sessionsOf(h, id).map((s) => accountOf(s, "opencode"));
const entryOf = (h: Harness) => h.office.store.entry(aliceId(), "opencode");
const launchKey = (h: Harness) =>
  h.mgr.buildOpenCodeLaunchEnvironmentForUserId(aliceId())?.OPENCODE_API_KEY;
const scheduleSignIn = (h: Harness) =>
  h.mgr.scheduleFallback.signIn(aliceId(), "opencode", PAID).kind;

// A turn of Alice's agent on her own key that `stop` ends, and the continue
// on the office key, running.
async function onOfficeKey(h: Harness, stop: Stop) {
  const info = await spawn(h, "opencode", { modelFamily: PAID });
  const before = await turn(h, info.id, "work");
  expect(accountOf(before, "opencode")).toBe(MEMBER_KEY);
  refuse(before, stop);
  await waitUntil(() => continuesTo(h, info.id) === 1, "continue sent");
  await waitUntil(() => stateOf(h, info.id) === "thinking", "continue runs");
  const after = sessionWith(h, info.id, isContinue)!;
  expect(accountOf(after, "opencode")).toBe(OFFICE_KEY);
  return { id: info.id, before, after };
}

describe("an OpenCode key that cannot pay", () => {
  for (const keyCannotPay of ["refused", "hidden"] as const) {
    it(`${keyCannotPay}: her agent continues on the office key, and her key is tried again after a day`, async () => {
      const h = openCodeHarness();
      const searched: string[] = [];
      h.mgr.setRefusedFreeModelReplacer((_agent, refused) => {
        searched.push(refused);
        return Promise.resolve(null);
      });
      const until = h.office.clock.now() + OPENCODE_KEY_RETRY_MS;
      const { id, after } = await onOfficeKey(h, { keyCannotPay });

      expect(entryOf(h)).toMatchObject({
        until,
        guessed: true,
        cannotPay: true,
        key: keyFingerprint(MEMBER_KEY),
      });
      expect(JSON.stringify(entryOf(h))).not.toContain(MEMBER_KEY);
      expect(
        lines(h, id, TO_OFFICE_CANNOT_PAY).map((e) =>
          atOf(e, TO_OFFICE_CANNOT_PAY),
        ),
      ).toEqual([until]);
      // Nothing speaks of a usage limit, and no resume waits for one.
      expect(lines(h, id, TO_OFFICE)).toEqual([]);
      expect(lines(h, id, STOPPED)).toEqual([]);
      expect(persisted(id)?.limitResumeAt).toBeUndefined();
      expect(sentTo(h, id).flatMap(blocksIn)).toEqual([
        SIGN_IN_NOTICE_TEXT.office_key_cannot_pay,
      ]);
      expect(refusals(h, id)).toHaveLength(1);
      // A model that she chose never moves to another one.
      expect(searched).toEqual([]);
      expect(h.mgr.getAgent(id)?.modelFamily).toBe(PAID);
      await endTurn(h, id, after);

      await h.office.clock.advance(until - 1 - h.office.clock.now());
      const late = await turn(h, id, "before the day ends");
      expect(accountOf(late, "opencode")).toBe(OFFICE_KEY);
      await endTurn(h, id, late);
      await h.office.clock.advance(1);
      const back = await turn(h, id, "after the day");
      expect(accountOf(back, "opencode")).toBe(MEMBER_KEY);
      expect(lines(h, id, BACK)).toHaveLength(1);
      expect(new Set(accounts(h, id))).toEqual(
        new Set([MEMBER_KEY, OFFICE_KEY]),
      );
    });

    it(`${keyCannotPay}: a refusal of the office key too stays the turn's error, with one line on the office's key`, async () => {
      const h = openCodeHarness();
      const { id, after } = await onOfficeKey(h, { keyCannotPay: "refused" });
      const entry = entryOf(h);
      await h.office.clock.advance(HOUR);

      refuse(after, { keyCannotPay });
      await waitUntil(() => stateOf(h, id) === "error", "refused again");
      await settle();
      expect(refusals(h, id)).toHaveLength(2);
      expect(lines(h, id, OFFICE_CANNOT_PAY).map((e) => e.kind)).toEqual([
        "system",
      ]);
      // It moves nowhere: her entry is as it was, and nothing goes on by
      // itself.
      expect(entryOf(h)).toEqual(entry);
      expect(continuesTo(h, id)).toBe(1);
      expect(lines(h, id, TO_OFFICE_CANNOT_PAY)).toHaveLength(1);
      expect(lines(h, id, BACK)).toEqual([]);
      expect(persisted(id)?.limitResumeAt).toBeUndefined();
      const next = await turn(h, id, "next");
      expect(accountOf(next, "opencode")).toBe(OFFICE_KEY);
    });
  }

  it("a usage limit of the office key says nothing about its plan or balance", async () => {
    const h = openCodeHarness();
    const { id, after } = await onOfficeKey(h, { keyCannotPay: "refused" });
    refuse(after, {});
    await waitUntil(() => stateOf(h, id) === "error", "limit of the office");
    await settle();
    expect(refusals(h, id)).toHaveLength(2);
    expect(lines(h, id, OFFICE_CANNOT_PAY)).toEqual([]);
  });

  const nowhereToGo: [string, (h: Harness) => void, string][] = [
    ["the switch is off", (h) => h.office.store.setEnabled(false), MEMBER_KEY],
    [
      "she has no key of her own",
      () => {
        setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY });
        writeManagedUserEnv(aliceId(), {});
      },
      OFFICE_KEY,
    ],
  ];
  for (const [why, given, key] of nowhereToGo)
    it(`${why}: the refusal stays the turn's only line`, async () => {
      const h = openCodeHarness();
      given(h);
      const info = await spawn(h, "opencode", { modelFamily: PAID });
      const s = await turn(h, info.id, "work");
      expect(accountOf(s, "opencode")).toBe(key);
      refuse(s, { keyCannotPay: "refused" });
      await waitUntil(() => stateOf(h, info.id) === "error", "refused");
      await settle();
      expect(refusals(h, info.id)).toHaveLength(1);
      expect(continuesTo(h, info.id)).toBe(0);
      expect(lines(h, info.id, TO_OFFICE_CANNOT_PAY)).toEqual([]);
      expect(lines(h, info.id, OFFICE_CANNOT_PAY)).toEqual([]);
    });

  // Its model was free, so her key is no cause: it moves to another free
  // model, as with no key (task 0387b8de).
  it("a hidden list moves no one to the office key from a free model that the office seeded", async () => {
    const NEXT = "opencode/next-free";
    const h = openCodeHarness();
    h.mgr.setRefusedFreeModelReplacer(() => Promise.resolve(NEXT));
    const info = await spawn(h, "opencode", { modelFamily: "opencode/seeded" });
    h.mgr.setOfficeFreeModel(info.id, "opencode/seeded");
    refuse(await turn(h, info.id, "work"), { keyCannotPay: "hidden" });
    await waitUntil(
      () => sentTo(h, info.id).filter((t) => t.endsWith("work")).length === 2,
      "sent again on another free model",
    );
    expect(h.mgr.getAgent(info.id)?.modelFamily).toBe(NEXT);
    expect(entryOf(h)).toBeNull();
    expect(new Set(accounts(h, info.id))).toEqual(new Set([MEMBER_KEY]));
    expect(continuesTo(h, info.id)).toBe(0);
    expect(refusals(h, info.id)).toEqual([]);
  });

  // The notice goes out with the next send, after the wait for the server on
  // the other key. Another of her agents can stop meanwhile, on a turn that
  // still had her key.
  it("tells the agent why it moved, not why the newest stop came", async () => {
    const h = openCodeHarness();
    Object.assign(h.fake, {
      awaitCurrentServer: () => {
        h.office.store.start(aliceId(), "opencode", {
          until: h.office.clock.now() + HOUR,
          key: keyFingerprint(MEMBER_KEY),
        });
        return Promise.resolve();
      },
    });
    const { id } = await onOfficeKey(h, { keyCannotPay: "refused" });
    // The enabling condition: a usage limit replaced the entry.
    expect(entryOf(h)).not.toBeNull();
    expect(entryOf(h)?.cannotPay).toBeUndefined();
    expect(sentTo(h, id).flatMap(blocksIn)).toEqual([
      SIGN_IN_NOTICE_TEXT.office_key_cannot_pay,
    ]);
  });
});

// Task 454d4d15.
describe("the manager's shared card", () => {
  it("hears nothing while the agent goes on with the office key, and of the office key's refusal", async () => {
    const heard: OutageFailure[] = [];
    const h = openCodeHarness(heard);
    const keys = () => h.mgr.openCodeKeys(aliceId());
    const both = {
      key: keyFingerprint(MEMBER_KEY),
      office: false,
      fallback: keyFingerprint(OFFICE_KEY),
    };
    expect(keys()).toEqual(both);
    const { id, after } = await onOfficeKey(h, { keyCannotPay: "refused" });
    expect(heard).toEqual([]);
    // The move is no change of her key.
    expect(keys()).toEqual(both);

    refuse(after, { keyCannotPay: "refused" });
    await waitUntil(() => stateOf(h, id) === "error", "refused again");
    expect(heard).toEqual([
      {
        reason: "key_cannot_pay",
        freeModels: [FREE],
        userId: aliceId(),
        item: { kind: "agent", id },
        model: PAID,
        key: keyFingerprint(OFFICE_KEY),
      },
    ]);
    expect(h.mgr.getAgent(id)?.failure?.toldOnCard).toBe(aliceId());
  });

  it("knows the office key of a member with no key, and a member with none", () => {
    const h = openCodeHarness();
    // The server's own env counts as the office's key.
    const ownKey = process.env.OPENCODE_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    try {
      writeManagedUserEnv(aliceId(), {});
      expect(h.mgr.openCodeKeys(aliceId()).key).toBeNull();
    } finally {
      if (ownKey !== undefined) process.env.OPENCODE_API_KEY = ownKey;
    }
    setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY });
    expect(h.mgr.openCodeKeys(aliceId())).toEqual({
      key: keyFingerprint(OFFICE_KEY),
      office: true,
      fallback: null,
    });
    // An empty variable of hers hides the office's.
    writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: "" });
    expect(h.mgr.openCodeKeys(aliceId()).key).toBeNull();
  });

  // The office seeded the model as a free one: no key brings it back.
  it("hears of a gone model, not of her key, from an agent on the office's free model", async () => {
    const heard: OutageFailure[] = [];
    const h = openCodeHarness(heard);
    h.mgr.setRefusedFreeModelReplacer(() => Promise.resolve(null));
    const info = await spawn(h, "opencode", { modelFamily: "opencode/seeded" });
    h.mgr.setOfficeFreeModel(info.id, "opencode/seeded");
    refuse(await turn(h, info.id, "work"), { keyCannotPay: "hidden" });
    await waitUntil(() => stateOf(h, info.id) === "error", "no other model");
    expect(heard.map((f) => [f.reason, f.model])).toEqual([
      ["model_gone", "opencode/seeded"],
    ]);
  });
});

describe("a change of her OpenCode key during a fallback", () => {
  const stops: [string, Stop | "reset"][] = [
    ["a key that cannot pay", { keyCannotPay: "refused" }],
    ["a usage limit", {}],
    ["a usage limit that names its reset", "reset"],
  ];
  for (const [name, given] of stops) {
    const stopFor = (h: Harness): Stop =>
      given === "reset"
        ? { resetsAtMs: h.office.clock.now() + 5 * HOUR }
        : given;

    it(`after ${name}: a new key is used at once, for her agents and schedules`, async () => {
      const h = openCodeHarness();
      const { id, after } = await onOfficeKey(h, stopFor(h));
      await endTurn(h, id, after);

      // Another variable saved beside the same key changes nothing.
      writeManagedUserEnv(aliceId(), {
        OPENCODE_API_KEY: MEMBER_KEY,
        OTHER: "x",
      });
      expect([scheduleSignIn(h), launchKey(h)]).toEqual(["office", OFFICE_KEY]);

      writeManagedUserEnv(aliceId(), { OPENCODE_API_KEY: NEW_KEY });
      expect([scheduleSignIn(h), launchKey(h)]).toEqual(["own", NEW_KEY]);
      const next = await turn(h, id, "with the new key");
      expect(accountOf(next, "opencode")).toBe(NEW_KEY);
      expect(lines(h, id, BACK)).toHaveLength(1);
    });

    // She stays on the office's key, now as the key of a member with none.
    it(`after ${name}: a removed key leaves her on the office key, with no word of her own sign-in`, async () => {
      setTestManagedOfficeEnv({ OPENCODE_API_KEY: OFFICE_KEY });
      const h = openCodeHarness();
      const { id, after } = await onOfficeKey(h, stopFor(h));
      await endTurn(h, id, after);
      const told = sentTo(h, id).flatMap(blocksIn).length;
      expect(told).toBe(1);

      writeManagedUserEnv(aliceId(), {});
      expect([scheduleSignIn(h), launchKey(h)]).toEqual(["none", OFFICE_KEY]);
      for (const text of ["first", "second"]) {
        const s = await turn(h, id, text);
        expect(accountOf(s, "opencode")).toBe(OFFICE_KEY);
        await endTurn(h, id, s);
      }
      expect(lines(h, id, BACK)).toEqual([]);
      expect(sentTo(h, id).flatMap(blocksIn)).toHaveLength(told);
      expect(persisted(id)?.officeFallback).toBeFalsy();
    });
  }

  it("her key is used again when the office's key is removed", async () => {
    const h = openCodeHarness();
    const { id, after } = await onOfficeKey(h, { keyCannotPay: "refused" });
    await endTurn(h, id, after);
    h.office.accounts.opencode = null;
    expect(launchKey(h)).toBe(MEMBER_KEY);
    const next = await turn(h, id, "next");
    expect(accountOf(next, "opencode")).toBe(MEMBER_KEY);
  });
});
