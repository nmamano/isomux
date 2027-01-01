// The office of routes-request-ids*.test.ts: an owner, and two plain members,
// Bob and Carol. Both reach the room "shared"; each has a room of their own
// that the other does not reach. Bob makes the requests, and his items are
// made new for each request that must succeed. Carol has one item of each
// kind, with MARK in each text of hers.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentInfo } from "../../shared/types.ts";
import type { ApiTokenLimits } from "../../shared/api-token-limits.ts";
import { mintApiToken } from "../api-tokens.ts";
import { appRegistry } from "../app-registry.ts";
import {
  INVITE_TTL_MS,
  acceptInvite,
  mintInvite,
  validateSession,
} from "../auth.ts";
import { resolveIdentityForRequest } from "../auth-middleware.ts";
import {
  writeBots,
  writeDiscordRoutes,
  readDiscordRoutes,
} from "../discord/store.ts";
import type { Identity } from "../identity/index.ts";
import { COPY_SETUP_FILE, type CopySetupFile } from "../office-copy-pause.ts";
import { readCopySetup } from "../office-copy-setup.ts";
import { getAgentTokenRaw, getRunTokenRaw } from "../identity/tokens.ts";
import {
  readRoutes as readTelegramRoutes,
  writeBot,
  writeRoutes as writeTelegramRoutes,
} from "../telegram/store.ts";
import {
  readGmailRoutes,
  writeAccount as writeGmailAccount,
  writeGmailRoutes,
} from "../gmail/store.ts";
import { getUserByName, updateUserById } from "../users.ts";
import {
  readRoutes as readWhatsAppRoutes,
  writeRoutes as writeWhatsAppRoutes,
} from "../whatsapp/routes-store.ts";
import { writeLink } from "../whatsapp/store.ts";
import { _testSetCompanySignInReady } from "../../shared/company-sign-in.ts";
import {
  ORIGIN as OFFICE,
  bringAccount,
  goLive,
  newProvider,
  offered,
} from "./company-sign-in-fixture.ts";
import { createFakeSudo } from "./fake-sudo.ts";
import { FakeBackend } from "./fake-backend.ts";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import {
  installProviders,
  removeProviders,
  type OidcTestProvider,
} from "./oidc-test-provider.ts";

// In every private text of Carol's.
export const MARK = "zq-carol-private";
// A message with this text starts a turn that stays open.
export const HOLD = "hold-the-turn";

export type CallerName =
  | "session"
  | "agent"
  | "privileged agent"
  | "api token"
  | "limited api token"
  | "app"
  | "schedule run";

export interface Caller {
  name: CallerName;
  auth: Record<string, string>;
  // As the server resolves the credential now.
  identity: () => Identity;
  // The caller's own agent, app or run.
  self: {
    agentId?: string;
    appName?: string;
    ownerAgentId?: string;
    cronjobId?: string;
    runId?: string;
  };
}

export interface Person {
  name: string;
  userId: string;
  session: string;
  // The room only this member (and the owner) reaches.
  room: string;
  mark: string;
}

export interface World {
  srv: TestServer;
  backend: FakeBackend;
  // Company sign-in is live at it.
  provider: OidcTestProvider;
  shared: string;
  owner: Person;
  bob: Person;
  carol: Person;
  sockets: TestSocket[];
  bobsAgents: Set<string>;
  bobsApps: Set<string>;
  // Ends the server.
  close: () => Promise<void>;
}

// An answer, read by field name.
type Json = ReturnType<typeof JSON.parse>;

