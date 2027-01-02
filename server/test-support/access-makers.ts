// Test helper: things that give access to an office, each made through the
// office's own routes and tried through its own doors. Shared by the tests of
// what ends them (access-ends-rig.ts, company-sign-in-ways.test.ts,
// company-sign-in-work.test.ts). `use` reads the office at each call, so it
// follows a restart.

import { expect, spyOn } from "bun:test";
import { createHmac } from "crypto";
import { appRegistry } from "../app-registry.ts";
import { EXTENSION_SOCKET_PATH } from "../browser-extension-service.ts";
import * as managers from "../office-managers.ts";
import { writeBot, writeRoutes } from "../telegram/store.ts";
import { getUserByName } from "../users.ts";
import { webhookRegistry } from "../webhooks/registry.ts";
import { parsePairingKey } from "../../companion/office.ts";
import { BROWSER_EXTENSION_PROTOCOL } from "../../shared/browser-extension-protocol.ts";
import {
  COMPUTER_PROTOCOL,
  COMPUTER_SOCKET_PATH,
} from "../../shared/computer-protocol.ts";
import type { WebhookWire } from "../../shared/types.ts";
import {
  NAVIGATION_HEADERS,
  TEST_APP_RESPONSE_HEADERS,
  anAgentToken,
  codeFromMint,
  cookieValue,
  grantMemberAppRoom,
  mint,
  raw,
  registerApp,
  withAppCookie,
  wsConnect,
} from "./app-host-test-kit.ts";
import { api, later, until } from "./company-sign-in-fixture.ts";
import { ORIGIN } from "./email-sign-in-fixture.ts";
import type { TestServer } from "./harness.ts";
import { fakeTelegramApi } from "./telegram-fake-api.ts";

export interface AnnasOffice {
  srv: TestServer;
  sessions: Record<string, string>;
}
export interface Credential {
  // Uses it once more: "open", or how the office refused.
  use(): Promise<unknown>;
  // Opens a connection that stays, and returns how it ended.
  connect?(): Promise<() => Promise<unknown>>;
}

export async function ok(r: Promise<{ status: number; body: unknown }>) {
  const { status, body } = await r;
  expect(status).toBeGreaterThanOrEqual(200);
  expect(status).toBeLessThan(300);
  return body as Record<string, unknown>;
}
export const asAnna = (
  o: AnnasOffice,
  method: string,
  path: string,
  body?: unknown,
) => api(o.srv, path, { method, session: o.sessions.Anna, body });

export async function asAgent(
  o: AnnasOffice,
  token: string,
  method: string,
  path: string,
  body: unknown,
) {
  const res = await o.srv.http(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}

// ---- Devices: a browser with the extension, a computer with the companion ----

const HOST = new URL(ORIGIN).host;
async function deviceSocket(srv: TestServer, path: string, hello: unknown) {
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}${path}`, {
    headers: {
      Host: HOST,
      ...(path === EXTENSION_SOCKET_PATH
        ? { Origin: `chrome-extension://${"a".repeat(32)}` }
        : {}),
    },
  } as unknown as string[]);
  const frames: Record<string, unknown>[] = [];
  let code: number | null = null;
  ws.onmessage = (e) =>
    void frames.push(JSON.parse(String(e.data)) as Record<string, unknown>);
  ws.onclose = (e) => void (code = e.code);
  ws.onopen = () => ws.send(JSON.stringify(hello));
  const has = (kind: string) => frames.some((f) => f.kind === kind);
  // The code, and whether a frame told the device to forget its pairing.
  const ended = async () => {
    await until(() => code !== null);
    return has("refused") ? `refused ${code}` : code;
  };
  await until(() => has("ready") || has("paired") || code !== null);
  const paired = frames.find((f) => f.kind === "paired");
  return {
    open: has("ready") || has("paired"),
    credential: paired?.credential as string | undefined,
    ended,
    close: () => ws.close(),
  };
}
interface Device {
  path: string;
  version: number;
  code(o: AnnasOffice): Promise<string>;
}
export const EXTENSION: Device = {
  path: EXTENSION_SOCKET_PATH,
  version: BROWSER_EXTENSION_PROTOCOL,
  code: async (o) =>
    (await ok(asAnna(o, "POST", "/api/me/browser/pair", {}))).code as string,
};
export const COMPUTER: Device = {
  path: COMPUTER_SOCKET_PATH,
  version: COMPUTER_PROTOCOL,
  code: async (o) => {
    const { key } = await ok(asAnna(o, "POST", "/api/me/computer/pair", {}));
    return parsePairingKey(String(key))!.code;
  },
};
const hello = (
  o: AnnasOffice,
  { path, version }: Device,
  by: { code: string } | { credential: string },
) => deviceSocket(o.srv, path, { kind: "hello", version, ...by });

