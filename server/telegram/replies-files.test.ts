// A Telegram reply's files (task 7ba3ea5d), as Discord's (task cf48e9d0,
// server/discord/replies-files.test.ts): the agent names paths, which are
// checked as an ask's read files (one shared refusal, a credential store is
// 403), copied into the agent's files dir, and sent with the reply. In ask
// mode the draft card shows the copies, and Send sends the copies' bytes,
// not the file as it is at Send. The checks that refuse a route or count a
// try come first; a refused file copies nothing, sends nothing and uses no
// try. An agent below Standard sends no files. With files the text is the
// caption of the last file, which Telegram caps at TELEGRAM_CAPTION_MAX_CHARS
// with the prefix.
//
// Seam: createTelegramReplies with real routes, a real ask store, the real
// sent ring and the real probeReadFile on a temp folder; the copy into the
// files dir and the bot's send are fakes that record what they get (the
// Bot API call is pinned in api.test.ts, the caption's prefix in
// supervisor.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { basename, join } from "path";
import { tmpdir } from "os";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  TelegramRoute,
  TelegramRouteCreateReq,
} from "../../shared/telegram.ts";
import type { AskEntry } from "../../shared/types.ts";
import { mimeTypeForFilename } from "../../shared/mime-types.ts";
import { probeReadFile, readFileRefusal } from "../affordance-checks.ts";
import { localAgentHost } from "../agent-host.ts";
import { createAskStore } from "../asks.ts";
import { STATE_ROOT } from "../config.ts";
import { TelegramApiError, type TelegramSendFile } from "./api.ts";
import {
  TELEGRAM_CAPTION_MAX_CHARS,
  TELEGRAM_DRAFTS_PER_ROUTE_MAX,
  TELEGRAM_FILES_MAX,
  TELEGRAM_FILES_MAX_BYTES,
  TELEGRAM_REPLY_MAX_CHARS,
  TELEGRAM_SENDS_MAX,
  createTelegramReplies,
} from "./replies.ts";
import { createTelegramRoutes } from "./routes.ts";
import { SENT_FILE, openSeenRing } from "./store.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { noPosted } from "../test-support/no-posted.ts";

const U = "u-alice";
const CHAT = "-1001234567890";

// Bytes that are not text, so a text decode on the way would change them.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);
const NOTES = "notes, first draft\n";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface Sent {
  route: TelegramRoute;
  text: string;
  replyTo?: string;
  files?: TelegramSendFile[];
}

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-7ba3ea5d-tg-files-"));
  roots.push(root);
  // The agent's files dir, where the copies are.
  mkdirSync(join(root, "files"));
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
  const routes = createTelegramRoutes({
    stateRoot: root,
    now: () => 1,
    newId: () => `t_${++n}`,
    agent: (id) => agents.get(id) ?? null,
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [U],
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
    sends: [] as Sent[],
    // Every path probed and copied, and the files dir: filename -> bytes.
    probed: [] as string[],
    copied: [] as string[],
    store: new Map<string, Uint8Array>(),
    // Runs before a copy reads its file (a file that grows after its probe).
    beforeCopy: (_absPath: string) => {},
    // The copy reads through a member host (an isolated member): up to the
    // cap it is given, else too_large at the cap plus one, as
    // copyAskReadFile answers.
    memberHost: false,
    // The next send's error, as Telegram's refusal.
    failNext: null as Error | null,
    before: 0,
  };
  const replies = createTelegramReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId, name: a.name, access: a.access } : null;
    },
    botLive: () => true,
    supervisor: {
      send: async (_userId, route, text, replyTo, files) => {
        h.sends.push({
          route,
          text,
          ...(replyTo !== undefined ? { replyTo } : {}),
          ...(files !== undefined ? { files } : {}),
        });
        const failure = h.failNext;
        h.failNext = null;
        if (failure) throw failure;
        const messageId = 40 + h.sends.length;
        return { messageId, messageIds: [messageId], botId: "555" };
      },
      edit: async () => {},
      deleteMessages: async () => {},
      botId: () => "555",
    },
    asks,
    posted: noPosted,
    sent: createSentIds("telegram", (userId) =>
      openSeenRing(root, userId, SENT_FILE),
    ),
    // The office wiring: probeReadFile with no cap, against the agent's cwd.
    probeFile: async (agentId, rawPath) => {
      if (!agents.has(agentId)) return null;
      h.probed.push(rawPath);
      return probeReadFile(rawPath, cwd, localAgentHost, { capped: false });
    },
    // As copyAskReadFile: the bytes of the moment, under a new name.
    copyFile: async (agentId, absPath, maxBytes) => {
      if (!agents.has(agentId)) return null;
      h.copied.push(absPath);
      h.beforeCopy(absPath);
      if (h.memberHost && statSync(absPath).size > maxBytes)
        return {
          ok: false,
          kind: "too_large",
          path: absPath,
          size: maxBytes + 1,
        };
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
    now: () => 1,
  });
  const add = (over: Partial<TelegramRouteCreateReq> = {}): TelegramRoute => {
    const r = routes.create(U, {
      chat: CHAT,
      name: "talk",
      agentId: "agent-a",
      replyMode: "bot",
      ...over,
    });
    if (!r.ok) throw new Error(`route not made: ${r.error}`);
    return r.route;
  };
  const answer = (entry: AskEntry) =>
    replies.answer(entry, sendAnswer, () => void h.before++);
  return { h, replies, add, answer };
}

