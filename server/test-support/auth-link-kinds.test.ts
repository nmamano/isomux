// Auth core - sign-in link kinds and session source (task 3be8a01f, part 1).
//
// The rule before this task was "at most one live link per member": every
// mint removed all of the member's unused rows. Email sign-in on the wall
// would turn that into a free denial of service (a stranger who types a
// member's email kills that member's New device or owner link), so the rule
// is now "at most one live link per member PER KIND". These cases freeze:
//   - a mint replaces only the member's rows of its own kind, live or expired;
//   - rows on disk with no kind, or a kind the office does not know, get one
//     from their lifetime at load, and the filled kind is written back;
//   - only an `owner` row can be extended or renewed, whatever its lifetime;
//   - "replaced" and the revoke cascade count rows of the same kind only;
//   - revokeInvitesForUser still removes every kind;
//   - accept records how the session was signed in, and the sessions loader
//     keeps that and the device label across a restart.
//
// Seam: startTestServer() for a clean STATE_ROOT, restart() for a cold load.
// Zero LLM.

import { describe, it, expect, afterEach } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  mintInvite,
  acceptInvite,
  acceptEmailCode,
  peekInvite,
  listInvites,
  revokeInvitesForUser,
  revokeInviteByPrefix,
  revokeOutstandingInviteByPrefixForUser,
  extendInvite,
  expiredInviteRenewal,
  claimOwnership,
  listActiveSessionsForUserId,
  noteSessionDeviceByHash,
  INVITE_TTL_MS,
  SELF_INVITE_TTL_MS,
  ADMIN_CLI_CREATED_BY,
} from "../auth.ts";
import { createMember, getUserByName } from "../users.ts";
import {
  addressHash,
  getMemberEmail,
  setMemberEmail,
} from "../mail/member-emails.ts";
import { emailCodeOf } from "../mail/email-code.ts";
import { newPendingValue, pendingHashOf } from "../email-code-cookie.ts";
import type { InviteKind, SessionSource } from "../../shared/types.ts";

const KINDS: readonly InviteKind[] = ["owner", "self", "email", "confirm"];

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

function memberId(name: string): string {
  const existing = getUserByName(name);
  if (existing) return existing.id;
  const created = createMember(name, { role: "member" });
  if (!created.ok) throw new Error(`create failed: ${created.error}`);
  return created.user.id;
}

async function mint(
  userId: string,
  kind: InviteKind,
  opts: { ttlMs?: number; createdBy?: string | null } = {},
): Promise<{ rawToken: string; prefix: string }> {
  const m = await mintInvite({
    userId,
    kind,
    createdBy: opts.createdBy === undefined ? "Morgan" : opts.createdBy,
    ttlMs: opts.ttlMs ?? INVITE_TTL_MS,
    // Confirm and wall (email) links live only while the member holds the
    // address they went to.
    ...(kind === "confirm" || kind === "email"
      ? { addressHash: confirmableHash(userId) }
      : {}),
    callerSessionIdHash: null,
  });
  if (!m.ok) throw new Error(`mint failed: ${m.code} ${m.error}`);
  return { rawToken: m.rawToken, prefix: m.invite.tokenPrefix };
}

// A confirm link is live only while the member holds the address it was sent
// to (part 2: a dead confirm link peeks as not_found), so a confirm row here
// is minted for an address the member holds.
function confirmableHash(userId: string): string {
  const email = getMemberEmail(userId)?.email ?? `${userId}@example.com`;
  const set = setMemberEmail(userId, email);
  if (!set.ok) throw new Error(`email: ${set.error}`);
  return addressHash(email);
}

// Write a row straight into invites.json, as an older office (no `kind`) or a
// hand edit left it. `kind: null` writes no kind field at all.
function plantRow(
  stateRoot: string,
  row: {
    userId?: string;
    username: string | null;
    kind: string | null;
    createdAt: number;
    expiresAt: number;
    bootstrap?: boolean;
  },
): { rawToken: string; prefix: string; tokenHash: string } {
  const raw = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(raw).digest("hex");
  const file = join(stateRoot, "invites.json");
  const rows = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>)
    : {};
  rows[tokenHash] = {
    tokenHash,
    tokenPrefix: raw.slice(0, 8),
    ...(row.kind === null ? {} : { kind: row.kind }),
    ...(row.userId ? { userId: row.userId } : {}),
    username: row.username,
    role: row.bootstrap ? "owner" : "member",
    createdBy: row.bootstrap ? null : "Morgan",
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    consumed: false,
    consumedAt: null,
    bootstrap: !!row.bootstrap,
  };
  writeFileSync(file, JSON.stringify(rows, null, 2));
  return { rawToken: raw, prefix: raw.slice(0, 8), tokenHash };
}

