// The Discord REST calls the server makes (task 7fd44c30): the token check,
// the catch-up reads, the active threads, and (slice 2) a post as the bot and
// the 👀 reaction. A fake fetch stands in for
// Discord. Each call answers a result and never throws; a 429 is waited out a
// bounded number of times; no error text carries the token.

import { describe, expect, it } from "bun:test";
import {
  DISCORD_RATE_LIMIT_RETRIES,
  DISCORD_RATE_LIMIT_WAIT_MAX_MS,
  createDiscordRest,
  type DiscordRest,
} from "./rest.ts";

const BASE = "http://discord.test/api/v10";
const TOKEN = "fake.Token-0001";
const BOT_USER = "1100000000000000001";
const ROLE = "1500000000000000001";
const GUILD = "1200000000000000001";
const CHANNEL = "1300000000000000002";

interface Call {
  method: string;
  url: string;
  auth: string | null;
}

function harness(
  answer: (call: Call, n: number) => Response | Promise<Response>,
) {
  const h = {
    calls: [] as Call[],
    // Each call's body and content type, in call order.
    bodies: [] as { body: string | null; type: string | null }[],
    // Each call's headers and body as given, to read a multipart post.
    inits: [] as (RequestInit | undefined)[],
    sleeps: [] as number[],
    rest: undefined as unknown as DiscordRest,
  };
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call = {
      method: init?.method ?? "GET",
      url: String(input),
      auth: headers.get("authorization"),
    };
    h.calls.push(call);
    h.bodies.push({
      body: typeof init?.body === "string" ? init.body : null,
      type: headers.get("content-type"),
    });
    h.inits.push(init);
    return answer(call, h.calls.length);
  }) as typeof fetch;
  h.rest = createDiscordRest({
    baseUrl: BASE,
    fetch: fakeFetch,
    sleep: async (ms) => void h.sleeps.push(ms),
    redact: (text) => text.split(TOKEN).join("[token]"),
  });
  return h;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("discord rest: the token check", () => {
  it("reads the bot user with the token as a Bot authorization", async () => {
    const h = harness(() =>
      json(200, { id: BOT_USER, username: "Office Bot", bot: true }),
    );
    expect(await h.rest.me(TOKEN)).toEqual({
      ok: true,
      id: BOT_USER,
      name: "Office Bot",
      bot: true,
    });
    expect(h.calls).toEqual([
      { method: "GET", url: `${BASE}/users/@me`, auth: `Bot ${TOKEN}` },
    ]);
    // A user account's token: bot is false.
    const user = harness(() => json(200, { id: "5", username: "Nelly" }));
    expect(await user.rest.me(TOKEN)).toMatchObject({ ok: true, bot: false });
  });

  it("a 401 is unauthorized, another status or a network error is failed, and no error text carries the token", async () => {
    expect(
      await harness(() => json(401, { message: "401: Unauthorized" })).rest.me(
        TOKEN,
      ),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
    const server = await harness(() =>
      json(500, { message: `bad token ${TOKEN}` }),
    ).rest.me(TOKEN);
    expect(server).toMatchObject({ ok: false, reason: "failed" });
    const down = await harness(() => {
      throw new Error(`connect failed for Bot ${TOKEN}`);
    }).rest.me(TOKEN);
    expect(down).toMatchObject({ ok: false, reason: "failed" });
    const garbled = await harness(
      () => new Response("<html>", { status: 200 }),
    ).rest.me(TOKEN);
    expect(garbled).toMatchObject({ ok: false, reason: "failed" });
    for (const res of [server, down, garbled]) {
      if (res.ok) throw new Error("expected a failure");
      expect(typeof res.error).toBe("string");
      expect(res.error).not.toContain(TOKEN);
    }
  });
});

describe("discord rest: rate limits", () => {
  it("waits out a 429 for its retry_after, then answers", async () => {
    const h = harness((_c, n) =>
      n === 1
        ? json(429, { message: "slow down", retry_after: 1.5, global: false })
        : json(200, { id: BOT_USER, username: "Office Bot", bot: true }),
    );
    expect(await h.rest.me(TOKEN)).toMatchObject({ ok: true });
    expect(h.sleeps).toEqual([1500]);
    expect(h.calls).toHaveLength(2);
  });

  it("gives up after the retries, and does not wait a retry_after over the cap", async () => {
    const always = harness(() => json(429, { retry_after: 0.25 }));
    expect(await always.rest.me(TOKEN)).toMatchObject({
      ok: false,
      reason: "rate_limited",
    });
    expect(always.sleeps).toEqual(Array(DISCORD_RATE_LIMIT_RETRIES).fill(250));
    expect(always.calls).toHaveLength(DISCORD_RATE_LIMIT_RETRIES + 1);

    const long = harness(() =>
      json(429, { retry_after: DISCORD_RATE_LIMIT_WAIT_MAX_MS / 1000 + 1 }),
    );
    expect(await long.rest.me(TOKEN)).toMatchObject({
      ok: false,
      reason: "rate_limited",
    });
    expect(long.sleeps).toEqual([]);
    expect(long.calls).toHaveLength(1);
  });
});

// A message as Discord's REST API returns it.
function apiMessage(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    channel_id: CHANNEL,
    type: 0,
    content: `text ${id}`,
    author: { id: "1600000000000000001", username: "nelly", bot: false },
    mentions: [],
    mention_roles: [],
    attachments: [],
    timestamp: "2026-11-05T10:00:00.000+00:00",
    ...over,
  };
}