type Harness = ReturnType<typeof harness>;

const sendAnswer = { dismissed: false, text: "Send" };

const outcome = (r: { ok: boolean; status?: number; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
const errorOf = (r: { ok: boolean; error?: string }) =>
  r.ok ? null : (r.error ?? null);

// What a send carried: each file's name, type and bytes.
const filesOf = (s: Sent) =>
  Promise.all(
    (s.files ?? []).map(async (f) => ({
      name: f.name,
      mediaType: f.mediaType,
      bytes: Array.from(new Uint8Array(await f.data.arrayBuffer())),
    })),
  );

const EXPECTED_FILES = [
  { name: "shot.png", mediaType: "image/png", bytes: Array.from(PNG) },
  {
    name: "notes.txt",
    mediaType: mimeTypeForFilename("notes.txt"),
    bytes: Array.from(new TextEncoder().encode(NOTES)),
  },
];

// No send, no probe and no copy.
function nothingHappened(t: Harness) {
  expect({
    sends: t.h.sends.length,
    probed: t.h.probed.length,
    copied: t.h.copied.length,
  }).toEqual({ sends: 0, probed: 0, copied: 0 });
}

async function drafted(t: Harness, route: TelegramRoute, files: string[]) {
  const r = await t.replies.reply("agent-a", route.id, {
    text: "the office, as it looks now",
    files,
  });
  if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
  const entry = t.h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

const refusalCode = (
  result: Awaited<ReturnType<Harness["answer"]>>,
): string | undefined =>
  result.kind === "deliver" ? result.refusal?.code : result.code;

describe("telegram reply files: a reply that goes out at once", () => {
  it("sends the files with the text and replyTo: a path against the agent's folder or absolute, each with its name, type and bytes", async () => {
    const t = harness();
    const route = t.add();
    const r = await t.replies.reply("agent-a", route.id, {
      text: "the office, as it looks now",
      replyTo: "77",
      files: ["shot.png", join(t.h.cwd, "notes.txt")],
    });
    expect(r).toEqual({ ok: true, sent: true, messageId: "41" });
    expect(t.h.sends).toHaveLength(1);
    expect(t.h.sends[0].text).toBe("the office, as it looks now");
    expect(t.h.sends[0].replyTo).toBe("77");
    expect(await filesOf(t.h.sends[0])).toEqual(EXPECTED_FILES);
    // An empty list is a reply with no files.
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, { text: "hi", files: [] }),
      ),
    ).toBe("ok");
    expect(await filesOf(t.h.sends[1])).toEqual([]);
  });

  it(`a files field that is not a list of 0 to ${TELEGRAM_FILES_MAX} paths is 400 invalid_files: nothing is read or sent, and no try is used`, async () => {
    const t = harness();
    const route = t.add();
    const bad: unknown[] = [
      "shot.png",
      [""],
      [5],
      ["shot.png", null],
      { 0: "shot.png" },
      Array.from({ length: TELEGRAM_FILES_MAX + 1 }, () => "shot.png"),
    ];
    for (let i = 0; i < TELEGRAM_SENDS_MAX; i++) {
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
    // The over-count refusal names the limit.
    const over = await t.replies.reply("agent-a", route.id, {
      text: "hi",
      files: bad[5],
    });
    expect(errorOf(over)).toContain(String(TELEGRAM_FILES_MAX));
    nothingHappened(t);
    // The limit itself goes out, and no refusal used a try.
    const most = Array.from({ length: TELEGRAM_FILES_MAX }, () => "shot.png");
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, { text: "hi", files: most }),
      ),
    ).toBe("ok");
    expect(await filesOf(t.h.sends[0])).toHaveLength(TELEGRAM_FILES_MAX);
  });

  it("a path the agent may not send is refused as an ask's read file is: a credential store is 403 forbidden_path, a missing path or a folder 422 invalid_files; nothing is copied or sent, and no try is used", async () => {
    const t = harness();
    const route = t.add();
    const secret = join(STATE_ROOT, "secrets", "github-token");
    const cases: [string, number, string][] = [
      [secret, 403, "forbidden_path"],
      ["missing.png", 422, "invalid_files"],
      ["folder", 422, "invalid_files"],
    ];
    let refusals = 0;
    while (refusals < TELEGRAM_SENDS_MAX) {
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
    expect({ sends: t.h.sends.length, copied: t.h.copied.length }).toEqual({
      sends: 0,
      copied: 0,
    });
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "still" })),
    ).toBe("ok");
  });

  it(`files over ${TELEGRAM_FILES_MAX_BYTES} bytes together are 400 invalid_files that names the limit, before any copy; exactly the limit goes out`, async () => {
    const t = harness();
    const route = t.add();
    const half = Math.ceil(TELEGRAM_FILES_MAX_BYTES / 2);
    // Sparse files: the sizes count, not the disk.
    const sized = (name: string, size: number) => {
      writeFileSync(join(t.h.cwd, name), "");
      truncateSync(join(t.h.cwd, name), size);
    };
    sized("a.bin", half);
    sized("b.bin", half + 1);
    sized("big.bin", TELEGRAM_FILES_MAX_BYTES + 1);
    for (const files of [["a.bin", "b.bin"], ["big.bin"]]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "hi",
        files,
      });
      expect({ files, outcome: outcome(r) }).toEqual({
        files,
        outcome: "400 invalid_files",
      });
      expect(errorOf(r)).toContain("Telegram");
    }
    expect({ sends: t.h.sends.length, copied: t.h.copied.length }).toEqual({
      sends: 0,
      copied: 0,
    });
    sized("b.bin", TELEGRAM_FILES_MAX_BYTES - half);
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "hi",
          files: ["a.bin", "b.bin"],
        }),
      ),
    ).toBe("ok");
    expect(
      (await filesOf(t.h.sends[0])).reduce((s, f) => s + f.bytes.length, 0),
    ).toBe(TELEGRAM_FILES_MAX_BYTES);
  });

  it("a file that grows past the limit between its check and its copy is 400 invalid_files, and nothing is sent", async () => {
    const t = harness();
    const route = t.add();
    writeFileSync(join(t.h.cwd, "log.txt"), "small\n");
    t.h.beforeCopy = (absPath) => {
      if (absPath.endsWith("log.txt"))
        appendFileSync(absPath, new Uint8Array(TELEGRAM_FILES_MAX_BYTES));
    };
    const r = await t.replies.reply("agent-a", route.id, {
      text: "hi",
      files: ["log.txt"],
    });
    expect(outcome(r)).toBe("400 invalid_files");
    expect(t.h.sends).toHaveLength(0);
  });

  it("a refused route reads no file: 404 for a route that is not the agent's, 409 read only", async () => {
    const t = harness();
    const route = t.add();
    const readOnly = t.add({ chat: "-1009", name: "quiet", replyMode: "read" });
    const files = ["shot.png"];
    const got = [
      outcome(await t.replies.reply("agent-b", route.id, { text: "x", files })),
      outcome(await t.replies.reply("agent-a", "t_99", { text: "x", files })),
      outcome(
        await t.replies.reply("agent-a", readOnly.id, { text: "x", files }),
      ),
    ];
    expect(got.map((o) => o.split(" ")[0])).toEqual(["404", "404", "409"]);
    nothingHappened(t);
  });

  it("replies with files sent together still keep the send cap: the ones past it are 429", async () => {
    const t = harness();
    const route = t.add();
    const extra = 3;
    const results = await Promise.all(
      Array.from({ length: TELEGRAM_SENDS_MAX + extra }, (_, i) =>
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
      sends: t.h.sends.length,
    }).toEqual({
      ok: TELEGRAM_SENDS_MAX,
      capped: extra,
      sends: TELEGRAM_SENDS_MAX,
    });
    expect(
      outcome(await t.replies.reply("agent-a", route.id, { text: "late" })),
    ).toBe("429 too_many_sends");
  });

  it("when the send cap is reached, a reply with files is 429 and its files are not read", async () => {
    const t = harness();
    const route = t.add();
    for (let i = 0; i < TELEGRAM_SENDS_MAX; i++)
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

describe("telegram reply files: the text is the caption", () => {
  it(`with files, the text with the prefix and its line break is at most ${TELEGRAM_CAPTION_MAX_CHARS} characters (400 invalid_text that names the limit, nothing read); without files the message limit holds`, async () => {
    const t = harness();
    const prefix = "Office";
    const bot = t.add({ prefix });
    const ask = t.add({
      chat: "-1009",
      name: "asked",
      prefix,
      replyMode: "ask",
    });
    const room = TELEGRAM_CAPTION_MAX_CHARS - (prefix.length + 1);
    for (const route of [bot, ask]) {
      const r = await t.replies.reply("agent-a", route.id, {
        text: "x".repeat(room + 1),
        files: ["shot.png"],
      });
      expect({ mode: route.replyMode, outcome: outcome(r) }).toEqual({
        mode: route.replyMode,
        outcome: "400 invalid_text",
      });
      expect(errorOf(r)).toContain(String(room));
    }
    nothingHappened(t);
    expect(t.h.asks.listForAgent("agent-a")).toHaveLength(0);
    expect(
      outcome(
        await t.replies.reply("agent-a", bot.id, {
          text: "x".repeat(room),
          files: ["shot.png"],
        }),
      ),
    ).toBe("ok");
    expect(
      outcome(
        await t.replies.reply("agent-a", ask.id, {
          text: "x".repeat(room),
          files: ["shot.png"],
        }),
      ),
    ).toBe("ok");
    // No files: the message's own limit, far above the caption's.
    const long = "x".repeat(TELEGRAM_REPLY_MAX_CHARS - (prefix.length + 1));
    expect(
      outcome(await t.replies.reply("agent-a", bot.id, { text: long })),
    ).toBe("ok");
    expect(t.h.sends.map((s) => s.text.length)).toEqual([room, long.length]);
  });

  it("at Send, a draft with files whose text no longer fits the caption with the route's prefix is refused with messaging_text_too_long, and nothing is sent", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const r = await t.replies.reply("agent-a", route.id, {
      text: "x".repeat(TELEGRAM_CAPTION_MAX_CHARS),
      files: ["shot.png"],
    });
    if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
    const entry = t.h.asks.get(r.askId);
    if (!entry) throw new Error("no ask");
    const updated = t.h.routes.update(U, route.id, { prefix: "Office" });
    if (!updated.ok) throw new Error("prefix not set");
    const result = await t.answer(entry);
    expect({
      code: refusalCode(result),
      sends: t.h.sends.length,
      before: t.h.before,
    }).toEqual({ code: "messaging_text_too_long", sends: 0, before: 0 });
  });
});

describe("telegram reply files: a draft the member sends", () => {
  it("the draft card shows the copies as its read files; Send sends the copies' bytes, not the file as it is at Send", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, ["shot.png", "notes.txt"]);
    expect(t.h.sends).toHaveLength(0);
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
    const result = await t.answer(entry);
    expect(result).toMatchObject({
      kind: "deliver",
      outcome: "replied",
      sent: true,
    });
    expect(t.h.before).toBe(1);
    expect(t.h.sends).toHaveLength(1);
    expect(t.h.sends[0].text).toBe("the office, as it looks now");
    expect(await filesOf(t.h.sends[0])).toEqual(EXPECTED_FILES);
    // A second Send sends nothing more.
    await t.answer(entry);
    expect(t.h.sends).toHaveLength(1);
  });

  it("a copy that is gone at Send is refused with messaging_files_gone: nothing is sent, and beforeSend does not run", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const entry = await drafted(t, route, ["shot.png", "notes.txt"]);
    if (!entry.readFiles) throw new Error("no read files");
    t.h.store.delete(entry.readFiles[1].filename);
    const result = await t.answer(entry);
    expect({
      code: refusalCode(result),
      sends: t.h.sends.length,
      before: t.h.before,
    }).toEqual({ code: "messaging_files_gone", sends: 0, before: 0 });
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

  it("drafts with files made together still keep the drafts cap, and at the cap a reply with files reads no file", async () => {
    const t = harness();
    const route = t.add({ replyMode: "ask" });
    const extra = 2;
    const results = await Promise.all(
      Array.from({ length: TELEGRAM_DRAFTS_PER_ROUTE_MAX + extra }, (_, i) =>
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
      ok: TELEGRAM_DRAFTS_PER_ROUTE_MAX,
      capped: extra,
      drafts: TELEGRAM_DRAFTS_PER_ROUTE_MAX,
    });
    const probed = t.h.probed.length;
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "x",
          files: ["shot.png"],
        }),
      ),
    ).toBe("429 too_many_drafts");
    expect(t.h.probed.length).toBe(probed);
  });
});

