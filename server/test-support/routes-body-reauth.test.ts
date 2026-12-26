// A request's credential is read again after its body arrives (task 6998dc65).
// The front door resolves the identity before the body; a sender who holds
// the body open can then finish it after a revoke, an expiry, a sign-out, a
// killed agent or a pack change. Each case here opens a write with the body
// held, waits until the front door admitted it, changes the credential, and
// only then sends the rest. The write must run on the credential as it is
// after the body: a dead one gets 401 and writes nothing, a narrowed one is
// refused, a widened one gets the wider rights.
//
// Seam: startTestServer() over real HTTP, except /mcp/files, whose endpoint
// takes the re-read as an argument (folder-mcp-endpoint.ts). Zero LLM.

import {
  afterEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getUserByName } from "../users.ts";
import { listApiTokens } from "../api-tokens.ts";
import { listActiveSessionsForUserId } from "../auth.ts";
import { mintAgentToken, revokeAgentToken } from "../identity/tokens.ts";
import { STATE_ROOT } from "../config.ts";
import { beginMemberRemoval, MEMBER_BEING_REMOVED } from "../member-removal.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import type { ApiTokenCreateRes } from "../../shared/contract-shapes.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  FOLDER_FILES_MCP_PATH,
  handleFolderMcpRequest,
  type FolderFilesAgent,
  type FolderMcpDeps,
} from "../folder-mcp-endpoint.ts";
import type { FolderFilesRequest } from "../folder-files.ts";
import type { Identity } from "../identity/index.ts";

let server: TestServer | null = null;
// Held requests a failed case left open: sent before the server stops.
const open: (() => void)[] = [];
afterEach(async () => {
  setSystemTime();
  for (const release of open.splice(0)) release();
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, label: string, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await sleep(5);
  }
}

interface Res {
  status: number;
  body: unknown;
}
const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
const outcome = (res: Res) => ({ status: res.status, code: codeOf(res) });
// A refusal by the token's limits (or the member's pack) names the area it
// lacks: the executor spreads the detail into the error.
const limited = (res: Res) => ({
  status: res.status,
  code: codeOf(res),
  area: (res.body as { error?: { area?: string } } | null)?.error?.area,
});

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 1,
]);

// Morgan owns the office; Casey is a member with the first room.
async function office() {
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  });
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Casey");
  const room = srv.agentManager.getRooms()[0].id;
  const o = {
    srv,
    owner: owner.rawSessionId,
    ownerId: getUserByName(owner.username)!.id,
    casey: member.rawSessionId,
    caseyName: member.username,
    caseyId: getUserByName(member.username)!.id,
    room,
  };
  return o;
}
type Office = Awaited<ReturnType<typeof office>>;

