// The sign-in links that an owner makes for others, and the office move that
// they begin (task aaa8f1be).
//
// What this freezes:
//   - both end when the owner is deleted, is made a member (by hand or by the
//     owners group of company sign-in), or is signed out by the admin socket's
//     revoke. A link that another owner made or extended last stays, and so does
//     one of the admin socket and another owner's move;
//   - a link for somebody else and a move work only while their maker is an
//     office owner, also when nothing ended them;
//   - a change of a role that waited is refused when its caller lost the right
//     to it meanwhile;
//   - an end that is not saved: the revoke says so, and nobody becomes an owner
//     again before it is;
//   - a member who has the name of the admin socket's links is a member.
//
// The same at a refusal of company sign-in: company-sign-in-ways.test.ts and
// company-sign-in-pause.test.ts. The lock of a move: office-move-routes.test.ts.
// Zero LLM.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as auditStore from "../audit-store.ts";
import {
  ADMIN_CLI_CREATED_BY,
  acceptInvite,
  authStep,
  companyStep,
  extendInvite,
  INVITE_TTL_MS,
  listActiveSessionsForUserId,
  mintInvite,
  validateSession,
} from "../auth.ts";
import { evictSessionsOf } from "../auth/sessions.ts";
import * as authState from "../auth/state.ts";
import { startOfficeCompanyChecks } from "../company-sign-in/office-checks.ts";
import { STATE_ROOT } from "../config.ts";
import * as officeMove from "../office-move.ts";
import { fail } from "../routes/executor.ts";
import { officeMoveHandlers } from "../routes/handlers/office-move.ts";
import {
  createMember,
  deleteUserById,
  getUserByName,
  updateUserById,
} from "../users.ts";
import type { InviteKind, UserRole } from "../../shared/types.ts";
import {
  adminLink,
  api,
  chooseAccess,
  code,
  connectedOffice,
  idOf,
  newProvider,
  resetCompanyFixture,
  turnAfter,
  until,
  warmUp,
} from "./company-sign-in-fixture.ts";
import { move, moveCode, pairedMove } from "./office-move-calls.ts";
import { resetStateRoot } from "./temp-state.ts";

const BOSS = "boss";
const MOVE_FILE = join(STATE_ROOT, officeMove.MOVE_STATE_FILE);
const INVITES_FILE = join(STATE_ROOT, "invites.json");
const undo: (() => void)[] = [];

beforeAll(warmUp, 30_000);
afterEach(async () => {
  for (const back of undo.splice(0).reverse()) back();
  await resetCompanyFixture();
});
// Later files in the same bun process: none of this file's members.
afterAll(() => resetStateRoot(STATE_ROOT));

// ---- The office: Morgan and Anna are owners, and both are signed in ----