describe("discord rest: messages", () => {
  it("reads one page before a message, newest first, in the gateway's shape", async () => {
    const page = [
      apiMessage("1700000000000000005", {
        type: 19,
        content: "an answer",
        referenced_message: apiMessage("1700000000000000001", {
          author: { id: BOT_USER, username: "Office Bot", bot: true },
        }),
        attachments: [
          {
            id: "9",
            filename: "plot.png",
            url: "https://cdn.discordapp.com/attachments/plot.png",
            size: 7,
          },
        ],
      }),
      apiMessage("1700000000000000004", {
        mentions: [{ id: BOT_USER, username: "Office Bot" }],
      }),
      apiMessage("1700000000000000003", { mention_roles: [ROLE] }),
      apiMessage("1700000000000000002", {
        webhook_id: "1800000000000000001",
        author: { id: "1800000000000000001", username: "Hook", bot: true },
      }),
    ];
    const h = harness(() => json(200, page));
    const res = await h.rest.messages(TOKEN, {
      guildId: GUILD,
      channelId: CHANNEL,
      before: "1700000000000000009",
      limit: 100,
      botUserId: BOT_USER,
      botRoleIds: [ROLE],
    });
    expect(h.calls).toHaveLength(1);
    const url = new URL(h.calls[0].url);
    expect(`${url.origin}${url.pathname}`).toBe(
      `${BASE}/channels/${CHANNEL}/messages`,
    );
    expect(url.searchParams.get("before")).toBe("1700000000000000009");
    expect(url.searchParams.get("limit")).toBe("100");
    expect(h.calls[0].auth).toBe(`Bot ${TOKEN}`);
    if (!res.ok) throw new Error("expected a page");
    expect(res.messages.map((m) => m.id)).toEqual(page.map((m) => m.id));
    const ts = Date.parse("2026-11-05T10:00:00.000+00:00");
    expect(res.messages[0]).toEqual({
      ev: "message",
      id: "1700000000000000005",
      guildId: GUILD,
      channelId: CHANNEL,
      author: { id: "1600000000000000001", name: "nelly", bot: false },
      webhook: false,
      type: 19,
      content: "an answer",
      mentionsBot: false,
      replyToBot: true,
      attachments: [
        {
          name: "plot.png",
          url: "https://cdn.discordapp.com/attachments/plot.png",
        },
      ],
      ts,
    });
    expect(
      res.messages.map((m) => [m.mentionsBot, m.replyToBot, m.webhook]),
    ).toEqual([
      [false, true, false],
      [true, false, false],
      [true, false, false],
      [false, false, true],
    ]);
  });

  it("reads the first page with no before, and fails without throwing on a bad page", async () => {
    const h = harness(() => json(200, []));
    await h.rest.messages(TOKEN, {
      guildId: GUILD,
      channelId: CHANNEL,
      limit: 50,
      botUserId: BOT_USER,
      botRoleIds: [],
    });
    expect(new URL(h.calls[0].url).searchParams.has("before")).toBe(false);
    const bad = await harness(() => json(200, { not: "a list" })).rest.messages(
      TOKEN,
      {
        guildId: GUILD,
        channelId: CHANNEL,
        limit: 50,
        botUserId: BOT_USER,
        botRoleIds: [],
      },
    );
    expect(bad).toMatchObject({ ok: false, reason: "failed" });
  });
});