function diskInvites(stateRoot: string): Record<string, { kind?: unknown }> {
  return JSON.parse(readFileSync(join(stateRoot, "invites.json"), "utf-8"));
}

function listed(prefix: string) {
  return listInvites().find((i) => i.tokenPrefix === prefix);
}

function isLive(rawToken: string): boolean {
  return !("error" in peekInvite(rawToken));
}

// The row is unspent and live, for every kind (a wall row never peeks: /i/
// does not open it, task c87cb819).
function rowLive(rawToken: string): boolean {
  return listed(rawToken.slice(0, 8)) !== undefined;
}

function sessionOf(userId: string, rawSessionId: string) {
  return listActiveSessionsForUserId(userId).find(
    (s) => s.sessionPrefix === rawSessionId.slice(0, 8),
  );
}

async function acceptOk(rawToken: string, chosenName?: string) {
  const a = await acceptInvite(rawToken, { userAgent: "test", chosenName });
  if (!a.ok) throw new Error(`accept failed: ${a.error}`);
  return a;
}

describe("auth/link kinds: a mint replaces only the member's rows of its own kind", () => {
  it("for each kind, a new link removes the older live link of that kind and leaves the other three", async () => {
    server = await startTestServer();
    await server.seedOwner("Morgan");
    const dan = memberId("Dan");

    const current = new Map<InviteKind, string>();
    for (const kind of KINDS)
      current.set(kind, (await mint(dan, kind)).rawToken);
    // Enabling state: the member holds one live link of every kind at once.
    for (const kind of KINDS) expect(rowLive(current.get(kind)!)).toBe(true);

    for (const kind of KINDS) {
      const older = current.get(kind)!;
      const fresh = (await mint(dan, kind)).rawToken;
      expect({ kind, older: rowLive(older) }).toEqual({ kind, older: false });
      expect(rowLive(fresh)).toBe(true);
      for (const other of KINDS)
        if (other !== kind) expect(rowLive(current.get(other)!)).toBe(true);
      current.set(kind, fresh);
    }
  });

  it("an expired row goes only on a mint of its own kind", async () => {
    server = await startTestServer();
    await server.seedOwner("Morgan");
    const dan = memberId("Dan");

    // A New device link that ran out. A self row is never extendable, so it
    // still sits in the file (peek says expired, not not_found).
    const staleSelf = await mint(dan, "self", { ttlMs: -1000 });
    expect(peekInvite(staleSelf.rawToken)).toEqual({ error: "expired" });

    await mint(dan, "owner");
    await mint(dan, "email");
    expect(peekInvite(staleSelf.rawToken)).toEqual({ error: "expired" });

    await mint(dan, "self", { ttlMs: SELF_INVITE_TTL_MS });
    expect(peekInvite(staleSelf.rawToken)).toEqual({ error: "not_found" });
  });
});

