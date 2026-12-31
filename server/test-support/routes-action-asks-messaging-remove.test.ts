// The asks that take something of a messaging app away (task e45ae707),
// through the real server: one route deleted (messaging-route-delete), and
// WhatsApp, Telegram or one Discord bot disconnected with all its routes
// (messaging-disconnect). Apply sends the page's own DELETE as the member,
// and the ask closes when the thing is gone, by the card or by hand.
//
// Seam: startTestServer(). Links, bots and routes are written to the stores
// after boot. The Discord supervisor takes the stored bots with their member
// paused, so no gateway starts.

import { describe, expect, it } from "bun:test";
import {
  actionAskOffice,
  outcome,
  type ActionAskOffice,
} from "./action-ask-office.ts";
import { discordSupervisor } from "../office-managers.ts";
import { signOutEnds } from "../office-sign-out.ts";
import {
  readBots,
  readDiscordRoutes,
  writeBots,
  writeDiscordRoutes,
} from "../discord/store.ts";
import {
  readBot as readTelegramBot,
  readRoutes as readTelegramRoutes,
  writeBot as writeTelegramBot,
  writeRoutes as writeTelegramRoutes,
} from "../telegram/store.ts";
import { readLink, writeLink } from "../whatsapp/store.ts";
import { readRoutes, writeRoutes } from "../whatsapp/routes-store.ts";
import type { DiscordRoute } from "../../shared/discord.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";
import type { WhatsAppRoute } from "../../shared/whatsapp.ts";

const office = actionAskOffice();

const BOT = "1100000000000000001";
const BOT_2 = "1100000000000000002";
const BOT_3 = "1100000000000000003";
const PHONE = "447700900111";

type App = "discord" | "whatsapp" | "telegram";

const dcRoute = (id: string, agentId: string, botId = BOT): DiscordRoute => ({
  id,
  botId,
  guildId: "1200000000000000001",
  scope: "channel",
  // One route per place: the id makes the place its own.
  targetId: `13000000000000000${id.replace(/\D/g, "").padStart(2, "0")}`,
  name: `Secret place ${id}`,
  agentId,
  trigger: "mention",
  replyMode: "ask",
  createdAt: 1,
});
const waRow = (id: string, agentId: string): WhatsAppRoute => ({
  id,
  chat: `4477009001${id.replace(/\D/g, "").padStart(2, "0")}@s.whatsapp.net`,
  group: false,
  name: `Secret chat ${id}`,
  agentId,
  createdAt: 1,
});
const tgRoute = (id: string, agentId: string): TelegramRoute => ({
  id,
  chat: `-1001000000${id.replace(/\D/g, "").padStart(3, "0")}`,
  name: `Secret group ${id}`,
  agentId,
  createdAt: 1,
  replyMode: "ask",
});

async function discord(
  o: ActionAskOffice,
  userId: string,
  bots: [id: string, name: string][],
  routes: DiscordRoute[] = [],
) {
  writeBots(
    o.srv.stateRoot,
    userId,
    bots.map(([id, name]) => ({
      id,
      name,
      token: `token-${id}`,
      addedAt: 1,
    })),
  );
  writeDiscordRoutes(o.srv.stateRoot, userId, routes);
  // The supervisor has the bots, as after a boot; a paused member's bot
  // starts no gateway.
  discordSupervisor.pause(userId);
  await discordSupervisor.boot();
}
function whatsapp(o: ActionAskOffice, userId: string, routes: WhatsAppRoute[]) {
  writeLink(o.srv.stateRoot, userId, { phone: PHONE, linkedAt: 1 });
  writeRoutes(o.srv.stateRoot, userId, { phone: PHONE, routes });
}
function telegram(o: ActionAskOffice, userId: string, routes: TelegramRoute[]) {
  writeTelegramBot(o.srv.stateRoot, userId, {
    id: "2100000001",
    username: "secret_bot",
    name: "Secret Telegram bot",
    token: "2100000001:token",
    addedAt: 1,
  });
  writeTelegramRoutes(o.srv.stateRoot, userId, routes);
}

// The ids of the member's routes in one app.
const routeIds = (o: ActionAskOffice, userId: string, app: App): string[] =>
  (app === "discord"
    ? readDiscordRoutes(o.srv.stateRoot, userId)
    : app === "telegram"
      ? readTelegramRoutes(o.srv.stateRoot, userId)
      : readRoutes(o.srv.stateRoot, userId).routes
  ).map((r) => r.id);
const botIds = (o: ActionAskOffice, userId: string) =>
  readBots(o.srv.stateRoot, userId).map((b) => b.id);

