// Push device routes (opIds pushDevices.*) and Web Push delivery through the
// real route table and server.
//
// Pins: the member, also under a permission pack that reads pager, and their
// own API token turn devices on, list, test and remove them; an API token that
// only reads pager changes none; no agent token and no other member does; no response carries
// an endpoint; the keys and devices live in a 0600 file; a page an agent
// raises reaches the member's device with no Discord set up; deleting the
// member removes their devices; a sign-out removes the devices that it names,
// and a refused one removes nothing.
//
// Seam: startTestServer() with stub pagerFetch and webPushFetch. Zero LLM,
// no push service.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "fs";
import { join } from "path";
import { startTestServer, type TestServer } from "./harness.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { getUserByName } from "../users.ts";
import { evictSessionsForUserId } from "../auth.ts";
import { webPushStore } from "../office-managers.ts";
import { WAKE_URL } from "../phone-notifications.ts";
import * as webPushCrypto from "../web-push-crypto.ts";
import { base64UrlDecode, base64UrlEncode } from "../../shared/web-push.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import type {
  ApiTokenCreateRes,
  PushDevice,
  PushDevicesRes,
} from "../../shared/contract-shapes.ts";

const ENDPOINT = "https://web.push.apple.com/QGuQyavXutnMH8Ac8ZyO1M3d-secret";
const P256DH =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const SUBSCRIBE = { endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: AUTH } };

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

interface Res {
  status: number;
  body: unknown;
  text: string;
}
async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    rawSessionId?: string;
    bearer?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    headers,
    rawSessionId: init.rawSessionId,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: res.status, body, text };
}