const POST_ID = "1800000000000000001";
const MSG = "1700000000000000001";
const throwing =
  (message: string, name = "Error") =>
  () => {
    const err = new Error(message);
    err.name = name;
    throw err;
  };

describe("discord rest: a post as the bot", () => {
  it("posts JSON to the channel that pings nobody, with the nonce enforced, and answers the new message's id", async () => {
    const h = harness(() => json(200, { id: POST_ID, channel_id: CHANNEL }));
    expect(
      await h.rest.postMessage(TOKEN, CHANNEL, {
        content: "@everyone hi <@1600000000000000001>",
        nonce: "n-1",
      }),
    ).toEqual({ ok: true, id: POST_ID });
    expect(h.calls).toEqual([
      {
        method: "POST",
        url: `${BASE}/channels/${CHANNEL}/messages`,
        auth: `Bot ${TOKEN}`,
      },
    ]);
    expect(h.bodies[0].type).toContain("application/json");
    const body = JSON.parse(h.bodies[0].body ?? "null") as Record<
      string,
      unknown
    >;
    expect(body).toEqual({
      content: "@everyone hi <@1600000000000000001>",
      nonce: "n-1",
      enforce_nonce: true,
      allowed_mentions: { parse: [], replied_user: false },
    });
  });

  it("a replyTo becomes a message reference that does not fail when the message is gone", async () => {
    const h = harness(() => json(200, { id: POST_ID }));
    await h.rest.postMessage(TOKEN, CHANNEL, {
      content: "yes",
      replyTo: MSG,
      nonce: "n-2",
    });
    const body = JSON.parse(h.bodies[0].body ?? "null") as {
      message_reference?: Record<string, unknown>;
      allowed_mentions?: Record<string, unknown>;
    };
    expect(body.message_reference).toMatchObject({
      message_id: MSG,
      fail_if_not_exists: false,
    });
    expect(body.allowed_mentions).toEqual({ parse: [], replied_user: false });
  });

  it("each answer has its reason: 401, 403, 404, another 4xx, a 5xx, a 2xx with no message id, a network error, a timeout; no error text carries the token", async () => {
    const cases: [() => Response, string][] = [
      [() => json(401, { message: "401: Unauthorized" }), "unauthorized"],
      [
        () => json(403, { message: "Missing Permissions", code: 50013 }),
        "forbidden",
      ],
      [
        () => json(404, { message: "Unknown Channel", code: 10003 }),
        "not_found",
      ],
      [
        () =>
          json(400, { message: `Thread is archived ${TOKEN}`, code: 50083 }),
        "rejected",
      ],
      [() => json(502, { message: `bad gateway ${TOKEN}` }), "failed"],
      // A 2xx is a post Discord took, whatever its body: it may be in the
      // channel (task 9bc398c2).
      // MUTANT: rest.ts maps a 2xx with no message id to "failed" (dies on
      // both).
      [() => new Response("<html>", { status: 200 }), "unknown"],
      [() => json(200, { channel_id: CHANNEL }), "unknown"],
      [throwing(`socket hang up for Bot ${TOKEN}`, "TypeError"), "unknown"],
      [throwing("The operation timed out.", "TimeoutError"), "unknown"],
    ];
    for (const [answer, reason] of cases) {
      const res = await harness(answer).rest.postMessage(TOKEN, CHANNEL, {
        content: "hi",
        nonce: "n",
      });
      expect({ reason, got: res.ok ? "ok" : res.reason }).toEqual({
        reason,
        got: reason,
      });
      if (!res.ok) expect(res.error).not.toContain(TOKEN);
    }
  });

  it("a 429 is waited out and the same post is sent again under the same nonce", async () => {
    const h = harness((_c, n) =>
      n === 1 ? json(429, { retry_after: 0.5 }) : json(200, { id: POST_ID }),
    );
    expect(
      await h.rest.postMessage(TOKEN, CHANNEL, { content: "hi", nonce: "n-3" }),
    ).toEqual({ ok: true, id: POST_ID });
    expect(h.sleeps).toEqual([500]);
    expect(h.bodies.map((b) => b.body)).toEqual([
      h.bodies[0].body,
      h.bodies[0].body,
    ]);
    const always = harness(() => json(429, { retry_after: 0.25 }));
    expect(
      await always.rest.postMessage(TOKEN, CHANNEL, {
        content: "x",
        nonce: "n",
      }),
    ).toMatchObject({ ok: false, reason: "rate_limited" });
  });
});

