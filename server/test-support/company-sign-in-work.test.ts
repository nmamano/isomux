// Company sign-in, what the office does for a member while nobody is there
// (task ab6183d8, part 2, slice 2): their schedules, their agents' scheduled
// messages, their webhooks, chat bridges, Gmail and push.
//
// What this freezes, in the real office: each kind stops at a hold and at a
// refusal and goes on after it, and the office asks the member's standing of
// that moment. What happens to the work that came in the pause is in each row
// of KINDS. The details of each kind are in the tests of its own module. Zero
// LLM.

import { afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mintAgentToken } from "../identity/tokens.ts";
import * as googleApi from "../gmail/google.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { handleRevoke } from "../admin-socket.ts";
import { signOutEnds } from "../office-sign-out.ts";
import type { Standing } from "../company-sign-in/rules.ts";
import * as managers from "../office-managers.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  holdTimers,
  nextSlot,
  schedule,
  scheduleTimer,
  telegramGroup,
  webhook,
} from "./access-makers.ts";
import { grantMemberAppRoom } from "./app-host-test-kit.ts";
import {
  Browser,
  api,
  connectedOffice,
  idOf,
  later,
  newProvider,
  resetCompanyFixture,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { FakeBackend } from "./fake-backend.ts";
import { FakeGoogle } from "./gmail-fake-api.ts";
import { fakeTelegramApi } from "./telegram-fake-api.ts";
import { browserDevice } from "./web-push-receiver.ts";

beforeAll(warmUp, 30_000);
const undo: (() => void)[] = [];
afterEach(async () => {
  for (const one of undo.splice(0).reverse()) one();
  await resetCompanyFixture();
});

// Anna's office, with an agent of hers.
async function annasOffice() {
  const sent = { discord: 0, push: 0 };
  undo.push(holdTimers());
  const google = new FakeGoogle(() => Date.now());
  const real = googleApi.createGoogleApi;
  const spy = spyOn(googleApi, "createGoogleApi").mockImplementation((deps) =>
    real({ ...deps, fetch: google.fetch }),
  );
  undo.push(() => spy.mockRestore());
  const o = await connectedOffice(["Anna"], newProvider(), {
    server: {
      fakeBackend: new FakeBackend({
        session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
      }),
      startServer: {
        pagerFetch: async () => {
          sent.discord += 1;
          return new Response(null, { status: 204 });
        },
        webPushFetch: async () => {
          sent.push += 1;
          return new Response(null, { status: 201 });
        },
      },
    },
  });
  grantMemberAppRoom(o.srv, "Anna");
  const anna = idOf("Anna");
  const spawn = async (name: string, userId: string): Promise<AgentInfo> => {
    const info = await o.srv.agentManager.spawn(
      name,
      o.srv.workDir,
      "default",
      undefined,
      undefined,
      o.srv.agentManager.getRooms()[0].id,
      undefined,
      undefined,
      undefined,
      undefined,
      "claude",
      undefined,
      userId,
    );
    if (!info) throw new Error(`spawn ${name} returned null`);
    return info;
  };
  const agent = await spawn("Helper", anna);
  const other = await spawn("Other", idOf("Morgan"));
  startOfficeCompanyChecks();
  await companyCheckTurn();
  return { ...o, sent, anna, agent, other, google };
}
type Office = Awaited<ReturnType<typeof annasOffice>>;

interface Work {
  // One more comes: a slot, a due message, a call, a page, a line in a chat.
  once(): Promise<void>;
  // What the office did for Anna so far.
  done(): number;
  // The office's own timer, after the pause.
  timer?(): void;
}
interface Kind {
  name: string;
  make(o: Office): Promise<Work>;
  // How many of what came in the pause go out after it.
  late: 0 | 1;
}

const settled = () => Bun.sleep(40);

// How many messages of a messaging app went to an agent from now on.
function countDeliveries(o: Office): () => number {
  let delivered = 0;
  const enqueue = o.srv.agentManager.enqueueMessage;
  const spy = spyOn(o.srv.agentManager, "enqueueMessage").mockImplementation(
    (agentId, message) => {
      if (message.sender.kind === "messaging") delivered += 1;
      return enqueue(agentId, message);
    },
  );
  undo.push(() => spy.mockRestore());
  return () => delivered;
}

const KINDS: Kind[] = [
  {
    name: "a schedule",
    late: 0,
    async make(o) {
      const job = schedule(o, o.anna);
      const tick = scheduleTimer();
      return {
        once: async () => nextSlot(job.id, tick),
        done: () =>
          managers.cronjobManager
            .getRunsForCronjob(job.id)
            .filter((r) => r.status === "completed").length,
        timer: tick,
      };
    },
  },
  {
    name: "a scheduled message of an agent",
    late: 1,
    async make(o) {
      const all = managers.scheduledMessageManager;
      let made = 0;
      return {
        once: async () => {
          const r = all.schedule({
            senderAgentId: o.agent.id,
            receiverAgentId: o.other.id,
            text: "ping",
            deliverAt: Date.now() + 1_000,
          });
          expect(r.ok).toBe(true);
          made += 1;
          later(0.1);
          all.tick();
        },
        done: () => made - all.listBySender(o.agent.id).length,
        timer: () => all.tick(),
      };
    },
  },
  {
    name: "a webhook",
    late: 0,
    async make(o) {
      const hook = await webhook(o, o.agent.id);
      let taken = 0;
      return {
        once: async () => {
          const status = await hook.call();
          expect([202, 404]).toContain(status);
          if (status === 202) taken += 1;
        },
        done: () => taken,
      };
    },
  },
  {
    name: "a push to a phone",
    late: 0,
    async make(o) {
      await managers.webPushStore.upsert(
        o.anna,
        (await browserDevice(1)).input,
      );
      return {
        once: async () =>
          managers.webPushDelivery.onDirectMessage({
            recipientId: o.anna,
            senderId: idOf("Morgan"),
            title: "Morgan",
            preview: "hello",
            mayGet: () => true,
          }),
        done: () => o.sent.push,
      };
    },
  },
  {
    name: "a page to Discord",
    late: 1,
    async make(o) {
      managers.pagerSettings.update(o.anna, {
        webhookUrl: `https://discord.com/api/webhooks/${"1".repeat(18)}/token`,
        repeatMinutes: null,
      });
      const bearer = mintAgentToken(o.agent.id, o.anna);
      return {
        once: async () => {
          // Past the space between two sends.
          later(0.1);
          const res = await o.srv.http(`/api/agents/${o.agent.id}/asks`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: "Now?", page: true }),
          });
          expect(res.status).toBe(201);
        },
        done: () => o.sent.discord,
      };
    },
  },
  {
    name: "a Telegram bridge",
    late: 1,
    async make(o) {
      const delivered = countDeliveries(o);
      const group = telegramGroup(o, o.anna, o.agent.id);
      undo.push(group.restore);
      let n = 0;
      return {
        once: async () => group.say(`line ${++n}`),
        done: delivered,
      };
    },
  },
  {
    name: "a Gmail mailbox",
    late: 1,
    async make(o) {
      const { gmailRoutes, gmailSupervisor } = managers;
      const done = countDeliveries(o);
      const key = o.google.client();
      // A sign-in starts a check, and a pause takes none: the email then
      // waits for the check that the end of the pause starts.
      const signIn = async () => {
        const begun = gmailSupervisor.signIn(o.anna, {
          clientId: key.id,
          clientSecret: key.secret,
          keyType: "desktop",
        });
        if (begun.ok)
          await gmailSupervisor.finish(o.anna, o.google.consent(begun.res.url));
      };
      await signIn();
      const made = gmailRoutes.create(o.anna, {
        name: "Primary",
        agentId: o.agent.id,
        match: { kind: "tab", tab: "primary" },
      });
      expect(made.ok).toBe(true);
      return {
        once: async () => {
          o.google.mail({ at: Date.now() + 1_000 });
          await signIn();
        },
        done,
      };
    },
  },
];