// Two routes in each app for the member.
async function twoRoutesEach(
  o: ActionAskOffice,
  userId: string,
  agentId: string,
) {
  await discord(
    o,
    userId,
    [[BOT, "Secret bot"]],
    [dcRoute("d_1", agentId), dcRoute("d_2", agentId)],
  );
  whatsapp(o, userId, [waRow("r_1", agentId), waRow("r_2", agentId)]);
  telegram(o, userId, [tgRoute("t_1", agentId), tgRoute("t_2", agentId)]);
}
const EACH: [App, string, string][] = [
  ["discord", "d_1", "d_2"],
  ["whatsapp", "r_1", "r_2"],
  ["telegram", "t_1", "t_2"],
];

const del = (routeId: unknown) => ({ kind: "messaging-route-delete", routeId });
const disconnect = (app: unknown, botName?: unknown) => ({
  kind: "messaging-disconnect",
  app,
  ...(botName === undefined ? {} : { botName }),
});

describe("a messaging-route-delete ask", () => {
  it("opens for a route of each app, from an agent of another manager too, with the app stored; Apply deletes that route alone, and the agent gets one line without the route's name", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker", "Casey");
    const helper = await o.spawn("Helper");
    await twoRoutesEach(o, Morgan.id, helper.id);
    for (const [app, routeId, other] of EACH) {
      const entry = await o.opened(asker.id, del(routeId), Morgan.name);
      expect(entry.step as unknown).toEqual({
        kind: "messaging-route-delete",
        app,
        routeId,
      });
      expect(routeIds(o, Morgan.id, app)).toEqual([routeId, other]);
      const lines = o.stepLines(asker.id).length;
      expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
      expect(routeIds(o, Morgan.id, app)).toEqual([other]);
      await o.closesDone(asker.id, entry.id);
      const line = o.stepLines(asker.id).slice(lines);
      expect(line.length).toBe(1);
      expect(line[0]).toContain("systemEntries.stepAsk.messagingRouteDeleted");
      expect(line[0]).not.toContain("Secret");
    }
  });

  it("opens for a dead route: its agent is gone", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const { id } = o.members.Morgan;
    await discord(
      o,
      id,
      [[BOT, "Bot"]],
      [{ ...dcRoute("d_1", "agent-gone"), dead: "agent_gone" }],
    );
    const entry = await o.opened(asker.id, del("d_1"));
    await o.staysOpen(asker.id, entry.id);
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    expect(routeIds(o, id, "discord")).toEqual([]);
    await o.closesDone(asker.id, entry.id);
  });

  it("refuses a step that is not well formed (400), and a route the member does not have with one answer that says nothing of another member's (422 unknown_route)", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const caseyAgent = await o.spawn("CaseyAgent", "Casey");
    await twoRoutesEach(o, o.members.Casey.id, caseyAgent.id);
    const bad: [string, Record<string, unknown>][] = [
      ["no routeId", { kind: "messaging-route-delete" }],
      ["an empty routeId", del("")],
      ["a routeId that is not text", del(7)],
      ["the app sent by the agent", { ...del("d_1"), app: "discord" }],
    ];
    for (const [label, step] of bad)
      expect({ label, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        label,
        status: 400,
        code: "invalid_request",
      });
    const missing = await o.ask(asker.id, del("d_404"));
    expect(outcome(missing)).toEqual({ status: 422, code: "unknown_route" });
    for (const [, routeId] of EACH)
      expect({ routeId, res: await o.ask(asker.id, del(routeId)) }).toEqual({
        routeId,
        res: missing,
      });
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("closes when the member deletes the route by hand, and not when they delete another", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    await twoRoutesEach(o, Morgan.id, asker.id);
    for (const [app, routeId, other] of EACH) {
      const entry = await o.opened(asker.id, del(routeId));
      const remove = async (id: string) =>
        (
          await o.asSession(
            Morgan.session,
            "DELETE",
            `/api/${app}/routes/${id}`,
          )
        ).status;
      expect(await remove(other)).toBeLessThan(300);
      await o.staysOpen(asker.id, entry.id);
      expect(await remove(routeId)).toBeLessThan(300);
      await o.closesDone(asker.id, entry.id);
    }
  });
});