// Task bf6e1771.
describe("discord rest: an edit and a delete of the bot's message", () => {
  const MESSAGE = "1800000000000000001";
  const url = `${BASE}/channels/${CHANNEL}/messages/${MESSAGE}`;

  it("an edit PATCHes the new text and pings nobody; it names no files, so they stay", async () => {
    const h = harness(() => json(200, { id: MESSAGE }));
    expect(
      await h.rest.editMessage(TOKEN, CHANNEL, MESSAGE, "hi @everyone"),
    ).toEqual({ ok: true });
    expect(h.calls).toEqual([{ method: "PATCH", url, auth: `Bot ${TOKEN}` }]);
    const body = JSON.parse(h.bodies[0].body ?? "");
    expect(body).toMatchObject({
      content: "hi @everyone",
      allowed_mentions: { parse: [] },
    });
    expect(body).not.toHaveProperty("attachments");
    expect(h.bodies[0].type).toBe("application/json");
  });

  it("a delete is a DELETE with no body; its 204 is ok", async () => {
    const h = harness(() => new Response(null, { status: 204 }));
    expect(await h.rest.deleteMessage(TOKEN, CHANNEL, MESSAGE)).toEqual({
      ok: true,
    });
    expect(h.calls).toEqual([{ method: "DELETE", url, auth: `Bot ${TOKEN}` }]);
    expect(h.inits[0]?.body).toBeUndefined();
  });

  it("a refusal keeps its reason and Discord's code; a lost answer is unknown; a 429 is waited out and sent again", async () => {
    for (const change of [
      (rest: DiscordRest) => rest.editMessage(TOKEN, CHANNEL, MESSAGE, "x"),
      (rest: DiscordRest) => rest.deleteMessage(TOKEN, CHANNEL, MESSAGE),
    ]) {
      expect(
        await change(
          harness(() => json(404, { code: 10008, message: "Unknown Message" }))
            .rest,
        ),
      ).toMatchObject({ ok: false, reason: "not_found", code: 10008 });
      expect(
        await change(
          harness(() => {
            throw new Error("socket hang up");
          }).rest,
        ),
      ).toMatchObject({ ok: false, reason: "unknown" });
      const limited = harness((_call, n) =>
        n === 1 ? json(429, { retry_after: 0.5 }) : json(200, { id: MESSAGE }),
      );
      expect(await change(limited.rest)).toEqual({ ok: true });
      expect(limited.sleeps).toEqual([500]);
      expect(limited.calls[1]).toEqual(limited.calls[0]);
      expect(limited.bodies[1]).toEqual(limited.bodies[0]);
    }
  });
});

describe("discord rest: a reaction", () => {
  it("PUTs the emoji, URL-encoded, as the bot on the message; a 204 with no body is ok", async () => {
    const h = harness(() => new Response(null, { status: 204 }));
    expect(await h.rest.addReaction(TOKEN, CHANNEL, MSG, "👀")).toEqual({
      ok: true,
    });
    expect(h.calls).toEqual([
      {
        method: "PUT",
        url: `${BASE}/channels/${CHANNEL}/messages/${MSG}/reactions/%F0%9F%91%80/@me`,
        auth: `Bot ${TOKEN}`,
      },
    ]);
  });

  it("a refusal or a network error is a failure with its reason and never throws; no error text carries the token", async () => {
    const cases: [() => Response, string][] = [
      [() => json(403, { message: `Missing Access ${TOKEN}` }), "forbidden"],
      [() => json(404, { message: "Unknown Message" }), "not_found"],
      [throwing(`reset ${TOKEN}`, "TypeError"), "unknown"],
    ];
    for (const [answer, reason] of cases) {
      const res = await harness(answer).rest.addReaction(
        TOKEN,
        CHANNEL,
        MSG,
        "👀",
      );
      expect({ reason, got: res.ok ? "ok" : res.reason }).toEqual({
        reason,
        got: reason,
      });
      if (!res.ok) expect(res.error).not.toContain(TOKEN);
    }
  });
});