describe("telegram reply files: an agent below Standard", () => {
  for (const access of ["office", "folder", "web"] as const)
    it(`at ${access}, a reply with files is 403 files_not_allowed in both modes, and nothing is read; with no files it replies`, async () => {
      const t = harness();
      t.h.agents.set("agent-a", { userId: U, access, name: "Helper" });
      const bot = t.add();
      const ask = t.add({ chat: "-1009", name: "asked", replyMode: "ask" });
      for (const route of [bot, ask])
        expect(
          outcome(
            await t.replies.reply("agent-a", route.id, {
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

describe("telegram reply files: an isolated member's copy", () => {
  // A member host reads a copy up to a cap. The ask's 20 MiB is below this
  // app's cap, so the copy must be given the app's.
  it("reads up to the app's cap: a file over 20 MiB goes out, and a file that grows past the cap at its copy is 422 invalid_files that names the cap", async () => {
    const t = harness();
    t.h.memberHost = true;
    const route = t.add();
    const size = 25 * 1000 * 1000;
    writeFileSync(join(t.h.cwd, "video.mp4"), "");
    truncateSync(join(t.h.cwd, "video.mp4"), size);
    expect(
      outcome(
        await t.replies.reply("agent-a", route.id, {
          text: "the video",
          files: ["video.mp4"],
        }),
      ),
    ).toBe("ok");
    expect(t.h.sends).toHaveLength(1);
    writeFileSync(join(t.h.cwd, "log.txt"), "small\n");
    t.h.beforeCopy = (absPath) => {
      if (absPath.endsWith("log.txt"))
        truncateSync(absPath, TELEGRAM_FILES_MAX_BYTES + 1);
    };
    const r = await t.replies.reply("agent-a", route.id, {
      text: "the video",
      files: ["log.txt"],
    });
    expect(outcome(r)).toBe("422 invalid_files");
    expect(errorOf(r)).toContain(String(TELEGRAM_FILES_MAX_BYTES));
    expect(t.h.sends).toHaveLength(1);
  });
});

describe("telegram reply files: a send Telegram refuses says why", () => {
  // The same refusal of a reply with files must point at the files too, on
  // a reply that goes out at once and at the member's Send.
  it("a bad_request on a reply with files reads otherwise than on a reply without", async () => {
    const t = harness();
    const bot = t.add();
    const refuse = () =>
      (t.h.failNext = new TelegramApiError("bad_request", "Bad Request"));
    refuse();
    const plain = await t.replies.reply("agent-a", bot.id, { text: "hi" });
    refuse();
    const withFiles = await t.replies.reply("agent-a", bot.id, {
      text: "hi",
      files: ["shot.png"],
    });
    expect([outcome(plain), outcome(withFiles)]).toEqual([
      "502 messaging_send_failed",
      "502 messaging_send_failed",
    ]);
    expect(errorOf(withFiles)).not.toBe(errorOf(plain));

    const ask = t.add({ chat: "-1009", name: "asked", replyMode: "ask" });
    const errorAtSend = async (files: string[]) => {
      const r = await t.replies.reply("agent-a", ask.id, { text: "hi", files });
      if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
      const entry = t.h.asks.get(r.askId);
      if (!entry) throw new Error("no ask");
      refuse();
      const result = await t.answer(entry);
      if (result.kind !== "fail") throw new Error("the Send did not fail");
      return result.error;
    };
    expect(await errorAtSend(["shot.png"])).not.toBe(await errorAtSend([]));
  });
});