describe("a messaging-disconnect ask at create", () => {
  it("opens for each app that is connected and changes nothing; a Discord bot is stored by its id, found by its whole name in any case or as the only one, and the agent reads no bot name", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, [waRow("r_1", asker.id)]);
    telegram(o, Morgan.id, [tgRoute("t_1", asker.id)]);
    for (const app of ["whatsapp", "telegram"]) {
      const entry = await o.opened(asker.id, disconnect(app));
      expect(entry.step as unknown).toEqual(disconnect(app));
    }
    await discord(o, Morgan.id, [[BOT, "Secret bot"]]);
    const only = await o.opened(asker.id, disconnect("discord"));
    expect(only.step as unknown).toEqual({
      ...disconnect("discord"),
      botId: BOT,
    });
    expect(JSON.stringify(only)).not.toContain("Secret bot");

    await discord(o, Morgan.id, [
      [BOT, "Support"],
      [BOT_2, "Support team"],
    ]);
    // "Support" is a whole name and a part of the other's.
    for (const [botName, botId] of [
      ["support", BOT],
      ["SUPPORT TEAM", BOT_2],
    ]) {
      const entry = await o.opened(asker.id, disconnect("discord", botName));
      expect(entry.step as unknown).toEqual({
        ...disconnect("discord"),
        botId,
      });
    }
    expect([
      readLink(o.srv.stateRoot, Morgan.id) !== null,
      readTelegramBot(o.srv.stateRoot, Morgan.id) !== null,
      botIds(o, Morgan.id),
    ]).toEqual([true, true, [BOT, BOT_2]]);
  });

  it("refuses a step that is not well formed: 400 invalid_request", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, []);
    telegram(o, Morgan.id, []);
    await discord(o, Morgan.id, [[BOT, "Support"]]);
    const bad: [string, Record<string, unknown>][] = [
      ["no app", { kind: "messaging-disconnect" }],
      ["an unknown app", disconnect("signal")],
      ["an app that is not text", disconnect(7)],
      ["a bot name for WhatsApp", disconnect("whatsapp", "Support")],
      ["a bot name for Telegram", disconnect("telegram", "Support")],
      ["an empty bot name", disconnect("discord", "")],
      ["a bot name that is not text", disconnect("discord", 7)],
      ["the bot's id from the agent", { ...disconnect("discord"), botId: BOT }],
    ];
    for (const [label, step] of bad)
      expect({ label, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        label,
        status: 400,
        code: "invalid_request",
      });
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("refuses a Discord bot it cannot tell: 422 unknown_bot for a name no bot has, 409 bot_name_needed for no name or one that two bots have; neither answer names a bot", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    await discord(o, o.members.Morgan.id, [
      [BOT, "Secret bot"],
      [BOT_2, "Twin"],
      [BOT_3, "twin"],
    ]);
    const cases: [string | undefined, number, string][] = [
      ["Secret", 422, "unknown_bot"],
      ["Nobody", 422, "unknown_bot"],
      [undefined, 409, "bot_name_needed"],
      ["TWIN", 409, "bot_name_needed"],
    ];
    for (const [botName, status, code] of cases) {
      const res = await o.ask(asker.id, disconnect("discord", botName));
      expect({ botName, ...outcome(res) }).toEqual({ botName, status, code });
      const said = JSON.stringify(res.body).toLowerCase();
      expect({ botName, named: /secret bot|twin/.test(said) }).toEqual({
        botName,
        named: false,
      });
    }
    expect(await o.openAsks("Morgan")).toBe(0);
  });

  it("is done (409 step_done) for an app the member has not connected", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    for (const step of [
      disconnect("whatsapp"),
      disconnect("telegram"),
      disconnect("discord"),
      disconnect("discord", "Support"),
    ])
      expect({ step, ...outcome(await o.ask(asker.id, step)) }).toEqual({
        step,
        status: 409,
        code: "step_done",
      });
  });

  it("goes to the agent's own manager alone: for another member the answer is one 400, whatever that member has connected", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker", "Casey");
    const steps = [
      disconnect("whatsapp"),
      disconnect("telegram"),
      disconnect("discord"),
      disconnect("discord", "Support"),
      disconnect("discord", "Nobody"),
    ];
    const answers = async () =>
      Promise.all(steps.map((step) => o.ask(asker.id, step, Morgan.name)));
    const none = await answers();
    expect(none.map(outcome)).toEqual(
      steps.map(() => ({ status: 400, code: "invalid_request" })),
    );
    whatsapp(o, Morgan.id, [waRow("r_1", asker.id)]);
    telegram(o, Morgan.id, []);
    await discord(o, Morgan.id, [
      [BOT, "Support"],
      [BOT_2, "Other"],
    ]);
    expect(await answers()).toEqual(none);
    // The same agent for its own manager.
    whatsapp(o, o.members.Casey.id, []);
    await o.opened(asker.id, disconnect("whatsapp"));
  });
});