// Task 93e10bbb: a thread the gateway did not list is looked up by id.
describe("discord rest: a channel by id", () => {
  const THREAD_ID = "1900000000000000009";

  it("GETs the channel as the bot; a thread (types 10, 11, 12) has its server and channel; another type is not a thread", async () => {
    const cases: [number, boolean][] = [
      [10, true],
      [11, true],
      [12, true],
      [0, false],
      [15, false],
      [5, false],
    ];
    for (const [type, isThread] of cases) {
      const h = harness(() =>
        json(200, {
          id: THREAD_ID,
          type,
          guild_id: GUILD,
          parent_id: CHANNEL,
          name: "old idea",
          thread_metadata: { archived: true, locked: false },
        }),
      );
      expect({ type, got: await h.rest.channel(TOKEN, THREAD_ID) }).toEqual({
        type,
        got: {
          ok: true,
          channel: {
            id: THREAD_ID,
            guildId: GUILD,
            parentId: CHANNEL,
            isThread,
          },
        },
      });
      expect(h.calls).toEqual([
        {
          method: "GET",
          url: `${BASE}/channels/${THREAD_ID}`,
          auth: `Bot ${TOKEN}`,
        },
      ]);
    }
    // A channel outside a server, with no parent.
    const dm = harness(() => json(200, { id: CHANNEL, type: 1 }));
    expect(await dm.rest.channel(TOKEN, CHANNEL)).toEqual({
      ok: true,
      channel: { id: CHANNEL, guildId: null, parentId: null, isThread: false },
    });
  });

  it("403 and 404 are missing; 401 unauthorized; a 5xx, a body it cannot read or a network error failed; a 429 past the retries rate_limited; never throws, and no error text carries the token", async () => {
    const cases: [() => Response, string][] = [
      [
        () => json(403, { message: `Missing Access ${TOKEN}`, code: 50001 }),
        "missing",
      ],
      [() => json(404, { message: "Unknown Channel", code: 10003 }), "missing"],
      [() => json(401, { message: "401: Unauthorized" }), "unauthorized"],
      [() => json(500, { message: `oops ${TOKEN}` }), "failed"],
      [() => new Response("<html>", { status: 200 }), "failed"],
      [() => json(200, { type: 11 }), "failed"],
      [throwing(`socket hang up for Bot ${TOKEN}`, "TypeError"), "failed"],
      [() => json(429, { retry_after: 0.01 }), "rate_limited"],
    ];
    for (const [answer, reason] of cases) {
      const res = await harness(answer).rest.channel(TOKEN, CHANNEL);
      expect({ reason, got: res.ok ? "ok" : res.reason }).toEqual({
        reason,
        got: reason,
      });
      if (!res.ok) expect(res.error).not.toContain(TOKEN);
    }
  });
});

describe("discord rest: a refused write carries Discord's code", () => {
  it("a numeric code in the body is kept, on a post and on a reaction; none, or one that is not a number, is no code", async () => {
    const cases: [() => Response, number | undefined][] = [
      [() => json(403, { message: "Thread is locked", code: 160005 }), 160005],
      [() => json(400, { message: "Thread is archived", code: 50083 }), 50083],
      [() => json(403, { message: "Missing Permissions", code: 50013 }), 50013],
      [() => json(404, { message: "Unknown Channel", code: 10003 }), 10003],
      [() => json(403, { message: "Missing Access" }), undefined],
      [() => json(400, { message: "50083", code: "50083" }), undefined],
      [() => new Response("<html>", { status: 400 }), undefined],
    ];
    for (const [answer, code] of cases) {
      const post = await harness(answer).rest.postMessage(TOKEN, CHANNEL, {
        content: "hi",
        nonce: "n",
      });
      const react = await harness(answer).rest.addReaction(
        TOKEN,
        CHANNEL,
        MSG,
        "👀",
      );
      for (const res of [post, react]) {
        expect(res.ok).toBe(false);
        expect({ code, got: res.ok ? "ok" : res.code }).toEqual({
          code,
          got: code,
        });
      }
    }
  });
});