describe("auth/link kinds: rows on disk without a known kind", () => {
  it("get self for a 1-hour lifetime and owner otherwise, also for an unknown kind, and the filled kind is saved", async () => {
    let srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const now = Date.now();
    const rows = {
      selfNoKind: plantRow(srv.stateRoot, {
        userId: memberId("Ann"),
        username: "Ann",
        kind: null,
        createdAt: now - 1000,
        expiresAt: now - 1000 + SELF_INVITE_TTL_MS,
      }),
      ownerNoKind: plantRow(srv.stateRoot, {
        userId: memberId("Ben"),
        username: "Ben",
        kind: null,
        createdAt: now - 1000,
        expiresAt: now - 1000 + INVITE_TTL_MS,
      }),
      selfBadKind: plantRow(srv.stateRoot, {
        userId: memberId("Cal"),
        username: "Cal",
        kind: "bogus",
        createdAt: now - 1000,
        expiresAt: now - 1000 + SELF_INVITE_TTL_MS,
      }),
      ownerBadKind: plantRow(srv.stateRoot, {
        userId: memberId("Dee"),
        username: "Dee",
        kind: "bogus",
        createdAt: now - 1000,
        expiresAt: now - 1000 + INVITE_TTL_MS,
      }),
      // The admin socket's 15-minute owner login: owner by lifetime too.
      ownerLoginNoKind: plantRow(srv.stateRoot, {
        userId: memberId("Eve"),
        username: "Eve",
        kind: null,
        createdAt: now - 1000,
        expiresAt: now - 1000 + 15 * 60 * 1000,
      }),
    };
    const expected: Record<keyof typeof rows, InviteKind> = {
      selfNoKind: "self",
      ownerNoKind: "owner",
      selfBadKind: "self",
      ownerBadKind: "owner",
      ownerLoginNoKind: "owner",
    };
    srv = server = await srv.restart();

    for (const [name, row] of Object.entries(rows)) {
      const want = expected[name as keyof typeof rows];
      expect({ name, kind: listed(row.prefix)?.kind }).toEqual({
        name,
        kind: want,
      });
      expect({
        name,
        disk: diskInvites(srv.stateRoot)[row.tokenHash]?.kind,
      }).toEqual({ name, disk: want });
    }

    // The filled kind takes part in the per-kind rule: a New device mint for
    // Ann removes her legacy 1-hour row, an owner mint for Ben removes his.
    await mint(memberId("Ann"), "self", { ttlMs: SELF_INVITE_TTL_MS });
    expect(peekInvite(rows.selfNoKind.rawToken)).toEqual({
      error: "not_found",
    });
    await mint(memberId("Ben"), "self", { ttlMs: SELF_INVITE_TTL_MS });
    expect(isLive(rows.ownerNoKind.rawToken)).toBe(true);
    await mint(memberId("Ben"), "owner");
    expect(peekInvite(rows.ownerNoKind.rawToken)).toEqual({
      error: "not_found",
    });
  });

  it("a legacy bootstrap row gets owner", async () => {
    let srv = (server = await startTestServer());
    const now = Date.now();
    const boot = plantRow(srv.stateRoot, {
      username: null,
      kind: null,
      createdAt: now - 1000,
      expiresAt: now - 1000 + INVITE_TTL_MS,
      bootstrap: true,
    });
    srv = server = await srv.restart();
    // Enabling state: the row survived the load (no owner exists yet).
    expect(isLive(boot.rawToken)).toBe(true);
    expect(diskInvites(srv.stateRoot)[boot.tokenHash]?.kind).toBe("owner");
  });
});

describe("auth/link kinds: only an owner link can be extended", () => {
  it("an expired row with the full 3-day lifetime is extendable as owner, and refused as self, email or confirm", async () => {
    let srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const now = Date.now();
    const planted = new Map<InviteKind, { rawToken: string; prefix: string }>();
    // One member per kind, so no row is "replaced" by another.
    for (const kind of KINDS)
      planted.set(
        kind,
        plantRow(srv.stateRoot, {
          userId: memberId(`Kim ${kind}`),
          username: `Kim ${kind}`,
          kind,
          createdAt: now - INVITE_TTL_MS - 60_000,
          expiresAt: now - 60_000,
        }),
      );
    srv = server = await srv.restart();

    // The control: the same lifetime and state as owner is extendable, so the
    // refusals below come from the kind and nothing else.
    const owner = planted.get("owner")!;
    expect(listed(owner.prefix)?.extendable).toBe(true);
    expect(expiredInviteRenewal(owner.rawToken)?.tokenPrefix).toBe(
      owner.prefix,
    );

    for (const kind of KINDS) {
      if (kind === "owner") continue;
      const row = planted.get(kind)!;
      expect({ kind, r: await extendInvite(row.prefix) }).toEqual({
        kind,
        r: { ok: false, error: "not_extendable" },
      });
      expect({ kind, renewal: expiredInviteRenewal(row.rawToken) }).toEqual({
        kind,
        renewal: null,
      });
      expect({ kind, listed: listed(row.prefix) }).toEqual({
        kind,
        listed: undefined,
      });
    }

    expect(await extendInvite(owner.prefix)).toMatchObject({ ok: true });
    expect(isLive(owner.rawToken)).toBe(true);
  });

  it("a newer link of another kind does not make an owner link 'replaced'", async () => {
    let srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const dan = memberId("Dan");
    const now = Date.now();
    // The owner made Dan a link that ran out; later Dan made a New device link.
    const ownerRow = plantRow(srv.stateRoot, {
      userId: dan,
      username: "Dan",
      kind: "owner",
      createdAt: now - INVITE_TTL_MS - 60_000,
      expiresAt: now - 60_000,
    });
    const selfRow = plantRow(srv.stateRoot, {
      userId: dan,
      username: "Dan",
      kind: "self",
      createdAt: now - 30_000,
      expiresAt: now - 30_000 + SELF_INVITE_TTL_MS,
    });
    srv = server = await srv.restart();
    expect(isLive(selfRow.rawToken)).toBe(true);

    expect(listed(ownerRow.prefix)?.extendable).toBe(true);
    expect(expiredInviteRenewal(ownerRow.rawToken)?.tokenPrefix).toBe(
      ownerRow.prefix,
    );
    expect(await extendInvite(ownerRow.prefix)).toMatchObject({ ok: true });
    expect(isLive(ownerRow.rawToken)).toBe(true);
    expect(isLive(selfRow.rawToken)).toBe(true);
  });
});