describe("a messaging-disconnect ask at run", () => {
  it("Apply disconnects the app with all its routes, and of two Discord bots the one named; the ask closes, and the agent hears no name", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, [waRow("r_1", asker.id)]);
    telegram(o, Morgan.id, [tgRoute("t_1", asker.id)]);
    await discord(
      o,
      Morgan.id,
      [
        [BOT, "Secret bot"],
        [BOT_2, "Secret other"],
      ],
      [dcRoute("d_1", asker.id), dcRoute("d_2", asker.id, BOT_2)],
    );
    const run = async (step: Record<string, unknown>) => {
      const entry = await o.opened(asker.id, step);
      const lines = o.stepLines(asker.id).length;
      expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
      await o.closesDone(asker.id, entry.id);
      const line = o.stepLines(asker.id).slice(lines);
      expect(line.length).toBe(1);
      expect(line[0]).not.toContain("Secret");
    };
    await run(disconnect("discord", "Secret other"));
    expect([botIds(o, Morgan.id), routeIds(o, Morgan.id, "discord")]).toEqual([
      [BOT],
      ["d_1"],
    ]);
    // The other apps are as they were.
    expect([
      routeIds(o, Morgan.id, "whatsapp"),
      routeIds(o, Morgan.id, "telegram"),
    ]).toEqual([["r_1"], ["t_1"]]);
    await run(disconnect("whatsapp"));
    expect([
      readLink(o.srv.stateRoot, Morgan.id),
      routeIds(o, Morgan.id, "whatsapp"),
    ]).toEqual([null, []]);
    await run(disconnect("telegram"));
    expect([
      readTelegramBot(o.srv.stateRoot, Morgan.id),
      routeIds(o, Morgan.id, "telegram"),
    ]).toEqual([null, []]);
  });

  it("closes when the member disconnects by hand, an app with no route too, and not when another Discord bot goes", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, []);
    telegram(o, Morgan.id, []);
    await discord(o, Morgan.id, [
      [BOT, "Support"],
      [BOT_2, "Other"],
    ]);
    const byHand = async (path: string) =>
      (await o.asSession(Morgan.session, "DELETE", path)).status;
    for (const app of ["whatsapp", "telegram"]) {
      const entry = await o.opened(asker.id, disconnect(app));
      expect(await byHand(`/api/${app}`)).toBeLessThan(300);
      await o.closesDone(asker.id, entry.id);
    }
    const bot = await o.opened(asker.id, disconnect("discord", "Support"));
    expect(await byHand(`/api/discord/bots/${BOT_2}`)).toBeLessThan(300);
    await o.staysOpen(asker.id, bot.id);
    expect(await byHand(`/api/discord/bots/${BOT}`)).toBeLessThan(300);
    await o.closesDone(asker.id, bot.id);
  });

  it("stays open while the member links a dead WhatsApp again: the link is gone and the routes are kept; a disconnect then closes it", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, [waRow("r_1", asker.id)]);
    const entry = await o.opened(asker.id, disconnect("whatsapp"));
    // The harness has no bridge package, so the new link ends unlinked.
    const link = await o.asSession(
      Morgan.session,
      "POST",
      "/api/whatsapp/link",
      { method: "qr" },
    );
    expect(link).toMatchObject({ status: 200, body: { state: "unlinked" } });
    expect([
      readLink(o.srv.stateRoot, Morgan.id),
      routeIds(o, Morgan.id, "whatsapp"),
    ]).toEqual([null, ["r_1"]]);
    await o.staysOpen(asker.id, entry.id);
    // Not done for a new ask either.
    await o.opened(asker.id, disconnect("whatsapp"));
    expect((await o.apply("Morgan", entry.id)).status).toBeLessThan(300);
    expect(routeIds(o, Morgan.id, "whatsapp")).toEqual([]);
    await o.closesDone(asker.id, entry.id);
  });

  it("closes when the operator ends the member's chat apps", async () => {
    const o = await office();
    const { Morgan } = o.members;
    const asker = await o.spawn("Asker");
    whatsapp(o, Morgan.id, []);
    telegram(o, Morgan.id, []);
    await discord(o, Morgan.id, [[BOT, "Support"]]);
    const asks = [];
    for (const app of ["whatsapp", "telegram", "discord"])
      asks.push(await o.opened(asker.id, disconnect(app)));
    expect(signOutEnds.endChatBridges(Morgan.id)).toEqual({
      count: 3,
      saved: true,
    });
    for (const entry of asks) await o.closesDone(asker.id, entry.id);
  });
});

describe("the messaging removals from /mcp", () => {
  it("open_ask takes both kinds, and the server still sees a key it must refuse", async () => {
    const o = await office();
    const asker = await o.spawn("Asker");
    const { id } = o.members.Morgan;
    whatsapp(o, id, []);
    await discord(
      o,
      id,
      [
        [BOT, "Support"],
        [BOT_2, "Other"],
      ],
      [dcRoute("d_1", asker.id)],
    );
    const open = await o.mcpAsk(asker.id);
    expect([
      await open(del("d_1")),
      await open(disconnect("discord", "Other")),
      await open(disconnect("whatsapp")),
      // Without botName this one would open.
      await open(disconnect("whatsapp", "Other")),
    ]).toEqual([
      { kind: "messaging-route-delete", app: "discord", routeId: "d_1" },
      { ...disconnect("discord"), botId: BOT_2 },
      disconnect("whatsapp"),
      null,
    ]);
  });
});
