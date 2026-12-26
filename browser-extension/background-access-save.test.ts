// A change of the member's access setting whose save fails, or ends late
// (task 566543a5): what both settings allow takes force before the save, a
// wider part only after a save that worked.

import { beforeAll, test, expect } from "bun:test";
import type { Fields } from "../shared/browser-extension-protocol";
import {
  ACCESS,
  CONNECTION,
  type Harness,
  MEMBERS_ON,
  MINE_ON,
  OFFICE,
  OFFICE_ON,
  accessSent,
  agentTabs,
  buildWorker,
  opened,
  restart,
  settle,
  tabOf,
} from "./background-fixture.ts";

beforeAll(buildWorker);

const MINE_OFF = { agents: "mine", members: [], openTabs: false };
const OFFICE_OFF = { agents: "office", members: [], openTabs: false };

const stored = (access: Fields) => new Map<string, unknown>([[ACCESS, access]]);
const settled = async () => {
  for (let i = 0; i < 3; i++) await settle();
};
const inForce = async (h: Harness) =>
  (await h.ui({ action: "state" })).access as Fields;
const change = (h: Harness, access: Fields) =>
  h.ui({ action: "access", access });
// The office's Apply of an ask card.
const apply = (h: Harness, id: string, from: Fields, access: Fields) =>
  h.socket.receive({
    kind: "setAccess",
    generation: "generation-1",
    id,
    from,
    access,
  });
const answers = (h: Harness) =>
  h.socket.sent
    .filter((m) => m.kind === "setAccessResult")
    .map(({ id, ok, error }) => ({ id, ok, ...(error ? { error } : {}) }));

test("when the save fails, the office and the popup have the part both settings allow, also after a reconnect and a worker restart, and the popup hears that it was not saved", async () => {
  const rows: Array<{
    name: string;
    from: Fields;
    to: Fields;
    // The setting in force after the failed save.
    keeps: Fields;
    // A tab that an agent opened before the change keeps its grant.
    tab?: boolean;
  }> = [
    { name: "narrower", from: OFFICE_ON, to: MINE_OFF, keeps: MINE_OFF },
    { name: "wider", from: MINE_OFF, to: OFFICE_ON, keeps: MINE_OFF },
    {
      name: "fewer agents, tabs on",
      from: OFFICE_OFF,
      to: MINE_ON,
      keeps: MINE_OFF,
    },
    {
      name: "one pick for another",
      from: MEMBERS_ON,
      to: { ...MEMBERS_ON, members: ["carol"] },
      keeps: { ...MEMBERS_ON, members: [] },
      tab: true,
    },
  ];
  for (const { name, from, to, keeps, tab } of rows) {
    const h = await agentTabs(stored(from));
    await settle();
    const grant = from.openTabs ? (await opened(h, 7)).assignment : undefined;
    h.failAccessWrites();
    const reply = await change(h, to);
    await settled();
    expect({ name, error: reply.error, unsaved: reply.accessUnsaved }).toEqual({
      name,
      error: undefined,
      unsaved: true,
    });
    expect({ name, reply: reply.access }).toEqual({ name, reply: keeps });
    expect({ name, disk: h.local.get(ACCESS) }).toEqual({ name, disk: from });
    // The office never hears of a part that was not saved.
    expect({ name, sent: accessSent(h.socket) }).toEqual({
      name,
      sent: Bun.deepEquals(from, keeps) ? [from] : [from, keeps],
    });
    if (grant)
      expect({ name, tab: (await tabOf(h, grant)) !== undefined }).toEqual({
        name,
        tab: !!tab,
      });
    // Only the answer to the change says that it was not saved.
    const later = await h.ui({ action: "state" });
    expect({ name, access: later.access }).toEqual({ name, access: keeps });
    expect({ name, unsaved: later.accessUnsaved }).toEqual({
      name,
      unsaved: undefined,
    });

    const ws = await restart(h, 2, true, { access: true, agentTabs: true });
    expect({ name, again: accessSent(ws) }).toEqual({ name, again: [keeps] });

    // Chrome stops the worker and starts it again: session storage stays.
    const next = await agentTabs(h.local, { session: h.session });
    await settle();
    expect({ name, worker: accessSent(next.socket) }).toEqual({
      name,
      worker: [keeps],
    });
  }
});

test("while the save runs, a narrower setting is in force and a wider one is not; a save that works makes the wider one the setting, for the next worker too", async () => {
  const h = await agentTabs(stored(OFFICE_ON));
  await settle();
  const { assignment } = await opened(h, 7);
  const end = h.holdAccessWrites();

  const narrow = change(h, MINE_OFF);
  await settled();
  expect(accessSent(h.socket)).toEqual([OFFICE_ON, MINE_OFF]);
  expect(await tabOf(h, assignment)).toBeUndefined();
  expect(await inForce(h)).toEqual(MINE_OFF);
  // This save fails, so a copy of the narrower setting is left behind.
  await end(false);
  expect((await narrow).accessUnsaved).toBe(true);

  const wide = change(h, MEMBERS_ON);
  await settled();
  expect(await inForce(h)).toEqual(MINE_OFF);
  expect(accessSent(h.socket)).toEqual([OFFICE_ON, MINE_OFF]);
  await end(true);
  const reply = await wide;
  expect([reply.access, reply.accessUnsaved]).toEqual([MEMBERS_ON, undefined]);
  expect(accessSent(h.socket)).toEqual([OFFICE_ON, MINE_OFF, MEMBERS_ON]);
  expect(h.local.get(ACCESS)).toEqual(MEMBERS_ON);

  const next = await agentTabs(h.local, { session: h.session });
  await settle();
  expect(accessSent(next.socket)).toEqual([MEMBERS_ON]);
});

