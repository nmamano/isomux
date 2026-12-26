// Company sign-in, what the office does for a member while nobody is there
// (task ab6183d8, part 2, slice 2): their schedules, their agents' scheduled
// messages, their webhooks, chat bridges and push.
//
// What this freezes, in the real office: each kind stops at a hold and at a
// refusal and goes on after it, and the office asks the member's standing of
// that moment. What happens to the work that came in the pause is in each row
// of KINDS. The details of each kind are in the tests of its own module. Zero
// LLM.

import { afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createHmac } from "crypto";
import { mintAgentToken } from "../identity/tokens.ts";
import { companyStanding } from "../company-sign-in/accounts.ts";
import { companyCheckTurn } from "../company-sign-in/check.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import type { Standing } from "../company-sign-in/rules.ts";
import * as managers from "../office-managers.ts";
import { writeBot, writeRoutes } from "../telegram/store.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import type { AgentInfo, WebhookWire } from "../../shared/types.ts";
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
  holdTimers();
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
  return { ...o, sent, anna, agent, other };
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

const KINDS: Kind[] = [
  {
    name: "a schedule",
    late: 0,
    async make(o) {
      const job = managers.cronjobManager.addCronjob({
        name: "Report",
        schedule: { type: "interval", minutes: 5 },
        prompt: "report",
        cwd: o.srv.workDir,
        agentType: "claude",
        modelFamily: "opus",
        effort: "medium",
        permissionMode: "bypassPermissions",
        username: "Anna",
        userId: o.anna,
      });
      const tick = scheduleTimer();
      return {
        once: async () => {
          const now = managers.cronjobManager
            .listCronjobs()
            .find((one) => one.id === job.id)!;
          // The slot can be past: the hold comes a day later.
          later(Math.max(0, now.nextFireAt! - Date.now()) / 60_000 + 0.1);
          tick();
        },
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
      const r = await api(o.srv, "/api/webhooks", {
        method: "POST",
        session: o.sessions.Anna,
        body: {
          name: "builds",
          scheme: "github-hmac-sha256",
          rules: [{ event: "push", args: {} }],
          target: { kind: "agent", agentId: o.agent.id },
        },
      });
      expect(r.status).toBe(201);
      const hook = r.body as unknown as WebhookWire;
      const secret = webhookRegistry.readSecret(hook.id)!;
      let n = 0;
      let taken = 0;
      return {
        once: async () => {
          const body = JSON.stringify({ n: ++n });
          const res = await fetch(`${o.srv.baseUrl}/hooks/${hook.id}`, {
            method: "POST",
            headers: {
              Connection: "close",
              "Content-Type": "application/json",
              "X-GitHub-Event": "push",
              "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
            },
            body,
          });
          expect([202, 404]).toContain(res.status);
          if (res.status === 202) taken += 1;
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
      const chat = -1001234567890;
      writeBot(o.srv.stateRoot, o.anna, {
        id: "555000111",
        username: "office_bot",
        name: "Office",
        token: "555000111:AAHtelegram-test-token-value-long-enough",
        addedAt: 1,
      });
      writeRoutes(o.srv.stateRoot, o.anna, [
        {
          id: "t_1",
          chat: String(chat),
          name: "Family",
          agentId: o.agent.id,
          createdAt: 1,
          replyMode: "ask",
        },
      ]);
      const telegram = fakeTelegramApi();
      undo.push(telegram.restore);
      let delivered = 0;
      const enqueue = o.srv.agentManager.enqueueMessage;
      const spy = spyOn(
        o.srv.agentManager,
        "enqueueMessage",
      ).mockImplementation((agentId, message) => {
        if (message.sender.kind === "messaging") delivered += 1;
        return enqueue(agentId, message);
      });
      undo.push(() => spy.mockRestore());
      managers.telegramSupervisor.boot();
      let n = 0;
      return {
        once: async () => {
          n += 1;
          telegram.queue([
            {
              update_id: n,
              message: {
                message_id: n,
                date: 1,
                chat: { id: chat, type: "supergroup", title: "Family" },
                from: { id: 1, is_bot: false, first_name: "Dmitri" },
                text: `line ${n}`,
              },
            },
          ]);
        },
        done: () => delivered,
      };
    },
  },
];

// The office's own timer of the schedules, which the harness does not start.
// The manager keeps the timer functions of its boot, so holdTimers() comes
// before the office. While `held` is set, a new timer goes there and never runs
// by itself.
let held: (() => void)[] | null = null;
function holdTimers(): void {
  for (const name of ["setTimeout", "setInterval"] as const) {
    const real = globalThis[name] as (...args: unknown[]) => unknown;
    const spy = spyOn(globalThis, name).mockImplementation(((
      fn: () => void,
      ...rest: unknown[]
    ) => {
      if (!held) return real(fn, ...rest);
      if (name === "setInterval") held.push(fn);
      return 0;
    }) as never);
    undo.push(() => spy.mockRestore());
  }
}
function scheduleTimer(): () => void {
  held = [];
  try {
    managers.cronjobManager.startCronjobScheduler();
    expect(held).toHaveLength(1);
    return held[0];
  } finally {
    held = null;
  }
}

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
