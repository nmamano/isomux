// The office's voice default (task d1333d7b): GET/PATCH /api/office/voice, and
// what a member who has not picked for themselves gets from it.
//
// Pins: only an office owner, their API token and their privileged agent set
// it, with an audit row, and a member reads it, as their page shows it; a bad body gets the answer of the member
// route; the default reaches a member's open page through session_context, only
// for the engines that a key of theirs can run, and again when the default, a
// variable or a secret changes; a member can go back to it. Which
// value wins is shared/voice.test.ts.
//
// Seam: startTestServer(). Zero LLM.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { mintApiToken } from "../api-tokens.ts";
import { setSecretEnvironmentProvider } from "../env-loader.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import { managedUserEnvPath } from "../user-env.ts";
import { getUserByName } from "../users.ts";
import {
  DEFAULT_VOICE_NAMES,
  VOICE_KEY_NAMES,
  type VoiceChoice,
} from "../../shared/voice.ts";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";

const KEY_VALUE = "fake-office-voice-key-d1333d7b";
const GOOGLE_KEY = VOICE_KEY_NAMES.google[0];
const OPENAI_KEY = VOICE_KEY_NAMES.openai[0];
const OFFICE = "/api/office/voice";

// The server's own env is a key source too, and the shell that runs the tests
// may hold a key.
const KEY_NAMES = [...VOICE_KEY_NAMES.openai, ...VOICE_KEY_NAMES.google];
const priorEnv = KEY_NAMES.map((name) => [name, process.env[name]] as const);

let server: TestServer | null = null;
let restoreSecrets: (() => void) | null = null;
beforeEach(() => {
  for (const name of KEY_NAMES) delete process.env[name];
});
afterEach(async () => {
  for (const [name, value] of priorEnv)
    if (value !== undefined) process.env[name] = value;
  restoreSecrets?.();
  restoreSecrets = null;
  await server?.stop();
  server = null;
});

type Auth = { session?: string; bearer?: string };
interface Res {
  status: number;
  body: unknown;
  text: string;
}

async function office() {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Mia");
  const ownerId = getUserByName(owner.username)!.id;
  const memberId = getUserByName(member.username)!.id;
  const asOwner = { session: owner.rawSessionId };
  const asMember = { session: member.rawSessionId };
  const call = async (
    method: string,
    path: string,
    auth: Auth,
    body?: unknown,
  ): Promise<Res> => {
    const response = await srv.http(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {}),
      },
      rawSessionId: auth.session,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 204 has no body.
    }
    return { status: response.status, body: parsed, text };
  };
  // A write by the owner that has to land.
  const owns = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, asOwner, body);
    expect([path, r.status < 300 ? "ok" : r.text]).toEqual([path, "ok"]);
  };
  const api = async (
    userId: string,
    areas?: Record<string, "read" | "write">,
  ) => ({
    bearer: (
      await mintApiToken({
        userId,
        name: "API",
        expiresInDays: null,
        ...(areas ? { limits: { areas } } : {}),
      })
    ).token,
  });
  return {
    srv,
    call,
    owns,
    api,
    asOwner,
    asMember,
    ownerId,
    memberId,
    memberPath: `/api/users/${member.username}`,
    memberSession: member.rawSessionId,
    // The office default as the owner reads it, without the key lines.
    stored: async () => {
      const r = await call("GET", OFFICE, asOwner);
      expect(r.status).toBe(200);
      const { voiceInput, voiceOutput, voiceName } = r.body as Record<
        string,
        unknown
      >;
      return [voiceInput, voiceOutput, voiceName];
    },
  };
}
type Office = Awaited<ReturnType<typeof office>>;

const code = (r: Res) =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;
const NONE = ["browser", "browser", null];

