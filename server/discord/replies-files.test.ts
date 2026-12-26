// A Discord reply's files (task cf48e9d0): the agent names paths, which are
// checked as an ask's read files (one shared refusal, a credential store is
// 403), copied into the agent's files dir, and posted with the reply. In ask
// mode the draft card shows the copies, and Send posts the copies' bytes,
// not the file as it is at Send. The checks that refuse a route or count a
// try come first; a refused file copies nothing, posts nothing and uses no
// try. An agent below Standard sends no files.
//
// Seam: createDiscordReplies with real routes, a real ask store, the real
// sent ring and the real probeReadFile on a temp folder; the copy into the
// files dir and Discord's post are fakes that record what they get (the
// post's wire shape is pinned in rest.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { basename, join } from "path";
import { tmpdir } from "os";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  DISCORD_INVITE_PERMISSIONS,
  type DiscordChannelSeen,
  type DiscordGuildSeen,
  type DiscordRoute,
  type DiscordRouteCreateReq,
} from "../../shared/discord.ts";
import { mimeTypeForFilename } from "../../shared/mime-types.ts";
import { probeReadFile, readFileRefusal } from "../affordance-checks.ts";
import { localAgentHost } from "../agent-host.ts";
import { createAskStore } from "../asks.ts";
import { STATE_ROOT } from "../config.ts";
import type { DiscordBotView } from "./inbound.ts";
import {
  DISCORD_DRAFTS_PER_ROUTE_MAX,
  DISCORD_FILES_MAX,
  DISCORD_FILES_MAX_BYTES,
  DISCORD_SENDS_MAX,
  createDiscordReplies,
  nonceForAsk,
} from "./replies.ts";
import type { DiscordPostReq, DiscordPostResult } from "./rest.ts";
import { createDiscordRoutes } from "./routes.ts";
import { openDiscordSentRing } from "./store.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { noPosted } from "../test-support/no-posted.ts";

const U = "u-alice";
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const GENERAL = "1300000000000000002";
const SIDE = "1300000000000000003";
const FORUM = "1300000000000000004";
const T0 = 1_800_000_000_000;

const channel = (
  id: string,
  name: string,
  kind: DiscordChannelSeen["kind"],
): DiscordChannelSeen => ({ id, name, kind, parentId: null });

const GUILDS: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Isomux",
    channels: [
      channel(GENERAL, "general", "text"),
      channel(SIDE, "side", "text"),
      channel(FORUM, "help", "forum"),
    ],
  },
];

function viewOf(): DiscordBotView {
  const g = GUILDS[0];
  return {
    userId: U,
    botUserId: BOT,
    botName: "Office Bot",
    token: "fake-token",
    awaiting: () => false,
    roleIds: () => [],
    place(guildId, channelId) {
      const c = g.channels.find((x) => x.id === channelId);
      if (guildId !== GUILD || !c || c.kind === "category") return null;
      return {
        botId: BOT,
        guildId,
        channelId: c.id,
        categoryId: null,
        channelName: c.name,
      };
    },
    kindOf: (guildId, channelId) =>
      guildId === GUILD
        ? (g.channels.find((c) => c.id === channelId)?.kind ?? null)
        : null,
    textChannels: () => [],
    threads: () => [],
    addThread: () => {},
  };
}