test("a wider change whose save ends after a later narrower one started never takes force, whichever of the two saves works", async () => {
  for (const [firstWorks, secondWorks] of [
    [true, true],
    [true, false],
    [false, true],
  ]) {
    const name = `${firstWorks}, ${secondWorks}`;
    for (const by of ["popup", "office"]) {
      const h = await agentTabs(stored(MINE_ON));
      await settle();
      const end = h.holdAccessWrites();
      // The change of the office and the one of the popup can overlap.
      const first = by === "popup" ? change(h, OFFICE_ON) : undefined;
      if (!first) apply(h, "s1", MINE_ON, OFFICE_ON);
      await settled();
      const second = by === "office" ? change(h, MINE_OFF) : undefined;
      if (!second) apply(h, "s1", MINE_ON, MINE_OFF);
      await settled();
      await end(firstWorks);
      expect({ name, by, access: await inForce(h) }).toEqual({
        name,
        by,
        access: MINE_OFF,
      });
      await end(secondWorks);
      expect({ name, by, sent: accessSent(h.socket) }).toEqual({
        name,
        by,
        sent: [MINE_ON, MINE_OFF],
      });
      // Only the later change says how its save ended.
      expect({ name, by, first: (await first)?.accessUnsaved }).toEqual({
        name,
        by,
        first: undefined,
      });
      if (second)
        expect({ name, unsaved: (await second).accessUnsaved }).toEqual({
          name,
          unsaved: secondWorks ? undefined : true,
        });
      expect({ name, by, answers: answers(h) }).toEqual({
        name,
        by,
        answers:
          by === "office"
            ? [{ id: "s1", ok: false, error: "changed" }]
            : secondWorks
              ? [{ id: "s1", ok: true }]
              : [],
      });
      const next = await agentTabs(h.local, { session: h.session });
      await settle();
      expect({ name, by, worker: accessSent(next.socket) }).toEqual({
        name,
        by,
        worker: [MINE_OFF],
      });
    }
  }
});

test("an Apply is judged against the setting in force, not one whose save still runs, and a refused Apply does not stop that change", async () => {
  const h = await agentTabs(stored(MINE_OFF));
  await settle();
  const end = h.holdAccessWrites();
  const wide = change(h, OFFICE_ON);
  await settled();
  apply(h, "s1", OFFICE_ON, MEMBERS_ON);
  await settled();
  expect(answers(h)).toEqual([{ id: "s1", ok: false, error: "changed" }]);
  await end(true);
  expect((await wide).access).toEqual(OFFICE_ON);
  expect(accessSent(h.socket)).toEqual([MINE_OFF, OFFICE_ON]);
});

test("an Apply whose save fails gets no answer; the office gets a narrower setting and never a wider one", async () => {
  const rows: Array<[Fields, Fields, Fields[]]> = [
    [OFFICE_ON, MINE_OFF, [OFFICE_ON, MINE_OFF]],
    [MINE_OFF, OFFICE_ON, [MINE_OFF]],
  ];
  for (const [from, to, sent] of rows) {
    const h = await agentTabs(stored(from));
    await settle();
    const end = h.holdAccessWrites();
    apply(h, "s1", from, to);
    await settled();
    // Ending the save proves that the Apply got as far as its write.
    await end(false);
    expect(answers(h)).toEqual([]);
    expect(accessSent(h.socket)).toEqual(sent);
  }
});

test("a Pair or an Unpair that cannot clear the setting fails and keeps the pairing, and the browser is back to My agents with tabs off", async () => {
  for (const message of [
    { action: "pair", office: OFFICE, code: "c".repeat(43) },
    { action: "unpair", generation: "generation-1" },
  ]) {
    const { action } = message;
    const h = await agentTabs(stored(OFFICE_ON));
    await settle();
    const { assignment } = await opened(h, 7);
    const paired = structuredClone(h.local.get(CONNECTION));
    h.failAccessWrites();
    expect({ action, failed: !!(await h.ui(message)).error }).toEqual({
      action,
      failed: true,
    });
    await settled();
    expect(h.local.get(CONNECTION)).toEqual(paired);
    expect(h.socket.sent.some((m) => m.kind === "unpair")).toBe(false);
    expect({ action, sent: accessSent(h.socket) }).toEqual({
      action,
      sent: [OFFICE_ON, MINE_OFF],
    });
    expect(await tabOf(h, assignment)).toBeUndefined();
  }
});