export async function pairing(
  o: AnnasOffice,
  device: Device,
): Promise<Credential> {
  const first = await hello(o, device, { code: await device.code(o) });
  const credential = first.credential!;
  expect(typeof credential).toBe("string");
  first.close();
  return {
    use: async () => {
      const s = await hello(o, device, { credential });
      if (!s.open) return s.ended();
      s.close();
      return "open";
    },
    connect: async () => {
      const s = await hello(o, device, { credential });
      expect(s.open).toBe(true);
      return s.ended;
    },
  };
}
export async function pairingCode(
  o: AnnasOffice,
  device: Device,
): Promise<Credential> {
  const code = await device.code(o);
  return {
    use: async () => {
      const s = await hello(o, device, { code });
      if (!s.open) return s.ended();
      s.close();
      return "open";
    },
  };
}

// ---- A token, and an app ----

export async function apiToken(
  o: AnnasOffice,
): Promise<Credential & { id: string; token: string }> {
  const made = await ok(
    asAnna(o, "POST", "/api/me/api-tokens", { name: "CI", expiresInDays: 30 }),
  );
  const { token } = made;
  const get = async (bearer: string) => {
    const res = await fetch(`${o.srv.baseUrl}/api/me/api-token-inbox/drain`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, Connection: "close" },
    });
    return { status: res.status, text: await res.text() };
  };
  return {
    id: String((made.apiToken as { id: string }).id),
    token: String(token),
    use: async () => {
      const { status, text } = await get(String(token));
      if (status === 200) return "open";
      if (status !== 401) return status;
      // The answer says that this token is good, so nobody makes a new one.
      const unknown = await get("isomux_pat_unknown");
      expect(unknown.status).toBe(401);
      return [status, text === unknown.text ? "unknown token" : "says why"];
    },
    connect: async () => {
      const s = await o.srv.connectWs("", {
        cookieHeader: "",
        headers: { Authorization: `Bearer ${String(token)}`, Origin: "" },
      });
      let code: number | null = null;
      s.raw.addEventListener("close", (e) => (code = e.code));
      return async () => {
        await until(() => code !== null);
        return code;
      };
    },
  };
}

// The process of the app "hello". Stop it in afterEach.
let app: ReturnType<typeof Bun.serve> | null = null;
export async function stopTheApp(): Promise<void> {
  await app?.stop(true);
  app = null;
}
export async function theApp(o: AnnasOffice) {
  if (!appRegistry.get("hello")) {
    await registerApp(o.srv, await anAgentToken(o.srv), "hello");
    // An owner sees every room, and has no list of them.
    if (getUserByName("Anna")?.role !== "owner")
      grantMemberAppRoom(o.srv, "Anna");
  }
  // A copied office starts with its apps off.
  const { state } = o.srv.appSupervisor.states(["hello"]).get("hello")!;
  if (state !== "running") await ok(asAnna(o, "POST", "/api/apps/hello/start"));
  const { hostLabel, port } = appRegistry.get("hello")!;
  app ??= Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(req, server) {
      if (server.upgrade(req, { data: undefined })) return;
      return new Response("the app", { headers: TEST_APP_RESPONSE_HEADERS });
    },
    websocket: { message() {} },
  });
  return { name: "hello", hostLabel };
}
export async function appSession(o: AnnasOffice): Promise<Credential> {
  const { hostLabel } = await theApp(o);
  const host = `${hostLabel}.${HOST}`;
  const minted = await mint(o.srv, `?app=${hostLabel}&r=%2F`, {
    rawSessionId: o.sessions.Anna,
  });
  const cookie = cookieValue(
    await raw(o.srv.port, {
      host,
      path: `/__isomux/auth?code=${encodeURIComponent(codeFromMint(minted))}`,
      headers: NAVIGATION_HEADERS,
    }),
  );
  return {
    use: async () => {
      const res = await raw(o.srv.port, {
        host,
        headers: { ...NAVIGATION_HEADERS, ...withAppCookie(cookie) },
      });
      return res.body === "the app" ? "open" : res.status;
    },
    connect: async () => {
      const c = await wsConnect(o.srv.port, { host, cookie });
      if (!c.ok) throw new Error(`no app socket: ${c.response.status}`);
      return async () => (await c.client.next()).kind !== "text";
    },
  };
}

// ---- Work that comes with nobody there ----