// Bytes that are not text, so a text decode on the way would change them.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);
const NOTES = "notes, first draft\n";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-cf48e9d0-files-"));
  roots.push(root);
  // The agent's files dir, where the copies are.
  mkdirSync(join(root, "files"));
  // The agent's folder, with the files it sends.
  const cwd = join(root, "work");
  mkdirSync(join(cwd, "folder"), { recursive: true });
  writeFileSync(join(cwd, "shot.png"), PNG);
  writeFileSync(join(cwd, "notes.txt"), NOTES);
  const agents = new Map<
    string,
    { userId: string; access: AgentAccess; name: string }
  >([
    ["agent-a", { userId: U, access: "standard", name: "Helper" }],
    ["agent-b", { userId: U, access: "standard", name: "Other" }],
  ]);
  let n = 0;
  const routes = createDiscordRoutes({
    stateRoot: root,
    now: () => T0,
    newId: () => `d_${(++n).toString(16).padStart(8, "0")}`,
    agent: (id) => agents.get(id) ?? null,
    botIds: (userId) => (userId === U ? [BOT] : []),
    guilds: () => GUILDS,
    guildAwaited: () => false,
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [],
    onChange: () => {},
  });
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const h = {
    cwd,
    agents,
    routes,
    asks,
    posts: [] as { channelId: string; req: DiscordPostReq }[],
    answers: [] as DiscordPostResult[],
    // Every path probed and copied, and the files dir: filename -> bytes.
    probed: [] as string[],
    copied: [] as string[],
    store: new Map<string, Uint8Array>(),
    // Runs before a copy reads its file (a file that grows after its probe).
    beforeCopy: (_absPath: string) => {},
    nonces: 0,
  };
  const replies = createDiscordReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      if (!a) return null;
      const info = { userId: a.userId, name: a.name, access: a.access };
      return info;
    },
    bot: (userId, botId) => (userId === U && botId === BOT ? viewOf() : null),
    rest: {
      postMessage: async (_token, channelId, req) => {
        h.posts.push({ channelId, req: { ...req } });
        return (
          h.answers.shift() ?? {
            ok: true,
            id: `18000000000000000${String(h.posts.length).padStart(2, "0")}`,
          }
        );
      },
      channel: async () => ({ ok: false, reason: "missing", error: "" }),
      editMessage: async () => ({ ok: true }),
      deleteMessage: async () => ({ ok: true }),
    },
    asks,
    posted: noPosted,
    sent: createSentIds("discord", (userId) =>
      openDiscordSentRing(root, userId),
    ),
    tokenRefused: () => {},
    // The office wiring: probeReadFile with no cap, against the agent's cwd.
    probeFile: async (agentId, rawPath) => {
      if (!agents.has(agentId)) return null;
      h.probed.push(rawPath);
      return probeReadFile(rawPath, cwd, localAgentHost, { capped: false });
    },
    // As copyAskReadFile: the bytes of the moment, under a new name.
    copyFile: async (agentId, absPath) => {
      if (!agents.has(agentId)) return null;
      h.copied.push(absPath);
      h.beforeCopy(absPath);
      const data = new Uint8Array(readFileSync(absPath));
      const originalName = basename(absPath);
      const filename = `copy-${h.store.size + 1}-${originalName}`;
      h.store.set(filename, data);
      writeFileSync(join(root, "files", filename), data);
      return {
        ok: true,
        attachment: {
          filename,
          originalName,
          mediaType: mimeTypeForFilename(originalName),
          size: data.length,
        },
      };
    },
    filePath: (agentId, filename) =>
      agents.has(agentId) && h.store.has(filename)
        ? join(root, "files", filename)
        : null,
    now: () => T0,
    newNonce: () => `nonce-${++h.nonces}`,
  });
  const add = (over: Partial<DiscordRouteCreateReq> = {}): DiscordRoute => {
    const r = routes.create(U, {
      botId: BOT,
      guildId: GUILD,
      scope: "channel",
      targetId: GENERAL,
      name: "general",
      agentId: "agent-a",
      replyMode: "bot",
      ...over,
    });
    if (!r.ok) throw new Error(`route not made: ${r.error}`);
    return r.route;
  };
  return { h, replies, add };
}

type Harness = ReturnType<typeof harness>;

