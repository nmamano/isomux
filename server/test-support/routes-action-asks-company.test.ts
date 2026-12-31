// Asks for company sign-in (task 2f2a947a), through the real server: its two
// switches, who may come in, and one member's account and mark. Apply sends
// the pages' own requests as the owner. What a step must never do:
//   - make another provider live: the switch takes a draft with it, so no step
//     runs while a draft waits;
//   - drop a group or a room that the agent could not know of;
//   - say to the agent who has no account, or which groups there are.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleRevoke } from "../admin-socket.ts";
import { loadCompanySignIn } from "../company-sign-in/settings.ts";
import type {
  CompanyAccessChangeWire,
  CompanyAccessWire,
} from "../../shared/contract-shapes.ts";
import { MEMBER_PACK_PRESETS } from "../../shared/pack-fit.ts";
import {
  actionAskOffice,
  outcome,
  type Res,
  type StepBody,
} from "./action-ask-office.ts";
import {
  account,
  adminSession,
  chooseAccess,
  connect,
  connectedOffice,
  fx,
  liveOffice,
  newProvider,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  shownOffice,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { installProviders } from "./oidc-test-provider.ts";

const start = actionAskOffice();
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const refused = (status: number, code: string) => ({ status, code });
const DONE = refused(409, "step_done");
const DRAFT = refused(409, "new_values_wait");
const signInStep = (enabled: boolean) => ({ kind: "company-sign-in", enabled });
const onlyStep = (on: boolean) => ({ kind: "company-accounts-only", on });
const accessStep = (set: StepBody) => ({ kind: "company-access", set });
const removeStep = (username: string) => ({
  kind: "company-account-remove",
  username,
});
const markStep = (username: string, on: boolean) => ({
  kind: "company-account-mark",
  username,
  on,
});

type Made = Awaited<ReturnType<typeof liveOffice>> & {
  sessions?: Record<string, string>;
};
// The ask helpers on a started company office, with an agent of Morgan.
async function asking(made: Made) {
  const { srv, owner } = made;
  const o = await start({}, { srv, owner, casey: made.sessions?.Casey });
  const asker = (await o.spawn("Asker")).id;
  const page = (method: string, path: string, body?: unknown) =>
    o.asSession(owner.rawSessionId, method, path, body);
  return {
    ...o,
    ...made,
    asker,
    page,
    create: async (step: StepBody) => outcome(await o.ask(asker, step)),
    run: async (askId: string, body?: unknown) =>
      outcome(await o.apply("Morgan", askId, body)),
    now: () => settings(srv, owner),
    async mark(name: string, on = true) {
      const path = `/api/users/${name}/company-account/mark`;
      expect((await page(on ? "PUT" : "DELETE", path)).status).toBe(204);
    },
    // A saved provider that is not live: other values, tested or not.
    async draft(tested = false, clientId = "other-client") {
      const other = newProvider("https://other.okta.com", { clientId });
      installProviders(made.p, other);
      const put = await putSettings(srv, owner, requestOf(other));
      expect(put.status).toBe(200);
      if (tested) await runTest(srv, owner, other);
      // The values of the live provider would be no draft.
      expect((await settings(srv, owner)).draft).toMatchObject({ clientId });
    },
  };
}
type Asking = Awaited<ReturnType<typeof asking>>;

const changesIn = (res: Res) =>
  (res.body as { error?: { changes?: CompanyAccessChangeWire } }).error
    ?.changes;
const clientLive = () => {
  const now = loadCompanySignIn();
  return now === "unreadable" ? now : [now.enabled, now.live?.clientId];
};

describe("a company-sign-in ask", () => {
  it("turns the switch off and on, and closes by the card and by hand", async () => {
    const o = await asking(await liveOffice());
    expect(await o.create(signInStep(true))).toEqual(DONE);
    const off = await o.opened(o.asker, signInStep(false));
    expect((await o.now()).enabled).toBe(true);
    // The value is the step's.
    expect(await o.run(off.id, { enabled: true })).toEqual(
      refused(400, "invalid_request"),
    );
    expect((await o.run(off.id)).status).toBe(200);
    expect((await o.now()).enabled).toBe(false);
    await o.closesDone(o.asker, off.id);

    const on = await o.opened(o.asker, signInStep(true));
    expect((await o.run(on.id)).status).toBe(200);
    expect((await o.now()).enabled).toBe(true);
    await o.closesDone(o.asker, on.id);
    const again = await o.opened(o.asker, signInStep(false));
    await putEnabled(o.srv, o.owner, false);
    await o.closesDone(o.asker, again.id);
  });

  it("is refused with the switch's own blocker when nothing is set up", async () => {
    const made = await shownOffice();
    const o = await asking({ ...made, p: newProvider() });
    expect(await o.create(signInStep(true))).toEqual(
      refused(409, "provider_needed"),
    );
    expect(await o.create(accessStep({ autoMembers: false }))).toEqual(
      refused(409, "company_not_set_up"),
    );
  });

  // The draft passed its test and has its groups, so the page's own switch
  // would take it: only the step's refusal keeps the provider.
  it("never makes a waiting provider live, saved before the create or after it", async () => {
    const o = await asking(await liveOffice());
    await putEnabled(o.srv, o.owner, false);
    const ask = await o.opened(o.asker, signInStep(true));
    await o.draft(true);
    await chooseAccess(o.srv, o.owner, { allowedGroups: null });
    expect((await o.now()).blockers).toEqual([]);
    expect(await o.run(ask.id)).toEqual(DRAFT);
    expect(await o.create(signInStep(true))).toEqual(DRAFT);
    expect(clientLive()).toEqual([false, "office-client"]);
    // The enabling condition: by hand it goes live.
    expect((await putEnabled(o.srv, o.owner, true)).status).toBe(200);
    expect(clientLive()).toEqual([true, "other-client"]);
    // On is on, also with one more draft.
    await o.draft(false, "third-client");
    expect(await o.create(signInStep(true))).toEqual(DONE);
  });

  it("asks again before a turn-on that costs members their access, and sends the click on", async () => {
    const o = await asking(await connectedOffice(["Casey"]));
    await putEnabled(o.srv, o.owner, false);
    await chooseAccess(o.srv, o.owner, { allowedGroups: ["nobody"] });
    const ask = await o.opened(o.asker, signInStep(true));
    const first = await o.apply("Morgan", ask.id);
    expect(outcome(first)).toEqual(refused(409, "changes_access"));
    expect(changesIn(first)).toMatchObject({ refused: 1 });
    expect((await o.now()).enabled).toBe(false);
    await o.staysOpen(o.asker, ask.id);
    const confirm = changesIn(first);
    expect((await o.run(ask.id, { confirm })).status).toBe(200);
    await o.closesDone(o.asker, ask.id);
  });
});

describe("a company-accounts-only ask", () => {
  it("waits for each member, names them to the owner and never to the agent", async () => {
    const o = await asking(await liveOffice());
    const blocked = await o.ask(o.asker, onlyStep(true));
    expect(outcome(blocked)).toEqual(refused(409, "members_without_account"));
    expect(JSON.stringify(blocked.body)).not.toMatch(/Morgan|Casey/);
    expect(await o.create(onlyStep(false))).toEqual(DONE);
    await o.mark("Morgan");
    await o.mark("Casey");
    const ask = await o.opened(o.asker, onlyStep(true));
    // A member came since.
    await o.srv.seedMember("Dana");
    const res = await o.apply("Morgan", ask.id);
    expect(outcome(res)).toEqual(refused(409, "members_without_account"));
    expect((res.body as { error: unknown }).error).toMatchObject({
      members: ["Dana"],
    });
    await o.mark("Dana");
    expect((await o.run(ask.id)).status).toBe(200);
    expect((await o.now()).onlyCompany).toBe(true);
    await o.closesDone(o.asker, ask.id);

    const off = await o.opened(o.asker, onlyStep(false));
    // It goes off with the first switch.
    await putEnabled(o.srv, o.owner, false);
    await o.closesDone(o.asker, off.id);
    expect(await o.create(onlyStep(true))).toEqual(refused(409, "not_on"));
  });
});

describe("a company-access ask", () => {
  const GROUPS = { allowedGroups: ["staff", "leads"] };
  // A live office with these groups; apply() sends the version of now.
  async function office(
    over: Partial<CompanyAccessWire> = GROUPS,
    made?: Awaited<ReturnType<typeof connectedOffice>>,
  ) {
    const o = await asking(made ?? (await liveOffice()));
    await chooseAccess(o.srv, o.owner, over);
    const access = async () => (await o.now()).access;
    return {
      ...o,
      access,
      apply: async (askId: string, body: StepBody = {}) =>
        o.apply("Morgan", askId, {
          version: (await access()).version,
          ...body,
        }),
      byHand: (next: Partial<CompanyAccessWire>) =>
        chooseAccess(o.srv, o.owner, next),
    };
  }

  it("changes only what it names, over the values of the Apply", async () => {
    const o = await office();
    const before = await o.access();
    const ask = await o.opened(o.asker, accessStep({ addGroups: ["sales"] }));
    // Another owner's change since: the step keeps it.
    await o.byHand({ allowedGroups: ["staff", "leads", "ops"] });
    expect((await o.apply(ask.id)).status).toBe(200);
    const { version: _was, ...rest } = before;
    const { version: _is, ...now } = await o.access();
    expect({ ...now, allowedGroups: now.allowedGroups!.toSorted() }).toEqual({
      ...rest,
      allowedGroups: ["leads", "ops", "sales", "staff"],
    });
    await o.closesDone(o.asker, ask.id);

    const cut = await o.opened(
      o.asker,
      accessStep({ removeGroups: ["ops", "leads"], addGroups: ["it"] }),
    );
    expect((await o.apply(cut.id)).status).toBe(200);
    expect((await o.access()).allowedGroups!.toSorted()).toEqual([
      "it",
      "sales",
      "staff",
    ]);

    const several = await o.opened(
      o.asker,
      accessStep({
        ownersGroup: "chiefs",
        autoMembers: true,
        newMembers: { addRooms: [o.room], pack: null },
      }),
    );
    expect((await o.apply(several.id)).status).toBe(200);
    expect(await o.access()).toMatchObject({
      ownersGroup: "chiefs",
      autoMembers: true,
      newMembers: { rooms: [o.room], pack: null },
    });
    await o.closesDone(o.asker, several.id);
    // By hand, on the page.
    const off = await o.opened(o.asker, accessStep({ autoMembers: false }));
    await o.byHand({ autoMembers: false });
    await o.closesDone(o.asker, off.id);
  });

  it("a group never narrows an office that is open to everyone, and the last one never opens it", async () => {
    const o = await office({ allowedGroups: null });
    expect(await o.create(accessStep({ addGroups: ["sales"] }))).toEqual(DONE);
    expect(await o.create(accessStep({ removeGroups: ["sales"] }))).toEqual(
      refused(409, "everyone_allowed"),
    );
    await o.byHand(GROUPS);
    const last = refused(422, "groups_needed");
    expect(
      await o.create(accessStep({ removeGroups: ["staff", "leads"] })),
    ).toEqual(last);
    expect(await o.create(accessStep({ allowedGroups: [] }))).toEqual(last);
    const leads = await o.opened(
      o.asker,
      accessStep({ removeGroups: ["leads"] }),
    );
    await o.byHand({ allowedGroups: ["leads"] });
    expect(outcome(await o.apply(leads.id))).toEqual(last);
    expect((await o.access()).allowedGroups).toEqual(["leads"]);
    await o.byHand({ allowedGroups: null });
    expect(outcome(await o.apply(leads.id))).toEqual(
      refused(409, "everyone_allowed"),
    );
    expect((await o.access()).allowedGroups).toBe(null);
  });

  it("the values it already has are done, in any order", async () => {
    const pack = MEMBER_PACK_PRESETS.readOnly;
    const o = await office({ ...GROUPS, newMembers: { rooms: [], pack } });
    const copy = JSON.parse(JSON.stringify(pack)) as StepBody;
    for (const set of [
      { allowedGroups: ["leads", "staff", "leads"] },
      { addGroups: ["leads"] },
      { removeGroups: ["sales"] },
      { ownersGroup: "" },
      { ownersGroup: null },
      { newMembers: { rooms: [], pack: copy } },
      { newMembers: { removeRooms: [o.room] } },
    ])
      expect({ set, got: await o.create(accessStep(set)) }).toEqual({
        set,
        got: DONE,
      });
    // One key of several is not.
    await o.opened(
      o.asker,
      accessStep({ addGroups: ["leads"], autoMembers: true }),
    );
  });

  it("refuses a set that says two things, nothing, or a thing it does not take, and names no value", async () => {
    const o = await office();
    const bad = refused(400, "invalid_request");
    const { room } = o;
    for (const set of [
      {},
      { newMembers: {} },
      { addGroups: [] },
      { removeGroups: [] },
      { newMembers: { addRooms: [] } },
      { allowedGroups: ["staff"], addGroups: ["sales"] },
      { allowedGroups: null, removeGroups: ["leads"] },
      { addGroups: ["sales"], removeGroups: ["sales"] },
      { newMembers: { rooms: [room], addRooms: [room] } },
      { newMembers: { addRooms: [room], removeRooms: [room] } },
      { autoMembers: "yes" },
      { autoMembers: true, issuer: "https://evil.example" },
      { autoMembers: true, version: "v1" },
      { newMembers: { pack: null, extra: 1 } },
    ]) {
      const res = await o.ask(o.asker, accessStep(set));
      expect({ set, got: outcome(res) }).toEqual({ set, got: bad });
      expect(JSON.stringify(res.body)).not.toMatch(/staff|leads/);
    }
    expect(
      await o.create(accessStep({ newMembers: { pack: { areas: 1 } } })),
    ).toEqual(refused(422, "invalid_pack"));
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("a room that the agent cannot reach answers as one that is not there; a room closed since the create stops the Apply", async () => {
    const o = await office();
    const made = await o.page("POST", "/api/rooms", { name: "Vault" });
    expect(made.status).toBeLessThan(300);
    const vault = o.srv.agentManager.getRooms().at(-1)!.id;
    expect(vault).not.toBe(o.room);
    // An agent of Casey, who has only the first room, asks Morgan.
    const caseys = (await o.spawn("Caseys", "Casey")).id;
    for (const key of ["rooms", "addRooms", "removeRooms"]) {
      const answers: Res[] = [];
      for (const id of [vault, "deadbeef"]) {
        const step = accessStep({ newMembers: { [key]: [id] } });
        const res = await o.ask(caseys, step, "Morgan");
        expect(outcome(res)).toEqual(refused(422, "unknown_room"));
        answers.push(res);
      }
      expect(answers[0].body).toEqual(answers[1].body);
    }
    const step = accessStep({ newMembers: { addRooms: [vault] } });
    const ask = await o.opened(o.asker, step);
    const closed = await o.page("DELETE", `/api/rooms/${vault}`);
    expect(closed.status).toBeLessThan(300);
    expect(outcome(await o.apply(ask.id))).toEqual(
      refused(422, "unknown_room"),
    );
    expect((await o.access()).newMembers.rooms).toEqual([]);
  });

  it("the Apply needs the version that the card showed, and takes nothing else but the click on what it does", async () => {
    const o = await office();
    const ask = await o.opened(o.asker, accessStep({ addGroups: ["sales"] }));
    const { version } = await o.access();
    const bad = refused(400, "invalid_request");
    for (const body of [
      undefined,
      {},
      { version: 1 },
      { version, allowedGroups: null },
    ])
      expect({ body, got: await o.run(ask.id, body) }).toEqual({
        body,
        got: bad,
      });
    await o.byHand({ allowedGroups: ["staff", "ops"] });
    expect(await o.run(ask.id, { version })).toEqual(refused(409, "changed"));
    expect((await o.access()).allowedGroups).toEqual(["staff", "ops"]);
  });

  it("a click on fewer members than it costs now is asked again", async () => {
    const o = await office(GROUPS, await connectedOffice(["Casey", "Dana"]));
    const ask = await o.opened(
      o.asker,
      accessStep({ removeGroups: ["staff"] }),
    );
    const first = await o.apply(ask.id);
    expect(outcome(first)).toEqual(refused(409, "changes_access"));
    const changes = changesIn(first)!;
    expect(changes).toMatchObject({ refused: 2 });
    const fewer = await o.apply(ask.id, {
      confirm: { ...changes, refused: 1 },
    });
    expect(outcome(fewer)).toEqual(refused(409, "changes_access"));
    expect((await o.access()).allowedGroups).toEqual(["staff", "leads"]);
    expect((await o.apply(ask.id, { confirm: changes })).status).toBe(200);
    expect((await o.access()).allowedGroups).toEqual(["leads"]);
  });

  // With a draft the page's groups are the draft's, which nobody chose: that
  // reads as "everyone".
  it("while a draft waits, no step is done, opens or runs", async () => {
    const o = await office();
    const everyone = await o.opened(
      o.asker,
      accessStep({ allowedGroups: null }),
    );
    const sales = await o.opened(o.asker, accessStep({ addGroups: ["sales"] }));
    const auto = await o.opened(o.asker, accessStep({ autoMembers: true }));
    await o.draft();
    expect(await o.access()).toMatchObject({
      chosen: false,
      allowedGroups: null,
    });
    expect(await o.create(accessStep({ allowedGroups: null }))).toEqual(DRAFT);
    for (const ask of [everyone, sales]) {
      expect(outcome(await o.apply(ask.id))).toEqual(DRAFT);
      await o.staysOpen(o.asker, ask.id);
    }
    expect((await o.access()).chosen).toBe(false);
    // Nor by groups that an owner saves for the draft.
    await o.byHand({ allowedGroups: null, autoMembers: true });
    expect(await o.create(accessStep({ allowedGroups: null }))).toEqual(DRAFT);
    for (const ask of [everyone, auto]) await o.staysOpen(o.asker, ask.id);
    // The draft is dropped: the live groups are as they were, and what is for
    // each provider is done.
    expect((await putSettings(o.srv, o.owner, { draft: null })).status).toBe(
      200,
    );
    await o.closesDone(o.asker, auto.id);
    expect((await o.access()).allowedGroups).toEqual(["staff", "leads"]);
    expect((await o.apply(sales.id)).status).toBe(200);
    await o.staysOpen(o.asker, everyone.id);
  });
});

describe("a member's company account and mark", () => {
  const connected = async (o: Asking, name: string) =>
    (await account(o.srv, o.owner.rawSessionId, name)).connected;

  it("Apply disconnects the account, and gives and takes the mark", async () => {
    const o = await asking(await connectedOffice(["Casey"]));
    const remove = await o.opened(o.asker, removeStep("Casey"));
    expect(remove.step as unknown).toEqual({
      kind: "company-account-remove",
      userId: o.members.Casey.id,
    });
    expect((await o.run(remove.id)).status).toBe(204);
    expect(await connected(o, "Casey")).toBe(false);
    await o.closesDone(o.asker, remove.id);
    expect(await o.create(removeStep("Casey"))).toEqual(DONE);
    expect(await o.create(markStep("Casey", false))).toEqual(DONE);
    for (const on of [true, false]) {
      const ask = await o.opened(o.asker, markStep("Casey", on));
      expect((await o.run(ask.id)).status).toBe(204);
      expect((await o.now()).marked.map((m) => m.username)).toEqual(
        on ? ["Casey"] : [],
      );
      await o.closesDone(o.asker, ask.id);
    }
    expect(await o.create(removeStep("Nobody"))).toEqual(
      refused(422, "unknown_member"),
    );
  });

  // An ask that stayed open would remove the account that the member connects
  // next.
  it("closes when the account or the mark changes on another way: the admin commands, or the member's own connect", async () => {
    const made = await connectedOffice(["Casey", "Dana"]);
    const o = await asking(made);
    const remove = await o.opened(o.asker, removeStep("Casey"));
    const mark = await o.opened(o.asker, markStep("Casey", true));
    const session = await adminSession(o.srv, "Casey");
    await o.closesDone(o.asker, remove.id);
    await o.closesDone(o.asker, mark.id);

    const unmark = await o.opened(o.asker, markStep("Casey", false));
    o.p.person = made.people.Casey;
    await connect(o.srv, session, "Casey", o.p);
    await o.closesDone(o.asker, unmark.id);

    const danas = await o.opened(o.asker, removeStep("Dana"));
    expect((await handleRevoke({ name: "Dana" }, undefined)).status).toBe(200);
    await o.closesDone(o.asker, danas.id);
  });
});

describe("files that cannot be read", () => {
  // The office after a start with this file cut.
  async function damaged(name: "links.json" | "settings.json") {
    const made = await connectedOffice(["Casey"]);
    const srv = (fx.server = await made.srv.restart({
      beforeBoot: () => {
        const file = join(made.srv.stateRoot, "company-sign-in", name);
        writeFileSync(file, readFileSync(file, "utf8").slice(0, -10));
      },
    }));
    const rawSessionId = await adminSession(srv, "Morgan");
    return asking({ ...made, srv, owner: { ...made.owner, rawSessionId } });
  }
  const unreadable = refused(409, "records_unreadable");

  it("without the records only the switch can go off, and nothing else is done", async () => {
    const o = await damaged("links.json");
    for (const step of [
      onlyStep(true),
      accessStep({ autoMembers: true }),
      removeStep("Casey"),
      markStep("Casey", true),
      markStep("Casey", false),
    ])
      expect({ step, got: await o.create(step) }).toEqual({
        step,
        got: unreadable,
      });
    const off = await o.opened(o.asker, signInStep(false));
    // The page's route answers 503 here after it turned the switch.
    await o.run(off.id);
    const now = loadCompanySignIn();
    expect(now !== "unreadable" && now.enabled).toBe(false);
    await o.closesDone(o.asker, off.id);
    expect(await o.create(signInStep(true))).toEqual(unreadable);
  });

  it("without the settings nothing opens, and off is not done", async () => {
    const o = await damaged("settings.json");
    for (const step of [
      signInStep(false),
      signInStep(true),
      onlyStep(false),
      accessStep({ autoMembers: false }),
    ])
      expect({ step, got: await o.create(step) }).toEqual({
        step,
        got: unreadable,
      });
  });
});