// The form of call i, parsed as a server would read it: from the body and
// headers the call gave (a FormData body sets its own boundary).
async function formOf(h: ReturnType<typeof harness>, i: number) {
  const init = h.inits[i];
  const req = new Request(BASE, {
    method: "POST",
    headers: init?.headers,
    body: init?.body ?? null,
  });
  expect(req.headers.get("content-type") ?? "").toContain(
    "multipart/form-data",
  );
  return req.formData();
}

// A part of a form as a file: its name, its type and its bytes.
async function fileOf(form: FormData, key: string) {
  const part = form.get(key);
  if (!(part instanceof Blob)) return null;
  return {
    name: part instanceof File ? part.name : null,
    type: part.type,
    bytes: Array.from(new Uint8Array(await part.arrayBuffer())),
  };
}

describe("discord rest: a post with files", () => {
  // Bytes that are not text, so a text encoding would change them.
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128,
  ]);
  const NOTES = new TextEncoder().encode("line one\nline two\n");
  const files = [
    { name: "shot.png", mediaType: "image/png", data: new Blob([PNG]) },
    { name: "notes.txt", mediaType: "text/plain", data: new Blob([NOTES]) },
  ];

  it("is multipart: payload_json is the JSON post plus one attachment per file, and files[id] carries each file's bytes", async () => {
    const h = harness(() => json(200, { id: POST_ID, channel_id: CHANNEL }));
    expect(
      await h.rest.postMessage(TOKEN, CHANNEL, {
        content: "the office, as it looks now",
        replyTo: MSG,
        nonce: "n-f1",
        files,
      }),
    ).toEqual({ ok: true, id: POST_ID });
    expect(h.calls).toEqual([
      {
        method: "POST",
        url: `${BASE}/channels/${CHANNEL}/messages`,
        auth: `Bot ${TOKEN}`,
      },
    ]);
    const form = await formOf(h, 0);
    expect([...new Set(form.keys())].sort()).toEqual([
      "files[0]",
      "files[1]",
      "payload_json",
    ]);
    const payload = form.get("payload_json");
    expect(typeof payload).toBe("string");
    expect(JSON.parse(payload as string)).toEqual({
      content: "the office, as it looks now",
      nonce: "n-f1",
      enforce_nonce: true,
      allowed_mentions: { parse: [], replied_user: false },
      message_reference: { message_id: MSG, fail_if_not_exists: false },
      attachments: [
        { id: 0, filename: "shot.png" },
        { id: 1, filename: "notes.txt" },
      ],
    });
    const shot = await fileOf(form, "files[0]");
    expect(shot).toEqual({
      name: "shot.png",
      type: "image/png",
      bytes: Array.from(PNG),
    });
    expect((await fileOf(form, "files[1]"))?.bytes).toEqual(Array.from(NOTES));
    expect((await fileOf(form, "files[1]"))?.name).toBe("notes.txt");
  });

  it("a 429 is waited out and the same files are sent again under the same nonce", async () => {
    const h = harness((_c, n) =>
      n === 1 ? json(429, { retry_after: 0.5 }) : json(200, { id: POST_ID }),
    );
    expect(
      await h.rest.postMessage(TOKEN, CHANNEL, {
        content: "hi",
        nonce: "n-f2",
        files,
      }),
    ).toEqual({ ok: true, id: POST_ID });
    expect(h.sleeps).toEqual([500]);
    const sent = [];
    for (const i of [0, 1]) {
      const form = await formOf(h, i);
      sent.push({
        payload: JSON.parse(String(form.get("payload_json"))) as unknown,
        shot: await fileOf(form, "files[0]"),
        notes: await fileOf(form, "files[1]"),
      });
    }
    expect(sent[0].shot?.bytes).toEqual(Array.from(PNG));
    expect(sent[0].notes?.bytes).toEqual(Array.from(NOTES));
    expect(sent[1]).toEqual(sent[0]);
  });

  it("an empty list of files posts the JSON body as with no files", async () => {
    const h = harness(() => json(200, { id: POST_ID }));
    await h.rest.postMessage(TOKEN, CHANNEL, {
      content: "hi",
      nonce: "n-f3",
      files: [],
    });
    expect(h.bodies[0].type).toContain("application/json");
    expect(JSON.parse(h.bodies[0].body ?? "null")).toEqual({
      content: "hi",
      nonce: "n-f3",
      enforce_nonce: true,
      allowed_mentions: { parse: [], replied_user: false },
    });
  });
});