const outcome = (r: { ok: boolean; status?: number; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
const errorOf = (r: { ok: boolean; error?: string }) =>
  r.ok ? null : (r.error ?? null);

// What a post carried: each file's name, type and bytes.
const filesOf = (req: DiscordPostReq) =>
  Promise.all(
    (req.files ?? []).map(async (f) => ({
      name: f.name,
      mediaType: f.mediaType,
      bytes: Array.from(new Uint8Array(await f.data.arrayBuffer())),
    })),
  );

const sendAnswer = { dismissed: false, text: "Send" };

// No post, no probe and no copy.
function nothingHappened(t: Harness) {
  expect({
    posts: t.h.posts.length,
    probed: t.h.probed.length,
    copied: t.h.copied.length,
  }).toEqual({ posts: 0, probed: 0, copied: 0 });
}

// A reply goes out after `refusals` refused replies: none used a try.
async function triesLeft(t: Harness, route: DiscordRoute) {
  const r = await t.replies.reply("agent-a", route.id, { text: "still here" });
  expect(outcome(r)).toBe("ok");
}

describe("discord reply files: a reply that goes out at once", () => {
  it("posts the files with the text: a path against the agent's folder or absolute, each with its name, type and bytes", async () => {
    const t = harness();
    const route = t.add();
    const r = await t.replies.reply("agent-a", route.id, {
      text: "the office, as it looks now",
      files: ["shot.png", join(t.h.cwd, "notes.txt")],
    });
    expect(r).toEqual({ ok: true, sent: true, messageId: expect.any(String) });
    expect(t.h.posts).toHaveLength(1);
    expect(t.h.posts[0].req.content).toBe("the office, as it looks now");
    expect(await filesOf(t.h.posts[0].req)).toEqual([
      { name: "shot.png", mediaType: "image/png", bytes: Array.from(PNG) },
      {
        name: "notes.txt",
        mediaType: mimeTypeForFilename("notes.txt"),
        bytes: Array.from(new TextEncoder().encode(NOTES)),
      },
    ]);
    // An empty list is a reply with no files.
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, { text: "hi", files: [] }),
      ),
    ).toBe("ok");
    expect(await filesOf(t.h.posts[1].req)).toEqual([]);
  });

  it(`a files field that is not a list of 0 to ${DISCORD_FILES_MAX} paths is 400 invalid_files: nothing is read or posted, and no try is used`, async () => {
    const t = harness();
    const route = t.add();
    const bad: unknown[] = [
      "shot.png",
      [""],
      [5],
      ["shot.png", null],
      { 0: "shot.png" },
      Array.from({ length: DISCORD_FILES_MAX + 1 }, () => "shot.png"),
    ];
    for (let i = 0; i < DISCORD_SENDS_MAX; i++) {
      const files = bad[i % bad.length];
      const r = await t.replies.reply("agent-a", route.id, {
        text: "hi",
        files,
      });
      expect({ files, outcome: outcome(r) }).toEqual({
        files,
        outcome: "400 invalid_files",
      });
    }
    nothingHappened(t);
    await triesLeft(t, route);
    // The limit itself goes out.
    const most = Array.from({ length: DISCORD_FILES_MAX }, () => "shot.png");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, { text: "hi", files: most }),
      ),
    ).toBe("ok");
    expect(await filesOf(t.h.posts[1].req)).toHaveLength(DISCORD_FILES_MAX);
  });

  it("a path the agent may not send is refused as an ask's read file is, with code invalid_files: a credential store is 403 forbidden_path; nothing is copied or posted, and no try is used", async () => {
    const t = harness();
    const route = t.add();
    const secret = join(STATE_ROOT, "secrets", "github-token");
    const cases: [string, number, string][] = [
      [secret, 403, "forbidden_path"],
      ["missing.png", 422, "invalid_files"],
      ["folder", 422, "invalid_files"],
    ];
    let refusals = 0;
    while (refusals < DISCORD_SENDS_MAX) {
      for (const [path, status, code] of cases) {
        // The refused path after a good one: the good one is not copied.
        const r = await t.replies.reply("agent-a", route.id, {
          text: "hi",
          files: ["shot.png", path],
        });
        refusals++;
        expect({ path, outcome: outcome(r) }).toEqual({
          path,
          outcome: `${status} ${code}`,
        });
        // The shared refusal of an ask's read file, with the reply's code.
        const probe = await probeReadFile(path, t.h.cwd, localAgentHost, {
          capped: false,
        });
        expect(probe.ok).toBe(false);
        if (!probe.ok)
          expect({ path, error: errorOf(r) }).toEqual({
            path,
            error: readFileRefusal(probe, "invalid_files", "reply").error,
          });
      }
    }
    expect({ posts: t.h.posts.length, copied: t.h.copied.length }).toEqual({
      posts: 0,
      copied: 0,
    });
    await triesLeft(t, route);
  });

  it(`files over ${DISCORD_FILES_MAX_BYTES} bytes together are 400 invalid_files before any copy; exactly the limit goes out`, async () => {
    const t = harness();
    const route = t.add();
    const half = Math.ceil(DISCORD_FILES_MAX_BYTES / 2);
    writeFileSync(join(t.h.cwd, "a.bin"), new Uint8Array(half));
    writeFileSync(join(t.h.cwd, "b.bin"), new Uint8Array(half + 1));
    // One file over the limit (and over no per-file cap of an ask).
    writeFileSync(
      join(t.h.cwd, "big.bin"),
      new Uint8Array(DISCORD_FILES_MAX_BYTES + 1),
    );
    for (const files of [["a.bin", "b.bin"], ["big.bin"]]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "hi",
        files,
      });
      expect({ files, outcome: outcome(r) }).toEqual({
        files,
        outcome: "400 invalid_files",
      });
    }
    expect({ posts: t.h.posts.length, copied: t.h.copied.length }).toEqual({
      posts: 0,
      copied: 0,
    });
    writeFileSync(
      join(t.h.cwd, "b.bin"),
      new Uint8Array(DISCORD_FILES_MAX_BYTES - half),
    );
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "hi",
          files: ["a.bin", "b.bin"],
        }),
      ),
    ).toBe("ok");
    expect(
      (await filesOf(t.h.posts[0].req)).reduce((s, f) => s + f.bytes.length, 0),
    ).toBe(DISCORD_FILES_MAX_BYTES);
  });

  it("a file that grows past the limit between its check and its copy is 400 invalid_files, and nothing is posted", async () => {
    const t = harness();
    const route = t.add();
    writeFileSync(join(t.h.cwd, "log.txt"), "small\n");
    t.h.beforeCopy = (absPath) => {
      if (absPath.endsWith("log.txt"))
        appendFileSync(absPath, new Uint8Array(DISCORD_FILES_MAX_BYTES));
    };
    const r = await t.replies.reply("agent-a", route.id, {
      text: "hi",
      files: ["log.txt"],
    });
    expect(outcome(r)).toBe("400 invalid_files");
    expect(t.h.posts).toHaveLength(0);
  });

  it("a refused route or channel reads no file: 404 for a route that is not the agent's, 409 read only, 400 with no channel", async () => {
    const t = harness();
    const route = t.add();
    const readOnly = t.add({ targetId: SIDE, name: "side", replyMode: "read" });
    const forum = t.add({ targetId: FORUM, name: "help" });
    const files = ["shot.png"];
    const got = [
      outcome(await t.replies.reply("agent-b", route.id, { text: "x", files })),
      outcome(
        await t.replies.reply("agent-a", "d_ffffffff", { text: "x", files }),
      ),
      outcome(
        await t.replies.reply("agent-a", readOnly.id, { text: "x", files }),
      ),
      outcome(await t.replies.reply("agent-a", forum.id, { text: "x", files })),
    ];
    expect(got.map((o) => o.split(" ")[0])).toEqual([
      "404",
      "404",
      "409",
      "400",
    ]);
    nothingHappened(t);
  });

  // Reading the files takes time: replies that arrive together must still
  // share the cap, as replies with no files do.
  it("replies with files sent together still keep the send cap: the ones past it are 429", async () => {
    const t = harness();
    const route = t.add();
    const extra = 3;
    const results = await Promise.all(
      Array.from({ length: DISCORD_SENDS_MAX + extra }, (_, i) =>
        t.replies.reply("agent-a", route.id, {
          text: `x${i}`,
          files: ["shot.png"],
        }),
      ),
    );
    const outcomes = results.map(outcome);
    expect({
      ok: outcomes.filter((o) => o === "ok").length,
      capped: outcomes.filter((o) => o === "429 too_many_sends").length,
      posts: t.h.posts.length,
    }).toEqual({
      ok: DISCORD_SENDS_MAX,
      capped: extra,
      posts: DISCORD_SENDS_MAX,
    });
    // The tries all count: the next reply is over the cap too.
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "late" })),
    ).toBe("429 too_many_sends");
  });

  it("when the send cap is reached, a reply with files is 429 and its files are not read", async () => {
    const t = harness();
    const route = t.add();
    for (let i = 0; i < DISCORD_SENDS_MAX; i++)
      expect(
        outcome(await t.replies.reply("agent-a", route.id, { text: "x" })),
      ).toBe("ok");
    const secret = join(STATE_ROOT, "secrets", "github-token");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "x",
          files: [secret],
        }),
      ),
    ).toBe("429 too_many_sends");
    expect({ probed: t.h.probed.length, copied: t.h.copied.length }).toEqual({
      probed: 0,
      copied: 0,
    });
  });
});