describe("auth/link kinds: the revoke cascade stays inside a kind", () => {
  it("an owner revoke of the newer owner row drops the older owner row and keeps an older self row", async () => {
    let srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const dan = memberId("Dan");
    const now = Date.now();
    // A pre-1492af52 file: an older expired owner row beside a newer one,
    // and a live self row made between them.
    const olderOwner = plantRow(srv.stateRoot, {
      userId: dan,
      username: "Dan",
      kind: "owner",
      createdAt: now - 5 * INVITE_TTL_MS,
      expiresAt: now - 4 * INVITE_TTL_MS,
    });
    const selfRow = plantRow(srv.stateRoot, {
      userId: dan,
      username: "Dan",
      kind: "self",
      createdAt: now - 60_000,
      expiresAt: now - 60_000 + SELF_INVITE_TTL_MS,
    });
    const newerOwner = plantRow(srv.stateRoot, {
      userId: dan,
      username: "Dan",
      kind: "owner",
      createdAt: now - 30_000,
      expiresAt: now - 30_000 + INVITE_TTL_MS,
    });
    srv = server = await srv.restart();
    expect(isLive(selfRow.rawToken)).toBe(true);
    expect(isLive(newerOwner.rawToken)).toBe(true);

    expect(await revokeInviteByPrefix(newerOwner.prefix)).toBe("ok");
    expect(peekInvite(olderOwner.rawToken)).toEqual({ error: "not_found" });
    expect(isLive(selfRow.rawToken)).toBe(true);
  });

  it("a member's revoke of their own newer self link keeps their older owner link", async () => {
    server = await startTestServer();
    await server.seedOwner("Morgan");
    const dan = memberId("Dan");
    const ownerLink = await mint(dan, "owner");
    const selfLink = await mint(dan, "self", { ttlMs: SELF_INVITE_TTL_MS });
    expect(isLive(ownerLink.rawToken)).toBe(true);

    expect(
      await revokeOutstandingInviteByPrefixForUser(selfLink.prefix, {
        id: dan,
        name: "Dan",
      }),
    ).toBe("ok");
    expect(peekInvite(selfLink.rawToken)).toEqual({ error: "not_found" });
    expect(isLive(ownerLink.rawToken)).toBe(true);
  });

  it("revokeInvitesForUser removes the member's links of every kind", async () => {
    server = await startTestServer();
    await server.seedOwner("Morgan");
    const dan = memberId("Dan");
    const eve = memberId("Eve");
    const tokens = [];
    for (const kind of KINDS) tokens.push((await mint(dan, kind)).rawToken);
    const other = await mint(eve, "self", { ttlMs: SELF_INVITE_TTL_MS });
    for (const t of tokens) expect(rowLive(t)).toBe(true);

    await revokeInvitesForUser({ id: dan, name: "Dan" });
    for (const t of tokens) expect(rowLive(t)).toBe(false);
    expect(rowLive(other.rawToken)).toBe(true);
  });
});