async function call(
  o: Office,
  method: string,
  path: string,
  auth: { session?: string; bearer?: string },
  body?: unknown,
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (auth.bearer) headers["Authorization"] = `Bearer ${auth.bearer}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await o.srv.http(path, {
    method,
    headers,
    rawSessionId: auth.session,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function mintApiToken(o: Office, session: string) {
  const res = await call(
    o,
    "POST",
    "/api/me/api-tokens",
    { session },
    { name: "Script", expiresInDays: 30 },
  );
  expect(res.status).toBe(201);
  const created = res.body as ApiTokenCreateRes;
  return { raw: created.token, id: created.apiToken.id };
}

function setPack(o: Office, pack: MemberPack | null) {
  return call(
    o,
    "PUT",
    `/api/users/${o.caseyName}/access`,
    { session: o.owner },
    { allowedRooms: [o.room], pack },
  );
}

async function spawn(o: Office, name: string): Promise<AgentInfo> {
  const agent = await o.srv.agentManager.spawn(
    name,
    o.srv.workDir,
    "default",
    undefined,
    undefined,
    o.room,
    undefined,
    undefined,
    undefined,
    undefined,
    "claude",
    undefined,
    o.ownerId,
  );
  if (!agent) throw new Error(`spawn failed: ${name}`);
  return agent;
}

// What changes when the front door has admitted a request: the token's last
// use, the session's last sight, or (for an agent token) the front door's
// read of the agent's session. A request is held until this moves.
type Stamp = () => unknown;
const apiTokenStamp =
  (userId: string, tokenId: string): Stamp =>
  () =>
    listApiTokens(userId).find((t) => t.id === tokenId)?.lastUsedAt;
const sessionStamp =
  (userId: string): Stamp =>
  () =>
    listActiveSessionsForUserId(userId)
      .map((s) => s.lastSeenAt)
      .join(",");
function agentStamp(o: Office): Stamp {
  const spy = spyOn(o.srv.agentManager, "getCurrentSessionId");
  return () => spy.mock.calls.length;
}

// Sends `bytes` to `path` with the last byte held back. Resolves once the
// front door admitted the request (stamp moved); `finish` sends the last byte
// and gives the answer.
async function held(
  o: Office,
  stamp: Stamp,
  init: {
    method: string;
    path: string;
    bytes: Uint8Array;
    contentType: string;
    bearer?: string;
    session?: string;
    accept?: string;
  },
): Promise<{ finish: () => Promise<Res> }> {
  const before = stamp();
  // Two stamps in one millisecond would read as no change.
  await sleep(2);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  open.push(release);
  const { bytes } = init;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(bytes.slice(0, bytes.length - 1));
      await gate;
      controller.enqueue(bytes.slice(bytes.length - 1));
      controller.close();
    },
  });
  const headers: Record<string, string> = {
    "Content-Type": init.contentType,
  };
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  if (init.accept) headers["Accept"] = init.accept;
  const answer = o.srv
    .http(init.path, {
      method: init.method,
      headers,
      rawSessionId: init.session,
      body,
      // @ts-expect-error - Bun accepts duplex for a streamed request body.
      duplex: "half",
    })
    .then(
      async (res) => ({
        status: res.status,
        body: await res.json().catch(() => null),
      }),
      // A reset is an answer too; an unhandled one would fail the next case.
      (err: unknown) => ({ status: -1, body: String(err) }),
    );
  await until(() => stamp() !== before, "the front door admits the request");
  return {
    finish: async () => {
      release();
      return answer;
    },
  };
}

const jsonBytes = (body: unknown) =>
  new TextEncoder().encode(JSON.stringify(body));

// A task created with `title` exists, as the owner sees the board.
async function taskExists(o: Office, title: string): Promise<boolean> {
  const res = await call(o, "GET", "/api/tasks", { session: o.owner });
  expect(res.status).toBe(200);
  const tasks = (res.body as { tasks?: { title: string }[] }).tasks ?? res.body;
  return (tasks as { title: string }[]).some((t) => t.title === title);
}

// Opens POST /api/tasks with the body held, runs `change`, and finishes it.
async function createTaskAcross(
  o: Office,
  auth: { bearer?: string; session?: string },
  stamp: Stamp,
  title: string,
  change: () => Promise<void> | void,
): Promise<Res> {
  const req = await held(o, stamp, {
    method: "POST",
    path: "/api/tasks",
    bytes: jsonBytes({ title }),
    contentType: "application/json",
    ...auth,
  });
  await change();
  return req.finish();
}

describe("a JSON body: the write runs on the credential as it is after the body", () => {
  it("an owner's full token revoked while the body is held sets no instructions", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.owner);
    const stamp = apiTokenStamp(o.ownerId, token.id);
    const read = async () =>
      (await call(o, "GET", "/api/office/instructions", { session: o.owner }))
        .body as { instructions: string; version: string };

    // Control: the same held write with nothing changed lands.
    const first = await read();
    const control = await held(o, stamp, {
      method: "PUT",
      path: "/api/office/instructions",
      bytes: jsonBytes({ instructions: "control", version: first.version }),
      contentType: "application/json",
      bearer: token.raw,
    });
    expect((await control.finish()).status).toBe(200);
    expect((await read()).instructions).toBe("control");

    const second = await read();
    const req = await held(o, stamp, {
      method: "PUT",
      path: "/api/office/instructions",
      bytes: jsonBytes({
        instructions: "after revoke",
        version: second.version,
      }),
      contentType: "application/json",
      bearer: token.raw,
    });
    const revoke = await call(o, "DELETE", `/api/me/api-tokens/${token.id}`, {
      session: o.owner,
    });
    expect(revoke.status).toBeLessThan(300);
    expect(outcome(await req.finish())).toEqual({
      status: 401,
      code: "unauthenticated",
    });
    expect((await read()).instructions).toBe("control");
  });

  it("a token that expires while the body is held creates no task", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.casey);
    const stamp = apiTokenStamp(o.caseyId, token.id);
    const control = await createTaskAcross(
      o,
      { bearer: token.raw },
      stamp,
      "expiry control",
      () => {},
    );
    expect(control.status).toBe(201);

    const res = await createTaskAcross(
      o,
      { bearer: token.raw },
      stamp,
      "after expiry",
      () => {
        // The token was minted for 30 days.
        setSystemTime(new Date(Date.now() + 31 * 24 * 60 * 60 * 1000));
      },
    );
    setSystemTime();
    expect(outcome(res)).toEqual({ status: 401, code: "unauthenticated" });
    expect(await taskExists(o, "after expiry")).toBe(false);
  });

  it("a pack given to the member while the body is held refuses the write", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.casey);
    const stamp = apiTokenStamp(o.caseyId, token.id);
    expect(
      (await createTaskAcross(o, { bearer: token.raw }, stamp, "c", () => {}))
        .status,
    ).toBe(201);

    const res = await createTaskAcross(
      o,
      { bearer: token.raw },
      stamp,
      "after the pack",
      async () => {
        expect((await setPack(o, MEMBER_PACK_PRESETS.readOnly)).status).toBe(
          200,
        );
      },
    );
    expect(limited(res)).toEqual({
      status: 403,
      code: "forbidden",
      area: "tasks",
    });
    expect(await taskExists(o, "after the pack")).toBe(false);
  });

  it("a pack given to a member signed in by session while the body is held refuses the write", async () => {
    const o = await office();
    const stamp = sessionStamp(o.caseyId);
    expect(
      (await createTaskAcross(o, { session: o.casey }, stamp, "c", () => {}))
        .status,
    ).toBe(201);

    const res = await createTaskAcross(
      o,
      { session: o.casey },
      stamp,
      "session after the pack",
      async () => {
        expect((await setPack(o, MEMBER_PACK_PRESETS.readOnly)).status).toBe(
          200,
        );
      },
    );
    expect(limited(res)).toEqual({
      status: 403,
      code: "forbidden",
      area: "tasks",
    });
    expect(await taskExists(o, "session after the pack")).toBe(false);
  });

  it("a pack taken off the member while the body is held lets the write through", async () => {
    // The identity after the body wins outright: not the stale one, and not
    // both together.
    const o = await office();
    expect((await setPack(o, MEMBER_PACK_PRESETS.readOnly)).status).toBe(200);
    const token = await mintApiToken(o, o.casey);
    const stamp = apiTokenStamp(o.caseyId, token.id);
    // Control: under the pack the held write is refused.
    expect(
      limited(
        await createTaskAcross(
          o,
          { bearer: token.raw },
          stamp,
          "under the pack",
          () => {},
        ),
      ),
    ).toEqual({ status: 403, code: "forbidden", area: "tasks" });

    const res = await createTaskAcross(
      o,
      { bearer: token.raw },
      stamp,
      "pack lifted",
      async () => {
        expect((await setPack(o, null)).status).toBe(200);
      },
    );
    expect(res.status).toBe(201);
    expect(await taskExists(o, "pack lifted")).toBe(true);
  });

  it("a session signed out while the body is held creates no task", async () => {
    const o = await office();
    const stamp = sessionStamp(o.caseyId);
    expect(
      (await createTaskAcross(o, { session: o.casey }, stamp, "c", () => {}))
        .status,
    ).toBe(201);

    const res = await createTaskAcross(
      o,
      { session: o.casey },
      stamp,
      "after sign-out",
      async () => {
        expect(
          (
            await call(o, "DELETE", "/api/sessions/current", {
              session: o.casey,
            })
          ).status,
        ).toBeLessThan(300);
      },
    );
    expect(outcome(res)).toEqual({ status: 401, code: "unauthenticated" });
    expect(await taskExists(o, "after sign-out")).toBe(false);
  });

  it("an agent killed while its token's body is held creates no task", async () => {
    const o = await office();
    const agent = await spawn(o, "Worker");
    const token = mintAgentToken(agent.id, o.ownerId, true);
    const stamp = agentStamp(o);
    expect(
      (await createTaskAcross(o, { bearer: token }, stamp, "c", () => {}))
        .status,
    ).toBe(201);

    const res = await createTaskAcross(
      o,
      { bearer: token },
      stamp,
      "after the kill",
      async () => {
        expect(
          (
            await call(o, "DELETE", `/api/agents/${agent.id}`, {
              session: o.owner,
            })
          ).status,
        ).toBeLessThan(300);
      },
    );
    expect(outcome(res)).toEqual({ status: 401, code: "unauthenticated" });
    expect(await taskExists(o, "after the kill")).toBe(false);
  });

  it("a bearer revoked while the body is held does not fall back to the cookie sent with it", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.casey);
    const stamp = apiTokenStamp(o.caseyId, token.id);
    const res = await createTaskAcross(
      o,
      { bearer: token.raw, session: o.casey },
      stamp,
      "no fallback",
      async () => {
        expect(
          (
            await call(o, "DELETE", `/api/me/api-tokens/${token.id}`, {
              session: o.casey,
            })
          ).status,
        ).toBeLessThan(300);
      },
    );
    expect(outcome(res)).toEqual({ status: 401, code: "unauthenticated" });
    expect(await taskExists(o, "no fallback")).toBe(false);
    // The cookie itself still works: the 401 is the bearer's.
    expect(
      (await call(o, "GET", "/api/tasks", { session: o.casey })).status,
    ).toBe(200);
  });
});

// Every file under the state folder whose name holds `marker`.
function savedWith(marker: string): string[] {
  return (readdirSync(STATE_ROOT, { recursive: true }) as string[]).filter(
    (p) => p.includes(marker),
  );
}

async function multipart(field: string, name: string, type: string) {
  const fd = new FormData();
  fd.append(field, new File([`bytes of ${name}`], name, { type }));
  const res = new Response(fd);
  return {
    contentType: res.headers.get("content-type")!,
    bytes: new Uint8Array(await res.arrayBuffer()),
  };
}

describe("a body the handler reads: the credential is read again at its end", () => {
  // The four multipart routes, with the owner's full API token revoked, or
  // (for the old upload path, which takes no API token) a member's session
  // signed out: the last owner session cannot sign out.
  const routes: {
    opId: string;
    path: (agentId: string) => string;
    field: string;
    type: string;
    saves: boolean;
    by?: "session";
  }[] = [
    {
      opId: "agents.upload",
      path: (id) => `/api/agents/${id}/uploads`,
      field: "file",
      type: "text/plain",
      saves: true,
    },
    {
      opId: "chatFiles.upload",
      path: (id) => `/api/upload/${id}`,
      field: "file",
      type: "text/plain",
      saves: true,
      by: "session",
    },
    {
      opId: "membersChat.upload",
      path: () => "/api/members-chat/uploads",
      field: "files",
      type: "text/plain",
      saves: true,
    },
    // No voice key in the office: the handler answers after the read without
    // a transcription, so only the answer shows which identity ran it.
    {
      opId: "voice.transcribe",
      path: () => "/api/voice/transcribe",
      field: "audio",
      type: "audio/webm",
      saves: false,
    },
  ];

  for (const route of routes) {
    it(`${route.opId}: a credential that dies during the upload saves nothing`, async () => {
      const o = await office();
      const agent = await spawn(o, "Worker");
      const token = await mintApiToken(o, o.owner);
      const bySession = route.by === "session";
      if (bySession) expect((await setPack(o, null)).status).toBe(200);
      const stamp = bySession
        ? sessionStamp(o.caseyId)
        : apiTokenStamp(o.ownerId, token.id);
      const send = async (name: string, change: () => Promise<void>) => {
        const form = await multipart(route.field, name, route.type);
        const req = await held(o, stamp, {
          method: "POST",
          path: route.path(agent.id),
          bytes: form.bytes,
          contentType: form.contentType,
          ...(bySession ? { session: o.casey } : { bearer: token.raw }),
        });
        await change();
        return req.finish();
      };

      const controlName = `reauth-control-${route.opId}.txt`;
      const control = await send(controlName, async () => {});
      expect(control.status).not.toBe(401);
      if (route.saves) {
        expect(control.status).toBe(200);
        expect(savedWith(controlName).length).toBeGreaterThan(0);
      }

      const name = `reauth-revoked-${route.opId}.txt`;
      const res = await send(name, async () => {
        const revoke = bySession
          ? await call(o, "DELETE", "/api/sessions/current", {
              session: o.casey,
            })
          : await call(o, "DELETE", `/api/me/api-tokens/${token.id}`, {
              session: o.owner,
            });
        expect(revoke.status).toBeLessThan(300);
      });
      expect(outcome(res)).toEqual({ status: 401, code: "unauthenticated" });
      expect(savedWith(name)).toEqual([]);
    });
  }

  it("membersChat.upload: a pack given during the upload refuses it on the fresh identity", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.casey);
    const stamp = apiTokenStamp(o.caseyId, token.id);
    const send = async (name: string, change: () => Promise<void>) => {
      const form = await multipart("files", name, "text/plain");
      const req = await held(o, stamp, {
        method: "POST",
        path: "/api/members-chat/uploads",
        bytes: form.bytes,
        contentType: form.contentType,
        bearer: token.raw,
      });
      await change();
      return req.finish();
    };
    const control = await send("reauth-pack-control.txt", async () => {});
    expect(control.status).toBe(200);

    const res = await send("reauth-pack.txt", async () => {
      expect((await setPack(o, MEMBER_PACK_PRESETS.readOnly)).status).toBe(200);
    });
    expect(limited(res)).toEqual({
      status: 403,
      code: "forbidden",
      area: "membersChat",
    });
    expect(savedWith("reauth-pack.txt")).toEqual([]);
  });

  it("membersChat.upload: a removal of the member that starts during the upload refuses it", async () => {
    const o = await office();
    const stamp = sessionStamp(o.caseyId);
    const send = async (name: string, change: () => void) => {
      const form = await multipart("files", name, "text/plain");
      const req = await held(o, stamp, {
        method: "POST",
        path: "/api/members-chat/uploads",
        bytes: form.bytes,
        contentType: form.contentType,
        session: o.casey,
      });
      change();
      return req.finish();
    };
    const control = await send("reauth-removal-control.txt", () => {});
    expect(control.status).toBe(200);

    let end = () => {};
    try {
      const res = await send("reauth-removal.txt", () => {
        const began = beginMemberRemoval(o.caseyId, o.ownerId);
        if (!began.ok) throw new Error("the removal did not begin");
        end = began.removal.end;
      });
      expect(outcome(res)).toEqual({ status: 409, code: MEMBER_BEING_REMOVED });
    } finally {
      end();
    }
    expect(savedWith("reauth-removal.txt")).toEqual([]);
  });

  describe("apps.setThumbnail", () => {
    // An app registered by the owner's agent, whose token uploads.
    async function app() {
      const o = await office();
      const bot = await spawn(o, "AppBot");
      const token = mintAgentToken(bot.id, o.ownerId);
      const reg = await call(
        o,
        "POST",
        "/api/apps",
        { bearer: token },
        {
          name: "hello",
          command: "bun run serve.ts",
          memoryMb: 256,
          cpus: 0.5,
          cwd: o.srv.workDir,
        },
      );
      expect(reg.status).toBe(201);
      writeFileSync(join(o.srv.workDir, "shot.png"), PNG);
      return { o, bot, token, stamp: agentStamp(o) };
    }
    const thumbs = () => {
      const dir = join(STATE_ROOT, "apps", "thumbnails", "hello");
      return existsSync(dir)
        ? (readdirSync(dir, { recursive: true }) as string[]).length
        : 0;
    };
    // The raw form kills the agent. The JSON form reads the file as the
    // agent's manager, which a killed agent no longer has, so there the token
    // alone dies (as a stop change rotates it) and the agent stays.
    const forms = [
      { form: "raw image", bytes: PNG, contentType: "image/png", kill: true },
      {
        form: "JSON path",
        bytes: jsonBytes({ path: "shot.png" }),
        contentType: "application/json",
        kill: false,
      },
    ];

    for (const f of forms) {
      it(`${f.form}: the agent's token dead during the upload stores no picture`, async () => {
        const { o, bot, token, stamp } = await app();
        const control = await held(o, stamp, {
          method: "PUT",
          path: "/api/apps/hello/thumbnail",
          bytes: f.bytes,
          contentType: f.contentType,
          bearer: token,
        });
        expect((await control.finish()).status).toBe(200);
        const stored = thumbs();
        expect(stored).toBeGreaterThan(0);

        const req = await held(o, stamp, {
          method: "PUT",
          path: "/api/apps/hello/thumbnail",
          bytes: f.bytes,
          contentType: f.contentType,
          bearer: token,
        });
        if (f.kill) {
          const kill = await call(o, "DELETE", `/api/agents/${bot.id}`, {
            session: o.owner,
          });
          expect(kill.status).toBeLessThan(300);
        } else revokeAgentToken(bot.id);
        expect(outcome(await req.finish())).toEqual({
          status: 401,
          code: "unauthenticated",
        });
        expect(thumbs()).toBe(stored);
      });
    }
  });
});

