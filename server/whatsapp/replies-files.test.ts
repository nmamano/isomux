// A WhatsApp reply's files (task 7ba3ea5d), as Discord's (task cf48e9d0,
// server/discord/replies-files.test.ts): the agent names paths, which are
// checked as an ask's read files (one shared refusal, a credential store is
// 403) and copied into the agent's files dir. The bridge reads the copies
// from disk, so a send names each copy's path, its name and its type, never
// the file the agent named. A draft card shows the copies, and Send sends
// them; a copy gone at Send refuses the Send before the bridge is asked. The
// checks that refuse a row or count a try come first; a refused file copies
// nothing, sends nothing and uses no try. An agent below Standard sends no
// files. Every part's id goes into the sent ring; the chat log keeps the
// text's line only.
//
// Seam: createWhatsAppReplies with real rows, a real ask store, the real
// sent ring and chat log, the real probeReadFile on a temp folder, and a
// files dir on disk; the bridge send is a fake that records what it gets
// (the bridge's own sending is pinned in bridge-send.test.ts, the wait and
// the partial failure in supervisor.test.ts).

import { afterEach, describe, expect, it } from "bun:test";
import {
  appendFileSync,
  existsSync,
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
import type { AskEntry } from "../../shared/types.ts";
import { mimeTypeForFilename } from "../../shared/mime-types.ts";
import { probeReadFile, readFileRefusal } from "../affordance-checks.ts";
import { localAgentHost } from "../agent-host.ts";
import { createAskStore } from "../asks.ts";
import { STATE_ROOT } from "../config.ts";
import { openChatLog } from "./chat-log.ts";
import type { BridgeSendFile } from "./protocol.ts";
import {
  WHATSAPP_DIRECT_SENDS_MAX,
  WHATSAPP_DRAFTS_PER_ROUTE_MAX,
  WHATSAPP_FILES_MAX,
  WHATSAPP_FILES_MAX_BYTES,
  createWhatsAppReplies,
} from "./replies.ts";
import { createWhatsAppRoutes } from "./routes.ts";
import { openIdRing } from "./routes-store.ts";
import type { WhatsAppSendResult } from "./supervisor.ts";
import { createSentIds } from "../messaging/sent-ids.ts";

const U = "u-alice";
const MOM = "447700900123@s.whatsapp.net";
const DAD = "447700900124@s.whatsapp.net";

// Bytes that are not text, so a text decode on the way would change them.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);
const NOTES = "notes, first draft\n";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface BridgeSend {
  requestId: string;
  chat: string;
  text: string;
  files?: BridgeSendFile[];
}

function harness() {
  const root = mkdtempSync(join(tmpdir(), "t-7ba3ea5d-wa-files-"));
  roots.push(root);
  const cwd = join(root, "work");
  const filesDir = join(root, "files");
  mkdirSync(join(cwd, "folder"), { recursive: true });
  mkdirSync(filesDir);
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
  const routes = createWhatsAppRoutes({
    stateRoot: root,
    now: () => 1_800_000_000_000,
    newId: () => `r${++n}`,
    agent: (id) => agents.get(id) ?? null,
    linkedPhone: (userId) => (userId === U ? "447700900111" : null),
    isOfficeOwner: () => false,
    memberReachesAgentRoom: () => true,
    linkedMembers: () => [U],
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
    root,
    cwd,
    filesDir,
    agents,
    routes,
    asks,
    sends: [] as BridgeSend[],
    answers: [] as WhatsAppSendResult[],
    probed: [] as string[],
    copied: [] as string[],
    // Runs before a copy reads its file (a file that grows after its probe).
    beforeCopy: (_absPath: string) => {},
    // The copy reads through a member host (an isolated member): up to the
    // cap it is given, else too_large at the cap plus one, as
    // copyAskReadFile answers.
    memberHost: false,
    before: 0,
  };
  let copies = 0;
  const replies = createWhatsAppReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId, access: a.access } : null;
    },
    asks,
    supervisor: {
      send: async (_userId, req) => {
        h.sends.push(structuredClone(req));
        return h.answers.shift() ?? { ok: true, id: `3EB0${h.sends.length}` };
      },
    },
    sent: createSentIds("whatsapp", (userId) =>
      openIdRing(root, userId, "sent"),
    ),
    chatLog: (userId, chat) => openChatLog(root, userId, chat),
    memberName: () => "Morgan",
    // The office wiring: probeReadFile with no cap, against the agent's cwd.
    probeFile: async (agentId, rawPath) => {
      if (!agents.has(agentId)) return null;
      h.probed.push(rawPath);
      return probeReadFile(rawPath, cwd, localAgentHost, { capped: false });
    },
    // As copyAskReadFile: the bytes of the moment, in the files dir under a
    // new name.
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
      const filename = `copy-${++copies}-${originalName}`;
      writeFileSync(join(filesDir, filename), data);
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
    // As getFilePath: the copy's path while it exists.
    filePath: (agentId, filename) => {
      if (!agents.has(agentId) || filename.includes("/")) return null;
      const path = join(filesDir, filename);
      return existsSync(path) ? path : null;
    },
    now: () => 1_800_000_000_000,
  });
  // Drafts: sendDirect false names the right.
  const drafts = { agentId: "agent-a", sendDirect: false };
  const mom = routes.create(U, { chat: MOM, name: "Mom", ...drafts });
  const dad = routes.create(U, { chat: DAD, name: "Dad", ...drafts });
  if (!mom.ok || !dad.ok) throw new Error("rows not made");
  // Dad's row sends at once; Mom's makes drafts.
  const direct = routes.update(U, dad.route.id, { sendDirect: true });
  if (!direct.ok) throw new Error("row not set to send at once");
  const answer = (entry: AskEntry) =>
    replies.answer(entry, sendAnswer, () => void h.before++);
  return {
    h,
    replies,
    answer,
    momId: mom.route.id,
    dadId: dad.route.id,
  };
}

