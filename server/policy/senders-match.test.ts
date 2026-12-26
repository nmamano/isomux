// sender.match and sender.echo (task 00d83732 slice 24, row 16): which live
// Discord route covers a message's place, and the integration's own
// message. Cedar decides on booleans the loader computes with exact id
// compares; no shadow (the PM's standing ruling for finite facts), so these
// grids are the check. The oracle is the TS as it decided before the
// switch, frozen in server/test-support/senders-frozen.ts. No answer
// changes. The callers' failure paths are in server/discord/replies.test.ts,
// server/discord/inbound.test.ts and server/whatsapp/inbound.test.ts.

import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  DiscordGuildSeen,
  DiscordRoute,
  DiscordRouteCreateReq,
} from "../../shared/discord.ts";
import { createDiscordRoutes } from "../discord/routes.ts";
import {
  frozenDiscordOwnDropped,
  frozenForPlace,
  frozenWhatsAppOwnSend,
  type FrozenMatchPlace,
  type FrozenMatchRoute,
} from "../test-support/senders-frozen.ts";
import {
  plantFactsInvalid,
  restorePlantedPolicies,
} from "../test-support/policy-plant.ts";
import {
  loadCedarPolicies,
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  POLICY_IDS,
  type PolicyRequest,
} from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";
import { PROPERTY_CHECKS } from "./proofs.ts";
import {
  echoAllowed,
  loadEchoFacts,
  loadMatchFacts,
  routeCovers,
} from "./senders.ts";

beforeAll(() => {
  loadCedarPolicies();
}, 30_000);

afterEach(() => {
  restorePlantedPolicies();
  restoreShippedCedarPolicies();
  takePolicyEvents();
});

function outcome(req: PolicyRequest): "allow" | "deny" | "invalid" | "error" {
  const d = decide(req);
  if (d.allow) return "allow";
  if (d.code === POLICY_FACTS_INVALID) return "invalid";
  return d.code === POLICY_ENGINE_ERROR ? "error" : "deny";
}

// The rules with sender-match-facts-invalid firing only on a channel route
// asked about its own channel: a failure on one candidate while the others
// answer.
function plantChannelMatchFailure(): void {
  const text = shippedPolicyText();
  const head = '@id("sender-match-facts-invalid")';
  const at = text.indexOf(head);
  const unless = text.indexOf("unless {", at);
  const end = text.indexOf("};", unless);
  if (at < 0 || unless < 0 || end < 0)
    throw new Error("no sender-match-facts-invalid rule");
  setCedarPoliciesForTest(
    text.slice(0, unless) +
      'unless { (resource.scope != "channel" || !resource.onChannel) && (' +
      text.slice(unless + "unless {".length, end) +
      ") " +
      text.slice(end),
  );
}

const SCOPES = ["channel", "category", "server"] as const;

describe("sender.match: the Cedar rules on every combination of facts", () => {
  it("each realisable combination answers as the frozen forPlace on that one route", () => {
    const wrong: string[] = [];
    let cells = 0;
    let covered = 0;
    for (const scope of SCOPES)
      for (let bits = 0; bits < 32; bits++) {
        const [sameBot, sameGuild, onChannel, onCategory, onGuild] = [
          0, 1, 2, 3, 4,
        ].map((i) => (bits & (1 << i)) !== 0);
        for (const noCategory of onCategory ? [false] : [false, true]) {
          const place: FrozenMatchPlace = {
            botId: "B",
            guildId: onGuild ? "T" : "g",
            channelId: onChannel ? "T" : "c",
            categoryId: onCategory ? "T" : noCategory ? null : "k",
          };
          const route: FrozenMatchRoute = {
            botId: sameBot ? "B" : "X",
            guildId: sameGuild ? place.guildId : "Y",
            scope,
            targetId: "T",
          };
          const facts = loadMatchFacts(route, place).resource;
          // The loader gives exactly the cell's facts.
          const want = {
            scope,
            sameBot,
            sameGuild,
            onChannel,
            onCategory,
            onGuild,
          };
          if (JSON.stringify(facts) !== JSON.stringify(want))
            wrong.push(
              `facts ${JSON.stringify(want)}: ${JSON.stringify(facts)}`,
            );
          const frozen = frozenForPlace([route], place) !== null;
          const got = outcome(loadMatchFacts(route, place));
          cells++;
          if (frozen) covered++;
          if (got !== (frozen ? "allow" : "deny"))
            wrong.push(
              `${scope} ${JSON.stringify(want)} noCategory=${noCategory}: ${got}, want ${frozen ? "allow" : "deny"}`,
            );
        }
      }
    // 3 scopes x 32 combinations, the 16 without onCategory twice (a
    // category id that differs, and none). A route covers with the same bot
    // and guild and its own scope's fact: channel 6, category 4, server 6.
    expect([cells, covered]).toEqual([3 * (16 + 16 * 2), 16]);
    expect(wrong).toEqual([]);
  });

  it("a scope no route can have is policy_facts_invalid", () => {
    const got = ["", "thread", "Channel"].flatMap((scope) =>
      [false, true].map((b) =>
        outcome({
          action: "sender.match",
          principal: {},
          resource: {
            scope,
            sameBot: b,
            sameGuild: b,
            onChannel: b,
            onCategory: b,
            onGuild: b,
          },
          context: {},
        }),
      ),
    );
    expect(got).toEqual(Array(6).fill("invalid"));
  });
});