describe("office voice: who sets it", () => {
  it("an owner by cookie, API token or privileged agent sets and reads it, one field at a time, with an audit row", async () => {
    const o = await office();
    const writes: [string, Auth, VoiceChoice][] = [
      ["cookie", o.asOwner, { voiceInput: "google" }],
      ["api token", await o.api(o.ownerId), { voiceOutput: "openai" }],
      [
        "privileged agent",
        { bearer: mintAgentToken("voice-privileged", o.ownerId, true) },
        { voiceName: "cedar" },
      ],
    ];
    expect(await o.stored()).toEqual(NONE);
    for (const [who, auth, body] of writes) {
      const r = await o.call("PATCH", OFFICE, auth, body);
      expect({ who, status: r.status }).toEqual({ who, status: 204 });
    }
    for (const [who, auth] of writes) {
      const r = await o.call("GET", OFFICE, auth);
      expect({ who, status: r.status, body: r.body }).toEqual({
        who,
        status: 200,
        body: {
          voiceInput: "google",
          voiceOutput: "openai",
          voiceName: "cedar",
          keys: { google: null, openai: null },
        },
      });
    }
    // The default is no pick of the owner's own.
    const owner = getUserByName("Morgan")!;
    expect([owner.voiceInput, owner.voiceOutput, owner.voiceName]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const audit = await o.call("GET", "/api/audit-log?limit=100", o.asOwner);
    const rows = (
      audit.body as {
        items: {
          operation: string;
          targets: string[];
          actor: { kind: string; id: string };
        }[];
      }
    ).items.filter((row) => row.operation === "officeVoice.update");
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.targets).toEqual(["office"]);
    expect(rows.map((row) => row.actor.kind)).toContain("agent");
  });

  it("a member and their proxies only read it; an ordinary agent and a token without the voice area get nothing", async () => {
    const o = await office();
    const read = await o.api(o.ownerId, { voice: "read" });
    for (const [who, auth, reads] of [
      ["member", o.asMember, true],
      ["member's token", await o.api(o.memberId), true],
      [
        "member's privileged agent",
        { bearer: mintAgentToken("voice-member", o.memberId, true) },
        true,
      ],
      [
        "owner's ordinary agent",
        { bearer: mintAgentToken("voice-plain", o.ownerId, false) },
        false,
      ],
      [
        "owner's token for variables",
        await o.api(o.ownerId, { environment: "write" }),
        false,
      ],
      ["owner's token that reads voice", read, true],
    ] as const) {
      const got = await o.call("GET", OFFICE, auth);
      const put = await o.call("PATCH", OFFICE, auth, { voiceInput: "google" });
      expect({ who, get: got.status, patch: put.status }).toEqual({
        who,
        get: reads ? 200 : 403,
        patch: 403,
      });
    }
    expect(await o.stored()).toEqual(NONE);
    // Enabling condition: the owner's own write goes through.
    await o.owns("PATCH", OFFICE, { voiceInput: "google" });
    expect(await o.stored()).toEqual(["google", "browser", null]);
  });
});

describe("office voice: what is kept", () => {
  it("null and the browser both clear an engine, and the other fields stay", async () => {
    const o = await office();
    const all = {
      voiceInput: "google",
      voiceOutput: "openai",
      voiceName: "cedar",
    };
    for (const [change, after] of [
      [{ voiceInput: null }, ["browser", "openai", "cedar"]],
      [{ voiceInput: "browser" }, ["browser", "openai", "cedar"]],
      [{ voiceOutput: null }, ["google", "browser", "cedar"]],
      [{ voiceOutput: "browser" }, ["google", "browser", "cedar"]],
      [{ voiceName: null }, ["google", "openai", null]],
      // Nothing to change.
      [{ voiceInput: "google" }, ["google", "openai", "cedar"]],
    ] as const) {
      await o.owns("PATCH", OFFICE, all);
      await o.owns("PATCH", OFFICE, change);
      expect({ change, after: await o.stored() }).toEqual({
        change,
        after: [...after],
      });
    }
  });

  it("answers a bad body as the member's route does, and changes nothing", async () => {
    const o = await office();
    await o.owns("PATCH", OFFICE, { voiceInput: "openai" });
    for (const body of [
      { voiceInput: "Google" },
      { voiceOutput: "loud" },
      { voiceName: "robot" },
      { voiceInput: "google", voiceName: "robot" },
      { language: "es" },
      {},
      7,
      ["voiceInput"],
    ]) {
      const bad = await o.call("PATCH", OFFICE, o.asOwner, body);
      const theirs = await o.call(
        "PATCH",
        `${o.memberPath}/voice`,
        o.asOwner,
        body,
      );
      expect(theirs.status).toBe(422);
      expect({ body, status: bad.status, code: code(bad) }).toEqual({
        body,
        status: 422,
        code: code(theirs),
      });
    }
    expect(await o.stored()).toEqual(["openai", "browser", null]);
  });

  // A file from a later version, or one edited by hand.
  it("reads a value it does not know as no default", async () => {
    const o = await office();
    const file = join(o.srv.stateRoot, "office-config.json");
    const before = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as object)
      : {};
    for (const [voice, reads] of [
      [
        { voiceInput: "gemini", voiceOutput: "google", voiceName: "robot" },
        ["browser", "google", null],
      ],
      [null, NONE],
      ["google", NONE],
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...before, voice }));
      expect({ voice, reads: await o.stored() }).toEqual({
        voice,
        reads: [...reads],
      });
    }
  });

  it("names where the keys that every member gets come from, never a value and never one member's key", async () => {
    const o = await office();
    await o.owns("PUT", `/api/office/env/${GOOGLE_KEY}`, { value: KEY_VALUE });
    for (const user of ["Morgan", "Mia"])
      await o.owns("PUT", `/api/users/${user}/env/${OPENAI_KEY}`, {
        value: KEY_VALUE,
      });
    const r = await o.call("GET", OFFICE, o.asOwner);
    expect(r.body).toMatchObject({
      keys: {
        google: { source: "office_variable", name: GOOGLE_KEY },
        openai: null,
      },
    });
    expect(r.text).not.toContain(KEY_VALUE);
  });
});

