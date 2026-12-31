import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  truncateSync,
  appendFileSync,
  renameSync,
} from "fs";
import { join } from "path";
import * as crypto from "crypto";
import * as fs from "fs";
import {
  blockAtomicFileReplacement,
  removeStateDir,
  assertTestStatePath,
} from "./test-support/temp-state.ts";
import {
  makeLogUnreadable,
  withTokenLogFault,
} from "./test-support/token-log-faults.ts";
import { STATE_ROOT } from "./config.ts";
import { deleteUserById, getUserById } from "./users.ts";
import { seedUserRecord } from "./test-support/user-record.ts";
import {
  API_TOKEN_LAST_USED_PERSIST_INTERVAL_MS,
  API_TOKEN_REFUSAL_NOTICE_GAP_MS,
  ApiTokenOwnerGoneError,
  API_TOKEN_LOG_DIR,
  apiTokenHeardFrom,
  apiTokenRefusalCase,
  apiTokenWroteTo,
  type ApiTokenInboxAgent,
  claimApiTokenRefusalNotice,
  loadApiTokens,
  sendApiTokenMessage,
  _testResetApiTokens,
  drainApiTokenInbox,
  enqueueApiTokenInboxMessage,
  listApiTokens,
  mintApiToken,
  resolveApiToken,
  revokeApiToken,
  revokeApiTokensOfUser,
  setApiTokenStreamSinks,
  writableApiTokens,
} from "./api-tokens.ts";
import { beginMemberRemoval } from "./member-removal.ts";
import * as redaction from "./log-redaction.ts";
import type { ApiTokenLogEntry } from "../shared/contract-shapes.ts";

const file = join(STATE_ROOT, "api-tokens.json");

// A token is minted only for a member with a record (task 1c27b906).
let unseed: (() => void)[] = [];
beforeEach(() => {
  unseed = [seedUserRecord("u1"), seedUserRecord("u2")];
  _testResetApiTokens();
  removeStateDir(API_TOKEN_LOG_DIR);
  for (const name of readdirSync(STATE_ROOT, { encoding: "utf-8" })) {
    if (
      name === "api-tokens.json" ||
      name.startsWith("api-tokens.json.corrupt-")
    ) {
      removeStateDir(join(STATE_ROOT, name));
    }
  }
});
afterEach(() => {
  for (const remove of unseed.splice(0)) remove();
  _testResetApiTokens();
  setApiTokenStreamSinks({ logEntry: () => {}, revoked: () => {} });
});

