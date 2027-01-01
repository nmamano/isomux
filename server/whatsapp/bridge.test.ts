// The bridge process against a fake Baileys package: the link steps that
// broke against WhatsApp in 2026-11 (Baileys issues #2679 and #2737, and the
// pairing code that announced a link before the phone accepted it), and a
// request for a pairing code that WhatsApp refuses (task 43fca2c4). What
// happens after the code leaves a line for each step (task c0d270a9).

import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  WHATSAPP_MESSAGE_KINDS,
  parseBridgeEvent,
  type WhatsAppMessageKind,
} from "./protocol.ts";

const BRIDGE = join(import.meta.dir, "bridge", "bridge.ts");
const root = mkdtempSync(join(tmpdir(), "wa-bridge-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// The scenario comes from the member dir's scenario.json; what the fake sees
// goes to seen.json there. It acts as Baileys 7.3.1.
const FAKE = `
import { EventEmitter } from "events";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
let dir = process.argv[2];
const seen = { saved: [], version: "none", done: false, reads: [], store: null };
const note = () => writeFileSync(join(dir, "seen.json"), JSON.stringify(seen));
const sc = () => JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
// A library's own prints: a session object over many lines, and text with no
// line end, which would swallow the event after it.
const print = () => {
  console.info("Closing session:", { registrationId: 1, currentRatchet: { rootKey: Buffer.alloc(40), chains: { a: { b: { c: 1 } } } } });
  console.log("a log"); console.debug("a debug"); console.dir({ a: 1 }); console.table([{ a: 1 }]);
  process.stdout.write("half a line");
};
if (sc().print) print();
// The bridge's long timers end soon.
if (sc().shortTimers) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => ms >= 10_000 ? real(fn, 30, ...a) : real(fn, ms, ...a);
}
const creds = { advSecretKey: "OLD", registered: false };
// The key files by "<type>-<id>": "TORN" does not parse, "EIO" cannot be read.
// The package does not export this error's class: 7.0.0-rc14, on which the
// bridge also runs while a new package is not downloaded, has none.
class AuthFileCorruptError extends Error {
  constructor(p) { super("Auth file is corrupt or unreadable: " + p); this.name = "AuthFileCorruptError"; }
}
const files = { ...(sc().files ?? {}) };
const keys = {
  async get(type, ids) {
    const data = {};
    await Promise.all(ids.map(async (id) => {
      const v = files[type + "-" + id];
      if (v === "TORN") throw new AuthFileCorruptError(type + "-" + id + ".json");
      if (v === "EIO") throw new Error("EIO: i/o error, read");
      if (v !== undefined) data[id] = v;
    }));
    return data;
  },
  async set(data) {
    for (const type in data) for (const id in data[type]) {
      if (data[type][id]) files[type + "-" + id] = data[type][id];
      else delete files[type + "-" + id];
    }
  },
  async *listIds(type) {
    for (const f of Object.keys(files)) if (f.startsWith(type + "-")) yield f.slice(type.length + 1);
  },
};
export async function useMultiFileAuthState(d) {
  dir = d.replace(/\\/auth$/, "");
  return { state: { creds, keys }, saveCreds: async () => { seen.saved.push(creds.advSecretKey); note(); } };
}
export async function fetchLatestWaWebVersion() {
  const s = sc();
  if (s.versionThrows) throw new Error("offline");
  return { version: [2, 3000, 999], isLatest: s.versionLatest };
}
export const Browsers = { ubuntu: (n) => ["Ubuntu", n, "1"] };
export const jidNormalizedUser = (j) => j;
// As Baileys: the user part only, without the device or the server.
const userOf = (j) => (typeof j === "string" ? j.split("@")[0].split(":")[0].split("_")[0] : undefined);
export const areJidsSameUser = (a, b) => userOf(a) === userOf(b);
// As Baileys 7.3.1: these wrappers and no others, five deep.
export const normalizeMessageContent = (m) => {
  if (!m) return undefined;
  for (let i = 0; i < 5; i++) {
    const inner = m?.ephemeralMessage || m?.viewOnceMessage || m?.documentWithCaptionMessage || m?.viewOnceMessageV2 || m?.viewOnceMessageV2Extension || m?.editedMessage || m?.associatedChildMessage || m?.pollCreationOptionImageMessage || m?.groupStatusMessage || m?.groupStatusMessageV2 || m?.audioStickerMessage;
    if (!inner) break;
    m = inner.message;
  }
  return m;
};
// As Baileys: content, and not a protocol message, a reaction or a poll vote.
export const isRealMessage = (m) => { const c = normalizeMessageContent(m.message); return !!c && !c.protocolMessage && !c.reactionMessage && !c.pollUpdateMessage; };
const qr = (ref) => "https://wa.me/settings/linked_devices#" + ref + ",NOISE,IDENT," + creds.advSecretKey + ",1";
// As WAProto.
const HistorySyncType = { INITIAL_BOOTSTRAP: 0, INITIAL_STATUS_V3: 1, FULL: 2, RECENT: 3, PUSH_NAME: 4, NON_BLOCKING_DATA: 5, ON_DEMAND: 6 };
export const proto = { HistorySync: { HistorySyncType }, WebMessageInfo: { StubType: { CIPHERTEXT: 2 } } };
// A scenario's {long: n} is a protobuf Long, as Baileys gives int64 fields.
const longs = (chats) => chats.map((c) => c.conversationTimestamp?.long === undefined ? c : { ...c, conversationTimestamp: { low: c.conversationTimestamp.long, high: 0, unsigned: true, toNumber: () => c.conversationTimestamp.long } });
// A scenario's {bytes: base64} is a bytes field, and {long: n} an int64 one,
// as Baileys decodes a message.
const decoded = (v) =>
  Array.isArray(v) ? v.map(decoded)
  : !v || typeof v !== "object" ? v
  : typeof v.bytes === "string" ? new Uint8Array(Buffer.from(v.bytes, "base64"))
  : typeof v.long === "number" ? { low: v.long, high: 0, unsigned: true, toNumber: () => v.long }
  : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decoded(x)]));
export default function makeSocket(config) {
  seen.version = config.version ?? "none";
  // Which history syncs the bridge asks Baileys to process.
  seen.sync = {
    full: config.syncFullHistory,
    types: Object.fromEntries(Object.entries(HistorySyncType).map(([k, v]) => [k, config.shouldSyncHistoryMessage?.({ syncType: v }) === true])),
  };
  note();
  const ws = new EventEmitter();
  const ev = new EventEmitter();
  const s = sc();
  let ref;
  const showQr = (r) => { ref = r; ev.emit("connection.update", { qr: qr(r) }); };
  // Baileys' own handler is the first one: a new secret, and the QR on screen
  // again with it.
  ws.on("CB:notification,type:companion_reg_refresh", () => {
    if (creds.me) return;
    creds.advSecretKey = "RENEWED";
    ev.emit("creds.update", { advSecretKey: creds.advSecretKey });
    showQr(ref);
  });
  // A code request that waits for its answer.
  let answer = null;
  const closed = (message, statusCode) => ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { message, output: { statusCode } } } });
  // A stanza from WhatsApp, under each name that Baileys gives it.
  const frame = (node) => {
    const child = node.content?.[0]?.tag ?? "";
    for (const [k, v] of Object.entries(node.attrs))
      for (const name of [k + ":" + v + "," + child, k + ":" + v, k])
        ws.emit("CB:" + node.tag + "," + name, node);
    ws.emit("CB:" + node.tag + ",," + child, node);
    ws.emit("CB:" + node.tag, node);
  };
  const codeStage = (stage) => frame({
    tag: "notification",
    attrs: { from: "447700900123@s.whatsapp.net", type: "link_code_companion_reg", id: "NODE-MARK", t: "1798700000" },
    content: stage === "none" ? undefined : [{ tag: "link_code_companion_reg", attrs: { stage }, content: [
      { tag: "link_code_pairing_ref", attrs: {}, content: Buffer.from("REF-MARK") },
      { tag: "primary_identity_pub", attrs: {}, content: Buffer.from("KEY-MARK") },
    ] }],
  });
  const steps = {
    entry: () => codeStage("primary_hello"),
    stage: (word) => codeStage(word),
    // As Baileys after WhatsApp took the companion_finish: the whole creds.
    accept: () => { creds.registered = true; ev.emit("creds.update", creds); },
    // Any other change of the creds names its own fields alone.
    renew: () => { creds.advSecretKey = "RENEWED"; ev.emit("creds.update", { advSecretKey: "RENEWED" }); },
    // A failed handler of a stanza, as Baileys logs it.
    fail: (which) => {
      const { bare, plain, message, data, statusCode } = s.errors[which];
      const err = bare ? bare : plain
        ? { name: "Error", message, code: undefined, stack: "Error: STACK-MARK" }
        : Object.assign(new Error(message), { isBoom: true, data, output: { statusCode: statusCode ?? 500, payload: {} } });
      config.logger.error({ err }, "unexpected error in 'handling notification'");
    },
    passkey: () => frame({ tag: "notification", attrs: { from: "s.whatsapp.net", type: "passkey_prologue_request", id: "NODE-MARK" }, content: [{ tag: "passkey_prologue_request", attrs: {}, content: Buffer.from("KEY-MARK") }] }),
    qr1: () => showQr("REF1"),
    qr2: () => showQr("REF2"),
    refresh: () => ws.emit("CB:notification,type:companion_reg_refresh", { tag: "notification", attrs: {}, content: [{ tag: "companion_reg_refresh", attrs: {} }] }),
    print,
    // The connection goes while a code request waits: the request fails too,
    // before the close is told or after it.
    dropThenFail: () => { closed("Connection Terminated", 428); answer.reject(new Error("Connection Closed")); },
    failThenDrop: () => { answer.reject(new Error("Connection Closed")); closed("Connection Terminated", 428); },
    // Reads and writes of the key files, as the socket does them.
    keys: async () => {
      const k = config.auth.keys;
      for (const [type, ids] of s.reads ?? [])
        seen.reads.push(await k.get(type, ids).then((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v != null)), (e) => "threw " + e.message));
      for (const data of s.writes ?? []) await k.set(data);
      seen.sessions = [];
      for await (const id of k.listIds("session")) seen.sessions.push(id);
      seen.store = Object.keys(files).sort();
      note();
    },
    paired: () => { creds.me = { id: "447700900123:4@s.whatsapp.net" }; creds.account = {}; ev.emit("creds.update", creds); },
    messages: () => ev.emit("messages.upsert", { messages: decoded(s.messages), type: "notify" }),
    // One message of the batch at each step.
    nextMessage: () => ev.emit("messages.upsert", { messages: decoded([s.messages[sent++]]), type: "notify" }),
    // The linked account, as a linked device sees itself: a device suffix on
    // both forms of its id.
    me: () => { creds.me = { id: "447700900123:4@s.whatsapp.net", lid: "999:4@lid" }; },
    contacts: () => ev.emit("contacts.upsert", s.contacts),
    // As Baileys emits the first sync (Utils/history.js).
    history: () => ev.emit("messaging-history.set", { ...s.history, chats: longs(s.history.chats), lidPnMappings: [], syncType: HistorySyncType.INITIAL_BOOTSTRAP, progress: 100, isLatest: true }),
    close: () => closed("QR refs attempts ended", 408),
  };
  let i = 0, sent = 0;
  // done once the last step's work had a moment to settle.
  const next = () => {
    if (i < s.steps.length) { const [name, arg] = s.steps[i++].split(":"); steps[name](arg); setTimeout(next, 20); }
    else if (!s.untilExit) setTimeout(() => { seen.done = true; note(); }, 50);
  };
  setTimeout(next, 20);
  return {
    ws, ev,
    signalRepository: { lidMapping: { getPNForLID: async (lid) => (s.lids ?? {})[lid] ?? null } },
    groupFetchAllParticipating: async () => ({}),
    sendMessage: async () => undefined,
    async requestPairingCode(phone) {
      creds.me = { id: phone + "@s.whatsapp.net", name: "~" };
      ev.emit("creds.update", creds);
      if (!s.code) return "ABCD1234";
      try {
        if (s.code === "refused") throw new Error("bad-request 4000000000000");
        return await new Promise((resolve, reject) => {
          answer = { resolve, reject };
        });
      } catch (err) {
        delete creds.me;
        ev.emit("creds.update", creds);
        throw err;
      }
    },
    logout: async () => {},
    end: () => {},
  };
}
`;

type Scenario = {
  // "<step>" or "<step>:<its argument>".
  steps: string[];
  versionLatest?: boolean;
  versionThrows?: boolean;
  // How WhatsApp takes the code request: with a code (absent), a refusal or no
  // answer.
  code?: "refused" | "silent";
  shortTimers?: boolean;
  // The package prints at its load.
  print?: boolean;
  // The bridge has to end by itself: the steps are never marked done.
  untilExit?: boolean;
  // For the keys step.
  files?: Record<string, unknown>;
  reads?: [type: string, ids: string[]][];
  writes?: Record<string, Record<string, unknown>>[];
  // For the messages step: the batch, the LID -> PN lookup, the routed chats.
  messages?: unknown[];
  contacts?: unknown[];
  // For the history step: messaging-history.set's chats, contacts, messages.
  history?: { chats: unknown[]; contacts: unknown[]; messages: unknown[] };
  lids?: Record<string, string>;
  routes?: string[];
  // For the fail step, by name: a Boom of 7.3.1, the plain object that 7.4.0
  // logs, or the bare close code of a WebSocket that ends during a request.
  errors?: Record<
    string,
    | {
        message: string;
        data?: unknown;
        statusCode?: number;
        plain?: true;
        bare?: undefined;
      }
    | { bare: number }
  >;
};
type Ev = { ev: string; [k: string]: unknown };

let n = 0;
async function run(
  scenario: Scenario,
  link: Record<string, unknown>,
): Promise<{
  events: Ev[];
  // The stdout lines that are no JSON.
  strays: string[];
  // It ended before its stdin did.
  endedByItself: boolean;
  seen: {
    saved: string[];
    reads: unknown[];
    store: string[] | null;
    sessions?: string[];
    version: unknown;
    sync: { full: unknown; types: Record<string, boolean> };
  };
}> {
  const base = join(root, String(++n));
  const runtime = join(base, "runtime");
  const member = join(base, "member");
  mkdirSync(join(runtime, "node_modules", "baileys"), { recursive: true });
  mkdirSync(join(member, "auth"), { recursive: true });
  writeFileSync(
    join(runtime, "node_modules", "baileys", "package.json"),
    JSON.stringify({ name: "baileys", type: "module", main: "index.js" }),
  );
  writeFileSync(join(runtime, "node_modules", "baileys", "index.js"), FAKE);
  writeFileSync(join(member, "scenario.json"), JSON.stringify(scenario));
  const proc = Bun.spawn({
    cmd: [process.execPath, BRIDGE, member, runtime],
    // As the supervisor runs it: outside the repo and its bunfig.toml.
    cwd: member,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(
    JSON.stringify({ op: "routes", chats: scenario.routes ?? [] }) + "\n",
  );
  proc.stdin.write(JSON.stringify({ op: "link", ...link }) + "\n");
  proc.stdin.flush();
  const seenFile = join(member, "seen.json");
  const done = () => {
    try {
      return JSON.parse(readFileSync(seenFile, "utf8")).done === true;
    } catch {
      return false;
    }
  };
  // A close ends the bridge before the fake marks the steps done.
  let exited = false;
  void proc.exited.then(() => (exited = true));
  const polls = scenario.untilExit ? 100 : 200;
  for (let t = 0; t < polls && !done() && !exited; t++) await Bun.sleep(25);
  const endedByItself = exited;
  proc.stdin.end();
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  const events: Ev[] = [];
  const strays: string[] = [];
  for (const line of out.split("\n").filter(Boolean))
    try {
      events.push(JSON.parse(line) as Ev);
    } catch {
      strays.push(line);
    }
  return {
    events,
    strays,
    endedByItself,
    seen: JSON.parse(readFileSync(seenFile, "utf8")),
  };
}

const secretOf = (e: Ev) => String(e.code).split("#")[1].split(",")[3];
const refOf = (e: Ev) => String(e.code).split("#")[1].split(",")[0];

describe("whatsapp bridge", () => {
  // Baileys renews the secret and gives the QR again. A second handler of ours
  // would make another secret, and the phone would refuse the QR.
  test("a pairing refresh gives the QR once more with Baileys' new secret, and the secret is saved", async () => {
    const { events, seen } = await run(
      { steps: ["qr1", "refresh", "qr2"], versionLatest: true },
      { method: "qr" },
    );
    const qrs = events.filter((e) => e.ev === "qr");
    expect(qrs.map((e) => [refOf(e), secretOf(e)])).toEqual([
      ["REF1", "OLD"],
      ["REF1", "RENEWED"],
      ["REF2", "RENEWED"],
    ]);
    expect(seen.saved.at(-1)).toBe("RENEWED");
  });

  test("the current WA Web version goes to the socket; a stale or failed read leaves Baileys' own", async () => {
    // In parallel: each run is a bridge process.
    const [cur, stale, failed] = await Promise.all([
      run({ steps: [], versionLatest: true }, { method: "qr" }),
      run({ steps: [], versionLatest: false }, { method: "qr" }),
      run({ steps: [], versionThrows: true }, { method: "qr" }),
    ]);
    expect(cur.seen.version).toEqual([2, 3000, 999]);
    expect(stale.seen.version).toBe("none");
    expect(failed.seen.version).toBe("none");
  });

  test("a pairing code is shown and the link waits for pair-success", async () => {
    const { events } = await run(
      { steps: ["qr1", "qr2", "paired"], versionLatest: true },
      { method: "code", phone: "447700900123" },
    );
    const kinds = events.map((e) => e.ev).filter((k) => k !== "log");
    expect(kinds).toEqual(["pairing-code", "linked"]);
    expect(events.find((e) => e.ev === "pairing-code")?.code).toBe("ABCD1234");
  });

  // Task 43fca2c4: the page showed a code that WhatsApp had refused, and the
  // phone rejected it.
  test.each<[string, Scenario]>([
    ["a refusal", { steps: ["qr1"], code: "refused" }],
    ["no answer", { steps: ["qr1"], code: "silent", shortTimers: true }],
    [
      "a connection that closes before the answer",
      { steps: ["qr1", "dropThenFail"], code: "silent" },
    ],
    [
      "a request that fails before its connection closes",
      { steps: ["qr1", "failThenDrop"], code: "silent" },
    ],
  ])(
    "%s to the code request is told once, with no code, and the bridge ends",
    async (_, scenario) => {
      const { events, endedByItself } = await run(
        { ...scenario, versionLatest: true, untilExit: true },
        { method: "code", phone: "447700900123" },
      );
      expect({
        refused: events.filter((e) => e.ev === "code-refused").length,
        codes: events.filter((e) => e.ev === "pairing-code").length,
        endedByItself,
      }).toEqual({ refused: 1, codes: 0, endedByItself: true });
      // The server ends the bridge at the event: the reason comes before it.
      const at = events.findIndex((e) => e.ev === "code-refused");
      const logs = events.slice(0, at).filter((e) => e.ev === "log");
      expect(logs.length).toBeGreaterThan(1);
      expect(JSON.stringify(logs)).not.toMatch(/\d{6,}/);
      if (scenario.code === "refused")
        expect(JSON.stringify(logs)).toContain("bad-request");
    },
  );

  test("a code that was shown and never used is no refusal, when the wait is over or when the connection closes", async () => {
    const { events } = await run(
      {
        steps: ["qr1", "qr2", "qr2", "close"],
        versionLatest: true,
        shortTimers: true,
      },
      { method: "code", phone: "447700900123" },
    );
    expect(events.filter((e) => e.ev !== "log")).toEqual([
      { ev: "pairing-code", code: "ABCD1234" },
      { ev: "closed", statusCode: 408 },
    ]);
  });

  // Task c0d270a9: the phone did not link with a code that WhatsApp gave, and
  // the log did not say which step failed.
  describe("the steps after the code", () => {
    // What the log says of them, in order.
    async function said(scenario: Pick<Scenario, "steps" | "errors">) {
      const { events } = await run(
        {
          ...scenario,
          steps: ["qr1", ...scenario.steps],
          versionLatest: true,
        },
        { method: "code", phone: "447700900123" },
      );
      expect(events.some((e) => e.ev === "pairing-code")).toBe(true);
      const logs = events
        .filter((e) => e.ev === "log")
        .map((e) => String(e.text));
      // No number, code, key or id.
      expect(logs.filter((t) => /\d{5,}|ABCD|MARK/.test(t))).toEqual([]);
      return logs
        .filter((t) => t.startsWith("pairing code: "))
        .map((t) => t.slice("pairing code: ".length));
    }
    const ENTRY = "the phone's entry arrived";
    const ACCEPTED = "WhatsApp accepted the finish";
    const failed = (why: string) => `the finish failed: ${why}`;
    const refusal = { message: "bad-request", data: 400 };

    test("an entry gives a line and one result; an error or a change of the credentials outside it gives none", async () => {
      expect(
        await said({
          errors: { refusal },
          steps: [
            "fail:refusal",
            "renew",
            ...["entry", "renew", "accept", "fail:refusal", "renew"],
            // Once accepted, the credentials say so for good.
            ...["entry", "renew", "fail:refusal", "fail:refusal", "accept"],
            ...["entry", "accept", "accept"],
          ],
        }),
      ).toEqual([
        ...[ENTRY, ACCEPTED],
        ...[ENTRY, failed("bad-request")],
        ...[ENTRY, ACCEPTED],
      ]);
    });

    test("a failed finish says why in fixed words, for the errors of 7.3.1 and of 7.4.0", async () => {
      const letters = (length: number) => "x".repeat(length);
      const timedOut = "Timed out waiting for response to query 12345.67890-9";
      const library = "an error in the library";
      const cases: [NonNullable<Scenario["errors"]>[string], string][] = [
        [refusal, "bad-request"],
        [{ message: "rate-overlimit", plain: true }, "rate-overlimit"],
        [{ message: letters(32), data: 400 }, letters(32)],
        [{ message: letters(33), data: 400 }, "WhatsApp refused it (400)"],
        [{ message: "Unknown error", data: 503 }, "WhatsApp refused it (503)"],
        // 7.4.0 logs no code.
        [{ message: "Unknown error", plain: true }, "WhatsApp refused it"],
        [
          { message: "not allowed for 447700900123", data: 403 },
          "WhatsApp refused it (403)",
        ],
        [
          {
            message: timedOut,
            statusCode: 408,
            data: { msgId: "QUERY-MARK", timeoutMs: 60_000 },
          },
          "no answer",
        ],
        [{ message: timedOut, plain: true }, "no answer"],
        [
          { message: "Connection Closed", statusCode: 428 },
          "the connection closed",
        ],
        [
          { message: "Connection Closed", plain: true },
          "the connection closed",
        ],
        [
          { message: "Connection Terminated by Server", statusCode: 428 },
          "the connection closed",
        ],
        [
          { message: "WebSocket Error (KEY-MARK)", plain: true },
          "the connection closed",
        ],
        [{ bare: 1006 }, "the connection closed"],
        [{ bare: 4999 }, "the connection closed"],
        [{ bare: 5000 }, library],
        [{ bare: 447700900123 }, library],
        [
          { message: "undefined is not an object (evaluating 'KEY-MARK')" },
          library,
        ],
        // No code of a refusal.
        [{ message: "Unknown error", data: 447700900123 }, library],
        [{ message: "Unknown error", data: 42 }, library],
        [{ message: "Unknown error", data: { msgId: "QUERY-MARK" } }, library],
      ];
      const lines = await said({
        errors: Object.fromEntries(cases.map(([err], i) => [i, err])),
        steps: cases.flatMap((_, i) => ["entry", `fail:${i}`]),
      });
      expect(lines).toEqual(cases.flatMap(([, why]) => [ENTRY, failed(why)]));
    });

    test("an entry with no result at the close failed with the connection, once; one with a result did not", async () => {
      const errors = {
        gone: { message: "Connection Closed", statusCode: 428 },
      };
      const ends: [string[], string[]][] = [
        [
          ["entry", "close"],
          [ENTRY, failed("the connection closed")],
        ],
        [
          ["entry", "fail:gone", "close"],
          [ENTRY, failed("the connection closed")],
        ],
        [
          ["entry", "accept", "close"],
          [ENTRY, ACCEPTED],
        ],
        [["close"], []],
      ];
      // In parallel: each run is a bridge process.
      expect(
        await Promise.all(ends.map(([steps]) => said({ steps, errors }))),
      ).toEqual(ends.map(([, lines]) => lines));
    });

    test("another stage is named when it is a plain word, and is no entry; a passkey request has its line", async () => {
      const long = "x".repeat(33);
      expect(
        await said({
          errors: { refusal },
          steps: [
            "stage:companion_finish",
            "fail:refusal",
            "accept",
            `stage:${"x".repeat(32)}`,
            `stage:${long}`,
            "stage:MARK",
            "stage:hello 447700900123",
            "stage:none",
            "passkey",
          ],
        }),
      ).toEqual([
        "stage companion_finish",
        `stage ${"x".repeat(32)}`,
        ...Array<string>(4).fill("another stage"),
        "WhatsApp asked for a passkey to finish the link",
      ]);
    });

    test("a passkey request during a QR link names the QR code", async () => {
      const { events } = await run(
        { steps: ["qr1", "passkey"], versionLatest: true },
        { method: "qr" },
      );
      expect(
        events
          .filter((e) => e.ev === "log")
          .map((e) => String(e.text))
          .filter((t) => t.includes("passkey")),
      ).toEqual(["QR code: WhatsApp asked for a passkey to finish the link"]);
    });

    test("once the account is linked, none of it gives a line", async () => {
      expect(
        await said({
          errors: { refusal },
          steps: [
            ...["entry", "accept", "paired"],
            ...["entry", "accept", "stage:companion_finish", "passkey"],
            ...["entry", "fail:refusal", "close"],
          ],
        }),
      ).toEqual([ENTRY, ACCEPTED]);
    });
  });

  test("a close leaves a log line with the reason", async () => {
    const { events } = await run(
      { steps: ["close"], versionLatest: true },
      { method: "qr" },
    );
    const closeLine = events
      .filter((e) => e.ev === "log")
      .map((e) => String(e.text))
      .find((t) => t.includes("408"));
    expect(closeLine).toContain("QR refs attempts ended");
    expect(events.some((e) => e.ev === "closed" && e.statusCode === 408)).toBe(
      true,
    );
  });

  // libsignal 6 printed whole sessions, with their keys, on the stdout that
  // carries the events.
  test("what a library prints never reaches stdout, at its load or later, and no event is lost in it", async () => {
    const { events, strays } = await run(
      { steps: ["qr1", "print", "qr2"], versionLatest: true, print: true },
      { method: "qr" },
    );
    expect(strays).toEqual([]);
    expect(events.filter((e) => e.ev === "qr").map(refOf)).toEqual([
      "REF1",
      "REF2",
    ]);
  });

  // Baileys 7.0.0-rc14 wrote the key files in place, so an old link can have
  // one that a stop cut off. 7.3.1 throws at each read of it, and that
  // contact's messages would fail for good.
  test("a damaged key file reads as missing and the other ids of the read stay; another error still throws", async () => {
    const good = { ratchet: 1 };
    const { seen } = await run(
      {
        steps: ["keys"],
        versionLatest: true,
        files: {
          "session-good": good,
          "session-torn": "TORN",
          "session-locked": "EIO",
        },
        reads: [
          ["session", ["good", "torn", "gone"]],
          ["session", ["good", "locked"]],
        ],
      },
      { method: "qr" },
    );
    expect(seen.reads).toEqual([{ good }, expect.stringMatching(/^threw EIO/)]);
  });

  // Baileys 7.3.1 keeps a secret of every message, in any chat, as a file
  // named by the chat, the sender and the message, with no end.
  test("the secrets of messages are not kept on disk; the other keys are", async () => {
    const { seen } = await run(
      {
        steps: ["keys"],
        versionLatest: true,
        writes: [
          { "message-secret": { m1: { secret: "x" } } },
          {
            "message-secret": { m2: { secret: "x" } },
            session: { s1: { ratchet: 1 }, s2: { ratchet: 2 } },
          },
        ],
      },
      { method: "qr" },
    );
    expect(seen.store).toEqual(["session-s1", "session-s2"]);
    // Baileys lists the sessions of a link from before 7.x.
    expect(seen.sessions).toEqual(["s1", "s2"]);
  });

  test("a real message in any chat, routed or not, gives its chat's time under each id the chat is known by, and nothing else", async () => {
    const T = 1_700_000_000;
    const msg = (
      n: number,
      key: Record<string, unknown>,
      message: Record<string, unknown> | null = { conversation: "secret text" },
    ) => ({
      key: { id: `M${n}`, ...key },
      messageTimestamp: T + n,
      message,
    });
    const PN = "447700900123@s.whatsapp.net";
    const { events } = await run(
      {
        steps: ["messages"],
        versionLatest: true,
        routes: ["routed@g.us"],
        lids: { "222@lid": "447700900222@s.whatsapp.net" },
        messages: [
          // A LID chat whose PN comes with the message.
          msg(1, { remoteJid: "111@lid", remoteJidAlt: PN }),
          // A LID chat whose PN comes from the LID lookup.
          msg(2, { remoteJid: "222@lid" }),
          // A LID chat with no known PN.
          msg(3, { remoteJid: "333@lid" }),
          // A PN chat: one id only.
          msg(4, { remoteJid: "447700900444@s.whatsapp.net" }),
          // A group, a message without text, and one the member sent.
          msg(
            5,
            { remoteJid: "g1@g.us", participant: PN },
            {
              imageMessage: {},
            },
          ),
          msg(6, { remoteJid: "g2@g.us", fromMe: true }),
          // Not a chat the picker lists.
          msg(7, { remoteJid: "status@broadcast", participant: PN }),
          // Not activity: a reaction, a protocol message (an edit, a
          // delete) and a message with no content.
          msg(
            8,
            { remoteJid: "react@g.us", participant: PN },
            {
              reactionMessage: { text: "x" },
            },
          ),
          msg(
            9,
            { remoteJid: "proto@g.us", participant: PN },
            {
              protocolMessage: { type: 14 },
            },
          ),
          msg(10, { remoteJid: "empty@g.us", participant: PN }, null),
          // A routed chat: its time and its message both go.
          msg(11, { remoteJid: "routed@g.us", participant: PN }),
        ],
      },
      { method: "qr" },
    );
    // Only the routed chat's message leaves with its text.
    expect(events.filter((e) => e.ev === "message").map((e) => e.chat)).toEqual(
      ["routed@g.us"],
    );
    const activity = events.filter((e) => e.ev === "activity");
    for (const e of activity)
      expect(Object.keys(e).sort()).toEqual(["at", "chat", "ev"]);
    const byChat = activity
      .map((e) => [e.chat, e.at] as const)
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    const ms = (n: number) => (T + n) * 1000;
    expect(byChat).toEqual(
      (
        [
          ["111@lid", ms(1)],
          [PN, ms(1)],
          ["222@lid", ms(2)],
          ["447700900222@s.whatsapp.net", ms(2)],
          ["333@lid", ms(3)],
          ["447700900444@s.whatsapp.net", ms(4)],
          ["g1@g.us", ms(5)],
          ["g2@g.us", ms(6)],
          ["routed@g.us", ms(11)],
        ] as const
      )
        .slice()
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const text = events
      .filter((e) => e.ev !== "message")
      .map((e) => JSON.stringify(e))
      .join("\n");
    expect(text).not.toContain("secret text");
  });

  // The bridge never announces the member's own chat: the Add picker lists it
  // itself, first, from the linked number (task 610f7756), so an
  // announcement would show it twice.
  test("the linked account's own chat is never announced, under its number or its LID; other chats are", async () => {
    const SELF_PN = "447700900123@s.whatsapp.net";
    const msg = (n: number, key: Record<string, unknown>) => ({
      key: { id: `M${n}`, ...key },
      messageTimestamp: 1_700_000_000 + n,
      message: { conversation: "hi" },
    });
    const chatsOf = (events: Ev[]) =>
      events
        .filter((e) => e.ev === "chat")
        .map((e) => String(e.chat))
        .sort();
    const [contacts, messages] = await Promise.all([
      run(
        {
          steps: ["me", "contacts"],
          versionLatest: true,
          contacts: [
            { id: SELF_PN, name: "Me" },
            { id: "999@lid", name: "Me too" },
            { id: "447700900555@s.whatsapp.net", name: "Ana" },
            { id: "888@lid", name: "Bo" },
          ],
        },
        { method: "qr" },
      ),
      // No saved names: each chat with a message shows as its number.
      run(
        {
          steps: ["me", "messages"],
          versionLatest: true,
          lids: {
            "999@lid": SELF_PN,
            "777@lid": "447700900777@s.whatsapp.net",
          },
          messages: [
            msg(1, { remoteJid: SELF_PN, fromMe: true }),
            msg(2, { remoteJid: "999@lid", fromMe: true }),
            msg(3, { remoteJid: "447700900666@s.whatsapp.net" }),
            msg(4, { remoteJid: "777@lid" }),
          ],
        },
        { method: "qr" },
      ),
    ]);
    expect({
      contacts: chatsOf(contacts.events),
      messages: chatsOf(messages.events),
    }).toEqual({
      contacts: ["447700900555@s.whatsapp.net", "888@lid"],
      messages: ["447700900666@s.whatsapp.net", "447700900777@s.whatsapp.net"],
    });
  });
  // The member's own chat can be a row ("(Myself)" in the picker, task
  // 610f7756). WhatsApp may name it by the account's own LID, with no PN on
  // the message and none in the LID mapping: the bridge knows its own pair.
  test("a message in the own chat under the account's own LID reaches the own chat's row by its number", async () => {
    const SELF_PN = "447700900123@s.whatsapp.net";
    const { events } = await run(
      {
        steps: ["me", "messages"],
        versionLatest: true,
        routes: [SELF_PN],
        messages: [
          {
            key: { id: "M1", remoteJid: "999@lid", fromMe: true },
            messageTimestamp: 1_700_000_001,
            message: { conversation: "note to self" },
          },
          {
            key: { id: "M2", remoteJid: SELF_PN, fromMe: true },
            messageTimestamp: 1_700_000_002,
            message: { conversation: "by number" },
          },
        ],
      },
      { method: "qr" },
    );
    expect(
      events
        .filter((e) => e.ev === "message")
        .map((e) => [e.id, e.chat, e.fromMe, e.text]),
    ).toEqual([
      ["M1", SELF_PN, true, "note to self"],
      ["M2", SELF_PN, true, "by number"],
    ]);
  });

  // Task b86d1502: WhatsApp's first sync after a link carries each chat's
  // last-activity time, so the Add picker can sort chats with no message
  // since the link. The sync's messages never leave the bridge.
  test("the first sync gives each chat's time under each id the chat is known by, and no message", async () => {
    const T = 1_700_000_000;
    const PN = "447700900123@s.whatsapp.net";
    // Baileys keeps the newest message of each chat on the chat itself.
    const last = (chat: string, n: number) => ({
      key: { id: `H${n}`, remoteJid: chat, participant: PN },
      messageTimestamp: T + n,
      message: { conversation: "history secret" },
    });
    const chat = (
      id: string,
      conversationTimestamp?: number | { long: number },
      extra: Record<string, unknown> = {},
    ) => ({
      id,
      ...(conversationTimestamp === undefined ? {} : { conversationTimestamp }),
      messages: [{ message: last(id, 0) }],
      ...extra,
    });
    const { events, seen } = await run(
      {
        // The linked account first: its own chat is never announced.
        steps: ["me", "history"],
        versionLatest: true,
        routes: ["routed@g.us", "447700900444@s.whatsapp.net"],
        lids: { "222@lid": "447700900222@s.whatsapp.net" },
        history: {
          chats: [
            chat("g1@g.us", T + 1),
            // A PN chat: one id only.
            chat("447700900444@s.whatsapp.net", T + 2),
            // A LID chat whose PN comes with the chat.
            chat("111@lid", T + 3, { pnJid: "447700900111@s.whatsapp.net" }),
            // A LID chat whose PN comes from the LID lookup.
            chat("222@lid", T + 4),
            // A protobuf Long.
            chat("g2@g.us", { long: T + 5 }),
            // Not a chat the picker lists.
            chat("status@broadcast", T + 6),
            chat("120363000000000000@newsletter", T + 7),
            // No time: no activity, not "now".
            chat("g3@g.us"),
            chat("g4@g.us", 0),
            // A routed chat: its time goes, its history does not.
            chat("routed@g.us", T + 8),
            // The linked account's own chat.
            chat("447700900123@s.whatsapp.net", T + 9),
            // A LID chat with no PN known.
            chat("333@lid", T + 10),
          ],
          contacts: [],
          messages: [
            last("routed@g.us", 8),
            last("447700900444@s.whatsapp.net", 2),
            last("g1@g.us", 1),
          ],
        },
      },
      { method: "qr" },
    );
    const ms = (n: number) => (T + n) * 1000;
    const activity = events
      .filter((e) => e.ev === "activity")
      .map((e) => [e.chat, e.at] as const)
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(activity).toStrictEqual(
      (
        [
          ["g1@g.us", ms(1)],
          ["447700900444@s.whatsapp.net", ms(2)],
          ["111@lid", ms(3)],
          ["447700900111@s.whatsapp.net", ms(3)],
          ["222@lid", ms(4)],
          ["447700900222@s.whatsapp.net", ms(4)],
          ["g2@g.us", ms(5)],
          ["routed@g.us", ms(8)],
          ["447700900123@s.whatsapp.net", ms(9)],
          ["333@lid", ms(10)],
        ] as [string, number][]
      ).sort(([a], [b]) => a.localeCompare(b)),
    );
    // No message, routed or not, and no text anywhere.
    expect(events.filter((e) => e.ev === "message")).toStrictEqual([]);
    // Task a23a66d3: each contact with a PN and no saved name, by its PN and
    // named by its number, so a member can route it before its next message.
    // Never a group (the sync gives no subject), the account's own chat, or
    // a LID with no PN.
    expect(
      events
        .filter((e) => e.ev === "chat")
        .map((e) => [e.chat, e.name, e.group])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toStrictEqual([
      ["447700900111@s.whatsapp.net", "447700900111", false],
      ["447700900222@s.whatsapp.net", "447700900222", false],
      ["447700900444@s.whatsapp.net", "447700900444", false],
    ]);
    expect(events.map((e) => JSON.stringify(e)).join("\n")).not.toContain(
      "history secret",
    );
    // The first sync and its recent part only: never the full history.
    expect(seen.sync).toStrictEqual({
      full: false,
      types: {
        INITIAL_BOOTSTRAP: true,
        INITIAL_STATUS_V3: false,
        FULL: false,
        RECENT: true,
        PUSH_NAME: false,
        NON_BLOCKING_DATA: false,
        ON_DEMAND: false,
      },
    });
  });

  // An agent never sees a contact's own WhatsApp name
  // (docs/security-audit.md 4.8). The first sync names each chat with
  // fields of unknown meaning (displayName, name) or the contact's own
  // username; the member's saved name reaches a contact of that sync only
  // when Baileys merges it in, and then it differs from all three.
  test("of the first sync's contacts, only a name the member saved names a chat; never a group, never the contact's own name", async () => {
    const T = 1_700_000_000;
    const ANA = "447700900555@s.whatsapp.net";
    const BO = "447700900666@s.whatsapp.net";
    const CY = "447700900777@s.whatsapp.net";
    const DEE = "447700900888@s.whatsapp.net";
    const EVE = "447700900999@s.whatsapp.net";
    const ZED = "447700900321@s.whatsapp.net";
    const say = (n: number, from: string) => ({
      key: { id: `M${n}`, remoteJid: "routed@g.us", participant: from },
      messageTimestamp: T + 100 + n,
      message: { conversation: `hi ${n}` },
    });
    const sendersOf = (events: Ev[]) =>
      events.filter((e) => e.ev === "message").map((e) => [e.id, e.senderName]);
    const chatsOf = (events: Ev[]) =>
      events
        .filter((e) => e.ev === "chat")
        .map((e) => [e.chat, e.name, e.group])
        .sort(([a], [b]) => String(a).localeCompare(String(b)));
    const [history, upsert] = await Promise.all([
      run(
        {
          steps: ["history", "messages"],
          versionLatest: true,
          routes: ["routed@g.us"],
          history: {
            chats: [
              {
                id: ANA,
                conversationTimestamp: T + 1,
                displayName: "Ana WA",
                username: "ana_wa",
              },
              { id: BO, conversationTimestamp: T + 2, username: "bo_own" },
              { id: CY, conversationTimestamp: T + 3, displayName: "Cy WA" },
              { id: DEE, conversationTimestamp: T + 4, name: "Dee WA" },
              {
                id: "g1@g.us",
                conversationTimestamp: T + 5,
                name: "Group One",
              },
            ],
            contacts: [
              // Saved: the name differs from each of its chat's names.
              { id: ANA, name: "Ana Saved", username: "ana_wa" },
              // Each a name of the chat itself.
              { id: BO, name: "bo_own", username: "bo_own" },
              { id: CY, name: "Cy WA" },
              { id: DEE, name: "Dee WA" },
              // A group: never announced as a contact's chat.
              { id: "g1@g.us", name: "Group Saved" },
              // No chat in the sync: the name can only be a saved one.
              { id: EVE, name: "Eve Saved" },
            ],
            messages: [],
          },
          messages: [
            say(1, ANA),
            say(2, BO),
            say(3, CY),
            say(4, DEE),
            say(5, EVE),
          ],
        },
        { method: "qr" },
      ),
      // A contact Baileys names by its own username (a saved contact with
      // no name of the member's): no name, as for any unsaved contact.
      run(
        {
          steps: ["contacts", "messages"],
          versionLatest: true,
          routes: ["routed@g.us"],
          contacts: [
            { id: ZED, name: "zed_own", username: "zed_own" },
            { id: EVE, name: "Eve Saved", username: "eve_own" },
          ],
          messages: [say(1, ZED), say(2, EVE)],
        },
        { method: "qr" },
      ),
    ]);
    expect({
      chats: chatsOf(history.events),
      senders: sendersOf(history.events),
    }).toStrictEqual({
      // Task a23a66d3: a contact with no saved name is announced by its
      // number, never by a name of the sync's; a saved one only by its name.
      chats: [
        [ANA, "Ana Saved", false],
        [BO, "447700900666", false],
        [CY, "447700900777", false],
        [DEE, "447700900888", false],
        [EVE, "Eve Saved", false],
      ],
      senders: [
        ["M1", "Ana Saved"],
        ["M2", null],
        ["M3", null],
        ["M4", null],
        ["M5", "Eve Saved"],
      ],
    });
    expect({
      chats: chatsOf(upsert.events),
      senders: sendersOf(upsert.events),
    }).toStrictEqual({
      chats: [[EVE, "Eve Saved", false]],
      senders: [
        ["M1", null],
        ["M2", "Eve Saved"],
      ],
    });
  });
});

// Task cd526c01: a message that is not plain text was dropped with no trace.
// The content shapes are those of the pinned Baileys' WAProto.
describe("whatsapp bridge: messages that are not plain text", () => {
  const GROUP = "120363000000000001@g.us";
  const JO = "447700900456@s.whatsapp.net";
  const wrap = (wrapper: string, message: unknown) => ({
    [wrapper]: { message },
  });
  const associated = (associationType: number) => ({
    messageContextInfo: { messageAssociation: { associationType } },
  });

  type Case = {
    name: string;
    message: Record<string, unknown> | null;
    key?: Record<string, unknown>;
    // What the agent learns; null when the message gives no line.
    want: {
      kind?: WhatsAppMessageKind;
      text: string;
      fileName?: string;
    } | null;
  };
  const kind = (
    k: WhatsAppMessageKind,
    name: string,
    message: Case["message"],
    over: { text?: string; fileName?: string; key?: Case["key"] } = {},
  ): Case => ({
    name,
    message,
    key: over.key,
    want: {
      kind: k,
      text: over.text ?? "",
      ...(over.fileName ? { fileName: over.fileName } : {}),
    },
  });
  const none = (name: string, message: Case["message"]): Case => ({
    name,
    message,
    want: null,
  });
  const text = (name: string, message: Case["message"], t: string): Case => ({
    name,
    message,
    want: { text: t },
  });

  // Runs the cases as one batch of a routed group; the events by case name,
  // in the order they came.
  async function lines(cases: Case[]) {
    const { events } = await run(
      {
        steps: ["me", "messages"],
        versionLatest: true,
        routes: [GROUP],
        messages: cases.map((c, i) => ({
          key: { id: `C${i}`, remoteJid: GROUP, participant: JO, ...c.key },
          messageTimestamp: 1_700_000_000 + i,
          message: c.message,
        })),
      },
      { method: "qr" },
    );
    return events
      .filter((e) => e.ev === "message")
      .map((e) => ({ name: cases[Number(String(e.id).slice(1))].name, e }));
  }

  async function check(cases: Case[]) {
    const got = (await lines(cases)).map(({ name, e }) => ({
      name,
      text: e.text,
      ...("kind" in e ? { kind: e.kind } : {}),
      ...("fileName" in e ? { fileName: e.fileName } : {}),
      // The server takes the event as it is.
      parsed: Bun.deepEquals(parseBridgeEvent(JSON.stringify(e)), e),
    }));
    expect(got).toEqual(
      cases
        .filter((c) => c.want)
        .map((c) => ({ name: c.name, ...c.want!, parsed: true })),
    );
  }

  const KINDS: Case[] = [
    kind("photo", "a photo", { imageMessage: { mimetype: "image/jpeg" } }),
    kind(
      "photo",
      "a photo with a caption",
      { imageMessage: { caption: "the menu" } },
      { text: "the menu" },
    ),
    kind(
      "photo",
      "a disappearing photo",
      wrap("ephemeralMessage", { imageMessage: { caption: "soon gone" } }),
      { text: "soon gone" },
    ),
    // The first message of a participant carries a key next to its content.
    kind("photo", "a photo with a sender key", {
      senderKeyDistributionMessage: { groupId: GROUP },
      messageContextInfo: { deviceListMetadataVersion: 2 },
      imageMessage: {},
    }),
    kind(
      "video",
      "a video",
      { videoMessage: { caption: "look" } },
      { text: "look" },
    ),
    kind("video", "a round video", { ptvMessage: {} }),
    kind("voice note", "a voice note", { audioMessage: { ptt: true } }),
    kind("audio", "an audio file", { audioMessage: { ptt: false } }),
    kind(
      "file",
      "a document",
      { documentMessage: { fileName: "bill.pdf" } },
      { fileName: "bill.pdf" },
    ),
    kind(
      "file",
      "a document with a caption",
      wrap("documentWithCaptionMessage", {
        documentMessage: { fileName: "bill.pdf", caption: "to pay" },
      }),
      { fileName: "bill.pdf", text: "to pay" },
    ),
    kind("file", "a document with no name", {
      documentMessage: { fileName: "" },
    }),
    kind("sticker", "a sticker", { stickerMessage: {} }),
    kind(
      "sticker",
      "an animated sticker",
      wrap("lottieStickerMessage", { stickerMessage: {} }),
    ),
    kind(
      "sticker",
      "a sticker with sound",
      wrap("audioStickerMessage", { stickerMessage: {} }),
    ),
    kind("sticker", "a sticker pack", { stickerPackMessage: {} }),
    kind("contact", "a contact", { contactMessage: { displayName: "Bo" } }),
    kind("contact", "contacts", { contactsArrayMessage: { contacts: [] } }),
    kind("location", "a location", { locationMessage: {} }),
    kind("location", "a live location", { liveLocationMessage: {} }),
    kind("poll", "a poll", { pollCreationMessage: { name: "When?" } }),
    kind("poll", "a poll V2", { pollCreationMessageV2: {} }),
    kind("poll", "a poll V3", { pollCreationMessageV3: {} }),
    kind(
      "poll",
      "a poll V4",
      wrap("pollCreationMessageV4", { pollCreationMessageV3: {} }),
    ),
    kind("poll", "a poll V5", { pollCreationMessageV5: {} }),
    kind("event", "an event", { eventMessage: { name: "Lunch" } }),
    ...[
      "templateMessage",
      "buttonsMessage",
      "listMessage",
      "interactiveMessage",
      "templateButtonReplyMessage",
      "buttonsResponseMessage",
      "listResponseMessage",
      "interactiveResponseMessage",
      "productMessage",
      "orderMessage",
      "invoiceMessage",
      "groupInviteMessage",
      "sendPaymentMessage",
      "requestPaymentMessage",
      "paymentInviteMessage",
      "placeholderMessage",
      "highlyStructuredMessage",
      "richResponseMessage",
    ].map((m) => kind("other", m, { [m]: {} })),
  ];

  // The caption of a view-once message stays out: the chat log keeps lines.
  const VIEW_ONCE: Case[] = [
    ...["viewOnceMessage", "viewOnceMessageV2"].flatMap((w) => [
      kind(
        "view-once photo",
        `a photo in ${w}`,
        wrap(w, { imageMessage: { caption: "secret" } }),
      ),
      kind("view-once video", `a video in ${w}`, wrap(w, { videoMessage: {} })),
    ]),
    kind(
      "view-once voice note",
      "a voice note in viewOnceMessageV2Extension",
      wrap("viewOnceMessageV2Extension", { audioMessage: { ptt: true } }),
    ),
    kind(
      "view-once photo",
      "a disappearing view-once photo",
      wrap(
        "ephemeralMessage",
        wrap("viewOnceMessageV2", { imageMessage: { caption: "secret" } }),
      ),
    ),
    kind("view-once photo", "a photo with the flag only", {
      imageMessage: { viewOnce: true, caption: "secret" },
    }),
    kind("view-once video", "a video with the flag only", {
      videoMessage: { viewOnce: true },
    }),
    kind("view-once voice note", "a voice note with the flag only", {
      audioMessage: { ptt: true, viewOnce: true },
    }),
    kind(
      "view-once photo",
      "a photo whose key says view once",
      { imageMessage: { caption: "secret" } },
      { key: { isViewOnce: true } },
    ),
    // WhatsApp keeps the content from linked devices.
    kind("view-once message", "no content at all", null, {
      key: { isViewOnce: true },
    }),
    kind(
      "view-once message",
      "a sender key and no content",
      { senderKeyDistributionMessage: { groupId: GROUP } },
      { key: { isViewOnce: true } },
    ),
    kind(
      "view-once message",
      "an empty wrapper",
      wrap("viewOnceMessageV2", {}),
    ),
    // A business message comes inside the wrapper too, and is no view-once.
    kind(
      "other",
      "a business message in viewOnceMessage",
      wrap("viewOnceMessage", { interactiveMessage: {} }),
    ),
    kind(
      "poll",
      "a poll in viewOnceMessage",
      wrap("viewOnceMessage", { pollCreationMessage: {} }),
    ),
    text(
      "a text in viewOnceMessage",
      wrap("viewOnceMessage", { extendedTextMessage: { text: "plain" } }),
      "plain",
    ),
  ];

  test("each kind gives its line, with the caption as the text and a document's name; every kind the server knows comes from here", async () => {
    await check([...KINDS, ...VIEW_ONCE]);
    expect(
      [...new Set([...KINDS, ...VIEW_ONCE].map((c) => c.want?.kind))]
        .filter(Boolean)
        .sort(),
    ).toEqual([...WHATSAPP_MESSAGE_KINDS].sort());
  });

  test("a text stays a text with no kind, also in a wrapper Baileys does not open; a photo in one is a photo", async () => {
    await check([
      text("plain", { conversation: "hi" }, "hi"),
      text("with a link", { extendedTextMessage: { text: "x.com" } }, "x.com"),
      ...[
        "groupMentionedMessage",
        "botInvokeMessage",
        "botForwardedMessage",
      ].flatMap((w) => [
        text(
          `a text in ${w}`,
          wrap(w, { extendedTextMessage: { text: "in here" } }),
          "in here",
        ),
        kind(
          "photo",
          `a photo in a disappearing ${w}`,
          wrap("ephemeralMessage", wrap(w, { imageMessage: { caption: "c" } })),
          { text: "c" },
        ),
      ]),
    ]);
  });

  test("a reaction, a vote, a delete, an edit and the other protocol messages give no line", async () => {
    await check([
      none("a reaction", { reactionMessage: { text: "x" } }),
      none("an encrypted reaction", { encReactionMessage: {} }),
      none("a poll vote", { pollUpdateMessage: {} }),
      none("a delete", { protocolMessage: { type: 0 } }),
      none(
        "an edited caption",
        wrap("editedMessage", {
          protocolMessage: {
            type: 14,
            editedMessage: { imageMessage: { caption: "new" } },
          },
        }),
      ),
      none("an encrypted edit", { secretEncryptedMessage: {} }),
      none("a pin", { pinInChatMessage: {} }),
      none("a kept message", { keepInChatMessage: {} }),
      none("an event answer", { encEventResponseMessage: {} }),
      none("a sender key", { senderKeyDistributionMessage: {} }),
      none("not decrypted yet", null),
      none("an empty text", { conversation: "" }),
      // Each photo of an album comes as its own message.
      none("an album's header", { albumMessage: { expectedImageCount: 2 } }),
      // The run got to the end of the batch.
      text("the last one", { conversation: "end" }, "end"),
    ]);
  });

  test("a second copy or a part of another message gives no second line, inside its wrapper or not; an album's photo and an unknown relation give theirs", async () => {
    const COPIES = [3, 5, 7, 10, 11, 12, 19];
    await check(
      [0, 1, 2, ...COPIES, 99].flatMap((type) => {
        const photo = { imageMessage: { caption: `t${type}` } };
        const shapes = {
          "on the message": { ...photo, ...associated(type) },
          "outside its wrapper": {
            ...wrap("associatedChildMessage", photo),
            ...associated(type),
          },
          "inside its wrapper": wrap("associatedChildMessage", {
            ...photo,
            ...associated(type),
          }),
        };
        return Object.entries(shapes).map(([where, message]) =>
          COPIES.includes(type)
            ? none(`type ${type} ${where}`, message)
            : kind("photo", `type ${type} ${where}`, message, {
                text: `t${type}`,
              }),
        );
      }),
    );
  });

  // Part 2: the event says where the file is and holds its key, and the
  // server fetches it (media.ts). The bridge itself downloads nothing.
  describe("the file behind a message", () => {
    const KEY = Buffer.alloc(32, 0xfb).toString("base64");
    const PATH = "/v/t62.7118-24/abc?ccb=11-4&oh=01";
    const HOST = "media-sea1-1.cdn.whatsapp.net";
    // The fields WAProto gives every kind of file.
    const file = (over: Record<string, unknown> = {}) => ({
      url: `https://${HOST}/v/other?x=1`,
      directPath: PATH,
      mediaKey: { bytes: KEY },
      mimetype: "a/b; c=d",
      fileLength: { long: 12345 },
      ...over,
    });
    const media = (over: Record<string, unknown> = {}) => ({
      type: "image",
      key: KEY,
      path: PATH,
      host: HOST,
      mediaType: "a/b; c=d",
      size: 12345,
      ...over,
    });
    async function checkMedia(
      cases: [
        name: string,
        message: Record<string, unknown>,
        want: Record<string, unknown> | null,
        key?: Record<string, unknown>,
      ][],
    ) {
      const got = await lines(
        cases.map(([name, message, , key]) => ({
          name,
          message,
          key,
          want: null,
        })),
      );
      expect(
        got.map(({ name, e }) => ({
          name,
          media: e.media ?? null,
          // The server takes the event as it is, the file too.
          parsed: Bun.deepEquals(parseBridgeEvent(JSON.stringify(e)), e),
        })),
      ).toEqual(
        cases.map(([name, , want]) => ({ name, media: want, parsed: true })),
      );
    }

    test("a photo, a video, a sound and a document say where their file is, in a wrapper too", async () => {
      await checkMedia([
        ["photo", { imageMessage: file() }, media()],
        ["video", { videoMessage: file() }, media({ type: "video" })],
        ["round video", { ptvMessage: file() }, media({ type: "video" })],
        [
          "voice note",
          { audioMessage: file({ ptt: true }) },
          media({ type: "audio" }),
        ],
        ["audio", { audioMessage: file() }, media({ type: "audio" })],
        [
          "document",
          { documentMessage: file({ fileName: "bill.pdf" }) },
          media({ type: "document" }),
        ],
        [
          "captioned document that disappears",
          wrap(
            "ephemeralMessage",
            wrap("documentWithCaptionMessage", { documentMessage: file() }),
          ),
          media({ type: "document" }),
        ],
        [
          "photo of an album",
          wrap("associatedChildMessage", { imageMessage: file() }),
          media(),
        ],
      ]);
    });

    test("the url stands in for a missing path; what the sender left out is null or empty", async () => {
      await checkMedia([
        [
          "no path",
          { imageMessage: file({ directPath: null }) },
          media({ path: "/v/other?x=1" }),
        ],
        [
          "no url",
          { imageMessage: file({ url: null }) },
          media({ host: null }),
        ],
        [
          "a url that is none",
          { imageMessage: file({ url: "nope" }) },
          media({ host: null }),
        ],
        [
          "no size",
          { imageMessage: file({ fileLength: null }) },
          media({ size: null }),
        ],
        [
          "a size that is a number",
          { imageMessage: file({ fileLength: 7 }) },
          media({ size: 7 }),
        ],
        [
          "no media type",
          { imageMessage: file({ mimetype: null }) },
          media({ mediaType: "" }),
        ],
      ]);
    });

    test("there is none on a view-once message in any form, on a sticker, or with no key or no place", async () => {
      await checkMedia([
        ...["viewOnceMessage", "viewOnceMessageV2"].map(
          (w): [string, Record<string, unknown>, null] => [
            `photo in ${w}`,
            wrap(w, { imageMessage: file() }),
            null,
          ],
        ),
        [
          "voice note in viewOnceMessageV2Extension",
          wrap("viewOnceMessageV2Extension", {
            audioMessage: file({ ptt: true }),
          }),
          null,
        ],
        ["photo's flag", { imageMessage: file({ viewOnce: true }) }, null],
        ["audio's flag", { audioMessage: file({ viewOnce: true }) }, null],
        [
          "the key's flag",
          { videoMessage: file() },
          null,
          { isViewOnce: true },
        ],
        ["sticker", { stickerMessage: file() }, null],
        ["no key", { imageMessage: file({ mediaKey: null }) }, null],
        [
          "an empty key",
          { imageMessage: file({ mediaKey: { bytes: "" } }) },
          null,
        ],
        [
          "no path and no url",
          { imageMessage: file({ directPath: "", url: "" }) },
          null,
        ],
        ["the last one, a photo", { imageMessage: file() }, media()],
      ]);
    });
  });

  // A group that waits for a mention, or for an answer to the agent, hangs
  // on these two fields (inbound.ts).
  test("the mention and the quote come from the message that gave the kind, wrapped or not", async () => {
    const contextInfo = {
      stanzaId: "QUOTED",
      mentionedJid: ["999@lid"],
    };
    const cases = [
      { conversation: "no context" },
      { extendedTextMessage: { text: "@me", contextInfo } },
      { imageMessage: { caption: "@me look", contextInfo } },
      { audioMessage: { ptt: true, contextInfo } },
      wrap("documentWithCaptionMessage", {
        documentMessage: { fileName: "a.pdf", contextInfo },
      }),
      { locationMessage: { contextInfo } },
      wrap("lottieStickerMessage", { stickerMessage: { contextInfo } }),
      wrap("pollCreationMessageV4", { pollCreationMessage: { contextInfo } }),
      wrap("viewOnceMessageV2", { imageMessage: { contextInfo } }),
      wrap("groupMentionedMessage", {
        extendedTextMessage: { text: "@me", contextInfo },
      }),
      { interactiveMessage: { contextInfo } },
    ].map((message, i) => ({
      name: `${i} ${JSON.stringify(message).slice(0, 60)}`,
      message,
      want: null,
    }));
    expect(
      (await lines(cases)).map(({ name, e }) => ({
        name,
        mentionsMe: e.mentionsMe,
        quotedId: e.quotedId,
      })),
    ).toEqual(
      cases.map(({ name }, i) => ({
        name,
        mentionsMe: i > 0,
        quotedId: i > 0 ? "QUOTED" : null,
      })),
    );
  });
});

// A message that Baileys could not decrypt comes as a stub (task 436bd135).
describe("whatsapp bridge: messages that could not be decrypted", () => {
  const PN = "447700900222@s.whatsapp.net";
  const ABSENT = "Message absent from node";
  let ids = 0;
  const stub = (
    remoteJid: string,
    params: string[] | undefined,
    more: Record<string, unknown> = {},
  ) => ({
    key: {
      id: `3EB0${++ids}`,
      remoteJid,
      ...(remoteJid.endsWith("@g.us") ? { participant: PN } : {}),
    },
    messageTimestamp: 1_700_000_000,
    pushName: "Secret Name",
    messageStubType: 2,
    messageStubParameters: params,
    ...more,
  });
  const inGroup = (text: string, more?: Record<string, unknown>) =>
    stub("120363000000000001@g.us", [text], more);
  const direct = (text: string, more?: Record<string, unknown>) =>
    stub(PN, [text], more);

  // Each line as the numbers in it: the messages, then how many of them are in
  // groups. An id or an address in a line is one more number.
  async function failures(scenario: Partial<Scenario>) {
    const { events, endedByItself } = await run(
      {
        steps: ["messages"],
        versionLatest: true,
        routes: ["120363000000000001@g.us"],
        ...scenario,
      },
      { method: "qr" },
    );
    const logs = events
      .filter((e) => e.ev === "log")
      .map((e) => String(e.text));
    // The first line is the WA Web version; a close has its own.
    const lines = logs.slice(1).filter((t) => !t.includes("QR refs attempts"));
    return {
      lines,
      counts: lines
        .map((t) => (t.match(/\d+/g) ?? []).map(Number))
        .map(([n, groups = 0, ...rest]) => [n, groups, ...rest])
        .sort(([a], [b]) => a - b),
      messages: events.filter((e) => e.ev === "message").map((e) => e.text),
      endedByItself,
    };
  }

  // Another count for each reason, so that a message in the wrong line shows.
  test("each reason gives one line with its messages and how many are in groups, in a routed chat or not, and no id, address or name", async () => {
    const { lines, counts, messages } = await failures({
      messages: [
        // No reason.
        stub(PN, undefined),
        // Not given to this device yet. Baileys can put the id of its request
        // to the phone beside it.
        direct(ABSENT),
        stub("120363000000000002@g.us", [ABSENT, "3EB0A1B2C3D4E5"]),
        // The key does not match.
        direct("Bad MAC"),
        direct("BadMac"),
        inGroup("authentication failed"),
        // Never given to a linked device.
        stub(PN, [ABSENT, "sender_drop"]),
        stub("120363000000000001@g.us", [ABSENT, "sender_drop"]),
        stub("120363000000000002@g.us", [ABSENT, "sender_drop"]),
        stub("555@lid", [ABSENT, "hosted"]),
        // A text this file does not know, with an address.
        direct("untrusted identity key for 447700900222.0"),
        direct("untrusted identity key for 555.4"),
        direct("untrusted identity key for 7.12"),
        direct("untrusted identity key for 100000000000001.3"),
        inGroup("untrusted identity key for 81.99"),
        // No key for the sender, as both releases and their libsignal say it.
        direct("no session for 447700900222.0"),
        direct("SessionNotFound(555.4)"),
        direct("No session record"),
        direct("No matching sessions found for message"),
        inGroup("no sender key record for 120363000000000001@g.us::555::4"),
        inGroup("sender key state missing"),
        inGroup("No SenderKeyRecord found for decryption"),
        inGroup("No session found to decrypt message"),
      ],
    });
    expect(counts).toEqual([
      [1, 0],
      [2, 1],
      [3, 1],
      [4, 2],
      [5, 1],
      [8, 4],
    ]);
    expect(new Set(lines).size).toBe(6);
    for (const line of lines) expect(line).not.toMatch(/@|3EB0|Secret/);
    expect(messages).toEqual([]);
  });

  // Baileys gives the stub again when a retry fails, also with another reason.
  test("a message that fails again counts once, under its first reason", async () => {
    const first = inGroup("No session record");
    const { counts } = await failures({
      messages: [
        first,
        first,
        { ...first, messageStubParameters: ["Bad MAC"] },
        inGroup("No session record"),
      ],
    });
    expect(counts).toEqual([[2, 2]]);
  });

  // In a group, the key and the message are two parts, and one can fail alone.
  test("a stub with content gives its message and no line; with a sender key alone it gives a line", async () => {
    const { counts, messages } = await failures({
      messages: [
        inGroup("Bad MAC", { message: { conversation: "it is here" } }),
        inGroup("Bad MAC", { message: { senderKeyDistributionMessage: {} } }),
        inGroup("Bad MAC", {
          message: {
            senderKeyDistributionMessage: {},
            messageContextInfo: {},
            conversation: null,
          },
        }),
      ],
    });
    expect(messages).toEqual(["it is here"]);
    expect(counts).toEqual([[2, 2]]);
  });

  // Baileys names a second delivery "Key used already" in a direct chat only.
  test("a second delivery, a sync message of the phone, a status, a channel and another stub give no line", async () => {
    const { counts } = await failures({
      messages: [
        inGroup("duplicate message, chain 12 index 7"),
        inGroup("DuplicatedMessage(12, 7)"),
        inGroup("Received message with old counter: 12, 7"),
        direct("Key used already or never filled"),
        direct("Bad MAC", { category: "peer" }),
        stub("status@broadcast", ["Bad MAC"]),
        stub("120363000000000003@newsletter", ["Bad MAC"]),
        inGroup("447700900222@s.whatsapp.net", { messageStubType: 27 }),
        // The run got to the end of the batch.
        direct("Bad MAC"),
      ],
    });
    expect(counts).toEqual([[1, 0]]);
  });

  test("failures that go on give a line at the end of each window, and a close writes what waits", async () => {
    const messages = Array.from({ length: 5 }, () => inGroup("Bad MAC"));
    const steps = messages.map(() => "nextMessage");
    const [short, long, closed] = await Promise.all([
      // The window is 30 ms here and a failure comes every 20 ms.
      failures({ steps, messages, shortTimers: true }),
      failures({ steps, messages }),
      failures({ steps: ["messages", "close"], messages, untilExit: true }),
    ]);
    expect(short.counts.length).toBeGreaterThan(1);
    // Each message is in one line only.
    expect(short.counts.reduce((sum, [n]) => sum + n, 0)).toBe(5);
    expect(long.counts).toEqual([[5, 5]]);
    expect(closed.counts).toEqual([[5, 5]]);
    expect(closed.endedByItself).toBe(true);
  });
});