describe("/mcp: a tool call runs on the token as it is at the call", () => {
  it("a token revoked while the call's body is held posts nothing", async () => {
    const o = await office();
    const token = await mintApiToken(o, o.owner);
    const stamp = apiTokenStamp(o.ownerId, token.id);
    const post = async (text: string, change: () => Promise<void>) => {
      const req = await held(o, stamp, {
        method: "POST",
        path: "/mcp",
        bytes: jsonBytes({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "room_chat_post",
            arguments: { roomId: o.room, text },
          },
        }),
        contentType: "application/json",
        accept: "application/json, text/event-stream",
        bearer: token.raw,
      });
      await change();
      return req.finish();
    };
    const posted = async (text: string) => {
      const res = await call(o, "GET", `/api/rooms/${o.room}/chat`, {
        session: o.owner,
      });
      expect(res.status).toBe(200);
      return JSON.stringify(res.body).includes(text);
    };

    const control = await post("reauth mcp control", async () => {});
    expect(control.status).toBe(200);
    expect(await posted("reauth mcp control")).toBe(true);

    const res = await post("reauth mcp revoked", async () => {
      const revoke = await call(o, "DELETE", `/api/me/api-tokens/${token.id}`, {
        session: o.owner,
      });
      expect(revoke.status).toBeLessThan(300);
    });
    // The JSON-RPC exchange itself answers; the tool reports the refusal.
    expect(res.status).toBe(200);
    expect(
      (res.body as { result?: { isError?: boolean } }).result?.isError,
    ).toBe(true);
    expect(await posted("reauth mcp revoked")).toBe(false);
  });
});