export async function call(
  w: World,
  method: string,
  path: string,
  auth: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; text: string; json: Json }> {
  const { session, ...headers } = auth;
  const res = await w.srv.http(path, {
    method,
    headers: {
      ...headers,
      ...(body === undefined || body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
    },
    ...(session ? { rawSessionId: session } : {}),
    body:
      body === undefined
        ? undefined
        : body instanceof FormData
          ? body
          : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

// A request that sets an item up: it must succeed.
export async function must(
  w: World,
  method: string,
  path: string,
  auth: Record<string, string>,
  body?: unknown,
): Promise<Json> {
  const res = await call(w, method, path, auth, body);
  if (res.status >= 300)
    throw new Error(`setup ${method} ${path}: ${res.status} ${res.text}`);
  return res.json;
}

export const as = (p: Person): Record<string, string> => ({
  session: p.session,
});
export const bearer = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
});
export const agentAuth = (agentId: string): Record<string, string> =>
  bearer(getAgentTokenRaw(agentId)!);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const ORIGIN = `chrome-extension://${"a".repeat(32)}`;
// The paired browsers and computers are only read at boot, so the world makes
// a stock of them. Bob's requests take one each.
const DEVICES = 40;
const deviceId = (p: string, n: number) => `${p}-device-${n}`;

// No request of the walk leaves this machine: a call to an outside service
// fails, and a key in the shell of the test run is not there.
function stayHome(): () => void {
  const real = globalThis.fetch;
  const keys = Object.entries(process.env).filter(([name]) =>
    /_API_KEY$/.test(name),
  );
  for (const [name] of keys) delete process.env[name];
  globalThis.fetch = Object.assign(
    async (...args: Parameters<typeof fetch>) => {
      const [to] = args;
      const { hostname } = new URL(to instanceof Request ? to.url : String(to));
      if (hostname !== "127.0.0.1" && hostname !== "localhost")
        throw new Error(`the walk calls no outside service (${hostname})`);
      return real(...args);
    },
    { preconnect: real.preconnect },
  );
  return () => {
    globalThis.fetch = real;
    for (const [name, value] of keys) process.env[name] = value;
  };
}

export async function openWorld(): Promise<World> {
  const leaveHome = stayHome();
  const backend = new FakeBackend({
    newSessionId: () => crypto.randomUUID(),
    session: {
      slashCommands: ["walk"],
      onSend: (text, _a, s) => {
        if (!text.includes(HOLD)) s.completeTurn({ text: "ok" });
      },
    },
  });
  const sudo = createFakeSudo();
  sudo.setPassword("walk");
  let srv = await startTestServer({
    fakeBackend: backend,
    startServer: {
      sudoPath: sudo.path,
      webPushFetch: async () => new Response(null, { status: 201 }),
    },
  });
  const ownerSeed = await srv.seedOwner("Morgan");
  const ordinary = srv.agentManager.getOrdinaryRooms()[0].id;
  const bobSeed = await srv.seedMember("Bob");
  const carolSeed = await srv.seedMember("Carol");
  const danaSeed = await srv.seedMember(STRANGER);
  const id = (s: SeededIdentity) => getUserByName(s.username)!.id;
  const roomOf = (name: string) => srv.agentManager.createRoom(name);
  const bobRoom = roomOf("Bobs");
  const carolRoom = roomOf(`${MARK} room`);
  for (const [seed, room] of [
    [bobSeed, bobRoom],
    [carolSeed, carolRoom],
  ] as const)
    if (!updateUserById(id(seed), { allowedRooms: [ordinary, room] }).ok)
      throw new Error("setup: rooms");
  const stock = (p: string, more: Record<string, unknown>) =>
    Array.from({ length: DEVICES }, (_, n) => ({
      id: deviceId(p, n),
      name: `${p} ${n}`,
      hash: sha(`${p}-${n}`),
      ...more,
      pairedAt: 1,
    }));
  if (!updateUserById(id(danaSeed), { allowedRooms: [] }).ok)
    throw new Error("setup: Dana's rooms");
  // An https address with a domain of its own gives the apps their hosts.
  const access = await srv.http("/api/office/access", {
    method: "PUT",
    rawSessionId: ownerSeed.rawSessionId,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      externalAccess: true,
      publicOrigin: OFFICE,
    }),
  });
  if (!access.ok) throw new Error(`setup: address ${access.status}`);
  srv = await srv.restart({
    beforeBoot: () => {
      for (const [file, key, version, more] of [
        ["browser-connections.json", "browsers", 2, { origin: ORIGIN }],
        ["computers.json", "computers", 1, {}],
      ] as const)
        writeFileSync(
          join(srv.stateRoot, file),
          JSON.stringify({
            version,
            members: {
              [id(bobSeed)]: { [key]: stock("bob", more) },
              [id(carolSeed)]: { [key]: stock("carol", more).slice(0, 1) },
            },
          }),
        );
    },
  });
  // Its routes answer 404 to everyone while the feature is hidden.
  _testSetCompanySignInReady(true);
  const provider = newProvider();
  installProviders(provider);
  provider.person = { sub: "it-admin", email: "it-admin@acme.example" };
  await goLive(srv, ownerSeed, provider);
  const person = (
    seed: SeededIdentity,
    room: string,
    mark: string,
  ): Person => ({
    name: seed.username,
    userId: id(seed),
    session: seed.rawSessionId,
    room,
    mark,
  });
  return {
    srv,
    backend,
    provider,
    shared: ordinary,
    owner: person(ownerSeed, ordinary, "owner text"),
    bob: person(bobSeed, bobRoom, "bob text"),
    carol: person(carolSeed, carolRoom, MARK),
    sockets: [],
    bobsAgents: new Set(),
    bobsApps: new Set(),
    close: async () => {
      await srv.stop();
      _testSetCompanySignInReady(null);
      removeProviders();
      leaveHome();
      rmSync(sudo.dir, { recursive: true });
    },
  };
}