describe("office voice: a member's own pick", () => {
  const voiceOf = async (o: Office) => {
    const r = await o.call("GET", `${o.memberPath}/voice`, o.asOwner);
    expect(r.status).toBe(200);
    const { keys: _keys, ...voice } = r.body as Record<string, unknown>;
    return voice;
  };

  it("shows what is in use, what the member picked and the default that applies; null goes back to it", async () => {
    const o = await office();
    await o.owns("PUT", `/api/office/env/${GOOGLE_KEY}`, { value: KEY_VALUE });
    await o.owns("PATCH", OFFICE, {
      voiceInput: "google",
      voiceOutput: "google",
      voiceName: "Leda",
    });
    const following = {
      voiceInput: "google",
      voiceOutput: "google",
      voiceName: "Leda",
      picked: { voiceInput: null, voiceOutput: null, voiceName: null },
      office: {
        voiceInput: "google",
        voiceOutput: "google",
        voiceName: "Leda",
      },
    };
    expect(await voiceOf(o)).toEqual(following);

    // By the member on their own route, and by the owner on the member's.
    for (const [path, auth] of [
      ["/api/me/preferences", o.asMember],
      [`${o.memberPath}/voice`, o.asOwner],
    ] as const) {
      const patch = async (body: unknown) =>
        expect([
          path,
          (await o.call("PATCH", path, auth, body)).status,
        ]).toEqual([path, 204]);
      await patch({ voiceInput: "browser", voiceName: "Puck" });
      expect(await voiceOf(o)).toEqual({
        ...following,
        voiceInput: "browser",
        voiceName: "Puck",
        picked: {
          voiceInput: "browser",
          voiceOutput: null,
          voiceName: "Puck",
        },
      });
      // One field back, and the other pick stays.
      await patch({ voiceInput: null });
      expect(await voiceOf(o)).toMatchObject({
        voiceInput: "google",
        voiceName: "Puck",
        picked: { voiceInput: null, voiceName: "Puck" },
      });
      await patch({ voiceName: null });
      expect(await voiceOf(o)).toEqual(following);
    }
  });

  // A member with no key of any kind gets the browser, not an error.
  it("applies no engine that the member has no key for", async () => {
    const o = await office();
    await o.owns("PATCH", OFFICE, {
      voiceInput: "google",
      voiceOutput: "openai",
    });
    await o.owns("PUT", `${o.memberPath}/env/${OPENAI_KEY}`, {
      value: KEY_VALUE,
    });
    expect(await voiceOf(o)).toEqual({
      voiceInput: "browser",
      voiceOutput: "openai",
      voiceName: DEFAULT_VOICE_NAMES.openai,
      picked: { voiceInput: null, voiceOutput: null, voiceName: null },
      office: { voiceOutput: "openai" },
    });
  });
});