describe("discord reply files: a draft the member sends", () => {
  it("the draft card shows the copies as its read files; Send posts the copies' bytes, not the file as it is at Send", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const r = await t.replies.reply("agent-a", route.id, {
      text: "the office, as it looks now",
      files: ["shot.png", "notes.txt"],
    });
    if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
    expect(t.h.posts).toHaveLength(0);
    const entry = t.h.asks.get(r.askId);
    if (!entry) throw new Error("no ask");
    expect(
      (entry.readFiles ?? []).map((f) => [
        f.originalName,
        t.h.store.has(f.filename),
      ]),
    ).toEqual([
      ["shot.png", true],
      ["notes.txt", true],
    ]);
    // The files change after the draft.
    writeFileSync(join(t.h.cwd, "shot.png"), "changed");
    rmSync(join(t.h.cwd, "notes.txt"));
    let sendsBefore = 0;
    const result = await t.replies.answer(entry, sendAnswer, () => {
      sendsBefore = t.h.posts.length + 1;
    });
    expect(result).toMatchObject({
      kind: "deliver",
      outcome: "replied",
      sent: true,
    });
    expect(sendsBefore).toBe(1);
    expect(t.h.posts).toHaveLength(1);
    expect(t.h.posts[0].req.nonce).toBe(nonceForAsk(entry.id));
    expect(await filesOf(t.h.posts[0].req)).toEqual([
      { name: "shot.png", mediaType: "image/png", bytes: Array.from(PNG) },
      {
        name: "notes.txt",
        mediaType: mimeTypeForFilename("notes.txt"),
        bytes: Array.from(new TextEncoder().encode(NOTES)),
      },
    ]);
  });

  it("a copy that is gone at Send is refused with messaging_files_gone: nothing is posted, and beforeSend does not run", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const r = await t.replies.reply("agent-a", route.id, {
      text: "hi",
      files: ["shot.png", "notes.txt"],
    });
    if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
    const entry = t.h.asks.get(r.askId);
    if (!entry?.readFiles) throw new Error("no read files");
    t.h.store.delete(entry.readFiles[1].filename);
    let before = 0;
    const result = await t.replies.answer(
      entry,
      sendAnswer,
      () => void before++,
    );
    expect({
      code: result.kind === "deliver" ? result.refusal?.code : result.code,
      posts: t.h.posts.length,
      before,
    }).toEqual({ code: "messaging_files_gone", posts: 0, before: 0 });
  });

  it("a draft with a path it may not send is not made: the same refusal as a reply that goes out", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const secret = join(STATE_ROOT, "secrets", "github-token");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "hi",
          files: ["shot.png", secret],
        }),
      ),
    ).toBe("403 forbidden_path");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "hi",
          files: ["missing.png"],
        }),
      ),
    ).toBe("422 invalid_files");
    expect(t.h.asks.listForAgent("agent-a")).toHaveLength(0);
    expect(t.h.copied).toHaveLength(0);
  });

  it("drafts with files made together still keep the drafts cap: the ones past it are 429", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const extra = 2;
    const results = await Promise.all(
      Array.from({ length: DISCORD_DRAFTS_PER_ROUTE_MAX + extra }, (_, i) =>
        t.replies.reply("agent-a", route.id, {
          text: `d${i}`,
          files: ["shot.png"],
        }),
      ),
    );
    const outcomes = results.map(outcome);
    expect({
      ok: outcomes.filter((o) => o === "ok").length,
      capped: outcomes.filter((o) => o === "429 too_many_drafts").length,
      drafts: t.h.asks.listForAgent("agent-a").length,
    }).toEqual({
      ok: DISCORD_DRAFTS_PER_ROUTE_MAX,
      capped: extra,
      drafts: DISCORD_DRAFTS_PER_ROUTE_MAX,
    });
  });

  it("with the drafts of a route at their cap, a reply with files is 429 and its files are not read", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    for (let i = 0; i < DISCORD_DRAFTS_PER_ROUTE_MAX; i++)
      expect(
        outcome(await t.replies.reply("agent-a", route.id, { text: `d${i}` })),
      ).toBe("ok");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "x",
          files: ["shot.png"],
        }),
      ),
    ).toBe("429 too_many_drafts");
    expect({ probed: t.h.probed.length, copied: t.h.copied.length }).toEqual({
      probed: 0,
      copied: 0,
    });
  });
});