let counter = 0;
// Of one length, so no name is the start of another.
export const fresh = (word: string) =>
  `${word}-${String(++counter).padStart(5, "0")}`;

export async function spawnFor(
  w: World,
  p: Person,
  room = p.room,
  name = fresh(`${p.name}-agent`),
  permissionMode: AgentInfo["permissionMode"] = "default",
): Promise<AgentInfo> {
  const agent = await w.srv.agentManager.spawn(
    name,
    w.srv.workDir,
    permissionMode,
    undefined,
    undefined,
    room,
    undefined,
    undefined,
    undefined,
    p.name,
    "claude",
    undefined,
    p.userId,
  );
  if (!agent) throw new Error("setup: spawn");
  if (p === w.bob) w.bobsAgents.add(agent.id);
  return agent;
}

// Ends the agents and apps of Bob's that no caller uses, once there are many:
// a room holds about a hundred agents and the office a hundred apps. Returns the
// log folders of the ended agents.
export async function clearBob(w: World, callers: Caller[]): Promise<string[]> {
  const logs: string[] = [];
  const kept = new Set(
    callers.flatMap(({ self }) => [
      self.agentId,
      self.ownerAgentId,
      self.appName,
    ]),
  );
  if (w.bobsApps.size > 15)
    for (const name of w.bobsApps) {
      if (kept.has(name)) continue;
      w.bobsApps.delete(name);
      await call(w, "DELETE", `/api/apps/${name}`, as(w.bob));
    }
  if (w.bobsAgents.size > 15)
    for (const id of w.bobsAgents) {
      if (kept.has(id)) continue;
      w.bobsAgents.delete(id);
      await w.srv.agentManager.kill(id);
      logs.push(join(w.srv.stateRoot, "logs", id));
    }
  return logs;
}

export async function until<T>(
  what: string,
  read: () =>
    T | null | undefined | false | Promise<T | null | undefined | false>,
): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const got = await read();
    if (got) return got;
    await Bun.sleep(5);
  }
  throw new Error(`setup: no ${what}`);
}

// A finished conversation of the agent.
export async function talk(
  w: World,
  p: Person,
  agentId: string,
  text = p.mark,
): Promise<string> {
  await must(w, "POST", `/api/agents/${agentId}/messages`, as(p), { text });
  return until("session", () => {
    const session = w.srv.agentManager.getCurrentSessionId(agentId);
    return (
      session &&
      w.srv.agentManager.getAgentLogs(agentId).some((e) => e.kind === "text") &&
      session
    );
  });
}

const upload = (name: string, text: string): FormData => {
  const form = new FormData();
  form.append("file", new File([text], name, { type: "text/plain" }));
  return form;
};

const cronBody = (w: World, name: string) => ({
  name,
  schedule: { type: "interval", minutes: 60 },
  prompt: name,
  cwd: w.srv.workDir,
  agentType: "claude",
  modelFamily: "opus",
  effort: "medium",
  permissionMode: "bypassPermissions",
});

