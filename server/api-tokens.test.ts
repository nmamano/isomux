import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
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
import { STATE_ROOT } from "./config.ts";
import { deleteUserById, getUserById } from "./users.ts";
import { seedUserRecord } from "./test-support/user-record.ts";
import {
  API_TOKEN_LAST_USED_PERSIST_INTERVAL_MS,
  ApiTokenOwnerGoneError,
  API_TOKEN_LOG_DIR,
  apiTokenHeardFrom,
  closeApiTokensOfUser,
  loadApiTokens,
  reopenApiTokensOfUser,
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
} from "./api-tokens.ts";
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

  it("a replies-only token hears an agent once it writes, across a reload, and a bad set fails closed", async () => {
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
      userId: "u1",
      text: "result",
      senderAgentId: "a1",
      senderAgentName: "Worker",
      senderRoomName: "Lab",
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
    // answers no agent.
    for (const bad of ["a1", ["a1", 7], { a1: true }]) {
      const stored = JSON.parse(readFileSync(file, "utf-8"));
      stored[id].repliedAgentIds = bad;
      writeFileSync(file, JSON.stringify(stored));
      _testResetApiTokens();
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      try {
        expect(resolveApiToken(minted.token)?.id).toBe(id);
        expect({ bad, heard: apiTokenHeardFrom(id, "a1") }).toEqual({
          bad,
          heard: false,
        });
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
    const input = {
      tokenId: minted.apiToken.id,
      text: "hello",
      senderAgentId: "a1",
      senderAgentName: "Worker",
      senderRoomName: "Lab",
    };
    // Positive control: the owner, live and unrevoked, gets through.
    const owner = await enqueueApiTokenInboxMessage({
      ...input,
      userId: "u1",
      now: 2_000,
    });
    expect(owner.ok).toBe(true);
    expect(
      await enqueueApiTokenInboxMessage({ ...input, userId: "u2", now: 2_000 }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(
      await enqueueApiTokenInboxMessage({
        ...input,
        userId: "u1",
        now: minted.apiToken.expiresAt!,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(await revokeApiToken("u1", minted.apiToken.id)).toBe(true);
    expect(
      await enqueueApiTokenInboxMessage({ ...input, userId: "u1", now: 2_000 }),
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
    userId: "u1",
    text,
    senderAgentId: "a1",
    senderAgentName: "Worker",
    senderRoomName: "Lab",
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

  it("keeps the appended entry when counter persistence fails and recovers on reload", async () => {
    const { apiToken } = await mint();
    const before = readFileSync(file, "utf8");
    blockAtomicFileReplacement(file);
    try {
      const failure = await inboxMessage(
        apiToken.id,
        "saved before counter",
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(JSON.parse(readFileSync(pathFor(apiToken.id), "utf8")).text).toBe(
        "saved before counter",
      );
    } finally {
      removeStateDir(file);
      writeFileSync(file, before);
    }
    _testResetApiTokens();
    await inboxMessage(apiToken.id, "next");
    expect(
      (await readInbox(apiToken.id)).entries.map((e) => e.sequence),
    ).toEqual([1, 2]);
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

// The member delete closes the member's tokens before the record goes: the
// member's browser session still works until then.
describe("closing a member's tokens", () => {
  it("revokes a mint asked before the close, refuses one asked after it, and a reopen lets the member mint again", async () => {
    const before = mintApiToken({
      userId: "u1",
      name: "Before",
      expiresInDays: null,
    });
    const closing = closeApiTokensOfUser("u1");
    const after = mintApiToken({
      userId: "u1",
      name: "After",
      expiresInDays: null,
    });
    const minted = await before;
    expect(await closing).toBe(1);
    await expect(after).rejects.toBeInstanceOf(ApiTokenOwnerGoneError);
    expect(resolveApiToken(minted.token)).toBeNull();
    expect(listApiTokens("u1")).toEqual([]);
    // Another member is not closed.
    await mintApiToken({ userId: "u2", name: "Theirs", expiresInDays: null });

    reopenApiTokensOfUser("u1");
    const again = await mintApiToken({
      userId: "u1",
      name: "Again",
      expiresInDays: null,
    });
    expect(resolveApiToken(again.token)?.userId).toBe("u1");
  });

  it("a close whose write fails keeps the member's tokens and leaves them open", async () => {
    const kept = await mintApiToken({
      userId: "u1",
      name: "Kept",
      expiresInDays: null,
    });
    const before = readFileSync(file, "utf8");
    blockAtomicFileReplacement(file);
    try {
      await expect(closeApiTokensOfUser("u1")).rejects.toBeInstanceOf(Error);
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