describe("/mcp/files: each tool call reads the token and the agent again", () => {
  const AGENT_ID = "agent-files-1";
  const identity = {
    scope: "agent",
    userId: "user-1",
    agentId: AGENT_ID,
    agentAccess: "folder",
  } as Identity;
  const CODEX_AT = (access: FolderFilesAgent["access"]): FolderFilesAgent => ({
    agentType: "codex",
    access,
    folder: "/srv/agent-folder",
    codexHome: "/srv/codex-home",
  });

  // One tools/call whose body runs `onRead` when the endpoint reads it: after
  // the endpoint's own check at the top, before the tool runs.
  async function toolCall(
    resolveAgain: () => Identity | null,
    agentAt: { agent: FolderFilesAgent | null },
    onRead: () => void,
  ) {
    const runs: FolderFilesRequest[] = [];
    const deps: FolderMcpDeps = {
      agentNow: (id) => (id === AGENT_ID ? agentAt.agent : null),
      run: async (req) => {
        runs.push(req);
        return { ok: true, text: "L1: hello" };
      },
    };
    const bytes = jsonBytes({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "read_file", arguments: { file_path: "a.txt" } },
    });
    let read = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!read) onRead();
        read = true;
        controller.enqueue(bytes);
        controller.close();
      },
    });
    const res = await handleFolderMcpRequest(
      new Request(`http://127.0.0.1:4000${FOLDER_FILES_MCP_PATH}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
        // @ts-expect-error - Bun accepts duplex for a streamed request body.
        duplex: "half",
      }),
      identity,
      deps,
      resolveAgain,
    );
    const json = (await res.json()) as {
      result?: { isError?: boolean };
      error?: unknown;
    };
    return { status: res.status, json, runs, read };
  }

  it("runs the tool when the token and the agent are unchanged", async () => {
    const r = await toolCall(
      () => identity,
      { agent: CODEX_AT("folder") },
      () => {},
    );
    expect(r.read).toBe(true);
    expect(r.json.result?.isError).toBeFalsy();
    expect(r.runs.length).toBe(1);
  });

  it("a token dead by the time of the call runs no tool", async () => {
    let dead = false;
    const r = await toolCall(
      () => (dead ? null : identity),
      { agent: CODEX_AT("folder") },
      () => {
        dead = true;
      },
    );
    expect(r.read).toBe(true);
    expect(r.json.result?.isError).toBe(true);
    expect(r.runs.length).toBe(0);
  });

  it("an agent moved off the folder stop during the body runs no tool", async () => {
    const at = { agent: CODEX_AT("folder") as FolderFilesAgent | null };
    const r = await toolCall(
      () => identity,
      at,
      () => {
        at.agent = CODEX_AT("chat");
      },
    );
    expect(r.read).toBe(true);
    expect(r.json.result?.isError).toBe(true);
    expect(r.runs.length).toBe(0);
  });
});