describe("discord reply files: an agent below Standard", () => {
  // It has no shell, and file tools at most inside its folder; the office
  // reads a reply's files with no folder limit, so it sends none.
  for (const access of ["office", "folder", "web"] as const)
    it(`at ${access}, a reply with files is 403 files_not_allowed in both modes, and nothing is read; with no files it replies`, async () => {
      const t = harness();
      t.h.agents.set("agent-a", { userId: U, access, name: "Helper" });
      const bot = t.add();
      const ask = t.add({ targetId: SIDE, name: "side", replyMode: "ask" });
      expect(
        outcome(
          await t.replies.reply("agent-a", bot.id, {
            text: "hi",
            files: ["shot.png"],
          }),
        ),
      ).toBe("403 files_not_allowed");
      expect(
        outcome(
          await t.replies.reply("agent-a", ask.id, {
            text: "hi",
            files: ["shot.png"],
          }),
        ),
      ).toBe("403 files_not_allowed");
      nothingHappened(t);
      expect(t.h.asks.listForAgent("agent-a")).toHaveLength(0);
      expect(
        outcome(
          await t.replies.reply("agent-a", bot.id, { text: "hi", files: [] }),
        ),
      ).toBe("ok");
    });
});

describe("discord reply files: a post Discord refuses says why", () => {
  const refused = (reason: "forbidden" | "rejected", code: number) => ({
    ok: false as const,
    reason,
    error: `Discord answered ${reason}`,
    code,
  });

  async function errorOfPost(
    answer: DiscordPostResult,
    files: string[] | undefined,
  ) {
    const t = harness();
    const route = t.add();
    t.h.answers.push(answer);
    const r = await t.replies.reply("agent-a", route.id, {
      text: "hi",
      ...(files ? { files } : {}),
    });
    expect(outcome(r)).toBe("502 messaging_send_failed");
    return errorOf(r);
  }

  it("over the server's upload limit (40005) has its own text; no permission on a post with files names Attach Files", async () => {
    const plain = await errorOfPost(refused("rejected", 50035), ["shot.png"]);
    const tooLarge = await errorOfPost(refused("rejected", 40005), [
      "shot.png",
    ]);
    expect(tooLarge).not.toBe(plain);
    const noPermText = await errorOfPost(
      refused("forbidden", 50013),
      undefined,
    );
    const noPermFiles = await errorOfPost(refused("forbidden", 50013), [
      "shot.png",
    ]);
    expect(noPermFiles).not.toBe(noPermText);
    expect(noPermFiles).toContain("Attach Files");
  });

  it("the invite link asks for Attach Files", () => {
    expect(DISCORD_INVITE_PERMISSIONS & (1n << 15n)).toBe(1n << 15n);
  });
});