describe("auth/link kinds: a session records how it was signed in", () => {
  it("New device -> device, an owner's link -> invite, an admin-socket link -> admin, email -> email", async () => {
    server = await startTestServer();
    await server.seedOwner("Morgan");
    const cases: {
      name: string;
      kind: InviteKind;
      createdBy: string | null;
      want: SessionSource;
    }[] = [
      { name: "Ann", kind: "self", createdBy: "Ann", want: "device" },
      { name: "Ben", kind: "owner", createdBy: "Morgan", want: "invite" },
      {
        name: "Cal",
        kind: "owner",
        createdBy: ADMIN_CLI_CREATED_BY,
        want: "admin",
      },
      { name: "Dee", kind: "email", createdBy: null, want: "email" },
    ];
    for (const c of cases) {
      const id = memberId(c.name);
      // A wall row signs in only by its code, in the browser that asked.
      const pending = newPendingValue();
      const link =
        c.kind === "email"
          ? await mintInvite({
              userId: id,
              kind: "email",
              createdBy: null,
              ttlMs: INVITE_TTL_MS,
              addressHash: confirmableHash(id),
              callerSessionIdHash: null,
              pendingHash: pendingHashOf(pending),
            })
          : await mint(id, c.kind, { createdBy: c.createdBy });
      if ("ok" in link && !link.ok) throw new Error("mint");
      const a =
        c.kind === "email"
          ? await acceptEmailCode(pending, emailCodeOf(link.rawToken), {
              userAgent: "test",
              sessionUserId: null,
            })
          : await acceptOk(link.rawToken);
      if (!a.ok) throw new Error(`accept failed: ${a.error}`);
      expect({
        name: c.name,
        source: sessionOf(id, a.rawSessionId)?.source,
      }).toEqual({ name: c.name, source: c.want });
    }
  });

  it("the first owner's session is a claim, by a bootstrap link or by claimOwnership", async () => {
    let srv = (server = await startTestServer());
    const seeded = await srv.seedOwner("Morgan");
    const morgan = getUserByName("Morgan")!.id;
    expect(sessionOf(morgan, seeded.rawSessionId)?.source).toBe("claim");

    await srv.stop();
    srv = server = await startTestServer();
    const claimed = await claimOwnership("Olive", { userAgent: "test" });
    if (!claimed.ok) throw new Error(`claim failed: ${claimed.error}`);
    const olive = getUserByName("Olive")!.id;
    expect(sessionOf(olive, claimed.rawSessionId)?.source).toBe("claim");
  });

  it("a restart keeps the session's source and device label, and drops a source the office does not know", async () => {
    let srv = (server = await startTestServer());
    await srv.seedOwner("Morgan");
    const ben = memberId("Ben");
    const a = await acceptOk((await mint(ben, "owner")).rawToken);
    const hash = createHash("sha256").update(a.rawSessionId).digest("hex");
    expect(noteSessionDeviceByHash(hash, "Ben's laptop")).toBe(true);

    const cal = memberId("Cal");
    const b = await acceptOk(
      (await mint(cal, "self", { ttlMs: SELF_INVITE_TTL_MS })).rawToken,
    );
    const bHash = createHash("sha256").update(b.rawSessionId).digest("hex");
    srv = server = await srv.restart();

    expect(sessionOf(ben, a.rawSessionId)).toMatchObject({
      source: "invite",
      device: "Ben's laptop",
    });

    // A hand edit (or a newer office) left a source value this one does not
    // know: the session stays, without a source.
    const file = join(srv.stateRoot, "sessions.json");
    const sessions = JSON.parse(readFileSync(file, "utf-8"));
    expect(sessions[bHash]?.source).toBe("device");
    sessions[bHash].source = "bogus";
    writeFileSync(file, JSON.stringify(sessions, null, 2));
    srv = server = await srv.restart();
    const calSession = sessionOf(cal, b.rawSessionId);
    expect(calSession).toBeDefined();
    expect(calSession?.source).toBeUndefined();
  });
});