async function waitFor(pred: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function office() {
  const pushed: string[] = [];
  const discord: string[] = [];
  const srv = await startTestServer({
    startServer: {
      pagerFetch: async (url) => {
        discord.push(url);
        return new Response(null, { status: 204 });
      },
      webPushFetch: async (url) => {
        pushed.push(url);
        return new Response(null, { status: 201 });
      },
    },
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const mia = await srv.seedMember("Mia");
  const roomA = srv.agentManager.getRooms()[0].id;
  const morganId = getUserByName("Morgan")!.id;
  const agent = await srv.agentManager.spawn(
    "Bot",
    srv.workDir,
    "default",
    undefined,
    undefined,
    roomA,
    undefined,
    undefined,
    undefined,
    "Morgan",
    "claude",
    undefined,
    morganId,
  );
  if (!agent) throw new Error("spawn returned null");
  const botToken = mintAgentToken(agent.id, morganId);
  const path = `/api/users/${morgan.username}/push-devices`;
  return { srv, morgan, mia, botToken, pushed, discord, path };
}

describe("push devices REST: access", () => {
  it("the member turns a device on, lists, tests and removes it; no endpoint leaves the server; a bad endpoint or key is refused", async () => {
    const { srv, morgan, path, pushed } = await office();
    // Not a browser push service, and a key off the P-256 curve (right length
    // and prefix, last byte changed): both refused, nothing stored.
    const bytes = base64UrlDecode(P256DH)!;
    bytes[64] ^= 1;
    for (const body of [
      { ...SUBSCRIBE, endpoint: "https://127.0.0.1:4000/api/agents" },
      { ...SUBSCRIBE, keys: { p256dh: base64UrlEncode(bytes), auth: AUTH } },
    ]) {
      const r = await api(srv, path, {
        method: "POST",
        rawSessionId: morgan.rawSessionId,
        body,
      });
      expect(r.status).toBe(422);
    }

    const first = await api(srv, path, { rawSessionId: morgan.rawSessionId });
    expect(first.status).toBe(200);
    const empty = first.body as PushDevicesRes;
    expect(empty.devices).toEqual([]);
    expect(empty.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);

    const added = await api(srv, path, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
      body: { ...SUBSCRIBE, label: "iPhone" },
    });
    expect(added.status).toBe(200);
    const device = added.body as PushDevice;
    expect(device.label).toBe("iPhone");
    expect(added.text).not.toContain("secret");

    const listed = await api(srv, path, { rawSessionId: morgan.rawSessionId });
    expect((listed.body as PushDevicesRes).devices).toEqual([device]);
    // The key pair stays the same.
    expect((listed.body as PushDevicesRes).publicKey).toBe(empty.publicKey);
    expect(listed.text).not.toContain("secret");

    const tested = await api(srv, `${path}/${device.id}/test`, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
    });
    expect(tested.body).toEqual({ delivered: true });
    expect(pushed).toEqual([ENDPOINT]);

    const file = join(srv.stateRoot, "web-push.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(ENDPOINT);

    const removed = await api(srv, `${path}/${device.id}`, {
      method: "DELETE",
      rawSessionId: morgan.rawSessionId,
    });
    expect(removed.status).toBe(204);
    const after = await api(srv, path, { rawSessionId: morgan.rawSessionId });
    expect((after.body as PushDevicesRes).devices).toEqual([]);
    const again = await api(srv, `${path}/${device.id}`, {
      method: "DELETE",
      rawSessionId: morgan.rawSessionId,
    });
    expect(again.status).toBe(404);
  });

  it("the member's own API token reaches the devices", async () => {
    const { srv, morgan, path } = await office();
    const minted = await srv.http("/api/me/api-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Laptop", expiresInDays: 30 }),
      rawSessionId: morgan.rawSessionId,
    });
    const { token } = (await minted.json()) as ApiTokenCreateRes;
    expect((await api(srv, path, { bearer: token })).status).toBe(200);
  });

  // A device is the member's own: a pack that reads pager is enough for their
  // session. It is not for a token, which can be in other hands: with a device
  // of its own it would get the member's notifications.
  it("a member at each built-in level adds, tests and removes a device; a pack with no pager and a token that only reads it do not", async () => {
    const { srv, morgan, mia } = await office();
    const path = `/api/users/${mia.username}/push-devices`;
    const setPack = async (pack: MemberPack | null) => {
      const res = await api(srv, `/api/users/${mia.username}/access`, {
        method: "PUT",
        rawSessionId: morgan.rawSessionId,
        body: { allowedRooms: [], pack },
      });
      expect(res.status).toBe(200);
    };
    const mint = async (limits?: unknown) => {
      const res = await api(srv, "/api/me/api-tokens", {
        method: "POST",
        rawSessionId: mia.rawSessionId,
        body: { name: "Phone", expiresInDays: 30, limits },
      });
      expect(res.status).toBe(201);
      return (res.body as ApiTokenCreateRes).token;
    };
    const session = { rawSessionId: mia.rawSessionId };
    const full = { bearer: await mint() };
    const reads = { bearer: await mint({ areas: { pager: "read" } }) };

    type Who = typeof session | typeof full;
    const ownDevice = async () =>
      (
        (await api(srv, path, { method: "POST", body: SUBSCRIBE, ...session }))
          .body as PushDevice
      ).id;
    // List, add, test, remove.
    const tries = async (who: Who, id: string) => [
      (await api(srv, path, who)).status,
      (await api(srv, path, { method: "POST", body: SUBSCRIBE, ...who }))
        .status,
      (await api(srv, `${path}/${id}/test`, { method: "POST", ...who })).status,
      (await api(srv, `${path}/${id}`, { method: "DELETE", ...who })).status,
    ];
    const ALL = [200, 200, 200, 204];
    const READS = [200, 403, 403, 403];

    const before = await ownDevice();
    expect(await tries(reads, before)).toEqual(READS);
    const refused = await api(srv, path, {
      method: "POST",
      body: SUBSCRIBE,
      ...reads,
    });
    // What to grant, and nothing else of the route.
    expect((refused.body as { error: unknown }).error).toMatchObject({
      area: "pager",
      level: "write",
    });
    expect(refused.text).not.toContain("sessionLevel");
    expect(await tries(full, before)).toEqual(ALL);

    for (const [name, pack] of Object.entries(MEMBER_PACK_PRESETS)) {
      await setPack(pack);
      const id = await ownDevice();
      // The member's pack cuts their full token to pager at read.
      expect([name, await tries(full, id)]).toEqual([name, READS]);
      expect([name, await tries(session, id)]).toEqual([name, ALL]);
    }

    await setPack({ areas: { tasks: "read" }, agentCeiling: "chat" });
    expect(await tries(session, before)).toEqual([403, 403, 403, 403]);
  });

  it("no agent token and no other member reaches the devices; deleting a member removes theirs", async () => {
    const { srv, morgan, mia, botToken, path, pushed } = await office();
    const device = (
      await api(srv, path, {
        method: "POST",
        rawSessionId: morgan.rawSessionId,
        body: SUBSCRIBE,
      })
    ).body as PushDevice;
    for (const who of [
      { bearer: botToken },
      { rawSessionId: mia.rawSessionId },
    ]) {
      for (const [method, p, body] of [
        ["GET", path, undefined],
        ["POST", path, SUBSCRIBE],
        ["DELETE", `${path}/${device.id}`, undefined],
        ["POST", `${path}/${device.id}/test`, undefined],
      ] as const) {
        const r = await api(srv, p, { method, body, ...who });
        expect(r.status).toBe(403);
      }
    }
    // Mia's own route cannot reach Morgan's device either.
    const miaPath = `/api/users/${mia.username}/push-devices`;
    const r = await api(srv, `${miaPath}/${device.id}/test`, {
      method: "POST",
      rawSessionId: mia.rawSessionId,
    });
    expect(r.status).toBe(404);
    expect(pushed).toHaveLength(0);

    // Deleting Mia takes her device off the disk and leaves Morgan's.
    const miaEndpoint = `${ENDPOINT}-mia`;
    await api(srv, miaPath, {
      method: "POST",
      rawSessionId: mia.rawSessionId,
      body: { ...SUBSCRIBE, endpoint: miaEndpoint },
    });
    const file = join(srv.stateRoot, "web-push.json");
    expect(readFileSync(file, "utf8")).toContain(miaEndpoint);
    const del = await api(srv, `/api/users/${mia.username}`, {
      method: "DELETE",
      rawSessionId: morgan.rawSessionId,
    });
    expect(del.status).toBeLessThan(300);
    expect(readFileSync(file, "utf8")).not.toContain(miaEndpoint);
    expect(readFileSync(file, "utf8")).toContain(ENDPOINT);
  });
});