describe("sender.echo: the Cedar rules", () => {
  it("the integration's own message never reaches the agent; any other does", () => {
    expect([false, true].map((own) => outcome(loadEchoFacts(own)))).toEqual([
      "allow",
      "deny",
    ]);
  });

  it("echoAllowed answers as the frozen guards: the Discord bot's own author and the WhatsApp sent ring", () => {
    const authors: [string, string][] = [
      ["111", "111"],
      ["111", "222"],
      ["", ""],
      ["", "222"],
    ];
    const sent = new Set(["m-agent"]);
    const rows = [
      ...authors.map(([author, bot]) => [
        `discord ${author}/${bot}`,
        echoAllowed(author === bot),
        !frozenDiscordOwnDropped(author, bot),
      ]),
      ...["m-agent", "m-human"].map((id) => [
        `whatsapp ${id}`,
        echoAllowed(sent.has(id)),
        !frozenWhatsAppOwnSend(sent, id),
      ]),
    ];
    expect(rows.map(([label, got]) => [label, got])).toEqual(
      rows.map(([label, , want]) => [label, want]),
    );
  });

  it("a failure of the policy core is answered, never a keep", () => {
    unloadCedarPoliciesForTest();
    expect([echoAllowed(false), echoAllowed(true)]).toEqual([
      POLICY_ENGINE_ERROR,
      POLICY_ENGINE_ERROR,
    ]);
  });
});

// ---------------------------------------------------- forPlace, real files

const U = "u-alice";
const BOT = "1100000000000000001";
const BOT2 = "1100000000000000002";
const GUILD = "1200000000000000001";
const OTHER_GUILD = "1200000000000000002";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const FORUM = "1300000000000000003";
const LOOSE = "1300000000000000004";
const ELSEWHERE = "1300000000000000005";

const SEEN: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Isomux",
    channels: [
      { id: CAT, name: "Talk", kind: "category", parentId: null },
      { id: GENERAL, name: "general", kind: "text", parentId: CAT },
      { id: FORUM, name: "help", kind: "forum", parentId: CAT },
      { id: LOOSE, name: "random", kind: "text", parentId: null },
    ],
  },
  {
    id: OTHER_GUILD,
    name: "Wall Game",
    channels: [{ id: ELSEWHERE, name: "chat", kind: "text", parentId: null }],
  },
];

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function routesHarness() {
  const root = mkdtempSync(join(tmpdir(), "t-00d83732-match-"));
  roots.push(root);
  let n = 0;
  return createDiscordRoutes({
    stateRoot: root,
    now: () => 1_800_000_000_000,
    newId: () => `r${++n}`,
    agent: () => ({ userId: U, access: "office", name: "Helper" }),
    botIds: () => [BOT, BOT2],
    guilds: () => SEEN,
    guildAwaited: () => false,
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [U],
    onChange: () => {},
  });
}

const req = (
  botId: string,
  guildId: string,
  scope: DiscordRouteCreateReq["scope"],
  targetId: string,
): DiscordRouteCreateReq => ({
  botId,
  guildId,
  scope,
  targetId,
  name: `${scope}-${targetId.slice(-1)}-${botId.slice(-1)}`,
  agentId: "agent-a",
});

