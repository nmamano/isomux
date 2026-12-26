// The Discord REST calls the server makes itself (task 7fd44c30): the token
// check at connect, the catch-up reads, and (slice 2) a post as the bot,
// with files (task cf48e9d0), an edit or a delete of one (task bf6e1771), and
// a reaction. Each call answers a result and
// never throws; an error text passes through `redact` before it is returned,
// so no token reaches a log.

import {
  multipartBody,
  type MultipartBody,
  type MultipartFile,
} from "../messaging/multipart.ts";
import { normaliseApiMessage, type DiscordMessage } from "./protocol.ts";

export const DISCORD_API_BASE = "https://discord.com/api/v10";
// How many times a call waits out a 429 before it gives up.
export const DISCORD_RATE_LIMIT_RETRIES = 3;
// The longest retry_after a call waits; a longer one gives up.
export const DISCORD_RATE_LIMIT_WAIT_MAX_MS = 60_000;

export interface DiscordRestDeps {
  baseUrl: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep(ms: number): Promise<void>;
  redact(text: string): string;
}

export type DiscordRestFailure = {
  ok: false;
  // unauthorized: 401. rate_limited: 429 after the retries. failed: any
  // other status or a network error.
  reason: "unauthorized" | "rate_limited" | "failed";
  error: string;
};

export type DiscordMe =
  { ok: true; id: string; name: string; bot: boolean } | DiscordRestFailure;

// The newest messages of a channel or thread, newest first, at most `limit`
// (1..100), before `before` when given, in the same normalised shape the
// gateway child gives. botUserId and botRoleIds decide mentionsBot and
// replyToBot.
export type DiscordMessagesPage =
  { ok: true; messages: DiscordMessage[] } | DiscordRestFailure;

// A channel or thread by id (task 93e10bbb). missing: 403 or 404, the bot
// cannot see it or it does not exist. isThread: Discord type 10, 11 or 12.
export type DiscordChannelInfo =
  | {
      ok: true;
      channel: {
        id: string;
        guildId: string | null;
        parentId: string | null;
        isThread: boolean;
      };
    }
  | { ok: false; reason: "missing"; error: string }
  | DiscordRestFailure;

// A post, an edit, a delete or a reaction. unauthorized: 401 (the token is refused).
// forbidden: 403 (no permission). not_found: 404 (the channel or message is
// gone). rejected: another 4xx, for example an archived or locked thread.
// rate_limited: 429 after the retries. failed: a 5xx or a body it cannot
// read. unknown: a network error or a timeout, so the write may have gone
// through.
export type DiscordWriteFailure = {
  ok: false;
  reason:
    | "unauthorized"
    | "forbidden"
    | "not_found"
    | "rejected"
    | "rate_limited"
    | "failed"
    | "unknown";
  error: string;
  // Discord's JSON error code of a refused write, when its body has a
  // numeric one (for example 160005, the thread is locked).
  code?: number;
};

export type DiscordPostResult = { ok: true; id: string } | DiscordWriteFailure;
export type DiscordReactResult = { ok: true } | DiscordWriteFailure;
export type DiscordChangeResult = { ok: true } | DiscordWriteFailure;

// A post as the bot: allowed_mentions parse [] and replied_user false, so it
// pings nobody; the nonce with enforce_nonce, so a retry posts once within
// Discord's window. replyTo becomes a message_reference that does not fail
// when the message is gone.
export interface DiscordPostReq {
  content: string;
  replyTo?: string;
  nonce: string;
  // Files to attach: the post is then multipart/form-data.
  files?: DiscordPostFile[];
}

// A file to attach, read from disk while the post is sent.
export type DiscordPostFile = MultipartFile;

export interface DiscordRest {
  me(token: string): Promise<DiscordMe>;
  postMessage(
    token: string,
    channelId: string,
    req: DiscordPostReq,
  ): Promise<DiscordPostResult>;
  // PATCH /channels/:channelId/messages/:messageId: the bot's own message
  // gets a new text and pings nobody. Its files stay.
  editMessage(
    token: string,
    channelId: string,
    messageId: string,
    content: string,
  ): Promise<DiscordChangeResult>;
  // DELETE /channels/:channelId/messages/:messageId.
  deleteMessage(
    token: string,
    channelId: string,
    messageId: string,
  ): Promise<DiscordChangeResult>;
  // PUT /channels/:channelId/messages/:messageId/reactions/:emoji/@me.
  addReaction(
    token: string,
    channelId: string,
    messageId: string,
    emoji: string,
  ): Promise<DiscordReactResult>;
  messages(
    token: string,
    req: {
      guildId: string;
      channelId: string;
      before?: string;
      limit: number;
      botUserId: string;
      botRoleIds: string[];
    },
  ): Promise<DiscordMessagesPage>;
  // GET /channels/:channelId.
  channel(token: string, channelId: string): Promise<DiscordChannelInfo>;
}