// The room filter on a page is web-push-delivery.test.ts ("goes for every
// page, whatever the member's notification rooms"); this is the wiring.
describe("push devices REST: delivery", () => {
  it("a raised page reaches the device with no Discord set up", async () => {
    const { srv, morgan, botToken, path, pushed, discord } = await office();
    await api(srv, path, {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
      body: SUBSCRIBE,
    });
    const raised = await api(srv, "/api/pager", {
      method: "POST",
      bearer: botToken,
      body: { title: "Disk full" },
    });
    expect(raised.status).toBe(201);
    await waitFor(() => pushed.length > 0);
    expect(pushed).toEqual([ENDPOINT]);
    expect(discord).toHaveLength(0);
  });
});

describe("push devices REST: an iPhone with our app", () => {
  const secret = "s".repeat(43);
  const ADDRESS = `1.${"A".repeat(279)}`;
  const row = {
    secretHash: createHash("sha256").update(secret).digest("base64url"),
    address: ADDRESS,
    label: "iPhone",
  };
  const asks = (srv: TestServer, body: unknown, bearer = secret) =>
    api(srv, "/phone-news", { method: "POST", bearer, body });

  it("hears of a page with its secret and no cookie, and of nothing after the end of its session", async () => {
    const { srv, morgan, mia, botToken, path, pushed } = await office();
    const minted = await api(srv, "/api/me/api-tokens", {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
      body: { name: "Laptop", expiresInDays: 30 },
    });
    const { token } = minted.body as ApiTokenCreateRes;
    // The row belongs to a session, so only a session makes it.
    for (const bearer of [token, botToken])
      expect(
        (
          await api(srv, "/api/me/push-phone", {
            method: "POST",
            bearer,
            body: row,
          })
        ).status,
      ).toBe(403);
    expect((await asks(srv, { have: [] })).status).toBe(401);

    const added = await api(srv, "/api/me/push-phone", {
      method: "POST",
      rawSessionId: morgan.rawSessionId,
      body: row,
    });
    expect(added.status).toBe(200);
    const listed = await api(srv, path, { rawSessionId: morgan.rawSessionId });
    expect((listed.body as PushDevicesRes).devices).toEqual([
      added.body as PushDevice,
    ]);
    for (const hidden of [row.secretHash, ADDRESS])
      expect(listed.text + added.text).not.toContain(hidden);

    await api(srv, "/api/pager", {
      method: "POST",
      bearer: botToken,
      body: { title: "Disk full" },
    });
    await waitFor(() => pushed.length > 0);
    expect(pushed).toEqual([WAKE_URL]);

    // No other key opens it, and it opens nothing else.
    for (const bearer of [token, botToken, "t".repeat(43), row.secretHash])
      expect((await asks(srv, { have: [] }, bearer)).status).toBe(401);
    const other = await api(srv, "/phone-news", {
      method: "POST",
      rawSessionId: mia.rawSessionId,
      body: { have: [] },
    });
    expect(other.status).toBe(401);
    expect((await api(srv, path, { bearer: secret })).status).toBe(401);
    expect((await api(srv, "/phone-news", { bearer: secret })).status).toBe(
      405,
    );
    for (const body of [{}, { have: [1] }, { have: "x" }, null])
      expect((await asks(srv, body)).status).toBe(422);

    const news = await asks(srv, { have: [] });
    expect(news).toMatchObject({
      status: 200,
      body: { items: [{ title: "Disk full" }], more: [], gone: [] },
    });

    await evictSessionsForUserId(getUserByName("Morgan")!.id);
    expect((await asks(srv, { have: [] })).status).toBe(401);
  });

  it("hears nothing when it is removed, or signed out, while its question comes", async () => {
    for (const how of ["removed", "signed out"]) {
      const { srv, morgan, botToken, path, pushed } = await office();
      const added = await api(srv, "/api/me/push-phone", {
        method: "POST",
        rawSessionId: morgan.rawSessionId,
        body: row,
      });
      await api(srv, "/api/pager", {
        method: "POST",
        bearer: botToken,
        body: { title: "Disk full" },
      });
      await waitFor(() => pushed.length > 0);
      const rest = Promise.withResolvers<void>();
      const looked = Promise.withResolvers<void>();
      const { phoneOfSecret } = webPushStore;
      const look = spyOn(webPushStore, "phoneOfSecret").mockImplementation(
        (hash) => {
          looked.resolve();
          return phoneOfSecret(hash);
        },
      );
      try {
        const encoder = new TextEncoder();
        const answer = srv.http("/phone-news", {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          duplex: "half",
          body: new ReadableStream({
            async start(body) {
              body.enqueue(encoder.encode('{"have":'));
              await rest.promise;
              body.enqueue(encoder.encode("[]}"));
              body.close();
            },
          }),
        } as Parameters<TestServer["http"]>[1]);
        await looked.promise;
        if (how === "removed") {
          const { id } = added.body as PushDevice;
          const gone = await api(srv, `${path}/${id}`, {
            method: "DELETE",
            rawSessionId: morgan.rawSessionId,
          });
          expect(gone.status).toBe(204);
        } else {
          await evictSessionsForUserId(getUserByName("Morgan")!.id);
        }
        rest.resolve();
        expect([how, (await answer).status]).toEqual([how, 401]);
      } finally {
        rest.resolve();
        look.mockRestore();
        await srv.stop();
        server = null;
      }
    }
  });
});