export interface Parent {
  // Who makes the item, when it is an agent of the member's.
  maker?: string;
  agentId?: string;
  roomId?: string;
  cronjobId?: string;
  runId?: string;
  askId?: string;
  // In the member's own room, not the shared one.
  closed?: true;
  // The other member of a private chat.
  username?: string;
  appToken?: string;
  appName?: string;
}

const PUSH_KEYS = {
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};

// A stranger to Bob: no room in common.
export const STRANGER = "Dana";

type Make = (w: World, p: Person, parent: Parent) => Promise<string>;

// Makes a new item of the kind for the member, and gives the id a request
// names it with.
const makers = {
  room: async (w, p) => {
    const room = await must(w, "POST", "/api/rooms", as(p), {
      name: fresh(p.mark),
    });
    return (room.room ?? room).id;
  },
  agent: async (w, p) => (await spawnFor(w, p)).id,
  killedAgent: async (w, p) => {
    const agent = await spawnFor(w, p, p.room, fresh(p.mark));
    await talk(w, p, agent.id);
    await w.srv.agentManager.kill(agent.id);
    return agent.id;
  },
  resolvedPage: async (w, p, parent) => {
    const id: string = await MAKE.page(w, p, parent);
    await must(w, "POST", `/api/pager/${id}/resolve`, as(p), {});
    return id;
  },
  session: (w, p, { agentId }) => talk(w, p, agentId!),
  logEntry: async (w, p, { agentId }) => {
    await talk(w, p, agentId!);
    return w.srv.agentManager
      .getAgentLogs(agentId!)
      .findLast((e) => e.kind === "user_message")!.id;
  },
  scheduledMessage: async (w, p, { agentId }) => {
    const res = await must(
      w,
      "POST",
      `/api/agents/${agentId}/messages`,
      agentAuth(agentId!),
      {
        text: p.mark,
        deliverAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    );
    return res.scheduledId;
  },
  queuedMessage: async (w, p, { agentId, maker }) => {
    const sender = maker ?? (await spawnFor(w, p)).id;
    await must(w, "POST", `/api/agents/${agentId}/messages`, as(p), {
      text: HOLD,
    });
    const res = await must(
      w,
      "POST",
      `/api/agents/${agentId}/messages`,
      agentAuth(sender),
      {
        text: p.mark,
      },
    );
    if (!res.queued) throw new Error("setup: not queued");
    return res.messageId;
  },
  agentFile: async (w, p, { agentId }) => {
    const res = await must(
      w,
      "POST",
      `/api/agents/${agentId}/uploads`,
      as(p),
      upload(`${fresh(`${p.name}-file`)}.txt`, p.mark),
    );
    return res.attachments[0].filename;
  },
  ask: async (w, p, { agentId }) => {
    const id = agentId ?? (await spawnFor(w, p)).id;
    const shown = join(w.srv.workDir, `${fresh(`${p.name}-shown`)}.mp3`);
    writeFileSync(shown, p.mark);
    const res = await must(w, "POST", `/api/agents/${id}/asks`, agentAuth(id), {
      text: p.mark,
      options: ["yes", "no"],
      readFiles: [shown],
      commands: ["echo walk"],
    });
    return res.id;
  },
  // A file that an ask of the agent shows where it is.
  askFile: async (w, p, { agentId, askId }) => {
    const res = await must(
      w,
      "GET",
      `/api/agents/${agentId}/asks/${askId}`,
      agentAuth(agentId!),
    );
    return res.readFiles[0].filename;
  },
  appAsk: async (w, p, { appToken }) =>
    (
      await must(w, "POST", "/api/app/asks", bearer(appToken!), {
        text: p.mark,
      })
    ).id,
  stranger: async (_w, p) => (p.name === "Carol" ? STRANGER : p.name),
  secretRequest: async (w, p, { agentId }) => {
    const res = await must(
      w,
      "POST",
      `/api/agents/${agentId}/secret-requests`,
      agentAuth(agentId!),
      {
        name: fresh("SECRET").replace("-", "_"),
        hosts: ["example.com"],
        form: { kind: "authorization" },
        reason: p.mark,
      },
    );
    return res.requestId;
  },
  task: async (w, p) => {
    const res = await must(w, "POST", "/api/tasks", as(p), {
      title: `${p.mark} task`,
      description: p.mark,
      roomId: p.room,
    });
    return res.id;
  },
  lobbyMessage: async (w, p) =>
    (await must(w, "POST", "/api/members-chat", as(p), { text: "lobby text" }))
      .id,
  roomMessage: async (w, p, { roomId }) =>
    (
      await must(w, "POST", `/api/rooms/${roomId}/chat`, as(p), {
        text: p.mark,
      })
    ).id,
  dmMessage: async (w, p, { username }) =>
    (
      await must(w, "POST", `/api/users/${username}/chat`, as(p), {
        text: p.mark,
      })
    ).id,
  lobbyFile: async (w, p) =>
    (
      await must(
        w,
        "POST",
        "/api/members-chat/uploads",
        as(p),
        upload(`${fresh(`${p.name}-lobby`)}.txt`, "lobby text"),
      )
    ).attachments[0].filename,
  roomFile: async (w, p, { roomId }) =>
    (
      await must(
        w,
        "POST",
        `/api/rooms/${roomId}/chat/uploads`,
        as(p),
        upload(`${fresh(`${p.name}-room`)}.txt`, p.mark),
      )
    ).attachments[0].filename,
  dmFile: async (w, p, { username }) =>
    (
      await must(
        w,
        "POST",
        `/api/users/${username}/chat/uploads`,
        as(p),
        upload(`${fresh(`${p.name}-dm`)}.txt`, p.mark),
      )
    ).attachments[0].filename,
  closedApp: (w, p): Promise<string> => MAKE.app(w, p, { closed: true }),
  closedWebhook: (w, p): Promise<string> =>
    MAKE.webhook(w, p, { closed: true }),
  closedSchedule: (w, p): Promise<string> =>
    MAKE.schedule(w, p, { closed: true }),
  app: async (w, p, { closed }) => {
    const name = fresh(`${p.name.toLowerCase()}-app`);
    const agent = await spawnFor(
      w,
      p,
      closed ? p.room : w.shared,
      undefined,
      "bypassPermissions",
    );
    await must(w, "POST", "/api/apps", agentAuth(agent.id), {
      name,
      command: `echo ${p.mark}`,
      cwd: w.srv.workDir,
      memoryMb: 256,
      cpus: 0.5,
      description: p.mark,
    });
    if (p === w.bob) w.bobsApps.add(name);
    return name;
  },
  webhook: async (w, p, { closed }) => {
    const agent = await spawnFor(w, p, closed ? p.room : w.shared);
    const hook = await must(w, "POST", "/api/webhooks", as(p), {
      name: fresh(`${p.name.toLowerCase()}-hook`),
      scheme: "github-hmac-sha256",
      rules: [{ event: "push" }],
      target: { kind: "agent", agentId: agent.id, note: p.mark },
    });
    return hook.id;
  },
  schedule: async (w, p, { maker, closed }) => {
    const job = await must(
      w,
      "POST",
      "/api/cronjobs",
      maker ? agentAuth(maker) : as(p),
      {
        ...cronBody(w, fresh(p.mark)),
        // An agent's schedule takes the agent's own room.
        // Carol's is in the shared room: only the owner rule parts it from Bob.
        ...(maker
          ? {}
          : { roomId: p.name === "Carol" && !closed ? w.shared : p.room }),
      },
    );
    return job.id;
  },
  run: async (w, p, { cronjobId }) => {
    const { runId } = await must(
      w,
      "POST",
      `/api/cronjobs/${cronjobId}/runs`,
      as(p),
      {},
    );
    await until("finished run", async () => {
      const got = await call(
        w,
        "GET",
        `/api/cronjobs/${cronjobId}/runs/${runId}`,
        as(p),
      );
      return got.status === 200 && got.json.run.status !== "running";
    });
    return runId;
  },
  runLogEntry: async (w, p, { cronjobId, runId }) => {
    const path = `/api/cronjobs/${cronjobId}/runs/${runId}`;
    await must(w, "POST", `${path}/messages`, as(p), { text: p.mark });
    return until("run message", async () => {
      const got = await must(w, "GET", path, as(p));
      return (
        got.run.status !== "running" &&
        got.entries.findLast((e: { kind: string }) => e.kind === "user_message")
          ?.id
      );
    });
  },
  page: async (w, p, { maker }) => {
    const by = maker ?? (await spawnFor(w, p)).id;
    const res = await must(w, "POST", "/api/pager", agentAuth(by), {
      title: `${p.mark} page`,
      body: p.mark,
    });
    return (res.entry ?? res).id;
  },
  secret: async (w, p) => {
    const name = fresh("SECRET").replace("-", "_");
    await must(w, "POST", `/api/users/${p.name}/secrets`, as(p), {
      name,
      value: `${p.mark}-value`,
      hosts: ["example.com", "mcp.example.com"],
      form: { kind: "authorization" },
      note: p.mark,
    });
    return name;
  },
  envName: async (w, p) => {
    const name = fresh("VAR").replace("-", "_");
    await must(w, "PUT", `/api/users/${p.name}/env/${name}`, as(p), {
      value: p.mark,
    });
    return name;
  },
  mcpServer: async (w, p) => {
    const name = fresh("mcp");
    await must(w, "POST", `/api/users/${p.name}/mcp-servers`, as(p), {
      name,
      url: "https://mcp.example.com/mcp",
      secret: null,
      note: p.mark,
    });
    return name;
  },
  pushDevice: async (w, p) => {
    const res = await must(
      w,
      "POST",
      `/api/users/${p.name}/push-devices`,
      as(p),
      {
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
        keys: PUSH_KEYS,
        label: p.mark,
      },
    );
    return res.id;
  },
  apiToken: async (_w, p) =>
    (
      await mintApiToken({
        userId: p.userId,
        name: fresh(p.mark),
        expiresInDays: 30,
      })
    ).apiToken.id,
  // Another sign-in of the member: its id in the sessions list.
  signIn: async (w, p) => {
    const mint = await mintInvite({
      userId: p.userId,
      createdBy: null,
      kind: "owner",
      ttlMs: INVITE_TTL_MS,
      callerSessionIdHash: null,
    });
    if (!mint.ok) throw new Error("setup: sign-in link");
    const got = await acceptInvite(mint.rawToken, { userAgent: "walk" });
    if (!got.ok) throw new Error("setup: sign-in");
    const { sessions } = await must(w, "GET", "/api/sessions", as(p));
    return sessions.reduce(
      (a: { createdAt: number }, b: { createdAt: number }) =>
        b.createdAt >= a.createdAt ? b : a,
    ).sessionPrefix;
  },
  // A variable that an office made from a copy asks for.
  copyRow: async (w, p) => {
    const path = join(w.srv.stateRoot, COPY_SETUP_FILE);
    const file: CopySetupFile = existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as CopySetupFile)
      : {
          version: 1,
          copiedAt: 1,
          setup: readCopySetup({}),
          paused: { schedules: [], apps: [], webhooks: [], setAside: [] },
          closed: [],
          folders: [],
        };
    const name = fresh(p.mark);
    file.setup.variables.push({
      owner: { kind: "user", userId: p.userId },
      names: [name],
    });
    writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
    return `variable:${p.userId}:${name}`;
  },
  browser: async (_w, p) =>
    deviceId(p.name.toLowerCase(), p.name === "Carol" ? 0 : ++browsersUsed),
  computer: async (_w, p) =>
    deviceId(p.name.toLowerCase(), p.name === "Carol" ? 0 : ++computersUsed),
  member: async (_w, p) => p.name,
  memberId: async (_w, p) => p.userId,
  strangerId: async (_w, p) =>
    p.name === "Carol" ? getUserByName(STRANGER)!.id : p.userId,
  discordBot: async (_w, p) => discordBotId(p),
  signInLink: async (w, p) => {
    await must(w, "POST", "/api/invites/self", as(p), {});
    const list = await must(w, "GET", "/api/invites", as(p));
    return (list.invites ?? list).at(-1).tokenPrefix;
  },
  // A company account that waits for the member's click in their session.
  companyOffer: async (w, p) => {
    w.provider.person = {
      sub: fresh(p.mark),
      name: p.mark,
      email: `${fresh(p.name.toLowerCase())}@acme.example`,
    };
    await bringAccount(w.srv, p.session, p.name, w.provider);
    return (await offered(w.srv, p.session, p.name))!.id;
  },
  interaction: async (w, p, { agentId }) => {
    await must(w, "POST", `/api/agents/${agentId}/messages`, as(p), {
      text: "/model",
    });
    return until(
      "interaction",
      () =>
        w.srv.agentManager
          .getPendingInteractions()
          .find((i) => i.agentId === agentId)?.id,
    );
  },
  // A command that the safety rules refused, as the engine reports it.
  deniedCommand: async (w, p, { agentId }) => {
    const toolUseId = fresh(`${p.name.toLowerCase()}-tool`);
    await must(w, "POST", `/api/agents/${agentId}/messages`, as(p), {
      text: HOLD,
    });
    const session = await until("engine session", () =>
      w.backend.sessionForAgent(agentId!),
    );
    await until("sent message", () => session.sent.length > 0);
    session.pushAll([
      {
        kind: "tool_call",
        toolUseId,
        name: "Bash",
        input: { command: "echo walk" },
      },
      { kind: "permission_denied", toolUseId, toolName: "Bash", message: "no" },
    ]);
    session.completeTurn({ text: "ok" });
    await until("refused command", () =>
      w.srv.agentManager
        .getAgentLogs(agentId!)
        .some((e) =>
          JSON.stringify(e.metadata ?? {}).includes("permissionDenied"),
        ),
    );
    return toolUseId;
  },
  appPage: async (w, p, { appToken }) => {
    const res = await must(w, "POST", "/api/app/pager", bearer(appToken!), {
      title: p.mark,
      body: p.mark,
    });
    return res.id;
  },
  // A chat of the member's that writes to the agent `maker`.
  agentRoute: (w, p, parent): Promise<string> =>
    MAKE.whatsappRoute(w, p, parent),
  whatsappRoute: async (w, p, { maker }) => {
    const id = fresh(`${p.name.toLowerCase()}-wa`);
    const agent = { id: maker ?? (await spawnFor(w, p)).id };
    const file = readWhatsAppRoutes(w.srv.stateRoot, p.userId);
    writeWhatsAppRoutes(w.srv.stateRoot, p.userId, {
      ...file,
      routes: [
        ...file.routes,
        {
          id,
          chat: `4477009${String(++counter).padStart(5, "0")}@s.whatsapp.net`,
          group: false,
          name: p.mark,
          agentId: agent.id,
          createdAt: 1,
        },
      ],
    });
    return id;
  },
  telegramRoute: async (w, p) => {
    const id = fresh(`${p.name.toLowerCase()}-tg`);
    const agent = await spawnFor(w, p);
    writeTelegramRoutes(w.srv.stateRoot, p.userId, [
      ...readTelegramRoutes(w.srv.stateRoot, p.userId),
      {
        id,
        chat: String(700_000 + ++counter),
        name: p.mark,
        agentId: agent.id,
        createdAt: 1,
        replyMode: "ask",
      },
    ]);
    return id;
  },
  gmailRoute: async (w, p) => {
    const id = fresh(`${p.name.toLowerCase()}-gm`);
    const agent = await spawnFor(w, p);
    writeGmailAccount(w.srv.stateRoot, p.userId, {
      clientId: "1-walk.apps.googleusercontent.com",
      clientSecret: "walk",
      keyType: "web",
      refreshToken: "walk",
      connectedAt: 1,
    });
    writeGmailRoutes(w.srv.stateRoot, p.userId, [
      ...readGmailRoutes(w.srv.stateRoot, p.userId),
      {
        id,
        name: p.mark,
        agentId: agent.id,
        match: { kind: "sender", value: `m${++counter}.example` },
        createdAt: 1,
      },
    ]);
    return id;
  },
  discordRoute: async (w, p) => {
    const id = fresh(`${p.name.toLowerCase()}-dc`);
    const agent = await spawnFor(w, p);
    writeDiscordRoutes(w.srv.stateRoot, p.userId, [
      ...readDiscordRoutes(w.srv.stateRoot, p.userId),
      {
        id,
        botId: discordBotId(p),
        guildId: "1200000000000000001",
        scope: "channel",
        targetId: String(1300000000000000000n + BigInt(++counter)),
        name: p.mark,
        agentId: agent.id,
        trigger: "all",
        replyMode: "ask",
        createdAt: 1,
      },
    ]);
    return id;
  },
} satisfies Record<string, Make>;