// A post with files as Discord takes it: payload_json is the post with one
// attachment per file, and files[i] carries file i. The files stream from
// disk (task 9074113e).
function postForm(post: object, files: DiscordPostFile[]): MultipartBody {
  return multipartBody(
    [
      [
        "payload_json",
        JSON.stringify({
          ...post,
          attachments: files.map((f, id) => ({ id, filename: f.name })),
        }),
      ],
    ],
    files.map((f, id): [string, DiscordPostFile] => [`files[${id}]`, f]),
  );
}

// Discord's thread channel types: announcement, public and private threads.
const THREAD_TYPES = new Set([10, 11, 12]);

const messagePath = (channelId: string, messageId: string) =>
  `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function createDiscordRest(deps: DiscordRestDeps): DiscordRest {
  const failure = (
    reason: DiscordRestFailure["reason"],
    error: string,
  ): DiscordRestFailure => ({ ok: false, reason, error: deps.redact(error) });

  // One GET with the bot token, a 429 waited out at most
  // DISCORD_RATE_LIMIT_RETRIES times. The parsed body, or a failure with
  // Discord's HTTP status when it answered one.
  async function get(
    token: string,
    path: string,
  ): Promise<
    | { ok: true; body: unknown }
    | { ok: false; status: number | null; failure: DiscordRestFailure }
  > {
    const failed = (
      status: number | null,
      reason: DiscordRestFailure["reason"],
      error: string,
    ) => ({ ok: false as const, status, failure: failure(reason, error) });
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await deps.fetch(`${deps.baseUrl}${path}`, {
          method: "GET",
          headers: { authorization: `Bot ${token}` },
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        return failed(null, "failed", `Discord did not answer: ${String(err)}`);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      if (res.status === 429) {
        const after =
          isObj(body) && typeof body.retry_after === "number"
            ? body.retry_after * 1000
            : DISCORD_RATE_LIMIT_WAIT_MAX_MS + 1;
        if (
          attempt >= DISCORD_RATE_LIMIT_RETRIES ||
          !(after >= 0) ||
          after > DISCORD_RATE_LIMIT_WAIT_MAX_MS
        )
          return failed(429, "rate_limited", "Discord rate limit");
        await deps.sleep(Math.ceil(after));
        continue;
      }
      if (res.status === 401)
        return failed(401, "unauthorized", "401 Unauthorized");
      if (!res.ok) {
        const message =
          isObj(body) && typeof body.message === "string" ? body.message : "";
        return failed(
          res.status,
          "failed",
          `Discord answered ${res.status} ${message}`,
        );
      }
      if (body === undefined)
        return failed(res.status, "failed", "Discord answered with no JSON");
      return { ok: true, body };
    }
  }

  const writeFailure = (
    reason: DiscordWriteFailure["reason"],
    error: string,
  ): DiscordWriteFailure => ({ ok: false, reason, error: deps.redact(error) });

  // One write with the bot token, a 429 waited out at most
  // DISCORD_RATE_LIMIT_RETRIES times with the same body. A thrown fetch is
  // unknown: the request may have reached Discord. The parsed body (undefined
  // when there is none), or a failure.
  // A FormData body is sent as it is: it sets its own multipart content type.
  async function write(
    token: string,
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    payload?: { json: unknown } | { form: MultipartBody },
  ): Promise<{ ok: true; body: unknown } | DiscordWriteFailure> {
    const json =
      payload && "json" in payload ? JSON.stringify(payload.json) : undefined;
    const form = payload && "form" in payload ? payload.form : undefined;
    for (let attempt = 0; ; attempt++) {
      // A stream reads once: each try sends a new one.
      const body = form ? form.stream() : json;
      let res: Response;
      try {
        res = await deps.fetch(`${deps.baseUrl}${path}`, {
          method,
          headers: {
            authorization: `Bot ${token}`,
            ...(form
              ? {
                  "content-type": form.contentType,
                  "content-length": String(form.length),
                }
              : json !== undefined
                ? { "content-type": "application/json" }
                : {}),
          },
          ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        return writeFailure(
          "unknown",
          `Discord did not answer: ${String(err)}`,
        );
      }
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch {
        parsed = undefined;
      }
      if (res.status === 429) {
        const after =
          isObj(parsed) && typeof parsed.retry_after === "number"
            ? parsed.retry_after * 1000
            : DISCORD_RATE_LIMIT_WAIT_MAX_MS + 1;
        if (
          attempt >= DISCORD_RATE_LIMIT_RETRIES ||
          !(after >= 0) ||
          after > DISCORD_RATE_LIMIT_WAIT_MAX_MS
        )
          return writeFailure("rate_limited", "Discord rate limit");
        await deps.sleep(Math.ceil(after));
        continue;
      }
      if (res.ok) return { ok: true, body: parsed };
      const message =
        isObj(parsed) && typeof parsed.message === "string"
          ? parsed.message
          : "";
      const reason: DiscordWriteFailure["reason"] =
        res.status === 401
          ? "unauthorized"
          : res.status === 403
            ? "forbidden"
            : res.status === 404
              ? "not_found"
              : res.status >= 400 && res.status < 500
                ? "rejected"
                : "failed";
      const failed = writeFailure(
        reason,
        `Discord answered ${res.status} ${message}`,
      );
      return isObj(parsed) && typeof parsed.code === "number"
        ? { ...failed, code: parsed.code }
        : failed;
    }
  }

  return {
    async me(token) {
      const res = await get(token, "/users/@me");
      if (!res.ok) return res.failure;
      const b = res.body;
      if (
        !isObj(b) ||
        typeof b.id !== "string" ||
        typeof b.username !== "string"
      )
        return failure("failed", "Discord answered an unknown user shape");
      return { ok: true, id: b.id, name: b.username, bot: b.bot === true };
    },

    async messages(token, req) {
      const query = new URLSearchParams({ limit: String(req.limit) });
      if (req.before !== undefined) query.set("before", req.before);
      const res = await get(
        token,
        `/channels/${encodeURIComponent(req.channelId)}/messages?${query}`,
      );
      if (!res.ok) return res.failure;
      if (!Array.isArray(res.body))
        return failure("failed", "Discord answered an unknown page shape");
      const ctx = {
        guildId: req.guildId,
        botUserId: req.botUserId,
        botRoleIds: req.botRoleIds,
      };
      const messages: DiscordMessage[] = [];
      for (const raw of res.body) {
        const msg = normaliseApiMessage(raw, ctx);
        if (msg) messages.push(msg);
      }
      return { ok: true, messages };
    },

    async postMessage(token, channelId, req) {
      const post = {
        content: req.content,
        nonce: req.nonce,
        enforce_nonce: true,
        allowed_mentions: { parse: [], replied_user: false },
        ...(req.replyTo !== undefined
          ? {
              message_reference: {
                message_id: req.replyTo,
                fail_if_not_exists: false,
              },
            }
          : {}),
      };
      const files = req.files ?? [];
      const res = await write(
        token,
        "POST",
        `/channels/${encodeURIComponent(channelId)}/messages`,
        files.length > 0 ? { form: postForm(post, files) } : { json: post },
      );
      if (!res.ok) return res;
      // A 2xx means Discord posted it: without the id, whether it went out
      // as asked is not known (task 9bc398c2).
      if (!isObj(res.body) || typeof res.body.id !== "string")
        return writeFailure(
          "unknown",
          "Discord answered an unknown message shape",
        );
      return { ok: true, id: res.body.id };
    },

    // Discord reads the mentions of an edit again, so the setting that pings
    // nobody goes with it. It keeps the files that the edit does not name.
    async editMessage(token, channelId, messageId, content) {
      const res = await write(
        token,
        "PATCH",
        messagePath(channelId, messageId),
        {
          json: { content, allowed_mentions: { parse: [] } },
        },
      );
      return res.ok ? { ok: true } : res;
    },

    async deleteMessage(token, channelId, messageId) {
      const res = await write(
        token,
        "DELETE",
        messagePath(channelId, messageId),
      );
      return res.ok ? { ok: true } : res;
    },

    async addReaction(token, channelId, messageId, emoji) {
      const res = await write(
        token,
        "PUT",
        `${messagePath(channelId, messageId)}/reactions/${encodeURIComponent(emoji)}/@me`,
      );
      return res.ok ? { ok: true } : res;
    },

    async channel(token, channelId) {
      const res = await get(
        token,
        `/channels/${encodeURIComponent(channelId)}`,
      );
      if (!res.ok)
        return res.status === 403 || res.status === 404
          ? { ok: false, reason: "missing", error: res.failure.error }
          : res.failure;
      const b = res.body;
      if (!isObj(b) || typeof b.id !== "string")
        return failure("failed", "Discord answered an unknown channel shape");
      return {
        ok: true,
        channel: {
          id: b.id,
          guildId: typeof b.guild_id === "string" ? b.guild_id : null,
          parentId: typeof b.parent_id === "string" ? b.parent_id : null,
          isThread: THREAD_TYPES.has(b.type as number),
        },
      };
    },
  };
}
