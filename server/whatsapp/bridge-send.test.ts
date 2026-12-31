// The bridge's send of a reply with files (task 7ba3ea5d), against a fake
// Baileys package in a real bridge process: the text goes first, then each
// file as its own message, in order (JPEG and PNG up to the image limit as
// images, every other file as a document with its name), each streamed
// from its path. Every file is checked before the first part, so a gone
// file sends nothing. The bridge keeps, per request id, the parts that went
// out: a retry while a run is in flight waits for it, a retry after a
// failure resumes at the first part that did not go out, and a retry after
// all went out sends nothing more.

import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const BRIDGE = join(import.meta.dir, "bridge", "bridge.ts");
const root = mkdtempSync(join(tmpdir(), "t-7ba3ea5d-bridge-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CHAT = "447700900123@s.whatsapp.net";
// The bridge's image limit (WHATSAPP_IMAGE_MAX_BYTES in replies.ts): the
// bridge imports nothing from Isomux, so the number is its own.
const IMAGE_MAX = 16 * 1000 * 1000;

// A linked account whose connection opens at once. Each sendMessage call is
// numbered from 1 and written to sends.jsonl; scenario.json names the calls
// that fail and the calls that take a while. A sent message comes back as the
// account's own, as Baileys gives it: from process.nextTick, after sendMessage
// has its answer (echoMs makes one later still). `arrive` is messages from
// WhatsApp, given before a call answers.
const FAKE = `
import { EventEmitter } from "events";
import { appendFileSync, readFileSync } from "fs";
import { join } from "path";
let dir;
const creds = { advSecretKey: "OLD", me: { id: "447700900111:4@s.whatsapp.net" }, account: {} };
export async function useMultiFileAuthState(d) {
  dir = d.replace(/\\/auth$/, "");
  // As Baileys 7.0.0-rc14: no listIds. The bridge also runs a link on it, while
  // a new package is not downloaded.
  const keys = { get: async () => ({}), set: async () => {} };
  return { state: { creds, keys }, saveCreds: async () => {} };
}
export async function fetchLatestWaWebVersion() { return { version: [2, 3000, 1], isLatest: true }; }
export const Browsers = { ubuntu: (n) => ["Ubuntu", n, "1"] };
export const jidNormalizedUser = (j) => j;
export const areJidsSameUser = (a, b) => a === b;
export const normalizeMessageContent = (m) => m;
export const isRealMessage = (m) => !!m.message;
export const proto = { HistorySync: { HistorySyncType: { INITIAL_BOOTSTRAP: 0, RECENT: 3 } }, WebMessageInfo: { StubType: { CIPHERTEXT: 2 } } };
const sc = () => JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
let calls = 0;
const waMessage = (c) =>
  "text" in c ? { extendedTextMessage: { text: c.text } }
  : "image" in c ? { imageMessage: { mimetype: c.mimetype, ...stored } }
  : { documentMessage: { fileName: c.fileName, mimetype: c.mimetype, ...stored } };
// Where the upload put it.
const stored = { mediaKey: new Uint8Array(32).fill(7), directPath: "/v/own" };
const kindOf = (c) => ["text", "image", "document", "video", "audio"].find((k) => k in c) ?? "other";
export default function makeSocket() {
  const ws = new EventEmitter();
  const ev = new EventEmitter();
  setTimeout(() => ev.emit("connection.update", { connection: "open" }), 10);
  return {
    ws, ev,
    signalRepository: { lidMapping: { getPNForLID: async () => null } },
    groupFetchAllParticipating: async () => ({}),
    async sendMessage(chat, content) {
      const n = ++calls;
      const kind = kindOf(content);
      const media = content[kind];
      appendFileSync(join(dir, "sends.jsonl"), JSON.stringify({
        n, chat, kind,
        text: kind === "text" ? content.text : undefined,
        url: media && typeof media === "object" && "url" in media ? String(media.url) : undefined,
        fileName: content.fileName,
        mimetype: content.mimetype,
      }) + "\\n");
      const s = sc();
      const hold = (s.holdMs ?? {})[n];
      if (hold) await new Promise((r) => setTimeout(r, hold));
      for (const m of (s.arrive ?? {})[n] ?? []) ev.emit("messages.upsert", { messages: [m], type: "notify" });
      if ((s.fail ?? []).includes(n)) throw new Error("upload failed");
      const own = { key: { id: "M" + n, remoteJid: chat, fromMe: true }, messageTimestamp: 1_700_000_000 + n, message: waMessage(content) };
      const echo = () => ev.emit("messages.upsert", { messages: [own], type: "append" });
      const late = (s.echoMs ?? {})[n];
      if (late) setTimeout(echo, late);
      else process.nextTick(echo);
      return { key: own.key };
    },
    logout: async () => {},
    end: () => {},
  };
}
`;

type Ev = { ev: string; [k: string]: unknown };
type SendSeen = {
  n: number;
  chat: string;
  kind: string;
  text?: string;
  url?: string;
  fileName?: string;
  mimetype?: string;
};

let n = 0;

// A bridge process with an open connection to CHAT, the files dir it reads
// from, and its events as they arrive.
async function bridge(scenario: {
  fail?: number[];
  holdMs?: Record<number, number>;
  echoMs?: Record<number, number>;
  arrive?: Record<number, unknown[]>;
}) {
  const base = join(root, String(++n));
  const runtime = join(base, "runtime");
  const member = join(base, "member");
  const files = join(base, "files");
  mkdirSync(join(runtime, "node_modules", "baileys"), { recursive: true });
  mkdirSync(join(member, "auth"), { recursive: true });
  mkdirSync(files);
  writeFileSync(
    join(runtime, "node_modules", "baileys", "package.json"),
    JSON.stringify({ name: "baileys", type: "module", main: "index.js" }),
  );
  writeFileSync(join(runtime, "node_modules", "baileys", "index.js"), FAKE);
  writeFileSync(join(member, "scenario.json"), JSON.stringify(scenario));
  const proc = Bun.spawn({
    cmd: [process.execPath, BRIDGE, member, runtime],
    cwd: member,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const events: Ev[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line) events.push(JSON.parse(line) as Ev);
      }
    }
  })();
  const command = (cmd: Record<string, unknown>) => {
    proc.stdin.write(JSON.stringify(cmd) + "\n");
    proc.stdin.flush();
  };
  const waitFor = async (what: string, cond: () => boolean) => {
    for (let t = 0; t < 300; t++) {
      if (cond()) return;
      await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const answers = (requestId: string) =>
    events.filter(
      (e) =>
        (e.ev === "sent" || e.ev === "send-failed") &&
        e.requestId === requestId,
    );
  const sends = (): SendSeen[] => {
    try {
      return readFileSync(join(member, "sends.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as SendSeen);
    } catch {
      return [];
    }
  };
  command({ op: "routes", chats: [CHAT] });
  await waitFor("the connection", () => events.some((e) => e.ev === "open"));
  const file = (name: string, data: Uint8Array | string) => {
    const path = join(files, name);
    writeFileSync(path, data);
    return path;
  };
  const stop = async () => {
    proc.stdin.end();
    await proc.exited;
    await reading;
  };
  return { command, waitFor, answers, sends, file, stop, events };
}

type Bridge = Awaited<ReturnType<typeof bridge>>;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);

// Three parts: the text, an image and a document.
function threeParts(b: Bridge) {
  return [
    { path: b.file("abc.png", PNG), name: "shot.png", mediaType: "image/png" },
    {
      path: b.file("def.txt", "notes\n"),
      name: "notes.txt",
      mediaType: "text/plain",
    },
  ];
}

const send = (
  b: Bridge,
  requestId: string,
  files: { path: string; name: string; mediaType: string }[],
) =>
  b.command({ op: "send", requestId, chat: CHAT, text: "the office", files });

describe("whatsapp bridge: a reply with files", () => {
  test("the text goes first, then each file in order: a small PNG as an image, a text file and a large PNG as documents with their names, each read from its path; the answer has every id", async () => {
    const b = await bridge({});
    try {
      const files = threeParts(b);
      const big = b.file("big.png", "");
      truncateSync(big, IMAGE_MAX + 1);
      files.push({ path: big, name: "huge.png", mediaType: "image/png" });
      send(b, "ask-1", files);
      await b.waitFor("the answer", () => b.answers("ask-1").length === 1);
      expect(b.answers("ask-1")).toEqual([
        {
          ev: "sent",
          requestId: "ask-1",
          id: "M1",
          ids: ["M1", "M2", "M3", "M4"],
        },
      ]);
      expect(
        b.sends().map((s): Record<string, unknown> => ({
          chat: s.chat,
          kind: s.kind,
          text: s.text,
          url: s.url,
          fileName: s.kind === "document" ? s.fileName : undefined,
          mimetype: s.kind === "text" ? undefined : s.mimetype,
        })),
      ).toEqual([
        { chat: CHAT, kind: "text", text: "the office" },
        {
          chat: CHAT,
          kind: "image",
          url: files[0].path,
          mimetype: "image/png",
        },
        {
          chat: CHAT,
          kind: "document",
          url: files[1].path,
          fileName: "notes.txt",
          mimetype: "text/plain",
        },
        {
          chat: CHAT,
          kind: "document",
          url: big,
          fileName: "huge.png",
          mimetype: "image/png",
        },
      ]);
    } finally {
      await b.stop();
    }
  });

  test("a file that is gone before the first part sends nothing, not even the text, and the failure is not partial", async () => {
    const b = await bridge({});
    try {
      const files = threeParts(b);
      files.push({
        path: join(root, "no-such-copy.png"),
        name: "gone.png",
        mediaType: "image/png",
      });
      send(b, "ask-1", files);
      await b.waitFor("the answer", () => b.answers("ask-1").length === 1);
      expect(b.answers("ask-1")).toEqual([
        { ev: "send-failed", requestId: "ask-1" },
      ]);
      expect(b.sends()).toEqual([]);
    } finally {
      await b.stop();
    }
  });

  test("a failure after the text is partial; a retry with the same id resumes at the first part that did not go out, and a retry after all went out sends nothing", async () => {
    // Call 2 (the image) fails once; its retry is call 3.
    const b = await bridge({ fail: [2] });
    try {
      const files = threeParts(b);
      send(b, "ask-1", files);
      await b.waitFor("the failure", () => b.answers("ask-1").length === 1);
      expect(b.answers("ask-1")).toEqual([
        { ev: "send-failed", requestId: "ask-1", partial: true },
      ]);
      expect(b.sends().map((s) => s.kind)).toEqual(["text", "image"]);

      send(b, "ask-1", files);
      await b.waitFor("the retry", () => b.answers("ask-1").length === 2);
      expect(b.answers("ask-1")[1]).toEqual({
        ev: "sent",
        requestId: "ask-1",
        id: "M1",
        ids: ["M1", "M3", "M4"],
      });
      // The text did not go again.
      expect(b.sends().map((s) => s.kind)).toEqual([
        "text",
        "image",
        "image",
        "document",
      ]);

      send(b, "ask-1", files);
      await b.waitFor("the last retry", () => b.answers("ask-1").length === 3);
      expect(b.answers("ask-1")[2]).toEqual(b.answers("ask-1")[1]);
      expect(b.sends()).toHaveLength(4);
    } finally {
      await b.stop();
    }
  });

  test("a failure of the text itself is not partial, and a retry sends it all", async () => {
    const b = await bridge({ fail: [1] });
    try {
      const files = threeParts(b);
      send(b, "ask-1", files);
      await b.waitFor("the failure", () => b.answers("ask-1").length === 1);
      expect(b.answers("ask-1")).toEqual([
        { ev: "send-failed", requestId: "ask-1" },
      ]);
      send(b, "ask-1", files);
      await b.waitFor("the retry", () => b.answers("ask-1").length === 2);
      expect(b.answers("ask-1")[1]).toMatchObject({
        ev: "sent",
        id: "M2",
        ids: ["M2", "M3", "M4"],
      });
      expect(b.sends().map((s) => s.kind)).toEqual([
        "text",
        "text",
        "image",
        "document",
      ]);
    } finally {
      await b.stop();
    }
  });

  test("a retry while the first run still uploads waits for that run: each part goes out once, and both get the same answer", async () => {
    // The image upload (call 2) takes a while.
    const b = await bridge({ holdMs: { 2: 300 } });
    try {
      const files = threeParts(b);
      send(b, "ask-1", files);
      await b.waitFor("the upload", () => b.sends().length === 2);
      send(b, "ask-1", files);
      await b.waitFor("both answers", () => b.answers("ask-1").length === 2);
      const [first, second] = b.answers("ask-1");
      expect(first).toEqual({
        ev: "sent",
        requestId: "ask-1",
        id: "M1",
        ids: ["M1", "M2", "M3"],
      });
      expect(second).toEqual(first);
      expect(b.sends().map((s) => s.kind)).toEqual([
        "text",
        "image",
        "document",
      ]);
    } finally {
      await b.stop();
    }
  });
});

// Task cd526c01: a file an agent sent comes back as the account's own message.
// The server learns a reply's ids only after its last part, so the bridge says
// which of the account's own messages it sent itself.
describe("whatsapp bridge: the messages it sent itself", () => {
  // The account's messages and the answers, in the order they left.
  const left = (b: Bridge) =>
    b.events
      .filter((e) => ["message", "sent", "send-failed"].includes(e.ev))
      .map((e) =>
        e.ev === "message"
          ? [e.id, e.kind ?? "text", e.ownSend ?? false]
          : e.ev,
      );

  test("each part of a reply is marked, also while a later part still uploads; the member's own photo and a contact's message are not", async () => {
    const at = { messageTimestamp: 1_700_000_100 };
    const b = await bridge({
      // The document takes a while; the others arrive as its upload ends.
      holdMs: { 3: 50 },
      arrive: {
        3: [
          {
            ...at,
            key: { id: "PHONE", remoteJid: CHAT, fromMe: true },
            message: { imageMessage: {} },
          },
          // A contact picks its own message ids.
          {
            ...at,
            key: { id: "M1", remoteJid: CHAT, fromMe: false },
            message: { conversation: "me too" },
          },
        ],
      },
    });
    try {
      send(b, "ask-1", threeParts(b));
      await b.waitFor("the answer", () => b.answers("ask-1").length === 1);
      // A text after it (call 4): its message is the last one to arrive.
      send(b, "ask-2", []);
      await b.waitFor("the end", () =>
        b.events.some((e) => e.ev === "message" && e.id === "M4"),
      );
      const got = left(b);
      expect(got.slice(0, 2)).toEqual([
        ["M1", "text", true],
        ["M2", "photo", true],
      ]);
      expect(got.filter((e) => e !== "sent").slice(2)).toEqual([
        ["PHONE", "photo", false],
        ["M1", "text", false],
        ["M3", "file", true],
        ["M4", "text", true],
      ]);
      expect(
        b.events.find((e) => e.ev === "message" && e.id === "M3")?.fileName,
      ).toBe("notes.txt");
      // The office has the file: nothing to fetch for its own send.
      expect(b.events.filter((e) => "media" in e)).toEqual([]);
    } finally {
      await b.stop();
    }
  });

  test("a part that went out is still marked after the reply failed at a later one", async () => {
    const b = await bridge({ fail: [2], echoMs: { 1: 100 } });
    try {
      send(b, "ask-1", threeParts(b));
      await b.waitFor("the failure and the text", () => left(b).length === 2);
      expect(left(b)).toEqual(["send-failed", ["M1", "text", true]]);
    } finally {
      await b.stop();
    }
  });
});