let browsersUsed = 0;
let computersUsed = 0;

export const discordBotId = (p: Person) =>
  p.name === "Carol" ? "1100000000000000002" : "1100000000000000001";

export function giveBots(w: World, p: Person): void {
  writeLink(w.srv.stateRoot, p.userId, {
    phone: p.name === "Carol" ? "447700900222" : "447700900111",
    linkedAt: 1,
  });
  writeBots(w.srv.stateRoot, p.userId, [
    { id: discordBotId(p), name: p.mark, token: `${p.mark}-token`, addedAt: 1 },
  ]);
  writeBot(w.srv.stateRoot, p.userId, {
    id: p.name === "Carol" ? "555000222" : "555000111",
    username: `${p.name}_bot`,
    name: p.mark,
    token: `555000111:AAH${p.mark}-token`,
    addedAt: 1,
  } as Parameters<typeof writeBot>[2]);
}

export type Kind = keyof typeof makers;
export const MAKE: Record<Kind, Make> = makers;

const LIMITED: ApiTokenLimits = { areas: { agents: "write" } };

// A member's credentials: their session, a standard and a privileged agent of
// theirs, a full API token and one that only writes to agents, their app and
// a run of their schedule.
export async function callersOf(w: World, p: Person): Promise<Caller[]> {
  const caller = (
    name: CallerName,
    auth: Record<string, string>,
    self: Caller["self"] = {},
  ): Caller => ({
    name,
    auth,
    self,
    identity: () => {
      const { session, ...headers } = auth;
      const identity = resolveIdentityForRequest(
        new Request("http://127.0.0.1/", { headers }),
        session ? validateSession(session) : null,
        true,
      );
      if (!identity) throw new Error(`setup: no identity for the ${name}`);
      return identity;
    },
  });
  const token = async (limits?: ApiTokenLimits) =>
    bearer(
      (
        await mintApiToken({
          userId: p.userId,
          name: fresh("walk"),
          expiresInDays: null,
          ...(limits ? { limits } : {}),
        })
      ).token,
    );
  // With full permissions, which an agent needs to make a schedule.
  const [plain, privileged] = [
    await spawnFor(w, p, p.room, undefined, "bypassPermissions"),
    await spawnFor(w, p, p.room, undefined, "bypassPermissions"),
  ];
  w.srv.agentManager.setPrivileged(privileged.id, true);
  const app = await MAKE.app(w, p, {});
  const appAgent = appRegistry.get(app)!.createdByAgentId!;
  const cronjobId = await MAKE.schedule(w, p, {});
  // Its run stays active: the run's own routes answer only then.
  await must(w, "PATCH", `/api/cronjobs/${cronjobId}`, as(p), { prompt: HOLD });
  const { runId } = await must(
    w,
    "POST",
    `/api/cronjobs/${cronjobId}/runs`,
    as(p),
    {},
  );
  await until("active run", () =>
    w.backend.lastSession!.sent.some((m) => m.text.includes(HOLD)),
  );
  return [
    caller("session", as(p)),
    caller("agent", agentAuth(plain.id), { agentId: plain.id }),
    caller("privileged agent", agentAuth(privileged.id), {
      agentId: privileged.id,
    }),
    caller("api token", await token()),
    caller("limited api token", await token(LIMITED)),
    caller("app", bearer(w.srv.appSupervisor.tokenFiles.get(app)!), {
      appName: app,
      ownerAgentId: appAgent,
    }),
    caller("schedule run", bearer(getRunTokenRaw(cronjobId, runId)!), {
      cronjobId,
      runId,
    }),
  ];
}
