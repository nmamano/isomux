// Company sign-in, what the office tells its owners about the check (task
// ab6183d8, part 2, slice 3): which checks fail and since when, who is paused,
// and what the switch does to the members on hold.
//
// What this freezes: a failure is counted by member from the first failed
// answer in a row, and goes with whatever ends it; a member whom no check can
// ask counts too; a removed member is never listed. When the owners get a card
// for it is in company-sign-in/owner-cards.test.ts. Zero LLM.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  companyStanding,
  refuseCompanyAccount,
} from "../company-sign-in/accounts.ts";
import {
  checksNow,
  companyCheckTurn,
  failingChecks,
  stopCompanyChecks,
} from "../company-sign-in/check.ts";
import {
  onHoldWithSwitchOn,
  pausedMembers,
} from "../company-sign-in/paused.ts";
import * as managers from "../office-managers.ts";
import { getUserById } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import {
  Browser,
  OKTA,
  accept,
  adminLink,
  api,
  connectedOffice,
  fx,
  goLive,
  idOf,
  later,
  newProvider,
  putEnabled,
  putSettings,
  requestOf,
  resetCompanyFixture,
  runTest,
  settings,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { installProviders, type Faults } from "./oidc-test-provider.ts";

const DAY = 24 * 60;
const MIN = 60_000;
beforeAll(warmUp, 30_000);
afterEach(resetCompanyFixture);

const nameOf = (id: string) => getUserById(id)?.name;
const failing = () =>
  failingChecks()
    .map((f) => [nameOf(f.userId), f.reason, f.answers])
    .sort();

describe("the checks that fail", () => {
  it.each<[string, Faults, string | null]>([
    ["unreachable", { down: "token" }, null],
    [
      "bad_client",
      {
        refreshError: {
          error: "invalid_client",
          description: "wrong secret",
          status: 401,
        },
      },
      "wrong secret",
    ],
    [
      "provider_error",
      { refreshError: { error: "server_error", description: "try later" } },
      "try later",
    ],
    ["other_account", { refreshSub: "someone-else" }, null],
  ])(
    "%s: counts from the first failed answer to the next good one",
    async (reason, faults, detail) => {
      const { p } = await connectedOffice(["Anna"]);
      expect(failingChecks()).toEqual([]);
      await turnAfter(16);
      const good = Date.now();
      expect(failingChecks()).toEqual([]);
      p.faults = faults;
      await turnAfter(16);
      const first = Date.now();
      // An answer for another account spends the token, so there is one of it.
      const answers = reason === "other_account" ? 1 : 2;
      if (answers === 2) await turnAfter(16);
      const [one, ...more] = failingChecks();
      expect(more).toEqual([]);
      expect(one).toMatchObject({ userId: idOf("Anna"), reason, answers });
      if (detail) expect(one.detail).toContain(detail);
      expect(Math.abs(one.since - first)).toBeLessThan(MIN);
      expect(Math.abs(one.lastGoodAt - good)).toBeLessThan(MIN);
      p.faults = {};
      await turnAfter(16);
      expect(failingChecks()).toEqual([]);
    },
  );

  it("keeps the first time when the reason changes, and cuts a long text", async () => {
    const { p } = await connectedOffice(["Anna"]);
    p.faults = { down: "token" };
    await turnAfter(16);
    const { since } = failingChecks()[0];
    p.faults = {
      refreshError: { error: "server_error", description: "x".repeat(5_000) },
    };
    await turnAfter(16);
    const [now] = failingChecks();
    expect([now.reason, now.since, now.answers]).toEqual([
      "provider_error",
      since,
      2,
    ]);
    expect(now.detail!.length).toBeLessThanOrEqual(300);
    expect(now.detail).toStartWith("xxx");
  });

  // Entra ends each text with these. Its page shows them on lines of their own,
  // its answers of 2026-12 on the same line.
  it.each([
    ["on the same line", " "],
    ["on lines of their own", "\r\n"],
  ])("leaves out the ids of the one call, %s", async (_name, gap) => {
    const { p } = await connectedOffice(["Anna"]);
    const said = "AADSTS50057: The user account is disabled.";
    const ids = [
      "Trace ID: 0000aaaa-11bb",
      "Correlation ID: aaaa0000-bb11",
      "Timestamp: 2026-12-28 02:02:12Z",
    ];
    p.faults = {
      refreshError: {
        error: "server_error",
        description: [said, ...ids].join(gap),
      },
    };
    await turnAfter(16);
    expect(failingChecks().map((f) => f.detail)).toEqual([said]);
  });

  it("forgets a member who signs in, is refused, disconnected, marked or removed, and all when the switch goes off", async () => {
    const names = ["Anna", "Bea", "Cleo", "Dana", "Eve", "Finn"];
    const { srv, owner, p, people } = await connectedOffice(names);
    p.faults = { down: "token" };
    await turnAfter(16);
    const who = () => failing().map(([name]) => name);
    expect(who()).toEqual(names);
    p.faults = {};
    p.person = people.Anna;
    await new Browser(srv).signIn(p);
    expect(who()).toEqual(names.slice(1));
    const session = owner.rawSessionId;
    const gone = [
      ["Bea", "/company-account"],
      ["Cleo", ""],
    ];
    for (const [name, path] of gone) {
      const r = await api(srv, `/api/users/${name}${path}`, {
        method: "DELETE",
        session,
      });
      expect(r.status).toBeLessThan(300);
    }
    expect(who()).toEqual(["Dana", "Eve", "Finn"]);
    await accept(srv, await adminLink("Dana"));
    expect(who()).toEqual(["Eve", "Finn"]);
    p.faults = { refreshError: { error: "invalid_grant" } };
    p.person = people.Finn;
    await new Browser(srv).signIn(p);
    expect(who()).toEqual(["Eve"]);
    // Everybody who is connected is refused now, and Finn comes back.
    await turnAfter(16);
    expect(companyStanding(idOf("Eve"))).toBe("refused");
    expect(who()).toEqual([]);
    await new Browser(srv).signIn(p);
    p.faults = { down: "token" };
    await turnAfter(16);
    expect(who()).toEqual(["Finn"]);
    await putEnabled(srv, owner, false);
    expect(who()).toEqual([]);
  });

  it("takes no failure from a stop of the office", async () => {
    const { p } = await connectedOffice(["Anna", "Bea"]);
    let open = () => {};
    p.hold.discovery = new Promise<void>((done) => (open = done));
    // Past the time that the office keeps the provider's document.
    later(70);
    const turn = companyCheckTurn();
    await until(() => p.requestsHeld.discovery > 0);
    const stopped = stopCompanyChecks();
    open();
    await Promise.all([turn, stopped]);
    expect(p.seen("token")).toEqual([]);
    expect(failingChecks()).toEqual([]);
  });

  it("counts everybody when no check can run, and nobody who is refused", async () => {
    const { srv } = await connectedOffice(["Anna", "Bea", "Cleo"]);
    // The groups refused Cleo: their refresh token stays.
    refuseCompanyAccount(idOf("Cleo"), false, { by: "groups", detail: null });
    await turnAfter(16);
    rmSync(join(srv.stateRoot, "company-sign-in/client-secret"));
    fx.server = await srv.restart();
    await companyCheckTurn();
    const seen = failingChecks().map((f) => f.since);
    expect(failing()).toEqual([
      ["Anna", "no_provider", 0],
      ["Bea", "no_provider", 0],
    ]);
    await turnAfter(30);
    expect(failingChecks().map((f) => f.since)).toEqual(seen);
  });

  // A restored backup and a lockdown leave neither of the two files.
  it("counts everybody also when the refresh tokens went with the client secret", async () => {
    const { srv, owner } = await connectedOffice(["Anna", "Bea"]);
    rmSync(join(srv.stateRoot, "company-sign-in/client-secret"));
    rmSync(join(srv.stateRoot, "company-sign-in/refresh-tokens.json"));
    fx.server = await srv.restart();
    await companyCheckTurn();
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(failing()).toEqual([
      ["Anna", "no_provider", 0],
      ["Bea", "no_provider", 0],
    ]);
    // All of them are paused already.
    expect((await settings(fx.server, owner)).failing).toMatchObject({
      reason: "no_provider",
      members: 2,
      pausesAt: null,
    });
  });

  // Only their own sign-in helps, and no owner can mend anything.
  it("counts nobody whose refresh token alone is gone", async () => {
    const { srv } = await connectedOffice(["Anna"]);
    rmSync(join(srv.stateRoot, "company-sign-in/refresh-tokens.json"));
    fx.server = await srv.restart();
    await companyCheckTurn();
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(failingChecks()).toEqual([]);
  });

  it("counts a member whose refresh token is of an earlier client, until they sign in", async () => {
    const { srv, owner, p, people } = await connectedOffice(["Anna", "Bea"]);
    p.faults = { down: "token" };
    await turnAfter(16);
    const since = failingChecks().map((f) => f.since);
    later(5);
    const next = newProvider(OKTA, { clientId: "next-client" });
    installProviders(next);
    next.person = { sub: "it-admin", email: "it-admin@acme.example" };
    await goLive(srv, owner, next);
    await companyCheckTurn();
    expect(failing()).toEqual([
      ["Anna", "earlier_client", 0],
      ["Bea", "earlier_client", 0],
    ]);
    // Nobody could check them since then: only the reason changed.
    expect(failingChecks().map((f) => f.since)).toEqual(since);
    next.person = people.Anna;
    await new Browser(srv).signIn(next);
    await companyCheckTurn();
    expect(failing()).toEqual([["Bea", "earlier_client", 0]]);
  });
});

describe("whether the checks work", () => {
  it("is known from a good answer since the start on, and is no question with nobody to check", async () => {
    const { srv, p } = await connectedOffice(["Anna"]);
    await turnAfter(16);
    expect(checksNow()).toEqual({ possible: true, good: true });
    p.faults = { down: "all" };
    later(1);
    fx.server = await srv.restart();
    await turnAfter(16);
    expect(checksNow()).toEqual({ possible: true, good: false });
    p.faults = {};
    await turnAfter(16);
    expect(checksNow()).toEqual({ possible: true, good: true });
    p.endRefreshTokensOf("anna");
    await turnAfter(16);
    expect(checksNow().possible).toBe(false);
  });
});

describe("the settings page", () => {
  it("says the gravest failure, for how many, since when and until when", async () => {
    const { srv, owner, p, people } = await connectedOffice(["Anna", "Bea"]);
    expect((await settings(srv, owner)).failing).toBeNull();
    // Bea is asked 8 minutes after Anna.
    later(8);
    p.person = people.Bea;
    await new Browser(srv).signIn(p);
    p.faults = { down: "token" };
    await turnAfter(8);
    const [anna] = failingChecks();
    expect((await settings(srv, owner)).failing).toMatchObject({
      reason: "unreachable",
      detail: null,
      members: 1,
    });
    p.faults = {
      refreshError: { error: "invalid_client", description: "no", status: 401 },
    };
    await turnAfter(8);
    expect(failing()).toEqual([
      ["Anna", "unreachable", 1],
      ["Bea", "bad_client", 1],
    ]);
    const bea = failingChecks()[1];
    const now = (await settings(srv, owner)).failing!;
    expect(now).toMatchObject({
      reason: "bad_client",
      detail: "no",
      members: 2,
    });
    expect(now.since).toBe(anna.since);
    expect(now.pausesAt).toBe(anna.lastGoodAt + DAY * MIN);

    // Who is paused already does not hide when the next one is.
    later(DAY + 4 - 24);
    expect(companyStanding(idOf("Anna"))).toBe("hold");
    expect(companyStanding(idOf("Bea"))).toBe("open");
    expect((await settings(srv, owner)).failing?.pausesAt).toBe(
      bea.lastGoodAt + DAY * MIN,
    );
    later(8);
    expect((await settings(srv, owner)).failing).toMatchObject({
      members: 2,
      pausesAt: null,
    });
  });

  it("says before the switch goes on who would be on hold and who must sign in again, with the owner who asks", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Olga", "Anna"]);
    await srv.seedMember("Bo");
    const session = owner.rawSessionId;
    const r = await api(srv, "/api/users/Olga", {
      method: "PATCH",
      session,
      body: { role: "owner" },
    });
    expect(r.status).toBe(200);
    const olga = { ...owner, rawSessionId: sessions.Olga };
    await putEnabled(srv, owner, false);
    expect((await settings(srv, owner)).onHold).toEqual({
      members: 0,
      signInAgain: 0,
      you: null,
    });
    later(DAY + 60);
    expect((await settings(srv, owner)).onHold).toEqual({
      members: 2,
      signInAgain: 0,
      you: null,
    });
    expect((await settings(srv, olga)).onHold.you).toBe("check");
    expect(onHoldWithSwitchOn(null)).toMatchObject({ members: 2, you: null });

    // The draft goes live with the switch, and no old token is of its client.
    const next = newProvider(OKTA, { clientId: "next-client" });
    installProviders(next);
    await putSettings(srv, owner, requestOf(next));
    next.person = { sub: "it-admin", email: "it-admin@acme.example" };
    await runTest(srv, owner, next);
    expect((await settings(srv, olga)).onHold).toEqual({
      members: 2,
      signInAgain: 2,
      you: "sign-in",
    });
    expect((await putSettings(srv, owner, { draft: null })).status).toBe(200);

    // The handler does not wait for the timer.
    installProviders(p);
    p.requests.length = 0;
    expect((await putEnabled(srv, owner, true)).status).toBe(200);
    await until(() => companyStanding(idOf("Olga")) === "open");
    await until(() => companyStanding(idOf("Anna")) === "open");
    expect((await settings(srv, olga)).onHold).toEqual({
      members: 0,
      signInAgain: 0,
      you: null,
    });

    // New values that wait beside the ones that are on change nothing.
    later(DAY + 60);
    installProviders(next);
    await putSettings(srv, owner, requestOf(next));
    await runTest(srv, owner, next);
    expect((await settings(srv, owner)).onHold).toEqual({
      members: 2,
      signInAgain: 0,
      you: null,
    });
  });
});