describe("office voice: the member's open page", () => {
  const contexts = (sock: TestSocket) =>
    (sock.messages as Record<string, unknown>[]).filter(
      (m) => m.type === "session_context",
    ) as { context: { officeVoice?: VoiceChoice } }[];
  const latest = (sock: TestSocket): VoiceChoice =>
    contexts(sock).at(-1)?.context.officeVoice ?? {};
  // The answer to a ping comes after everything sent before it.
  async function fence(sock: TestSocket): Promise<void> {
    const pongs = () =>
      (sock.messages as { type?: string }[]).filter((m) => m.type === "pong")
        .length;
    const before = pongs();
    sock.send({ type: "ping" });
    const deadline = Date.now() + 2000;
    while (pongs() <= before) {
      if (Date.now() > deadline) throw new Error("fence timed out");
      await Bun.sleep(5);
    }
  }
  const GOOGLE: VoiceChoice = {
    voiceInput: "google",
    voiceOutput: "google",
    voiceName: "Puck",
  };

  // A pack change closes the member's sockets and the page loads again, so
  // each pack is read at a connect. The voice routes refuse a member whose pack
  // cannot use voice: a default would only give them an error.
  it("gets the default with the first frame, but not with a pack that cannot use voice", async () => {
    const o = await office();
    await o.owns("PUT", `/api/office/env/${GOOGLE_KEY}`, { value: KEY_VALUE });
    await o.owns("PATCH", OFFICE, GOOGLE);
    for (const [areas, gets] of [
      [null, GOOGLE],
      [{ tasks: "read" }, {}],
      [{ voice: "read" }, {}],
      [{ voice: "write" }, GOOGLE],
    ] as const) {
      await o.owns("PUT", `${o.memberPath}/access`, {
        allowedRooms: [],
        pack: areas && { areas, agentCeiling: "office" },
      });
      const sock = await o.srv.connectWs(o.memberSession);
      await sock.waitFor("session_context");
      const [first] = sock.messages as {
        type: string;
        context: { officeVoice?: VoiceChoice };
      }[];
      expect({
        areas,
        type: first.type,
        gets: first.context.officeVoice ?? {},
      }).toEqual({ areas, type: "session_context", gets });
      sock.close();
    }
  });

  it("gets it again when the default, a variable or a secret changes", async () => {
    const o = await office();
    const sock = await o.srv.connectWs(o.memberSession);
    await sock.waitFor("presence_list");
    await fence(sock);
    expect(latest(sock)).toEqual({});
    // A secret with the key's name takes the place of the variable, and its
    // value never reaches the voice routes. The harness runs no secret proxy,
    // so the placeholder it gives an env is put in here; the saved secret is
    // real, and its save is what tells the server.
    let placeholders: Record<string, string> = {};
    const priorSecrets = setSecretEnvironmentProvider(() => ({
      office: {},
      member: placeholders,
      fixed: {},
      gitCredentials: [],
      revision: "test",
    }));
    restoreSecrets = () => void setSecretEnvironmentProvider(priorSecrets);
    const secret = {
      name: GOOGLE_KEY,
      value: KEY_VALUE,
      hosts: ["voice.example.com"],
      form: { kind: "authorization" },
    };
    const steps: [string, () => Promise<unknown>, VoiceChoice][] = [
      [
        "a default with no key",
        () => o.owns("PATCH", OFFICE, GOOGLE),
        { voiceName: "Puck" },
      ],
      [
        "the office's key",
        () =>
          o.owns("PUT", `/api/office/env/${GOOGLE_KEY}`, { value: KEY_VALUE }),
        GOOGLE,
      ],
      [
        "a member's secret over it",
        () => {
          placeholders = { [GOOGLE_KEY]: "placeholder" };
          return o.owns("POST", `${o.memberPath}/secrets`, secret);
        },
        { voiceName: "Puck" },
      ],
      [
        "the secret gone",
        () => {
          placeholders = {};
          return o.owns("DELETE", `${o.memberPath}/secrets/${GOOGLE_KEY}`);
        },
        GOOGLE,
      ],
      [
        "the office's key gone",
        () => o.owns("DELETE", `/api/office/env/${GOOGLE_KEY}`),
        { voiceName: "Puck" },
      ],
      [
        "the member's own key",
        () =>
          o.owns("PUT", `${o.memberPath}/env/${GOOGLE_KEY}`, {
            value: KEY_VALUE,
          }),
        GOOGLE,
      ],
      [
        "the default cleared",
        () =>
          o.owns("PATCH", OFFICE, {
            voiceInput: null,
            voiceOutput: null,
            voiceName: null,
          }),
        {},
      ],
    ];
    const seen: [string, VoiceChoice][] = [];
    for (const [what, change] of steps) {
      await change();
      await fence(sock);
      seen.push([what, latest(sock)]);
    }
    expect(seen).toEqual(steps.map(([what, , after]) => [what, after]));
    sock.close();
  });

  // session_context is the first frame of the connection: a throw while it is
  // made leaves the member with no office at all.
  it("a member whose variables file does not parse still connects, with no default", async () => {
    const o = await office();
    await o.owns("PUT", `/api/office/env/${GOOGLE_KEY}`, { value: KEY_VALUE });
    await o.owns("PATCH", OFFICE, GOOGLE);
    const file = managedUserEnvPath(o.memberId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "this line is no variable\n");
    const sock = await o.srv.connectWs(o.memberSession);
    await sock.waitFor("full_state");
    await sock.waitFor("presence_list");
    const { voiceInput, voiceOutput } = latest(sock);
    expect([contexts(sock).length > 0, voiceInput, voiceOutput]).toEqual([
      true,
      undefined,
      undefined,
    ]);
    sock.close();
  });
});