type Office = Awaited<ReturnType<typeof officeOf>>;
// `byGroup`: Anna is an owner because the owners group has her.
async function officeOf({ byGroup = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "owner-links-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const socketPath = join(dir, "admin.sock");
  const o = await connectedOffice(byGroup ? ["Anna"] : [], newProvider(), {
    server: {
      startServer: {
        rescue: { move: move() },
        adminSocket: { socketPath, readPeerUid: () => 0 },
      },
    },
  });
  const morgan = o.owner.rawSessionId;
  const inBoss = (yes: boolean) => {
    o.people.Anna.claims!.groups = yes ? ["staff", BOSS] : ["staff"];
  };
  if (byGroup) {
    startOfficeCompanyChecks();
    await chooseAccess(o.srv, o.owner, { ownersGroup: BOSS });
    inBoss(true);
    await turnAfter(16);
  }
  const anna = byGroup
    ? o.sessions.Anna
    : (await o.srv.seedMember("Anna")).rawSessionId;
  await until(() => existsSync(socketPath));
  const setRole = (role: UserRole) =>
    api(o.srv, "/api/users/Anna", {
      method: "PATCH",
      session: morgan,
      body: { role },
    });
  if (!byGroup) await setRole("owner");
  expect(getUserByName("Anna")?.role).toBe("owner");
  // As the check of company sign-in finds it.
  const setGroup = async (yes: boolean) => {
    inBoss(yes);
    await turnAfter(16);
  };
  const revoke = async () => {
    const res = await fetch("http://localhost/admin/revoke", {
      unix: socketPath,
      method: "POST",
      body: JSON.stringify({ name: "Anna" }),
    });
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  return { ...o, morgan, anna, setRole, setGroup, revoke };
}

function person(name: string, role: UserRole = "member"): string {
  const made = createMember(name, { role });
  if (!made.ok) throw new Error(made.error);
  return made.user.id;
}
interface Link {
  token: string;
  prefix: string;
}
const works = async ({ token }: Link) =>
  (await acceptInvite(token, { userAgent: "test" })).ok;
// Made in the browser of `session`.
async function link(o: Office, session: string, forId: string): Promise<Link> {
  const { status, body } = await api(o.srv, "/api/invites", {
    method: "POST",
    session,
    body: { userId: forId },
  });
  expect(status).toBe(200);
  return {
    token: String(body.url).split("/i/")[1],
    prefix: (body.invite as { tokenPrefix: string }).tokenPrefix,
  };
}
async function extend(o: Office, session: string, { prefix }: Link) {
  const res = await api(o.srv, `/api/invites/${prefix}/extend`, {
    method: "POST",
    session,
  });
  return res.status === 200 ? "extended" : [res.status, code(res)];
}
// The unused ones on the disk.
const linkRows = () =>
  Object.values(
    JSON.parse(readFileSync(INVITES_FILE, "utf8")) as Record<
      string,
      {
        tokenPrefix: string;
        userId: string;
        createdById?: string;
        consumed: boolean;
      }
    >,
  ).filter((row) => !row.consumed);
const rowsFor = (userId: string) =>
  linkRows().filter((row) => row.userId === userId);
// A row of a release that kept only the maker's name.
async function linkByName(name: string, forId: string): Promise<Link> {
  const made = await mintInvite({
    userId: forId,
    kind: "owner",
    createdBy: name,
    ttlMs: INVITE_TTL_MS,
    callerSessionIdHash: null,
  });
  if (!made.ok) throw new Error(made.error);
  return { token: made.rawToken, prefix: made.invite.tokenPrefix };
}

// ---- What fails ----

// A folder where the write puts its temp file.
function blockLinkWrites(): () => void {
  mkdirSync(`${INVITES_FILE}.tmp`);
  return () => rmSync(`${INVITES_FILE}.tmp`, { recursive: true, force: true });
}
// The state file of the move cannot be deleted.
function blockMoveEnd(): () => void {
  const spy = spyOn(officeMove, "cancelMoveOf").mockImplementation(() => {
    throw new Error("fixture: the file stays");
  });
  return () => spy.mockRestore();
}
// Quiet, until the answer is called or the case ends.
function broken(...blocks: (() => () => void)[]): () => void {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const backs = [...blocks.map((block) => block()), () => errors.mockRestore()];
  let done = false;
  const mend = () => {
    if (done) return;
    done = true;
    for (const back of backs) back();
  };
  undo.push(mend);
  return mend;
}

// ---- The events ----

interface Event {
  name: string;
  byGroup?: true;
  // Who the audit log names.
  actor: () => [string, string];
  // Anna's own New device link stays. It signs in nobody while they are a
  // member: a row carries the role of its mint.
  keepsOwn?: true;
  run(o: Office, want: { links: number; move: boolean }): Promise<void>;
}
const EVENTS: Event[] = [
  {
    name: "a delete",
    actor: () => ["member", idOf("Morgan")],
    async run(o) {
      const res = await api(o.srv, "/api/users/Anna", {
        method: "DELETE",
        session: o.morgan,
      });
      expect(res.status).toBeLessThan(300);
      expect(getUserByName("Anna")).toBeUndefined();
    },
  },
  {
    name: "a change to member by hand",
    actor: () => ["member", idOf("Morgan")],
    keepsOwn: true,
    async run(o) {
      expect((await o.setRole("member")).status).toBe(200);
      expect(getUserByName("Anna")?.role).toBe("member");
    },
  },
  {
    name: "a change to member by the owners group",
    byGroup: true,
    actor: () => ["company_sign_in", expect.any(String) as unknown as string],
    async run(o) {
      await o.setGroup(false);
      expect(getUserByName("Anna")?.role).toBe("member");
    },
  },
  {
    name: "the admin socket's revoke",
    actor: () => ["admin_cli", "admin-cli"],
    async run(o, want) {
      const { status, body } = await o.revoke();
      expect(status).toBe(200);
      expect(body).toMatchObject({ ok: true, sessions: 1, ...want });
      expect(getUserByName("Anna")?.role).toBe("owner");
    },
  },
];
const events = EVENTS.map((e) => [e.name, e] as const);

describe("what an owner made ends at", () => {
  it.each(events)("%s: their links for others", async (_name, event) => {
    const o = await officeOf(event);
    const links: Record<string, Link> = {
      "for a member": await link(o, o.anna, person("Bo")),
      "for an owner": await link(o, o.anna, person("Olga", "owner")),
      "by an earlier release": await linkByName("Anna", person("Cy")),
      "extended by them": await link(o, o.morgan, person("Dee")),
      "by another owner": await link(o, o.morgan, person("Eve")),
      "extended by another owner": await link(o, o.anna, person("Fay")),
    };
    expect(await extend(o, o.anna, links["extended by them"])).toBe("extended");
    expect(await extend(o, o.morgan, links["extended by another owner"])).toBe(
      "extended",
    );
    person("Gus");
    const socket = await adminLink("Gus");
    links["of the admin socket"] = {
      token: socket,
      prefix: socket.slice(0, 8),
    };
    // A member with a company account makes no New device link.
    if (!event.byGroup) {
      const own = await api(o.srv, "/api/invites/self", {
        method: "POST",
        session: o.anna,
      });
      expect(own.status).toBe(200);
      links.own = {
        token: String(own.body.url).split("/i/")[1],
        prefix: (own.body.invite as { tokenPrefix: string }).tokenPrefix,
      };
    }
    const othersMove = await moveCode(o.srv, o.morgan);

    await event.run(o, { links: 5, move: false });

    const stay = [
      "by another owner",
      "extended by another owner",
      "of the admin socket",
    ];
    // Gone from the disk too: nothing comes back with a restart or the role.
    const onDisk = linkRows().map((row) => row.tokenPrefix);
    const left = Object.entries(links).filter(([, l]) =>
      onDisk.includes(l.prefix),
    );
    expect(left.map(([name]) => name)).toEqual([
      ...stay,
      ...(event.keepsOwn ? ["own"] : []),
    ]);
    const open: string[] = [];
    for (const [name, l] of Object.entries(links))
      if (await works(l)) open.push(name);
    expect(open).toEqual(stay);
    expect(await othersMove.use()).toBe("open");
  });

  const moves = [
    ["the code of", moveCode, 403],
    ["the new office that paired in", pairedMove, 401],
  ] as const;
  it.each(
    events.flatMap(([name, event]) =>
      moves.map(
        ([what, make, status]) => [name, what, event, make, status] as const,
      ),
    ),
  )("%s: %s their office move", async (_n, _w, event, make, status) => {
    const o = await officeOf(event);
    const it = await make(o.srv, o.anna);
    expect(await it.use()).toBe("open");
    // The live pass keeps the list of every file here.
    const scratch = join(STATE_ROOT, officeMove.MOVE_SCRATCH_DIR);
    mkdirSync(scratch, { recursive: true });

    await event.run(o, { links: 0, move: true });

    expect(await it.use()).toBe(status);
    expect([existsSync(MOVE_FILE), existsSync(scratch)]).toEqual([
      false,
      false,
    ]);
    expect(
      auditStore
        .officeAuditStore()
        .list({ operation: "office.cancelMove", limit: 10 })
        .items.map((e) => [e.actor.kind, e.actor.id]),
    ).toEqual([event.actor()]);
  });

  it("a delete: the move of an earlier release, which kept only the name", async () => {
    const o = await officeOf();
    const paired = await pairedMove(o.srv, o.anna);
    const { byId, ...old } = JSON.parse(readFileSync(MOVE_FILE, "utf8"));
    expect(byId).toBe(idOf("Anna"));
    writeFileSync(MOVE_FILE, JSON.stringify(old));
    expect(await paired.use()).toBe("open");
    await EVENTS[0].run(o, { links: 0, move: true });
    expect(await paired.use()).toBe(401);
  });
});

// As after an end that failed and a restart: the rows and the file are there.
describe("with nothing ended, a maker who is no owner now", () => {
  const changes: [string, () => void][] = [
    [
      "is a member",
      () => void updateUserById(idOf("Anna"), { role: "member" }),
    ],
    ["is gone", () => void deleteUserById(idOf("Anna"))],
  ];
  it.each(changes)(
    "%s: their link and their move open nothing",
    async (_name, change) => {
      const o = await officeOf();
      const made = await link(o, o.anna, person("Bo"));
      const others = await link(o, o.morgan, person("Eve"));
      const open = await moveCode(o.srv, o.anna);
      const kept = readFileSync(MOVE_FILE);
      rmSync(MOVE_FILE);
      const paired = await pairedMove(o.srv, o.anna);
      expect(await paired.use()).toBe("open");
      change();
      expect(await paired.use()).toBe(401);
      writeFileSync(MOVE_FILE, kept);
      expect(await open.use()).toBe(403);

      // They know the token, so nobody makes it work again.
      expect(await extend(o, o.morgan, made)).toEqual([409, "not_extendable"]);
      expect([await works(made), await works(others)]).toEqual([false, true]);
    },
  );
});

describe("a request that began before the change", () => {
  it("makes no link for somebody else, with their session or without one; their own is made", async () => {
    const o = await officeOf();
    const bo = person("Bo");
    const session = validateSession(o.anna)!.sessionIdHash;
    const annaId = idOf("Anna");
    updateUserById(annaId, { role: "member" });
    const made = async (
      userId: string,
      kind: InviteKind,
      callerSessionIdHash: string | null,
    ) => {
      const res = await mintInvite({
        userId,
        kind,
        createdBy: "Anna",
        createdById: annaId,
        ttlMs: INVITE_TTL_MS,
        callerSessionIdHash,
      });
      return res.ok ? "made" : res.code;
    };
    expect([
      await made(bo, "owner", session),
      await made(bo, "confirm", session),
      await made(annaId, "self", session),
      await made(annaId, "self", null),
    ]).toEqual(["NOT_AN_OWNER", "NOT_AN_OWNER", "made", "made"]);
    expect(await made(bo, "owner", null)).not.toBe("made");
    expect(await made(bo, "confirm", null)).not.toBe("made");
  });

  it("extends no link, so the link stays its maker's", async () => {
    const o = await officeOf();
    const others = await link(o, o.morgan, person("Eve"));
    const anna = getUserByName("Anna")!;
    updateUserById(anna.id, { role: "member" });
    expect(
      await extendInvite(others.prefix, { id: anna.id, name: anna.name }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(await works(others)).toBe(true);
  });

  it("makes no move code", async () => {
    await officeOf();
    const handler = officeMoveHandlers({
      stateRoot: STATE_ROOT,
      origin: () => "https://office.example.com",
      byName: () => "Anna",
      clearPreflights: () => {},
      moveIn: () => {
        throw new Error("not in this case");
      },
      now: () => new Date(),
    })["office.mintMoveCode"];
    const refusal = fail(403, "forbidden");
    const ctx = {
      req: new Request("https://office.example.com/api/office/move/code"),
      identity: { scope: "user", userId: idOf("Anna") },
      authorizeAgain: () => ({ refusal }),
    } as unknown as Parameters<typeof handler>[0];
    expect(await handler(ctx)).toEqual(refusal);
    expect(existsSync(MOVE_FILE)).toBe(false);
  });
});

// Each asks while a demotion or a sign-out of the caller, Anna, is under way.
describe("a change of a role that waited for the caller's own end", () => {
  const loses = {
    "the role": () => void updateUserById(idOf("Anna"), { role: "member" }),
    "the session": () => void evictSessionsOf(idOf("Anna")),
  };
  it.each([
    ["Bo", "owner", "the role", 403],
    ["Olga", "member", "the role", 403],
    ["Anna", "owner", "the role", 403],
    ["Bo", "owner", "the session", 401],
    ["Olga", "member", "the session", 401],
  ] as const)("%s to %s, without %s: %i", async (name, to, lost, status) => {
    const o = await officeOf();
    person("Bo");
    person("Olga", "owner");
    const roles = () =>
      ["Morgan", "Anna", "Bo", "Olga"].map((n) => getUserByName(n)?.role);
    const go = Promise.withResolvers<void>();
    const theirs = authStep(async () => {
      await go.promise;
      loses[lost]();
      return roles();
    });
    const waits = spyOn(authState, "mutate");
    undo.push(() => waits.mockRestore());
    const asked = api(o.srv, `/api/users/${name}`, {
      method: "PATCH",
      session: o.anna,
      body: { role: to },
    });
    // It passed the route's guard as an owner, and waits.
    await until(() => waits.mock.calls.length > 0);
    go.resolve();
    const after = await theirs;
    expect((await asked).status).toBe(status);
    expect(roles()).toEqual(after);
  });
});

describe("an end that is not saved", () => {
  it("the revoke says that the move is still open, ends the rest, and ends the move the next time", async () => {
    const o = await officeOf();
    const made = await link(o, o.anna, person("Bo"));
    const it = await moveCode(o.srv, o.anna);
    const mend = broken(blockMoveEnd);
    const res = await o.revoke();
    mend();
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      ok: false,
      sessions: 1,
      links: 1,
      move: false,
    });
    expect([await it.use(), await works(made)]).toEqual(["open", false]);
    expect(await o.revoke()).toMatchObject({
      status: 200,
      body: { ok: true, move: true },
    });
    expect(await it.use()).toBe(403);
  });

  it("the revoke says that the links still work, and ends the move", async () => {
    const o = await officeOf();
    const made = await link(o, o.anna, person("Bo"));
    const it = await moveCode(o.srv, o.anna);
    const mend = broken(blockLinkWrites);
    const res = await o.revoke();
    mend();
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ ok: false, links: 0, move: true });
    expect([await it.use(), await works(made)]).toEqual([403, true]);
  });

  // The move is over: what is left is a line in the log, or files to delete.
  it.each([
    [
      "its audit line",
      () => {
        const real = auditStore.recordAudit;
        const spy = spyOn(auditStore, "recordAudit").mockImplementation(
          (row) => {
            if (row.operation === "office.cancelMove")
              throw new Error("fixture: no audit row");
            return real(row);
          },
        );
        return () => spy.mockRestore();
      },
    ],
    [
      "the delete of its scratch",
      () => {
        const kept = join(STATE_ROOT, officeMove.MOVE_SCRATCH_DIR, "kept");
        mkdirSync(kept, { recursive: true });
        writeFileSync(join(kept, "list"), "x");
        chmodSync(kept, 0o500);
        return () => {
          if (existsSync(kept)) chmodSync(kept, 0o700);
        };
      },
    ],
  ])(
    "a move that ended counts as ended when %s fails",
    async (_name, block) => {
      const o = await officeOf();
      const it = await moveCode(o.srv, o.anna);
      const mend = broken(block);
      const res = await o.revoke();
      // The first move request of a process deletes the scratch too.
      mend();
      expect(res).toMatchObject({
        status: 200,
        body: { ok: true, move: true },
      });
      expect(await it.use()).toBe(403);
    },
  );

  it.each([
    ["by hand", "the move", blockMoveEnd, false],
    ["by hand", "the links", blockLinkWrites, false],
    ["by the owners group", "the move", blockMoveEnd, true],
    ["by the owners group", "the links", blockLinkWrites, true],
  ] as const)(
    "%s: the role goes, but does not come back before %s ended",
    async (_how, _what, block, byGroup) => {
      const o = await officeOf({ byGroup });
      const made = await link(o, o.anna, person("Bo"));
      const it = await moveCode(o.srv, o.anna);
      const role = () => getUserByName("Anna")?.role;
      const change = async (to: UserRole) =>
        byGroup
          ? await o.setGroup(to === "owner")
          : (await o.setRole(to)).status;

      const mend = broken(block);
      const down = await change("member");
      if (!byGroup) expect(down).toBe(200);
      expect([role(), await it.use()]).toEqual(["member", 403]);
      const up = await change("owner");
      if (!byGroup) expect(up).toBe(500);
      expect(role()).toBe("member");
      mend();

      await change("owner");
      expect(role()).toBe("owner");
      expect([await it.use(), await works(made)]).toEqual([403, false]);
      expect([existsSync(MOVE_FILE), rowsFor(idOf("Bo"))]).toEqual([false, []]);
    },
  );
});