// Anna's schedule, every 5 minutes; `madeBy`: the agent of hers that made it.
export const schedule = (
  o: AnnasOffice,
  userId: string,
  prompt = "report",
  madeBy?: string,
) =>
  managers.cronjobManager.addCronjob({
    ...(madeBy ? { createdByAgentId: madeBy } : {}),
    name: "Report",
    schedule: { type: "interval", minutes: 5 },
    prompt,
    cwd: o.srv.workDir,
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    permissionMode: "bypassPermissions",
    username: "Anna",
    userId,
  });
// Its next slot comes; `tick` is the office's own timer (scheduleTimer).
export function nextSlot(jobId: string, tick: () => void): void {
  const now = managers.cronjobManager
    .listCronjobs()
    .find((one) => one.id === jobId)!;
  // The slot can be past: a hold comes a day later.
  later(Math.max(0, now.nextFireAt! - Date.now()) / 60_000 + 0.1);
  tick();
}

// The office's own timer of the schedules, which the harness does not start.
// The manager keeps the timer functions of its boot, so holdTimers() comes
// before the office. While `held` is set, a new timer goes there and never runs
// by itself.
let held: (() => void)[] | null = null;
export function holdTimers(): () => void {
  const undo: (() => void)[] = [];
  for (const name of ["setTimeout", "setInterval"] as const) {
    const real = globalThis[name] as (...args: unknown[]) => unknown;
    const spy = spyOn(globalThis, name).mockImplementation(((
      fn: () => void,
      ...rest: unknown[]
    ) => {
      if (!held) return real(fn, ...rest);
      if (name === "setInterval") held.push(fn);
      return 0;
    }) as never);
    undo.push(() => spy.mockRestore());
  }
  return () => undo.forEach((one) => one());
}
export function scheduleTimer(): () => void {
  held = [];
  try {
    managers.cronjobManager.startCronjobScheduler();
    expect(held).toHaveLength(1);
    return held[0];
  } finally {
    held = null;
  }
}

// Anna's webhook to an agent of hers. `call` is one signed delivery: its status.
// It signs with the secret that Anna got, or with `secret`. `token`: of the agent
// that makes it.
let hooks = 0;
export async function webhook(
  o: AnnasOffice,
  agentId: string,
  token?: string,
): Promise<{ id: string; call(secret?: string): Promise<number> }> {
  const body = {
    name: `builds-${++hooks}`,
    scheme: "github-hmac-sha256",
    rules: [{ event: "push", args: {} }],
    target: { kind: "agent", agentId },
  };
  const hook = (await ok(
    token
      ? asAgent(o, token, "POST", "/api/webhooks", body)
      : asAnna(o, "POST", "/api/webhooks", body),
  )) as unknown as WebhookWire;
  const first = webhookRegistry.readSecret(hook.id)!;
  let n = 0;
  return {
    id: hook.id,
    call: async (secret = first) => {
      const body = JSON.stringify({ n: ++n });
      const res = await fetch(`${o.srv.baseUrl}/hooks/${hook.id}`, {
        method: "POST",
        headers: {
          Connection: "close",
          "Content-Type": "application/json",
          "X-GitHub-Event": "push",
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        },
        body,
      });
      return res.status;
    },
  };
}

// The member's Telegram bot in a family's group. `say` is one line there;
// `restore` puts the real fetch back.
export function telegramGroup(
  o: AnnasOffice,
  userId: string,
  agentId: string,
): {
  chat: string;
  // A line in the group, or in a group that nobody let in.
  say(text: string, from?: { from: "another group" }): void;
  polls(): number;
  restore(): void;
} {
  const chat = -1001234567890;
  writeBot(o.srv.stateRoot, userId, {
    id: "555000111",
    username: "office_bot",
    name: "Office",
    token: "555000111:AAHtelegram-test-token-value-long-enough",
    addedAt: 1,
  });
  writeRoutes(o.srv.stateRoot, userId, [
    {
      id: "t_1",
      chat: String(chat),
      name: "Family",
      agentId,
      createdAt: 1,
      replyMode: "ask",
    },
  ]);
  const telegram = fakeTelegramApi();
  managers.telegramSupervisor.boot();
  let n = 0;
  return {
    chat: String(chat),
    polls: telegram.polls,
    say(text, from) {
      n += 1;
      telegram.queue([
        {
          update_id: n,
          message: {
            message_id: n,
            date: 1,
            chat: {
              id: from ? chat - 1 : chat,
              type: "supergroup",
              title: "Family",
            },
            from: { id: 1, is_bot: false, first_name: "Dmitri" },
            text,
          },
        },
      ]);
    },
    restore: telegram.restore,
  };
}