// A pause, and its end.
const PAUSES: Record<
  Exclude<Standing, "open">,
  { begin(o: Office): Promise<void>; end(o: Office): Promise<void> }
> = {
  hold: {
    begin: async (o) => {
      o.p.faults = { down: "all" };
      await turnAfter(24 * 60 + 1);
    },
    end: async (o) => {
      o.p.faults = {};
      await turnAfter(1.1);
    },
  },
  refused: {
    begin: async (o) => {
      o.p.endRefreshTokensOf("anna");
      await turnAfter(16);
    },
    end: async (o) => {
      later(1);
      const b = new Browser(o.srv);
      await b.signIn(o.p);
      expect(b.user()).toBe("Anna");
    },
  },
};
const pauses = Object.entries(PAUSES) as [
  Exclude<Standing, "open">,
  (typeof PAUSES)["hold"],
][];

describe.each(pauses)("%s", (standing, pause) => {
  it.each(KINDS.map((k) => [k.name, k] as const))(
    "%s waits, and goes on after it",
    async (_name, kind) => {
      const o = await annasOffice();
      const work = await kind.make(o);
      await work.once();
      await until(() => work.done() === 1);
      await pause.begin(o);
      expect(companyStanding(o.anna)).toBe(standing);
      const before = work.done();
      await work.once();
      await settled();
      expect(work.done()).toBe(before);
      await pause.end(o);
      expect(companyStanding(o.anna)).toBe("open");
      work.timer?.();
      const after = before + kind.late;
      await until(() => work.done() >= after);
      await settled();
      expect(work.done()).toBe(after);
      await work.once();
      await until(() => work.done() === after + 1);
    },
  );
});