describe("personal API token persistence", () => {
  it("persists only a hash and returns the raw token once", async () => {
    const minted = await mintApiToken({
      userId: "u1",
      name: "Laptop",
      expiresInDays: null,
      now: 1_000,
    });
    expect(minted.apiToken.expiresAt).toBeNull();
    expect(minted.token).toStartWith("isomux_pat_");
    expect(minted.apiToken.lastUsedAt).toBeNull();
    const disk = readFileSync(file, "utf-8");
    expect(disk).not.toContain(minted.token);
    expect(disk).toContain("tokenHash");
    expect(statSync(file).mode & 0o777).toBe(0o600);

    _testResetApiTokens();
    // A never-expiring token stays valid arbitrarily far in the future.
    expect(resolveApiToken(minted.token, 4_000_000_000_000)).toEqual({
      id: minted.apiToken.id,
      userId: "u1",
      name: "Laptop",
    });
    expect(listApiTokens("u1")).toHaveLength(1);
  });

  it("rejects expired, revoked, invalid, and leaked-prefix values", async () => {
    const minted = await mintApiToken({
      userId: "u1",
      name: "Short",
      expiresInDays: 30,
      now: 1_000,
    });
    expect(resolveApiToken("garbage", 2_000)).toBeNull();
    expect(resolveApiToken(minted.apiToken.tokenPrefix, 2_000)).toBeNull();
    expect(
      resolveApiToken(minted.token, minted.apiToken.expiresAt!),
    ).toBeNull();
    expect(await revokeApiToken("other", minted.apiToken.id)).toBe(false);
    expect(await revokeApiToken("u1", minted.apiToken.id)).toBe(true);
    expect(resolveApiToken(minted.token, 2_000)).toBeNull();
    expect(existsSync(file)).toBe(true);
  });

  it("keeps a token's limits across a reload, and drops a record whose limits are not valid", async () => {
    // Task 23339bea: limits are fixed at mint. A token minted without them
    // (every token from before limits existed) keeps full access.
    const limited = await mintApiToken({
      userId: "u1",
      name: "Reader",
      expiresInDays: null,
      limits: { areas: { tasks: "read", agents: "write" } },
    });
    const full = await mintApiToken({
      userId: "u1",
      name: "Full",
      expiresInDays: null,
    });
    expect(limited.apiToken.limits).toEqual({
      areas: { tasks: "read", agents: "write" },
    });
    expect("limits" in full.apiToken).toBe(false);

    _testResetApiTokens();
    expect(resolveApiToken(limited.token)?.limits).toEqual({
      areas: { tasks: "read", agents: "write" },
    });
    const fullResolved = resolveApiToken(full.token);
    expect(fullResolved?.id).toBe(full.apiToken.id);
    expect(fullResolved && "limits" in fullResolved).toBe(false);
    expect(
      listApiTokens("u1").find((t) => t.id === limited.apiToken.id)?.limits,
    ).toEqual({ areas: { tasks: "read", agents: "write" } });

    // A hand-edited limits value the mint would refuse: the record must not
    // authenticate, least of all as full access.
    const stored = JSON.parse(readFileSync(file, "utf-8"));
    stored[limited.apiToken.id].limits = { areas: { tasks: "admin" } };
    writeFileSync(file, JSON.stringify(stored));
    _testResetApiTokens();
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(resolveApiToken(limited.token)).toBeNull();
      expect(listApiTokens("u1").map((t) => t.id)).toEqual([full.apiToken.id]);
      expect(resolveApiToken(full.token)?.id).toBe(full.apiToken.id);
    } finally {
      error.mockRestore();
    }
  });

  it("coalesces approximate last-authenticated persistence to once per minute", async () => {
    const minted = await mintApiToken({
      userId: "u1",
      name: "Poller",
      expiresInDays: 30,
      now: 1_000,
    });
    expect(resolveApiToken(minted.token, 100_000)).not.toBeNull();
    const firstDisk = readFileSync(file, "utf-8");
    expect(firstDisk).toContain('"lastUsedAt": 100000');
    expect(resolveApiToken(minted.token, 101_000)).not.toBeNull();
    expect(readFileSync(file, "utf-8")).toBe(firstDisk);
    expect(
      resolveApiToken(
        minted.token,
        100_000 + API_TOKEN_LAST_USED_PERSIST_INTERVAL_MS,
      ),
    ).not.toBeNull();
    expect(readFileSync(file, "utf-8")).toContain('"lastUsedAt": 160000');
  });

  it("quarantines a corrupt store and reports invalid record ids", async () => {
    writeFileSync(file, "{broken", { mode: 0o600 });
    expect(listApiTokens("u1")).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(
      readdirSync(STATE_ROOT).some((name) =>
        name.startsWith("api-tokens.json.corrupt-"),
      ),
    ).toBe(true);
    await mintApiToken({
      userId: "u1",
      name: "After quarantine",
      expiresInDays: 30,
    });
    expect(existsSync(file)).toBe(true);

    // A record that lacks its hash is dropped; a valid one beside it stays.
    const kept = await mintApiToken({
      userId: "u1",
      name: "Valid",
      expiresInDays: 30,
    });
    const stored = JSON.parse(readFileSync(file, "utf-8"));
    const damagedId = "0123456789abcdef";
    const { tokenHash: _hash, ...noHash } = stored[kept.apiToken.id];
    stored[damagedId] = { ...noHash, id: damagedId, name: "Damaged" };
    writeFileSync(file, JSON.stringify(stored));
    _testResetApiTokens();
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(listApiTokens("u1").map((t) => t.id)).not.toContain(damagedId);
      expect(listApiTokens("u1").map((t) => t.id)).toContain(kept.apiToken.id);
      expect(error).toHaveBeenCalledWith(expect.any(String), damagedId);
    } finally {
      error.mockRestore();
    }
  });

  it("isolates a malformed inbox without revoking the credential", async () => {
    const minted = await mintApiToken({
      userId: "u1",
      name: "Durable",
      expiresInDays: null,
      now: 1_000,
    });
    const stored = JSON.parse(readFileSync(file, "utf-8"));
    stored[minted.apiToken.id].inbox = { garbage: true };
    stored[minted.apiToken.id].lastDrainedAt = "yesterday";
    writeFileSync(file, JSON.stringify(stored));
    _testResetApiTokens();
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(resolveApiToken(minted.token, 2_000)?.id).toBe(minted.apiToken.id);
      expect(await drainApiTokenInbox(minted.apiToken.id, 3_000)).toEqual({
        entries: [],
        previouslyDrainedAt: null,
        drainedAt: 3_000,
        firstSequence: 0,
        latestSequence: 0,
      });
      expect(error).toHaveBeenCalledWith(
        expect.any(String),
        minted.apiToken.id,
      );
    } finally {
      error.mockRestore();
    }
  });

  it("a replies-only token hears an agent once it writes, across a reload, and a bad set grants nothing the log does not show", async () => {
    // Task 23339bea, slice 3: the agents a replies-only token may answer.
    const minted = await mintApiToken({
      userId: "u1",
      name: "Replies",
      expiresInDays: null,
      limits: { repliesOnly: true },
    });
    const id = minted.apiToken.id;
    expect(apiTokenHeardFrom(id, "a1")).toBe(false);

    // The token's own send to an agent does not count.
    const sent = await sendApiTokenMessage(
      id,
      {
        targetAgentId: "a2",
        targetAgentName: "Second",
        targetRoomName: "Lab",
        text: "request",
      },
      async () => ({ ok: true }),
    );
    expect(sent.ok).toBe(true);
    expect(apiTokenHeardFrom(id, "a2")).toBe(false);

    const reply = await enqueueApiTokenInboxMessage({
      tokenId: id,
      text: "result",
      senderAgentId: "a1",
      sender: () => ({ userId: "u1", name: "Worker", roomName: "Lab" }),
    });
    expect(reply.ok).toBe(true);
    expect(apiTokenHeardFrom(id, "a1")).toBe(true);
    expect(apiTokenHeardFrom(id, "a2")).toBe(false);
    expect(apiTokenHeardFrom("no-such-token", "a1")).toBe(false);
    // The set is the server's own: it is not on the wire.
    const listed = listApiTokens("u1").find((t) => t.id === id);
    expect(listed && "repliedAgentIds" in listed).toBe(false);

    _testResetApiTokens();
    expect(apiTokenHeardFrom(id, "a1")).toBe(true);

    // A hand-edited set that is not a list of ids: the token still loads, and
    // the set grants nothing. The log shows that a1 wrote (task 7a7558ed), and
    // that the token wrote to a2, which grants nothing.
    for (const bad of ["a3", ["a3", 7], { a3: true }]) {
      const stored = JSON.parse(readFileSync(file, "utf-8"));
      stored[id].repliedAgentIds = bad;
      writeFileSync(file, JSON.stringify(stored));
      _testResetApiTokens();
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      try {
        loadApiTokens();
        // Saved at once: a log pruned later takes no right away.
        const saved = JSON.parse(readFileSync(file, "utf-8"))[id];
        expect(saved.repliedAgentIds).toEqual(["a1"]);
        expect(resolveApiToken(minted.token)?.id).toBe(id);
        const heard = ["a1", "a2", "a3"].filter((agentId) =>
          apiTokenHeardFrom(id, agentId),
        );
        expect({ bad, heard }).toEqual({ bad, heard: ["a1"] });
      } finally {
        warn.mockRestore();
        error.mockRestore();
      }
    }
  });

  it("fails closed for wrong-owner, expired, and revoked inbox targets", async () => {
    const minted = await mintApiToken({
      userId: "u1",
      name: "Short",
      expiresInDays: 30,
      now: 1_000,
    });
    const input = (userId: string) => ({
      tokenId: minted.apiToken.id,
      text: "hello",
      senderAgentId: "a1",
      sender: () => ({ userId, name: "Worker", roomName: "Lab" }),
    });
    // Positive control: the owner, live and unrevoked, gets through.
    const owner = await enqueueApiTokenInboxMessage({
      ...input("u1"),
      now: 2_000,
    });
    expect(owner.ok).toBe(true);
    expect(
      await enqueueApiTokenInboxMessage({ ...input("u2"), now: 2_000 }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(
      await enqueueApiTokenInboxMessage({
        ...input("u1"),
        now: minted.apiToken.expiresAt!,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(await revokeApiToken("u1", minted.apiToken.id)).toBe(true);
    expect(
      await enqueueApiTokenInboxMessage({ ...input("u1"), now: 2_000 }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

// Test values in shapes the shared agent-log scan catches: a provider prefix
// and a KEY=value assignment.
const PROVIDER_SECRET = "sk-ant-api03-" + "A1b2C3d4".repeat(4);
const ASSIGNED_SECRET = "Q9w8E7r6".repeat(3);
const SECRET_TEXT = `use ${PROVIDER_SECRET} and API_KEY=${ASSIGNED_SECRET}`;
// What an agent log stores for the same text: the token log must match it.
const maskedText = (text: string) => redaction.redactLogEntry({ text }).text;

describe("API token log secret masking", () => {
  it("masks both directions on disk, in the drain and in the live stream, like agent logs", async () => {
    const streamed: ApiTokenLogEntry[] = [];
    setApiTokenStreamSinks({
      logEntry: (_tokenId, entry) => streamed.push(entry),
      revoked: () => {},
    });
    const { apiToken } = await mint();
    const target = {
      targetAgentId: "a2",
      targetAgentName: "Second",
      targetRoomName: "Lab",
      text: SECRET_TEXT,
    };
    const sent = await sendApiTokenMessage(apiToken.id, target, async () => ({
      ok: true,
    }));
    expect(sent.ok).toBe(true);
    await inboxMessage(apiToken.id, SECRET_TEXT);

    const expected = maskedText(SECRET_TEXT);
    expect(expected).not.toContain(PROVIDER_SECRET);
    expect(expected).not.toContain(ASSIGNED_SECRET);
    const disk = readFileSync(pathFor(apiToken.id), "utf8");
    expect(disk).not.toContain(PROVIDER_SECRET);
    expect(disk).not.toContain(ASSIGNED_SECRET);
    const drained = (await readInbox(apiToken.id)).entries;
    expect(drained.map((e) => [e.direction, e.text])).toEqual([
      ["to_agent", expected],
      ["from_agent", expected],
    ]);
    expect(streamed).toEqual(drained);
    // The caller's own copy, which the office sends to the agent, keeps the
    // full text.
    expect(target.text).toBe(SECRET_TEXT);
  });

  it("masks a retained inbox when it migrates into the log", async () => {
    const { apiToken } = await mint();
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored[apiToken.id].inbox = [
      {
        sequence: 1,
        id: "0123456789abcdef",
        sentAt: 1_000,
        text: SECRET_TEXT,
        senderAgentId: "a1",
        senderAgentName: "Worker",
        senderRoomName: "Lab",
      },
    ];
    writeFileSync(file, JSON.stringify(stored));
    _testResetApiTokens();
    loadApiTokens();
    const disk = readFileSync(pathFor(apiToken.id), "utf8");
    expect(disk).not.toContain(PROVIDER_SECRET);
    expect((await readInbox(apiToken.id)).entries.map((e) => e.text)).toEqual([
      maskedText(SECRET_TEXT),
    ]);
  });

  it("stores the original entry when the scan fails, as agent logs do", async () => {
    const { apiToken } = await mint();
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const scan = spyOn(redaction, "redactLogEntry").mockImplementation(() => {
      throw new Error("scan failed");
    });
    let reports: unknown[][];
    try {
      expect((await inboxMessage(apiToken.id, SECRET_TEXT)).ok).toBe(true);
      expect(scan).toHaveBeenCalled();
      reports = [...errors.mock.calls];
    } finally {
      scan.mockRestore();
      errors.mockRestore();
    }
    expect((await readInbox(apiToken.id)).entries.map((e) => e.text)).toEqual([
      SECRET_TEXT,
    ]);
    // The failure report carries no payload.
    expect(reports).not.toHaveLength(0);
    for (const call of reports)
      expect(JSON.stringify(call)).not.toContain(PROVIDER_SECRET);
  });
});

async function inboxMessage(tokenId: string, text: string) {
  return enqueueApiTokenInboxMessage({
    tokenId,
    text,
    senderAgentId: "a1",
    sender: () => ({ userId: "u1", name: "Worker", roomName: "Lab" }),
  });
}
async function readInbox(tokenId: string, after = 0) {
  const result = await drainApiTokenInbox(tokenId, undefined, after);
  if (!result) throw new Error("Expected live inbox");
  return result;
}

const mint = () =>
  mintApiToken({ userId: "u1", name: "Log", expiresInDays: null });
const pathFor = (id: string) => join(API_TOKEN_LOG_DIR, `${id}.jsonl`);

describe("API token conversation log", () => {
  it("keeps both directions in order and correlates sends across reload", async () => {
    const { apiToken } = await mint();
    const sent = await sendApiTokenMessage(
      apiToken.id,
      {
        targetAgentId: "a2",
        targetAgentName: "Second",
        targetRoomName: "Lab",
        text: "request",
      },
      async () => ({ ok: true }),
    );
    expect(sent.ok).toBe(true);
    if (!sent.ok) throw new Error("send failed");
    // The send tells its caller when the office took the message, and it is
    // the same instant the log keeps: a client outside the office pairs its
    // own send with the reply's time without reading the log first.
    expect(typeof sent.sentAt).toBe("number");
    await inboxMessage(apiToken.id, "reply");
    const initial = await readInbox(apiToken.id);
    expect(initial.entries).toMatchObject([
      {
        direction: "to_agent",
        id: sent.messageId,
        sentAt: sent.sentAt,
        sequence: 1,
        targetAgentId: "a2",
        targetAgentName: "Second",
        targetRoomName: "Lab",
        text: "request",
      },
      {
        direction: "from_agent",
        sequence: 2,
        senderAgentId: "a1",
        text: "reply",
      },
    ]);
    _testResetApiTokens();
    expect((await readInbox(apiToken.id)).entries).toEqual(initial.entries);
    expect(
      (await readInbox(apiToken.id, 1)).entries.map((e) => e.sequence),
    ).toEqual([2]);
    expect((await readInbox(apiToken.id, 2)).entries).toEqual([]);
    expect(await readInbox(apiToken.id, 999)).toMatchObject({
      entries: [],
      firstSequence: 1,
      latestSequence: 2,
    });
    expect((await readInbox(apiToken.id)).entries).toEqual(initial.entries);
  });

  it("pages at 500 without limiting storage; first and latest describe the entire log", async () => {
    const { apiToken } = await mint();
    expect(await readInbox(apiToken.id)).toMatchObject({
      entries: [],
      firstSequence: 0,
      latestSequence: 0,
    });
    for (let i = 0; i < 501; i++) await inboxMessage(apiToken.id, `entry ${i}`);
    const first = await readInbox(apiToken.id);
    expect(first.entries).toHaveLength(500);
    expect(first.firstSequence).toBe(1);
    expect(first.latestSequence).toBe(501);
    const second = await readInbox(apiToken.id, 500);
    expect(second.entries.map((e) => e.sequence)).toEqual([501]);
    expect(second.firstSequence).toBe(1);
    expect(second.latestSequence).toBe(501);
    expect(
      (await readInbox(apiToken.id, 499)).entries.map((e) => e.sequence),
    ).toEqual([500, 501]);
  });

  it("appends to the same inode and keeps messages out of the token record", async () => {
    const { apiToken } = await mint();
    await inboxMessage(apiToken.id, "one");
    const path = pathFor(apiToken.id);
    const inode = statSync(path).ino;
    const before = readFileSync(path, "utf8");
    await inboxMessage(apiToken.id, "two");
    expect(statSync(path).ino).toBe(inode);
    expect(readFileSync(path, "utf8")).toStartWith(before);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(file, "utf8"))[apiToken.id];
    expect(stored).not.toHaveProperty("inbox");
    expect(stored.lastSequence).toBe(2);
  });

  for (const legacy of [false, true]) {
    it(`migrates ${legacy ? "unsequenced" : "interim retained"} inbox once, including partial migration`, async () => {
      const { apiToken, token } = await mint();
      await inboxMessage(apiToken.id, "one");
      await inboxMessage(apiToken.id, "two");
      const entries = (await readInbox(apiToken.id)).entries;
      const stored = JSON.parse(readFileSync(file, "utf8"));
      stored[apiToken.id].inbox = entries.map(
        ({ direction: _direction, ...entry }) => entry,
      );
      stored[apiToken.id].ackMode = true;
      stored[apiToken.id].ackThrough = 900;
      if (legacy) {
        delete stored[apiToken.id].lastSequence;
        for (const entry of stored[apiToken.id].inbox) delete entry.sequence;
      }
      writeFileSync(file, JSON.stringify(stored));
      writeFileSync(pathFor(apiToken.id), JSON.stringify(entries[0]) + "\n");
      _testResetApiTokens();
      expect(resolveApiToken(token)?.id).toBe(apiToken.id);
      const first = await readInbox(apiToken.id);
      expect(first.entries.map((e) => [e.sequence, e.text])).toEqual([
        [1, "one"],
        [2, "two"],
      ]);
      expect(first.entries.every((e) => e.direction === "from_agent")).toBe(
        true,
      );
      _testResetApiTokens();
      expect((await readInbox(apiToken.id)).entries).toEqual(first.entries);
      const disk = JSON.parse(readFileSync(file, "utf8"))[apiToken.id];
      for (const key of ["inbox", "ackMode", "ackThrough"])
        expect(disk).not.toHaveProperty(key);
    });
  }

  it("recovers an appended line after a stale counter and preserves an ahead counter", async () => {
    const { apiToken } = await mint();
    const stale = readFileSync(file, "utf8");
    await inboxMessage(apiToken.id, "durable line");
    writeFileSync(file, stale);
    _testResetApiTokens();
    await inboxMessage(apiToken.id, "after crash");
    expect(
      (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
    ).toEqual([1, 2]);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    stored[apiToken.id].lastSequence = 10;
    writeFileSync(file, JSON.stringify(stored));
    _testResetApiTokens();
    await inboxMessage(apiToken.id, "after reserved counter");
    expect(
      (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
    ).toEqual([1, 2, 11]);
  });

  it("reads a pruned file as empty and starts the next file above the preserved counter", async () => {
    const { apiToken } = await mint();
    for (let i = 0; i < 3; i++) await inboxMessage(apiToken.id, "old");
    assertTestStatePath(pathFor(apiToken.id));
    rmSync(pathFor(apiToken.id)); // the storage-prune tests exercise the owner path
    expect(await readInbox(apiToken.id, 0)).toMatchObject({
      entries: [],
      firstSequence: 3,
      latestSequence: 3,
    });
    _testResetApiTokens();
    await inboxMessage(apiToken.id, "new");
    expect(await readInbox(apiToken.id, 0)).toMatchObject({
      firstSequence: 4,
      latestSequence: 4,
    });
    expect(
      (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
    ).toEqual([4]);
  });

  it("retains a revoked token log and keeps it separate from later credentials", async () => {
    const { apiToken } = await mint();
    await inboxMessage(apiToken.id, "retained");
    const bytes = readFileSync(pathFor(apiToken.id), "utf8");
    await revokeApiToken("u1", apiToken.id);
    _testResetApiTokens();
    expect(await drainApiTokenInbox(apiToken.id)).toBeNull();
    const random = crypto.randomBytes;
    let collision = true;
    const spy = spyOn(crypto, "randomBytes").mockImplementation(
      (size: number) => {
        if (size === 8 && collision) {
          collision = false;
          return Buffer.from(apiToken.id, "hex");
        }
        return random(size);
      },
    );
    let next;
    try {
      next = await mint();
    } finally {
      spy.mockRestore();
    }
    expect(next.apiToken.id).not.toBe(apiToken.id);
    expect(readFileSync(pathFor(apiToken.id), "utf8")).toBe(bytes);
    expect((await readInbox(next.apiToken.id)).entries).toEqual([]);
  });

  it("rejects invalid persisted sequence counters", async () => {
    const { apiToken, token } = await mint();
    const stored = JSON.parse(readFileSync(file, "utf8"));
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const value of [null, -1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
        stored[apiToken.id].lastSequence = value;
        writeFileSync(file, JSON.stringify(stored));
        _testResetApiTokens();
        expect(resolveApiToken(token)).toBeNull();
      }
    } finally {
      error.mockRestore();
    }
  });

  it("stamps empty reads and never records a rejected send", async () => {
    const { apiToken } = await mint();
    const rejected = await sendApiTokenMessage(
      apiToken.id,
      {
        targetAgentId: "a1",
        targetAgentName: "One",
        targetRoomName: "Lab",
        text: "rejected",
      },
      async () => ({ ok: false, status: 409, code: "busy", message: "Busy" }),
    );
    expect(rejected.ok).toBe(false);
    expect(await drainApiTokenInbox(apiToken.id, 10_000)).toMatchObject({
      entries: [],
      previouslyDrainedAt: null,
      drainedAt: 10_000,
    });
    expect(await drainApiTokenInbox(apiToken.id, 20_000)).toMatchObject({
      entries: [],
      previouslyDrainedAt: 10_000,
      drainedAt: 20_000,
    });
  });
});

// Task 7a7558ed: a message counts as sent once its line is in the log, or once
// the agent has it. The answer says so whatever fails after that, so no caller
// sends it a second time.
describe("a disk that fails during a token's message", () => {
  const TARGET = {
    targetAgentId: "a2",
    targetAgentName: "Second",
    targetRoomName: "Lab",
    text: "request",
  };
  const mintRepliesOnly = () =>
    mintApiToken({
      userId: "u1",
      name: "Replies",
      expiresInDays: null,
      limits: { repliesOnly: true },
    });
  const from = (tokenId: string, senderAgentId: string, text: string) =>
    enqueueApiTokenInboxMessage({
      tokenId,
      text,
      senderAgentId,
      sender: () => ({ userId: "u1", name: "Worker", roomName: "Lab" }),
    });
  const send = (tokenId: string, accepted: string[], during = () => {}) =>
    sendApiTokenMessage(tokenId, TARGET, async () => {
      accepted.push("accepted");
      during();
      return { ok: true };
    });
  const recordPushes = () => {
    const pushed: string[] = [];
    setApiTokenStreamSinks({
      logEntry: (_tokenId, entry) => pushed.push(entry.text),
      revoked: () => {},
    });
    return pushed;
  };
  const textsOf = async (tokenId: string, after = 0) =>
    (await readInbox(tokenId, after)).entries.map((e) => e.text);
  const storedOf = (tokenId: string) =>
    JSON.parse(readFileSync(file, "utf8"))[tokenId];

  it("an agent's message whose save fails is answered as sent, and its reply right and number survive a restart", async () => {
    const pushed = recordPushes();
    const { id } = (await mintRepliesOnly()).apiToken;
    const call = await withTokenLogFault(id, "save", () =>
      from(id, "a1", "result"),
    );
    expect(call.error).toBeNull();
    expect(call.value?.ok).toBe(true);
    expect(call.reports.length).toBeGreaterThan(0);
    expect(pushed).toEqual(["result"]);
    expect(apiTokenHeardFrom(id, "a1")).toBe(true);

    // The restart reads the store from before the message.
    expect(storedOf(id)).toMatchObject({ lastSequence: 0 });
    _testResetApiTokens();
    loadApiTokens();
    expect(apiTokenHeardFrom(id, "a1")).toBe(true);
    // The repair is saved: it does not need the log a second time.
    assertTestStatePath(pathFor(id));
    rmSync(pathFor(id));
    _testResetApiTokens();
    expect(apiTokenHeardFrom(id, "a1")).toBe(true);
    await from(id, "a1", "next");
    expect((await readInbox(id)).entries.map((e) => e.sequence)).toEqual([2]);
  });

  it("the next good save keeps a reply right whose own save failed", async () => {
    const { id } = (await mintRepliesOnly()).apiToken;
    await withTokenLogFault(id, "save", () => from(id, "a1", "result"));
    await readInbox(id); // a drain saves the store
    expect(storedOf(id)).toMatchObject({
      lastSequence: 1,
      repliedAgentIds: ["a1"],
    });
  });

  for (const fault of ["append", "full"] as const) {
    it(`an agent's message that did not reach the log (${fault}) is refused, grants nothing, and arrives once on a retry`, async () => {
      const pushed = recordPushes();
      const { id } = (await mintRepliesOnly()).apiToken;
      const call = await withTokenLogFault(id, fault, () =>
        from(id, "a1", "result"),
      );
      expect(call.error).toMatchObject({ code: "ENOSPC" });
      expect(pushed).toEqual([]);
      expect(apiTokenHeardFrom(id, "a1")).toBe(false);
      _testResetApiTokens();
      expect(apiTokenHeardFrom(id, "a1")).toBe(false);

      expect((await from(id, "a1", "result")).ok).toBe(true);
      expect(await textsOf(id)).toEqual(["result"]);
      expect(pushed).toEqual(["result"]);
      expect(apiTokenHeardFrom(id, "a1")).toBe(true);
    });
  }

  it("a send whose save fails is answered as sent, with the number of its log entry", async () => {
    const pushed = recordPushes();
    const { id } = (await mint()).apiToken;
    await from(id, "a1", "earlier");
    const accepted: string[] = [];
    const call = await withTokenLogFault(id, "save", () => send(id, accepted));
    expect(call.error).toBeNull();
    expect(call.reports.length).toBeGreaterThan(0);
    expect(accepted).toHaveLength(1);
    expect(pushed).toEqual(["earlier", "request"]);
    const entry = (await readInbox(id)).entries.at(-1);
    expect(call.value).toEqual({
      ok: true,
      messageId: entry!.id,
      sentAt: entry!.sentAt,
      sequence: entry!.sequence,
    });
    expect(entry).toMatchObject({ direction: "to_agent", sequence: 2 });
  });

  for (const fault of ["append", "full"] as const)
    for (const restart of [false, true]) {
      it(`a send the log did not take (${fault}) is answered as sent, and a read from its number returns the reply${restart ? " after a restart" : ""}`, async () => {
        const pushed = recordPushes();
        const { id } = (await mint()).apiToken;
        await from(id, "a1", "earlier");
        const accepted: string[] = [];
        const call = await withTokenLogFault(id, fault, () =>
          send(id, accepted),
        );
        expect(call.error).toBeNull();
        expect(call.reports.length).toBeGreaterThan(0);
        expect(accepted).toHaveLength(1);
        expect(pushed).toEqual(["earlier"]);
        if (!call.value?.ok) throw new Error("expected an accepted send");

        if (restart) _testResetApiTokens();
        // The number of the last entry in the log: a number with no entry
        // would read as a pruned one.
        const cursor = call.value.sequence;
        expect(cursor).toBe(1);
        expect((await readInbox(id)).latestSequence).toBe(cursor);
        await from(id, "a2", "reply");
        expect(await textsOf(id, cursor)).toEqual(["reply"]);
        expect(await textsOf(id)).toEqual(["earlier", "reply"]);
      });
    }

  it("a send to a log that cannot be read is refused before the agent gets it", async () => {
    const { id } = (await mint()).apiToken;
    await from(id, "a1", "earlier");
    const accepted: string[] = [];
    const call = await withTokenLogFault(id, "unreadable", () =>
      send(id, accepted),
    );
    expect(call.error).toBeInstanceOf(Error);
    expect(accepted).toEqual([]);
    expect((await send(id, accepted)).ok).toBe(true);
    expect(accepted).toHaveLength(1);
    expect(await textsOf(id)).toEqual(["earlier", "request"]);
  });

  it("a send is answered as sent when the log cannot be read, or its target named, after the agent has it", async () => {
    const { id } = (await mint()).apiToken;
    await from(id, "a1", "earlier");
    const accepted: string[] = [];
    let readable = () => {};
    try {
      const call = await withTokenLogFault(id, "none", () =>
        send(id, accepted, () => {
          readable = makeLogUnreadable(id);
        }),
      );
      expect(call.error).toBeNull();
      expect(call.value).toMatchObject({ ok: true, sequence: 1 });
      expect(call.reports.length).toBeGreaterThan(0);
    } finally {
      readable();
    }
    const unnamed = await withTokenLogFault(id, "none", () =>
      sendApiTokenMessage(
        id,
        () => {
          throw new Error("no display");
        },
        async () => ({ ok: true }),
      ),
    );
    expect(unnamed.error).toBeNull();
    expect(unnamed.value).toMatchObject({ ok: true, sequence: 1 });
    await from(id, "a2", "reply");
    expect(await textsOf(id, 1)).toEqual(["reply"]);
  });

  it("a log whose state cannot be read right after the append still counts the message as sent, once", async () => {
    const { id } = (await mintRepliesOnly()).apiToken;
    await from(id, "a1", "first");
    const append = fs.appendFileSync;
    const stat = fs.statSync;
    let failNextStat = false;
    const appends = spyOn(fs, "appendFileSync").mockImplementation(
      (path, data, options) => {
        append(path, data, options);
        failNextStat = path === pathFor(id);
      },
    );
    const stats = spyOn(fs, "statSync").mockImplementation(((
      ...args: Parameters<typeof fs.statSync>
    ) => {
      if (failNextStat && args[0] === pathFor(id)) {
        failNextStat = false;
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }
      return stat(...args);
    }) as typeof fs.statSync);
    let call;
    try {
      call = await withTokenLogFault(id, "none", () =>
        from(id, "a4", "second"),
      );
      expect(stats).toHaveBeenCalled();
    } finally {
      stats.mockRestore();
      appends.mockRestore();
    }
    expect(call.error).toBeNull();
    expect(call.value?.ok).toBe(true);
    expect(apiTokenHeardFrom(id, "a4")).toBe(true);
    await from(id, "a1", "third");
    expect(
      (await readInbox(id)).entries.map((e) => [e.sequence, e.text]),
    ).toEqual([
      [1, "first"],
      [2, "second"],
      [3, "third"],
    ]);
  });

  it("the repair at boot adds to the saved agents, and gives a token with no writer or no limits no set", async () => {
    const { id } = (await mintRepliesOnly()).apiToken;
    const quiet = (await mintRepliesOnly()).apiToken.id;
    const full = (await mint()).apiToken.id;
    await from(id, "a1", "old");
    await send(quiet, []);
    await from(full, "a1", "to full access");
    assertTestStatePath(pathFor(id));
    rmSync(pathFor(id)); // pruned
    await withTokenLogFault(id, "save", () => from(id, "a4", "new"));
    _testResetApiTokens();
    loadApiTokens();
    expect(
      ["a1", "a2", "a4"].filter((agentId) => apiTokenHeardFrom(id, agentId)),
    ).toEqual(["a1", "a4"]);
    for (const other of [quiet, full])
      expect(storedOf(other)).not.toHaveProperty("repliedAgentIds");
  });

  for (const damage of ["a corrupt line", "a tail it cannot cut"]) {
    it(`the repair at boot takes nothing from a log with ${damage}`, async () => {
      const { id } = (await mintRepliesOnly()).apiToken;
      await from(id, "a1", "kept");
      await withTokenLogFault(id, "save", () => from(id, "a4", "new"));
      appendFileSync(
        pathFor(id),
        damage === "a corrupt line" ? "not-json\n" : '{"torn',
      );
      _testResetApiTokens();
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      const truncate = spyOn(fs, "truncateSync").mockImplementation(() => {
        throw new Error("EIO: i/o error");
      });
      try {
        loadApiTokens();
        expect(error).toHaveBeenCalled();
      } finally {
        truncate.mockRestore();
        error.mockRestore();
      }
      // The saved right stays; the one only this log shows is not taken.
      expect(
        ["a1", "a4"].filter((agentId) => apiTokenHeardFrom(id, agentId)),
      ).toEqual(["a1"]);
    });
  }
});

// Task bde06d0f: the drain reads the time when it holds the store, as every
// other call does.
// Task 4e85b97d: the agents a token wrote to may answer it, also below
// Standard. One call under each fault, and the restart after it, is the table
// of formal/api-tokens/conformance-log.test.ts; the rule on top is
// conformance-relay.test.ts.
describe("the agents that a token wrote to", () => {
  const send = (tokenId: string, targetAgentId: string, ok = true) =>
    sendApiTokenMessage(
      tokenId,
      {
        targetAgentId,
        targetAgentName: "Relay",
        targetRoomName: "Lab",
        text: "request",
      },
      async () =>
        ok
          ? { ok: true }
          : { ok: false, status: 409, code: "busy", message: "Busy" },
    );
  const reached = (tokenId: string) =>
    ["a1", "a2", "a3"].filter((agentId) => apiTokenWroteTo(tokenId, agentId));
  const edit = (
    tokenId: string,
    change: (record: Record<string, unknown>) => void,
  ) => {
    const all = JSON.parse(readFileSync(file, "utf8"));
    change(all[tokenId]);
    writeFileSync(file, JSON.stringify(all));
  };
  const reload = () => {
    _testResetApiTokens();
    loadApiTokens();
  };

  it("are kept for a token with full access too, one set per token, over a prune and a restart; a refused send adds none", async () => {
    const { id } = (await mint()).apiToken;
    const other = (await mint()).apiToken.id;
    await send(id, "a1");
    await send(id, "a1");
    expect((await send(id, "a2", false)).ok).toBe(false);
    // An agent that writes to the token is not one the token wrote to.
    await inboxMessage(id, "from a1");
    await inboxMessage(other, "from a1");
    expect([reached(id), reached(other), reached("no-such-token")]).toEqual([
      ["a1"],
      [],
      [],
    ]);
    assertTestStatePath(pathFor(id));
    rmSync(pathFor(id)); // pruned
    reload();
    expect([reached(id), reached(other)]).toEqual([["a1"], []]);
  });

  it("a send that did not reach the log keeps the right once a later save has it", async () => {
    const { id } = (await mint()).apiToken;
    const call = await withTokenLogFault(id, "full", () => send(id, "a1"));
    expect(call.value).toMatchObject({ ok: true });
    await readInbox(id); // a drain saves the store
    reload();
    expect(reached(id)).toEqual(["a1"]);
  });

  it("come from the log for a token of an older release, and a damaged set gives nothing the log does not show", async () => {
    const { id } = (await mint()).apiToken;
    await send(id, "a1");
    edit(id, (record) => delete record.wroteToAgentIds);
    reload();
    expect(reached(id)).toEqual(["a1"]);
    for (const damaged of [["a2", 7], "a2", { a2: true }]) {
      edit(id, (record) => (record.wroteToAgentIds = damaged));
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      reload();
      error.mockRestore();
      expect({ damaged, reached: reached(id) }).toEqual({
        damaged,
        reached: ["a1"],
      });
    }
    // The credential works on: the damage is not the token's end.
    expect((await send(id, "a3")).ok).toBe(true);
    expect(reached(id)).toEqual(["a1", "a3"]);
  });

  it("do not reach the browser", async () => {
    const { id } = (await mint()).apiToken;
    await send(id, "agent-off-the-wire");
    // The enabling condition: the record holds the set.
    expect(JSON.parse(readFileSync(file, "utf8"))[id]).toHaveProperty(
      "wroteToAgentIds",
    );
    expect(JSON.stringify(listApiTokens("u1"))).not.toContain(
      "agent-off-the-wire",
    );
  });
});

describe("the tokens an agent may write to, and the next step of a refusal", () => {
  const relay = (
    over: Partial<ApiTokenInboxAgent> = {},
  ): ApiTokenInboxAgent => ({
    id: "a1",
    userId: "u1",
    roomId: "r1",
    access: "office",
    privileged: false,
    name: "Relay",
    roomName: "Lab",
    ...over,
  });
  const mintFor = async (
    name: string,
    rooms?: string[],
    over: { userId?: string; now?: number; expiresInDays?: number } = {},
  ) =>
    (
      await mintApiToken({
        userId: "u1",
        name,
        expiresInDays: null,
        ...(rooms ? { limits: { rooms } } : {}),
        ...over,
      })
    ).apiToken.id;
  const reach = () => true;
  const DAY = 24 * 60 * 60 * 1000;

  it("lists the live tokens of its manager that it may write to, newest first, and no other name", async () => {
    const now = Date.now();
    const old = await mintFor("Old", ["r1"], { now: now - 9_000 });
    const fresh = await mintFor("Fresh", ["r2", "r1"], { now: now - 1_000 });
    const answered = await mintFor("Answered", undefined, { now: now - 5_000 });
    await mintFor("No room limit");
    await mintFor("Other room", ["r2"]);
    await mintFor("Other member", ["r1"], { userId: "u2" });
    await mintFor("Expired", ["r1"], {
      now: now - 31 * DAY,
      expiresInDays: 30,
    });
    expect(await revokeApiToken("u1", await mintFor("Revoked", ["r1"]))).toBe(
      true,
    );
    await sendApiTokenMessage(
      answered,
      {
        targetAgentId: "a1",
        targetAgentName: "Relay",
        targetRoomName: "Lab",
        text: "x",
      },
      async () => ({ ok: true }),
    );
    expect(writableApiTokens(relay(), reach)).toEqual([
      { id: fresh, name: "Fresh" },
      { id: answered, name: "Answered" },
      { id: old, name: "Old" },
    ]);
    // Nothing for an agent that is gone, has no manager, or whose manager
    // cannot access its room.
    expect(writableApiTokens(null, reach)).toEqual([]);
    expect(writableApiTokens(relay({ userId: null }), reach)).toEqual([]);
    expect(writableApiTokens(relay(), () => false)).toEqual([]);
  });

  it("names the step that opens the way: a first write, a token for the agent's room, or another member's token", async () => {
    const now = Date.now();
    const open = await mintFor("No room limit");
    const room = await mintFor("Room", ["r1"]);
    const elsewhere = await mintFor("Other room", ["r2"]);
    const dead = await mintFor("Expired", ["r1"], {
      now: now - 31 * DAY,
      expiresInDays: 30,
    });
    const rows: [string, string, ApiTokenInboxAgent | null, string][] = [
      [
        "Standard, no room limit",
        open,
        relay({ access: "standard" }),
        "writeFirst",
      ],
      ["Office, the token's room", room, relay(), "writeFirst"],
      ["Office, no room limit", open, relay(), "newToken"],
      ["Office, outside the token's rooms", elsewhere, relay(), "newToken"],
      [
        "Standard, another manager",
        open,
        relay({ access: "standard", userId: "u2" }),
        "otherManager",
      ],
      [
        "Office, another manager",
        room,
        relay({ userId: "u2" }),
        "otherManager",
      ],
      ["no manager", room, relay({ userId: null }), "otherManager"],
      ["no agent", room, null, "otherManager"],
      ["an expired token", dead, relay(), "otherManager"],
    ];
    expect(
      rows.map(([name, id, agent]) => [
        name,
        apiTokenRefusalCase(id, agent, reach),
      ]),
    ).toEqual(rows.map(([name, , , want]) => [name, want]));
  });
});

describe("a drain that waits for the store", () => {
  it("gives nothing to a token that expires during the wait", async () => {
    const start = Date.now();
    const { apiToken: short } = await mintApiToken({
      userId: "u1",
      name: "Short",
      expiresInDays: 30,
    });
    const { apiToken: other } = await mint();
    await inboxMessage(short.id, "for the token");
    // Another token's send holds the store until its agent accepts.
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    let accept!: () => void;
    const sending = sendApiTokenMessage(
      other.id,
      {
        targetAgentId: "a2",
        targetAgentName: "Second",
        targetRoomName: "Lab",
        text: "request",
      },
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ ok: true });
          holding();
        }),
    );
    await held;
    // Live at the call.
    const waiting = drainApiTokenInbox(short.id);
    try {
      setSystemTime(new Date(start + 31 * 24 * 60 * 60 * 1000));
      accept();
      expect((await sending).ok).toBe(true);
      expect(await waiting).toBeNull();
    } finally {
      setSystemTime();
    }
    // Only the time refused it.
    expect((await readInbox(short.id)).entries.map((e) => e.text)).toEqual([
      "for the token",
    ]);
  });
});

describe("token log recovery and read offsets", () => {
  for (const reboot of [false, true]) {
    it(`recovers a torn tail ${reboot ? "at boot" : "during polling"} without losing complete entries`, async () => {
      const { apiToken, token } = await mint();
      const other = await mint();
      await inboxMessage(apiToken.id, "complete café 👋");
      const prefix = readFileSync(pathFor(apiToken.id), "utf8");
      await inboxMessage(apiToken.id, "cut this tail");
      truncateSync(
        pathFor(apiToken.id),
        statSync(pathFor(apiToken.id)).size - 12,
      );
      if (reboot) _testResetApiTokens();
      loadApiTokens();
      expect(resolveApiToken(token)?.id).toBe(apiToken.id);
      expect(listApiTokens("u1")).toHaveLength(2);
      const result = await readInbox(apiToken.id);
      expect(result.entries.map((e) => e.text)).toEqual(["complete café 👋"]);
      expect(readFileSync(pathFor(apiToken.id), "utf8")).toBe(prefix);
      expect(result.latestSequence).toBe(2);
      await inboxMessage(apiToken.id, "after recovery");
      expect(
        (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
      ).toEqual([1, 3]);
      expect((await inboxMessage(other.apiToken.id, "unaffected")).ok).toBe(
        true,
      );
    });

    it(`quarantines a corrupt complete line ${reboot ? "at boot" : "during polling"} without revoking credentials`, async () => {
      const { apiToken, token } = await mint();
      const other = await mint();
      await inboxMessage(apiToken.id, "first");
      appendFileSync(pathFor(apiToken.id), "not-json\n");
      await inboxMessage(other.apiToken.id, "other history");
      const damaged = readFileSync(pathFor(apiToken.id), "utf8");
      if (reboot) _testResetApiTokens();
      loadApiTokens();
      const read = await readInbox(apiToken.id);
      expect(read.entries).toEqual([]);
      expect(read.latestSequence).toBe(1);
      expect(resolveApiToken(token)?.id).toBe(apiToken.id);
      expect(
        (await readInbox(other.apiToken.id)).entries.map((e) => e.text),
      ).toEqual(["other history"]);
      const quarantined = readdirSync(API_TOKEN_LOG_DIR).find((name) =>
        name.startsWith(`${apiToken.id}.jsonl.corrupt-`),
      );
      expect(quarantined).toBeDefined();
      expect(readFileSync(join(API_TOKEN_LOG_DIR, quarantined!), "utf8")).toBe(
        damaged,
      );
      await inboxMessage(apiToken.id, "fresh");
      expect(
        (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
      ).toEqual([2]);
    });
  }

  it("seeks to the saved offset for sequential pages and never scans a steady-state poll", async () => {
    const { apiToken } = await mint();
    await inboxMessage(apiToken.id, "café 👋 0");
    const entry = JSON.parse(readFileSync(pathFor(apiToken.id), "utf8"));
    // e17792e6: page reads need a corpus, not 1002 durable metadata writes.
    // Keep multi-byte text and varying line lengths to expose byte-offset bugs.
    writeFileSync(
      pathFor(apiToken.id),
      Array.from(
        { length: 1002 },
        (_, i) =>
          JSON.stringify({
            ...entry,
            id: `entry-${i}`,
            sequence: i + 1,
            text: `café 👋 ${i}`,
          }) + "\n",
      ).join(""),
    );
    // Cold loading rebuilds logHints/cursors and repairs persisted lastSequence
    // from the log. The real append below must therefore receive sequence 1003.
    _testResetApiTokens();
    loadApiTokens();
    const readSpy = spyOn(fs, "readSync");
    const create = fs.createReadStream;
    const starts: number[] = [];
    const spy = spyOn(fs, "createReadStream").mockImplementation(
      (path, options) => {
        starts.push((options as { start?: number })?.start ?? 0);
        return create(path, options);
      },
    );
    try {
      const first = await readInbox(apiToken.id);
      expect(first.entries).toHaveLength(500);
      const second = await readInbox(apiToken.id, 500);
      expect(second.entries.map((e) => e.sequence)).toEqual(
        Array.from({ length: 500 }, (_, i) => i + 501),
      );
      const third = await readInbox(apiToken.id, 1000);
      expect(third.entries.map((e) => e.sequence)).toEqual([1001, 1002]);
      expect(starts[0]).toBe(0);
      expect(starts[1]).toBeGreaterThan(0);
      expect(starts[2]).toBeGreaterThan(starts[1]);
      const calls = starts.length;
      expect((await readInbox(apiToken.id, 1002)).entries).toEqual([]);
      expect(starts).toHaveLength(calls);
      await inboxMessage(apiToken.id, "new");
      expect(
        (await readInbox(apiToken.id, 1002)).entries.map((e) => e.sequence),
      ).toEqual([1003]);
      expect(starts.at(-1)).toBeGreaterThan(starts[2]);
      // A different reader/cursor falls back safely rather than skipping data.
      expect(
        (await readInbox(apiToken.id, 999)).entries.map((e) => e.sequence),
      ).toEqual([1000, 1001, 1002, 1003]);
      expect(starts.at(-1)).toBe(0);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      readSpy.mockRestore();
    }
  });

  it("invalidates offsets when the file is replaced or pruned", async () => {
    const { apiToken } = await mint();
    await inboxMessage(apiToken.id, "one");
    await inboxMessage(apiToken.id, "two");
    await readInbox(apiToken.id, 1);
    const lines = readFileSync(pathFor(apiToken.id), "utf8").trim().split("\n");
    const replacement = pathFor(apiToken.id) + ".replacement";
    writeFileSync(replacement, lines[1] + "\n");
    renameSync(replacement, pathFor(apiToken.id));
    expect(await readInbox(apiToken.id, 1)).toMatchObject({
      firstSequence: 2,
      latestSequence: 2,
    });
    expect(
      (await readInbox(apiToken.id, 1)).entries.map((e) => e.sequence),
    ).toEqual([2]);
    assertTestStatePath(pathFor(apiToken.id));
    rmSync(pathFor(apiToken.id));
    expect(await readInbox(apiToken.id, 1)).toMatchObject({
      entries: [],
      firstSequence: 2,
      latestSequence: 2,
    });
    await inboxMessage(apiToken.id, "three");
    expect(
      (await readInbox(apiToken.id, 2)).entries.map((e) => e.sequence),
    ).toEqual([3]);
  });
});

// Task 321e7b8e: a removed member can be restored, so their tokens are revoked
// at the removal instead of only failing to resolve while the record is gone.
describe("revoking every token of a member", () => {
  it("revokes each of the member's tokens, keeps everyone else's, and survives a reload", async () => {
    const revoked: string[] = [];
    setApiTokenStreamSinks({
      logEntry: () => {},
      revoked: (id) => revoked.push(id),
    });
    const mine = [
      await mintApiToken({ userId: "u1", name: "Laptop", expiresInDays: null }),
      await mintApiToken({ userId: "u1", name: "CI", expiresInDays: 30 }),
    ];
    const theirs = await mintApiToken({
      userId: "u2",
      name: "Phone",
      expiresInDays: null,
    });
    expect(await revokeApiTokensOfUser("u1")).toBe(2);
    for (const token of mine) expect(resolveApiToken(token.token)).toBeNull();
    expect(resolveApiToken(theirs.token)?.userId).toBe("u2");
    expect(listApiTokens("u1")).toEqual([]);
    expect(revoked.sort()).toEqual(mine.map((t) => t.apiToken.id).sort());

    _testResetApiTokens();
    for (const token of mine) expect(resolveApiToken(token.token)).toBeNull();
    expect(resolveApiToken(theirs.token)?.userId).toBe("u2");
    expect(await revokeApiTokensOfUser("u1")).toBe(0);
  });
});

// Task 1c27b906: a member delete revokes the member's tokens before the record
// goes. A mint that ran after that revoke would leave a token that works again
// when a restore brings the record back, so a mint needs the record.
describe("a mint for a member with no record", () => {
  it("is refused and writes nothing", async () => {
    await mintApiToken({ userId: "u1", name: "Kept", expiresInDays: null });
    const before = readFileSync(file, "utf8");
    expect(getUserById("u9")).toBeUndefined();
    await expect(
      mintApiToken({ userId: "u9", name: "Gone", expiresInDays: null }),
    ).rejects.toBeInstanceOf(ApiTokenOwnerGoneError);
    expect(listApiTokens("u9")).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("is refused when the record goes while the mint waits for the store", async () => {
    const unseedLate = seedUserRecord("u3");
    try {
      // Asked while the member is present; the job runs on a later tick,
      // after the removal below.
      expect(getUserById("u3")).toBeDefined();
      const pending = mintApiToken({
        userId: "u3",
        name: "Late",
        expiresInDays: null,
      });
      expect(deleteUserById("u3")).toBe(true);
      await expect(pending).rejects.toBeInstanceOf(ApiTokenOwnerGoneError);
      expect(listApiTokens("u3")).toEqual([]);
    } finally {
      unseedLate();
    }
  });
});

// The member's removal closes them before their tokens and the record go
// (member-removal.ts): their browser session still works until then.
describe("the tokens of a member who is being removed", () => {
  it("a mint that waits in the lock when the removal begins is refused, and one after a refused removal works", async () => {
    const pending = mintApiToken({
      userId: "u1",
      name: "Waiting",
      expiresInDays: null,
    });
    const begun = beginMemberRemoval("u1", "u-heir");
    if (!begun.ok) throw new Error("the member did not close");
    try {
      await expect(pending).rejects.toBeInstanceOf(ApiTokenOwnerGoneError);
      expect(listApiTokens("u1")).toEqual([]);
      // Another member is not closed.
      await mintApiToken({ userId: "u2", name: "Theirs", expiresInDays: null });
    } finally {
      begun.removal.end();
    }
    const again = await mintApiToken({
      userId: "u1",
      name: "Again",
      expiresInDays: null,
    });
    expect(resolveApiToken(again.token)?.userId).toBe("u1");
  });

  it("a revoke whose write fails keeps the member's tokens", async () => {
    const kept = await mintApiToken({
      userId: "u1",
      name: "Kept",
      expiresInDays: null,
    });
    const before = readFileSync(file, "utf8");
    blockAtomicFileReplacement(file);
    try {
      await expect(revokeApiTokensOfUser("u1")).rejects.toBeInstanceOf(Error);
    } finally {
      removeStateDir(file);
      writeFileSync(file, before);
    }
    expect(resolveApiToken(kept.token)?.userId).toBe("u1");
    const minted = await mintApiToken({
      userId: "u1",
      name: "After",
      expiresInDays: null,
    });
    expect(
      listApiTokens("u1")
        .map((t) => t.id)
        .sort(),
    ).toEqual([kept.apiToken.id, minted.apiToken.id].sort());
  });
});

// Task f02fee1f: a token tells its member at most once a day that an agent
// refused its message. The claim takes that notice.
describe("claimApiTokenRefusalNotice", () => {
  const GAP = API_TOKEN_REFUSAL_NOTICE_GAP_MS;
  const T = 1_700_000_000_000;
  const mintOne = async (name = "Phone") =>
    (await mintApiToken({ userId: "u1", name, expiresInDays: null })).apiToken
      .id;
  const DUE = { userId: "u1", name: "Phone" };

  it("gives the member and the name once a day for each token", async () => {
    const id = await mintOne();
    const other = await mintOne();
    expect(claimApiTokenRefusalNotice(id, T)).toEqual(DUE);
    expect(claimApiTokenRefusalNotice(id, T)).toBeNull();
    expect(claimApiTokenRefusalNotice(id, T + GAP - 1)).toBeNull();
    expect(claimApiTokenRefusalNotice(other, T + 1)).toEqual(DUE);
    expect(claimApiTokenRefusalNotice(id, T + GAP)).toEqual(DUE);
    expect(claimApiTokenRefusalNotice(id, T + GAP + 1)).toBeNull();
  });

  it("a clock that ran ahead silences a token no longer than a day", async () => {
    const id = await mintOne();
    expect(claimApiTokenRefusalNotice(id, T + 10 * GAP)).toEqual(DUE);
    expect(claimApiTokenRefusalNotice(id, T)).toEqual(DUE);
    // A small step back is the same day.
    expect(claimApiTokenRefusalNotice(id, T - 1)).toBeNull();
  });

  it("gives nothing for a token that is not there", async () => {
    const id = await mintOne();
    expect(claimApiTokenRefusalNotice("0123456789abcdef", T)).toBeNull();
    await revokeApiToken("u1", id);
    expect(claimApiTokenRefusalNotice(id, T)).toBeNull();
  });

  it("keeps the limit over a restart, and does not send it to the browser", async () => {
    const id = await mintOne();
    const listed = listApiTokens("u1");
    expect(claimApiTokenRefusalNotice(id, T)).toEqual(DUE);
    expect(listApiTokens("u1")).toEqual(listed);
    _testResetApiTokens();
    loadApiTokens();
    expect(claimApiTokenRefusalNotice(id, T + 1)).toBeNull();
    expect(claimApiTokenRefusalNotice(id, T + GAP)).toEqual(DUE);
  });

  it("keeps the limit when its save fails, and says so in the log", async () => {
    const id = await mintOne();
    const call = await withTokenLogFault(id, "save", async () =>
      claimApiTokenRefusalNotice(id, T),
    );
    expect(call.error).toBeNull();
    expect(call.value).toEqual(DUE);
    expect(call.reports.length).toBeGreaterThan(0);
    expect(claimApiTokenRefusalNotice(id, T + 1)).toBeNull();
  });

  it("reads a damaged time as none, and keeps the token", async () => {
    const id = await mintOne();
    for (const damaged of ["yesterday", null, {}, true]) {
      const stored = JSON.parse(readFileSync(file, "utf-8"));
      stored[id].refusalNoticedAt = damaged;
      writeFileSync(file, JSON.stringify(stored));
      _testResetApiTokens();
      expect({ damaged, claim: claimApiTokenRefusalNotice(id, T) }).toEqual({
        damaged,
        claim: DUE,
      });
    }
  });

  it("the revoked sink names the member, for one token and for all of a member", async () => {
    const [one, two] = [await mintOne("One"), await mintOne("Two")];
    const seen: [string, string][] = [];
    setApiTokenStreamSinks({
      logEntry: () => {},
      revoked: (tokenId, userId) => seen.push([tokenId, userId]),
    });
    await revokeApiToken("u1", one);
    await revokeApiTokensOfUser("u1");
    expect(seen).toEqual([
      [one, "u1"],
      [two, "u1"],
    ]);
  });
});