describe("a member with the name of the admin socket's links", () => {
  const renamed = async () => {
    const o = await officeOf();
    const annaId = idOf("Anna");
    const res = await api(o.srv, "/api/users/Anna", {
      method: "PATCH",
      session: o.anna,
      body: { name: ADMIN_CLI_CREATED_BY },
    });
    expect(res.status).toBe(200);
    return { o, annaId };
  };

  it("makes links that end with them, and that sign in as any owner's link", async () => {
    const { o, annaId } = await renamed();
    const bo = person("Bo");
    const accepted = await acceptInvite((await link(o, o.anna, bo)).token, {
      userAgent: "test",
    });
    if (!accepted.ok) throw new Error(accepted.error);
    expect(listActiveSessionsForUserId(bo).map((s) => s.source)).toEqual([
      "invite",
    ]);

    const made = await link(o, o.anna, bo);
    person("Cy");
    const socket = await adminLink("Cy");
    await companyStep((endRefused) => endRefused(annaId));
    expect([
      await works(made),
      await works({ token: socket, prefix: "" }),
    ]).toEqual([false, true]);
  });

  it("makes the sign-in link of the Address settings with their id", async () => {
    const { o, annaId } = await renamed();
    const res = await api(o.srv, "/api/office/access", {
      method: "PUT",
      session: o.anna,
      body: { externalAccess: true, publicOrigin: "https://other.example.com" },
    });
    expect(res.status).toBe(200);
    expect(res.body.signInUrl).toEqual(expect.any(String));
    expect(rowsFor(annaId).map((row) => row.createdById)).toEqual([annaId]);
  });
});