// Task a55087ee: the page cannot remove its device after the session, and a
// sign-out that the office refuses must not cost the device its notifications.
describe("push devices REST: a sign-out that names its devices", () => {
  const CURRENT = "/api/sessions/current";
  async function withDevices() {
    const o = await office();
    const add = async (who: typeof o.mia, name: string) =>
      (
        (
          await api(o.srv, `/api/users/${who.username}/push-devices`, {
            method: "POST",
            rawSessionId: who.rawSessionId,
            body: { ...SUBSCRIBE, endpoint: `${ENDPOINT}-${name}` },
          })
        ).body as PushDevice
      ).id;
    const idOf = (name: string) => getUserByName(name)!.id;
    return {
      ...o,
      here: await add(o.mia, "here"),
      laptop: await add(o.mia, "laptop"),
      morgans: await add(o.morgan, "morgan"),
      listOf: (name: string) =>
        webPushStore.list(idOf(name)).map(({ id }) => id),
      signOut: (who: typeof o.mia, body?: unknown) =>
        api(o.srv, CURRENT, {
          method: "DELETE",
          rawSessionId: who.rawSessionId,
          body,
        }),
    };
  }

  it("removes those of the member and no other, and a refused one removes nothing", async () => {
    const o = await withDevices();
    // Morgan is the last owner with a session.
    const refused = await o.signOut(o.morgan, { pushDevices: [o.morgans] });
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: "would_strand_office" } },
    });
    expect(o.listOf("Morgan")).toEqual([o.morgans]);

    const ids = ["0123456789abcdef", o.morgans, o.here];
    expect((await o.signOut(o.mia, { pushDevices: ids })).status).toBe(204);
    expect(o.listOf("Mia")).toEqual([o.laptop]);
    expect(o.listOf("Morgan")).toEqual([o.morgans]);
  });

  it("with a list of another shape is refused, and the member stays signed in", async () => {
    const o = await withDevices();
    for (const pushDevices of [o.here, [o.here, 1], { 0: o.here }, null]) {
      const { status } = await o.signOut(o.mia, { pushDevices });
      expect([pushDevices, status]).toEqual([pushDevices, 422]);
    }
    const path = `/api/users/${o.mia.username}/push-devices`;
    const listed = await api(o.srv, path, {
      rawSessionId: o.mia.rawSessionId,
    });
    expect((listed.body as PushDevicesRes).devices.map(({ id }) => id)).toEqual(
      [o.here, o.laptop],
    );
  });

  it("still ends the session when the devices cannot be written, and logs no address", async () => {
    const o = await withDevices();
    const logged: unknown[][] = [];
    const log = spyOn(console, "error").mockImplementation((...args) => {
      logged.push(args);
    });
    const remove = spyOn(webPushStore, "remove").mockImplementation(() => {
      throw new Error(`cannot write ${ENDPOINT}`);
    });
    let status: number;
    try {
      ({ status } = await o.signOut(o.mia, { pushDevices: [o.here] }));
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      remove.mockRestore();
      log.mockRestore();
    }
    expect(status).toBe(204);
    expect((await o.signOut(o.mia)).status).toBe(401);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.map((args) => Bun.inspect(args)).join()).not.toContain(
      ENDPOINT,
    );
  });
});

describe("push devices REST: a session that ends while its device is added", () => {
  it("is refused as signed out, and the device is not saved", async () => {
    const { srv, mia } = await office();
    const miaId = getUserByName("Mia")!.id;
    const reached = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const real = webPushCrypto.isP256PublicKey;
    const check = spyOn(webPushCrypto, "isP256PublicKey").mockImplementation(
      async (key) => {
        reached.resolve();
        await go.promise;
        return real(key);
      },
    );
    try {
      const adding = api(srv, "/api/users/Mia/push-devices", {
        method: "POST",
        rawSessionId: mia.rawSessionId,
        body: SUBSCRIBE,
      });
      await reached.promise;
      await evictSessionsForUserId(miaId);
      go.resolve();
      expect((await adding).status).toBe(401);
    } finally {
      go.resolve();
      check.mockRestore();
    }
    expect(webPushStore.list(miaId)).toEqual([]);
  });
});