type Harness = ReturnType<typeof harness>;

const sendAnswer = { dismissed: false, text: "Send" };

const outcome = (r: { ok: boolean; status?: number; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
const errorOf = (r: { ok: boolean; error?: string }) =>
  r.ok ? null : (r.error ?? null);

// What a send named: each file's name, type, whether its path is a copy in
// the files dir, and the bytes at that path.
const filesOf = (t: Harness, s: BridgeSend) =>
  (s.files ?? []).map((f) => ({
    name: f.name,
    mediaType: f.mediaType,
    inFilesDir: f.path.startsWith(t.h.filesDir + "/"),
    bytes: Array.from(readFileSync(f.path)),
  }));

const EXPECTED_FILES = [
  {
    name: "shot.png",
    mediaType: "image/png",
    inFilesDir: true,
    bytes: Array.from(PNG),
  },
  {
    name: "notes.txt",
    mediaType: mimeTypeForFilename("notes.txt"),
    inFilesDir: true,
    bytes: Array.from(new TextEncoder().encode(NOTES)),
  },
];

function nothingHappened(t: Harness) {
  expect({
    sends: t.h.sends.length,
    probed: t.h.probed.length,
    copied: t.h.copied.length,
  }).toEqual({ sends: 0, probed: 0, copied: 0 });
}

async function drafted(t: Harness, files: string[]) {
  const r = await t.replies.reply("agent-a", t.momId, "see you at 5", files);
  if (!r.ok || !("askId" in r)) throw new Error(`no draft: ${outcome(r)}`);
  const entry = t.h.asks.get(r.askId);
  if (!entry) throw new Error("no ask");
  return entry;
}

const refusalCode = (
  result: Awaited<ReturnType<Harness["answer"]>>,
): string | undefined =>
  result.kind === "deliver" ? result.refusal?.code : result.code;

describe("whatsapp reply files: a row that sends at once", () => {
  it("one bridge send with the text and each copy's path, name and type, in order; a path against the agent's folder or absolute", async () => {
    const t = harness();
    const r = await t.replies.reply("agent-a", t.dadId, "the office", [
      "shot.png",
      join(t.h.cwd, "notes.txt"),
    ]);
    expect(r).toEqual({ ok: true, sent: true });
    expect(t.h.sends).toHaveLength(1);
    expect(t.h.sends[0].text).toBe("the office");
    expect(t.h.sends[0].chat).toBe(DAD);
    expect(filesOf(t, t.h.sends[0])).toEqual(EXPECTED_FILES);
    // An empty list is a reply with no files.
    expect(outcome(await t.replies.reply("agent-a", t.dadId, "hi", []))).toBe(
      "ok",
    );
    expect(t.h.sends[1].files ?? []).toEqual([]);
  });

  it("every part's id goes into the sent ring (the own-send filter and the quote trigger); the chat log keeps the text's line only", async () => {
    const t = harness();
    t.h.answers.push({ ok: true, id: "TEXT1", ids: ["TEXT1", "IMG2", "DOC3"] });
    expect(
      outcome(
        await t.replies.reply("agent-a", t.dadId, "the office", [
          "shot.png",
          "notes.txt",
        ]),
      ),
    ).toBe("ok");
    const ring = openIdRing(t.h.root, U, "sent");
    expect(["TEXT1", "IMG2", "DOC3"].map((id) => ring.has(id))).toEqual([
      true,
      true,
      true,
    ]);
    const lines = openChatLog(t.h.root, U, DAD).lines();
    expect(lines.map((l) => [l.id, l.text])).toEqual([["TEXT1", "the office"]]);
  });

  it(`a files value that is not a list of 0 to ${WHATSAPP_FILES_MAX} paths is 400 invalid_files: nothing is read or sent, and no try is used`, async () => {
    const t = harness();
    const bad: unknown[] = [
      "shot.png",
      [""],
      [5],
      ["shot.png", null],
      { 0: "shot.png" },
      Array.from({ length: WHATSAPP_FILES_MAX + 1 }, () => "shot.png"),
    ];
    for (let i = 0; i < WHATSAPP_DIRECT_SENDS_MAX; i++) {
      const files = bad[i % bad.length];
      const r = await t.replies.reply("agent-a", t.dadId, "hi", files);
      expect({ files, outcome: outcome(r) }).toEqual({
        files,
        outcome: "400 invalid_files",
      });
    }
    const over = await t.replies.reply("agent-a", t.dadId, "hi", bad[5]);
    expect(errorOf(over)).toContain(String(WHATSAPP_FILES_MAX));
    nothingHappened(t);
    const most = Array.from({ length: WHATSAPP_FILES_MAX }, () => "shot.png");
    expect(outcome(await t.replies.reply("agent-a", t.dadId, "hi", most))).toBe(
      "ok",
    );
    expect(t.h.sends[0].files).toHaveLength(WHATSAPP_FILES_MAX);
  });

  it("a path the agent may not send is refused as an ask's read file is: a credential store is 403 forbidden_path, a missing path or a folder 422 invalid_files; nothing is copied or sent, and no try is used", async () => {
    const t = harness();
    const secret = join(STATE_ROOT, "secrets", "github-token");
    const cases: [string, number, string][] = [
      [secret, 403, "forbidden_path"],
      ["missing.png", 422, "invalid_files"],
      ["folder", 422, "invalid_files"],
    ];
    let refusals = 0;
    while (refusals < WHATSAPP_DIRECT_SENDS_MAX) {
      for (const [path, status, code] of cases) {
        const r = await t.replies.reply("agent-a", t.dadId, "hi", [
          "shot.png",
          path,
        ]);
        refusals++;
        expect({ path, outcome: outcome(r) }).toEqual({
          path,
          outcome: `${status} ${code}`,
        });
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
    expect(outcome(await t.replies.reply("agent-a", t.dadId, "still"))).toBe(
      "ok",
    );
  });

  it(`files over ${WHATSAPP_FILES_MAX_BYTES} bytes together are 400 invalid_files that names WhatsApp, before any copy`, async () => {
    const t = harness();
    const half = Math.ceil(WHATSAPP_FILES_MAX_BYTES / 2);
    // Sparse files: the sizes count, not the disk.
    const sized = (name: string, size: number) => {
      writeFileSync(join(t.h.cwd, name), "");
      truncateSync(join(t.h.cwd, name), size);
    };
    sized("a.bin", half);
    sized("b.bin", half + 1);
    sized("big.bin", WHATSAPP_FILES_MAX_BYTES + 1);
    for (const files of [["a.bin", "b.bin"], ["big.bin"]]) {
      const r = await t.replies.reply("agent-a", t.dadId, "hi", files);
      expect({ files, outcome: outcome(r) }).toEqual({
        files,
        outcome: "400 invalid_files",
      });
      expect(errorOf(r)).toContain("WhatsApp");
    }
    expect({ sends: t.h.sends.length, copied: t.h.copied.length }).toEqual({
      sends: 0,
      copied: 0,
    });
  });

  it("a file that grows past the limit between its check and its copy is 400 invalid_files, and nothing is sent", async () => {
    const t = harness();
    writeFileSync(join(t.h.cwd, "log.txt"), "small\n");
    t.h.beforeCopy = (absPath) => {
      if (absPath.endsWith("log.txt")) {
        appendFileSync(absPath, "x");
        truncateSync(absPath, WHATSAPP_FILES_MAX_BYTES + 1);
      }
    };
    const r = await t.replies.reply("agent-a", t.dadId, "hi", ["log.txt"]);
    expect(outcome(r)).toBe("400 invalid_files");
    expect(t.h.sends).toHaveLength(0);
  });

  it("a row that is not the agent's reads no file: 404", async () => {
    const t = harness();
    const files = ["shot.png"];
    const got = [
      outcome(await t.replies.reply("agent-b", t.dadId, "x", files)),
      outcome(await t.replies.reply("agent-a", "r99", "x", files)),
    ];
    expect(got).toEqual(["404 not_found", "404 not_found"]);
    nothingHappened(t);
  });

  it("replies with files sent together still keep the send cap: the ones past it are 429, and at the cap a reply with files reads no file", async () => {
    const t = harness();
    const extra = 3;
    const results = await Promise.all(
      Array.from({ length: WHATSAPP_DIRECT_SENDS_MAX + extra }, (_, i) =>
        t.replies.reply("agent-a", t.dadId, `x${i}`, ["shot.png"]),
      ),
    );
    const outcomes = results.map(outcome);
    expect({
      ok: outcomes.filter((o) => o === "ok").length,
      capped: outcomes.filter((o) => o === "429 too_many_sends").length,
      sends: t.h.sends.length,
    }).toEqual({
      ok: WHATSAPP_DIRECT_SENDS_MAX,
      capped: extra,
      sends: WHATSAPP_DIRECT_SENDS_MAX,
    });
    const probed = t.h.probed.length;
    const secret = join(STATE_ROOT, "secrets", "github-token");
    expect(
      outcome(await t.replies.reply("agent-a", t.dadId, "x", [secret])),
    ).toBe("429 too_many_sends");
    expect(t.h.probed.length).toBe(probed);
  });
});

describe("whatsapp reply files: a draft the member sends", () => {
  it("the draft card shows the copies as its read files; Send sends the copies, under the ask's id, not the files as they are at Send", async () => {
    const t = harness();
    const entry = await drafted(t, ["shot.png", "notes.txt"]);
    expect(t.h.sends).toHaveLength(0);
    expect(
      (entry.readFiles ?? []).map((f) => [
        f.originalName,
        existsSync(join(t.h.filesDir, f.filename)),
      ]),
    ).toEqual([
      ["shot.png", true],
      ["notes.txt", true],
    ]);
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
    expect(t.h.sends[0].requestId).toBe(entry.id);
    expect(t.h.sends[0].text).toBe("see you at 5");
    expect(filesOf(t, t.h.sends[0])).toEqual(EXPECTED_FILES);
  });

  it("a copy that is gone at Send is refused with messaging_files_gone: the bridge is not asked, and beforeSend does not run", async () => {
    const t = harness();
    const entry = await drafted(t, ["shot.png", "notes.txt"]);
    if (!entry.readFiles) throw new Error("no read files");
    rmSync(join(t.h.filesDir, entry.readFiles[1].filename));
    const result = await t.answer(entry);
    expect({
      code: refusalCode(result),
      sends: t.h.sends.length,
      before: t.h.before,
    }).toEqual({ code: "messaging_files_gone", sends: 0, before: 0 });
  });

  it("a draft with a path it may not send is not made: the same refusal as a reply that goes out", async () => {
    const t = harness();
    const secret = join(STATE_ROOT, "secrets", "github-token");
    expect(
      outcome(
        await t.replies.reply("agent-a", t.momId, "hi", ["shot.png", secret]),
      ),
    ).toBe("403 forbidden_path");
    expect(
      outcome(await t.replies.reply("agent-a", t.momId, "hi", ["missing.png"])),
    ).toBe("422 invalid_files");
    expect(t.h.asks.listForAgent("agent-a")).toHaveLength(0);
    expect(t.h.copied).toHaveLength(0);
  });

  it("drafts with files made together still keep the drafts cap, and at the cap a reply with files reads no file", async () => {
    const t = harness();
    const extra = 2;
    const results = await Promise.all(
      Array.from({ length: WHATSAPP_DRAFTS_PER_ROUTE_MAX + extra }, (_, i) =>
        t.replies.reply("agent-a", t.momId, `d${i}`, ["shot.png"]),
      ),
    );
    const outcomes = results.map(outcome);
    expect({
      ok: outcomes.filter((o) => o === "ok").length,
      capped: outcomes.filter((o) => o === "429 too_many_drafts").length,
      drafts: t.h.asks.listForAgent("agent-a").length,
    }).toEqual({
      ok: WHATSAPP_DRAFTS_PER_ROUTE_MAX,
      capped: extra,
      drafts: WHATSAPP_DRAFTS_PER_ROUTE_MAX,
    });
    const probed = t.h.probed.length;
    expect(
      outcome(await t.replies.reply("agent-a", t.momId, "x", ["shot.png"])),
    ).toBe("429 too_many_drafts");
    expect(t.h.probed.length).toBe(probed);
  });
});

describe("whatsapp reply files: an agent below Standard", () => {
  for (const access of ["office", "folder", "web"] as const)
    it(`at ${access}, a reply with files is 403 files_not_allowed on both kinds of row, and nothing is read; with no files it replies`, async () => {
      const t = harness();
      t.h.agents.set("agent-a", { userId: U, access, name: "Helper" });
      for (const routeId of [t.dadId, t.momId])
        expect(
          outcome(
            await t.replies.reply("agent-a", routeId, "hi", ["shot.png"]),
          ),
        ).toBe("403 files_not_allowed");
      nothingHappened(t);
      expect(t.h.asks.listForAgent("agent-a")).toHaveLength(0);
      expect(outcome(await t.replies.reply("agent-a", t.dadId, "hi", []))).toBe(
        "ok",
      );
    });
});

describe("whatsapp reply files: an isolated member's copy", () => {
  // A member host reads a copy up to a cap. The ask's 20 MiB is below this
  // app's cap, so the copy must be given the app's.
  it("reads up to the app's cap: a file over 20 MiB goes out, and a file that grows past the cap at its copy is 422 invalid_files that names the cap", async () => {
    const t = harness();
    t.h.memberHost = true;
    const size = 25 * 1000 * 1000;
    writeFileSync(join(t.h.cwd, "video.mp4"), "");
    truncateSync(join(t.h.cwd, "video.mp4"), size);
    expect(
      outcome(
        await t.replies.reply("agent-a", t.dadId, "the video", ["video.mp4"]),
      ),
    ).toBe("ok");
    expect(t.h.sends).toHaveLength(1);
    writeFileSync(join(t.h.cwd, "log.txt"), "small\n");
    t.h.beforeCopy = (absPath) => {
      if (absPath.endsWith("log.txt"))
        truncateSync(absPath, WHATSAPP_FILES_MAX_BYTES + 1);
    };
    const r = await t.replies.reply("agent-a", t.dadId, "the video", [
      "log.txt",
    ]);
    expect(outcome(r)).toBe("422 invalid_files");
    expect(errorOf(r)).toContain(String(WHATSAPP_FILES_MAX_BYTES));
    expect(t.h.sends).toHaveLength(1);
  });
});