// The revoke disconnects the account, which ends the hold: the page webhook is
// gone by then.
it("an admin revoke in a hold sends no page that waited", async () => {
  const o = await annasOffice();
  const page = await KINDS.find((k) => k.name === "a page to Discord")!.make(o);
  await page.once();
  await until(() => page.done() === 1);
  await PAUSES.hold.begin(o);
  await page.once();
  // Past the space between two sends.
  later(0.1);
  const res = await handleRevoke(
    { name: "Anna" },
    {
      ...signOutEnds,
      invitesChanged: () => {},
      sendMessage: () => Promise.reject(new Error("no message here")),
    },
  );
  expect(await res.json()).toMatchObject({
    ok: true,
    pageWebhook: true,
    companyAccount: true,
  });
  expect(companyStanding(o.anna)).toBe("open");
  await settled();
  expect(page.done()).toBe(1);
});

it("the Discord and WhatsApp bridges hear of a pause and of its end, and ask at a connect", async () => {
  const o = await annasOffice();
  const heard: string[] = [];
  for (const name of ["discordSupervisor", "whatsappSupervisor"] as const)
    for (const call of ["pause", "resume"] as const) {
      const spy = spyOn(managers[name], call).mockImplementation((userId) => {
        heard.push(`${name} ${call} ${userId === o.anna ? "Anna" : userId}`);
      });
      undo.push(() => spy.mockRestore());
    }
  // Discord knows this token.
  const real = globalThis.fetch;
  const discord = spyOn(globalThis, "fetch").mockImplementation(((
    input: string | URL | Request,
    init?: RequestInit,
  ) =>
    String(input).startsWith("https://discord.com/")
      ? Promise.resolve(
          Response.json({ id: "900000000000000001", username: "B", bot: true }),
        )
      : real(input, init)) as typeof fetch);
  undo.push(() => discord.mockRestore());

  await PAUSES.hold.begin(o);
  expect(heard.sort()).toEqual([
    "discordSupervisor pause Anna",
    "whatsappSupervisor pause Anna",
  ]);
  expect(
    await managers.whatsappSupervisor.link(o.anna, { method: "qr" }),
  ).toMatchObject({ ok: false, status: 409 });
  expect(
    await managers.discordSupervisor.connect(o.anna, "a-token"),
  ).toMatchObject({ ok: false, status: 409 });
  heard.length = 0;
  await PAUSES.hold.end(o);
  expect(heard.sort()).toEqual([
    "discordSupervisor resume Anna",
    "whatsappSupervisor resume Anna",
  ]);
});

// Nobody tells the bridges of a member who is gone.
it("a member who was removed in a pause and restored after it can connect a bot at once", async () => {
  const o = await annasOffice();
  const resumed: string[] = [];
  for (const name of ["discordSupervisor", "whatsappSupervisor"] as const) {
    const spy = spyOn(managers[name], "resume").mockImplementation((userId) => {
      if (userId === o.anna) resumed.push(name);
    });
    undo.push(() => spy.mockRestore());
  }
  const telegram = fakeTelegramApi();
  undo.push(telegram.restore);
  const connects = () =>
    managers.telegramSupervisor
      .connect(o.anna, "555000111:AAHtelegram-test-token-value-long-enough")
      .then(
        () => true,
        () => false,
      );
  const session = o.owner.rawSessionId;
  const ask = async (method: string, path: string, body?: unknown) =>
    expect(
      (await api(o.srv, path, { method, session, body })).status,
    ).toBeLessThan(300);
  const leaves = () => ask("DELETE", "/api/users/Anna");
  const comesBack = () =>
    ask("POST", `/api/removed-members/${o.anna}/restore`, { agents: false });

  await PAUSES.hold.begin(o);
  expect(await connects()).toBe(false);
  await leaves();
  await comesBack();
  // Still on hold: only a sign-in or the switch ends it.
  expect([companyStanding(o.anna), await connects()]).toEqual(["hold", false]);
  expect(resumed).toEqual([]);

  await leaves();
  await ask("PUT", "/api/company-sign-in/enabled", { enabled: false });
  await comesBack();
  expect([companyStanding(o.anna), await connects()]).toEqual(["open", true]);
  expect(resumed.sort()).toEqual(["discordSupervisor", "whatsappSupervisor"]);
});