// Routes that may cover the places below, of both bots and both guilds.
const CANDIDATES: DiscordRouteCreateReq[] = [
  req(BOT, GUILD, "channel", GENERAL),
  req(BOT, GUILD, "category", CAT),
  req(BOT, GUILD, "server", GUILD),
  req(BOT, GUILD, "channel", LOOSE),
  req(BOT2, GUILD, "server", GUILD),
  req(BOT, OTHER_GUILD, "server", OTHER_GUILD),
];

const PLACES: FrozenMatchPlace[] = [
  { botId: BOT, guildId: GUILD, channelId: GENERAL, categoryId: CAT },
  { botId: BOT, guildId: GUILD, channelId: FORUM, categoryId: CAT },
  { botId: BOT, guildId: GUILD, channelId: LOOSE, categoryId: null },
  { botId: BOT2, guildId: GUILD, channelId: GENERAL, categoryId: CAT },
  { botId: BOT, guildId: OTHER_GUILD, channelId: ELSEWHERE, categoryId: null },
];

function made(subset: number) {
  const routes = routesHarness();
  CANDIDATES.forEach((r, i) => {
    if ((subset & (1 << i)) === 0) return;
    const res = routes.create(U, r);
    if (!res.ok) throw new Error(`route not made: ${res.error}`);
  });
  const live: DiscordRoute[] = routes.list(U);
  return { routes, live };
}

describe("sender.match: forPlace on real route files", () => {
  it("every set of candidate routes picks the frozen route for every place", () => {
    const wrong: string[] = [];
    let found = 0;
    for (let subset = 0; subset < 1 << CANDIDATES.length; subset++) {
      const { routes, live } = made(subset);
      for (const place of PLACES) {
        const got = routes.forPlace(U, place)?.id ?? null;
        const want = frozenForPlace(live, place)?.id ?? null;
        if (want !== null) found++;
        if (got !== want)
          wrong.push(
            `${subset} ${place.botId.slice(-1)}/${place.channelId.slice(-1)}: ${got}, want ${want}`,
          );
      }
    }
    // The grid reaches places with a route and without one.
    expect(found).toBeGreaterThan(0);
    expect(found).toBeLessThan((1 << CANDIDATES.length) * PLACES.length);
    expect(wrong).toEqual([]);
  });

  it("a failure on any candidate answers null, never a less specific route", () => {
    // The channel, category and server routes of the bot on its guild.
    const { routes } = made(0b000111);
    const general = PLACES[0];
    const loose = PLACES[2];
    // The condition: with the shipped rules GENERAL is the channel route's
    // and LOOSE the server route's.
    expect([
      routes.forPlace(U, general)?.scope,
      routes.forPlace(U, loose)?.scope,
    ]).toEqual(["channel", "server"]);
    plantChannelMatchFailure();
    // LOOSE has no channel route of its own: the plant does not fire there.
    expect([
      routes.forPlace(U, general),
      routes.forPlace(U, loose)?.scope,
    ]).toEqual([null, "server"]);
    expect(
      takePolicyEvents().some(
        (e) => e.kind === "facts-invalid" && e.action === "sender.match",
      ),
    ).toBe(true);
  });

  it("a failure on every decision answers null, and routeCovers answers the code", () => {
    const { routes, live } = made(0b000111);
    plantFactsInvalid(POLICY_IDS.senderMatchFactsInvalid);
    expect(PLACES.map((p) => routes.forPlace(U, p))).toEqual(
      PLACES.map(() => null),
    );
    expect(routeCovers(live[0], PLACES[0])).toBe(POLICY_FACTS_INVALID);
  });
});

describe("sender.match and sender.echo: properties", () => {
  it("3 properties that must hold, and their files exist", () => {
    const checks = PROPERTY_CHECKS.filter(
      (c) =>
        (c.action === "sender.match" || c.action === "sender.echo") &&
        c.expect === "holds",
    );
    expect(checks.length).toBe(3);
    const missing = checks
      .map((c) => c.property)
      .filter((p) => !existsSync(join(import.meta.dir, "properties", p)));
    expect(missing).toEqual([]);
  });
});