describe("the paused members", () => {
  it("are the refused ones first, then by time, with the cause of each", async () => {
    const { srv, p, people } = await connectedOffice([
      "Anna",
      "Bea",
      "Cleo",
      "Dana",
    ]);
    expect(pausedMembers()).toEqual([]);
    p.endRefreshTokensOf("cleo");
    await turnAfter(16);
    const refusedAt = Date.now();
    // Dana's token goes, as in a restored member.
    const file = join(srv.stateRoot, "company-sign-in/refresh-tokens.json");
    const tokens = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    delete tokens[idOf("Dana")];
    const again = await srv.restart({
      beforeBoot: () => writeFileSync(file, JSON.stringify(tokens)),
    });
    fx.server = again;
    // Bea's last good answer is older than Anna's.
    later(30);
    p.person = people.Anna;
    await new Browser(again).signIn(p);
    p.faults = { down: "all" };
    await turnAfter(DAY + 30);
    const list = pausedMembers();
    expect(list.map((m) => [nameOf(m.userId), m.standing, m.cause])).toEqual([
      ["Cleo", "refused", "provider"],
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
    ]);
    const held = list.slice(1);
    const at = (name: string) => held.find((m) => nameOf(m.userId) === name)!;
    expect(at("Dana")).toMatchObject({ cause: "sign_in_again", since: null });
    expect([at("Anna").cause, at("Bea").cause]).toEqual([
      "not_checked",
      "not_checked",
    ]);
    // A hold begins 24 hours after the last good answer.
    expect(at("Bea").since!).toBeLessThan(at("Anna").since!);
    expect(at("Anna").since!).toBeLessThanOrEqual(Date.now());
    expect(held.indexOf(at("Bea"))).toBeLessThan(held.indexOf(at("Anna")));
    expect(Math.abs(list[0].since! - refusedAt)).toBeLessThan(MIN);

    // The last one to be paused.
    refuseCompanyAccount(idOf("Bea"), false, { by: "groups", detail: null });
    expect(pausedMembers().map((m) => nameOf(m.userId))).toEqual([
      "Cleo",
      "Bea",
      "Anna",
      "Dana",
    ]);
  });

  it("never list a removed member, and are empty while the records cannot be read", async () => {
    const { srv, owner, p } = await connectedOffice(["Anna", "Bea"]);
    p.endRefreshTokensOf("anna");
    p.endRefreshTokensOf("bea");
    await turnAfter(16);
    expect(pausedMembers()).toHaveLength(2);
    const r = await api(srv, "/api/users/Anna", {
      method: "DELETE",
      session: owner.rawSessionId,
    });
    expect(r.status).toBeLessThan(300);
    expect(pausedMembers().map((m) => nameOf(m.userId))).toEqual(["Bea"]);
    const file = join(srv.stateRoot, "company-sign-in/links.json");
    fx.server = await srv.restart({
      beforeBoot: () => writeFileSync(file, "{"),
    });
    expect(pausedMembers()).toEqual([]);
  });

  it("are for owners only, with what waits for each", async () => {
    const { srv, owner, p, sessions } = await connectedOffice(["Anna", "Bea"]);
    const get = (session: string) =>
      api(srv, "/api/company-sign-in/paused", { session });
    expect(await get(owner.rawSessionId)).toEqual({
      status: 200,
      body: { members: [] },
    });
    // Anna's own, one of each that is on and one that is off, and one of Bea.
    const agentOf = async (name: string) =>
      (await srv.agentManager.spawn(
        `Helper of ${name}`,
        srv.workDir,
        "default",
        undefined,
        undefined,
        srv.agentManager.getRooms()[0].id,
        undefined,
        undefined,
        undefined,
        undefined,
        "claude",
        undefined,
        idOf(name),
      ))!.id;
    const [agent, ofBea] = [await agentOf("Anna"), await agentOf("Bea")];
    for (const [name, enabled] of [
      ["Anna", true],
      ["Anna", false],
      ["Bea", true],
    ] as const) {
      const job = managers.cronjobManager.addCronjob({
        name: "Report",
        schedule: { type: "interval", minutes: 5 },
        prompt: "report",
        cwd: srv.workDir,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: name,
        userId: idOf(name),
      });
      const made = await api(srv, "/api/webhooks", {
        method: "POST",
        session: sessions[name],
        body: {
          name: `${name}-${enabled ? "on" : "off"}`.toLowerCase(),
          scheme: "github-hmac-sha256",
          rules: [{ event: "push", args: {} }],
          target: { kind: "cronjob", cronjobId: job.id },
        },
      });
      expect(made.status).toBe(201);
      const hook = webhookRegistry.get((made.body as { id: string }).id)!;
      if (enabled) continue;
      webhookRegistry.update(hook.id, { ...hook, enabled });
      managers.cronjobManager.updateCronjob(job.id, { enabled });
    }
    for (const senderAgentId of [agent, agent, ofBea])
      expect(
        managers.scheduledMessageManager.schedule({
          senderAgentId,
          receiverAgentId: agent,
          text: "later",
          deliverAt: Date.now() + DAY * MIN,
        }).ok,
      ).toBe(true);
    p.endRefreshTokensOf("anna");
    await turnAfter(16);
    const r = await get(owner.rawSessionId);
    expect(r.body).toEqual({
      members: [
        {
          username: "Anna",
          owner: false,
          refused: true,
          since: expect.any(Number),
          cause: "provider",
          detail: expect.any(String),
          waits: { schedules: 1, webhooks: 1, scheduledMessages: 2 },
        },
      ],
    });
    expect((await get(sessions.Bea)).status).toBe(403);
  });
});
