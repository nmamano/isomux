// The Bot API, as this server uses it: four calls, the file sends of a reply
// (sendDocument, sendMediaGroup) and one file download.
//
// Everything goes through an injected `fetch`, so the tests never touch the
// network and the transport's failure handling can be exercised exactly
// (429 with retry_after, 409 conflict, 401 unauthorized, a timeout).
//
// Telegram answers `{ ok: true, result }` or `{ ok: false, error_code,
// description, parameters: { retry_after } }`. A network failure is not an
// answer at all, and is a different kind: the caller retries it, and never
// treats it as the bot being refused.

import { randomBytes } from "crypto";

export type TelegramErrorKind =
  | "unauthorized"
  | "conflict"
  | "rate_limited"
  | "bad_request"
  | "server"
  | "network";

export class TelegramApiError extends Error {
  constructor(
    readonly kind: TelegramErrorKind,
    readonly description: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`telegram ${kind}: ${description}`);
    this.name = "TelegramApiError";
  }
}

// The text with every copy of the token (it is in each Bot API and file URL)
// replaced, so that no error, log line or status carries it. The bot id
// before the colon is public and stays.
export function redactTelegramToken(text: string, token: string): string {
  const secret = token.slice(token.indexOf(":") + 1);
  if (!secret) return text;
  return text.split(secret).join("<redacted>");
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramFileRef {
  file_id: string;
  file_unique_id?: string;
  file_size?: number;
  file_path?: string;
  // Only on a document: the name the sender's client gave it.
  file_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  // Set on an edited message: when it was last edited.
  edit_date?: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  document?: TelegramFileRef;
  photo?: TelegramFileRef[];
  voice?: TelegramFileRef;
  audio?: TelegramFileRef;
  video?: TelegramFileRef;
  // Service messages of a group that became a supergroup: in the old chat,
  // the new chat id; in the new chat, the old one.
  migrate_to_chat_id?: number;
  migrate_from_chat_id?: number;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

export interface TelegramApi {
  getMe(): Promise<TelegramUser>;
  // timeoutSeconds is the long-poll window: Telegram holds the request open.
  getUpdates(
    offset: number,
    timeoutSeconds: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]>;
  sendMessage(req: {
    chat: string;
    text: string;
    // The message id this one answers, in the same chat.
    replyTo?: string;
    disablePreview?: boolean;
  }): Promise<{ messageId: number }>;
  // Files as documents in one call (task 7ba3ea5d): sendDocument for one,
  // sendMediaGroup for 2 to 10. The caption goes on the last file. Answers
  // the first message's id.
  sendFiles(req: {
    chat: string;
    caption: string;
    replyTo?: string;
    files: TelegramSendFile[];
  }): Promise<{ messageId: number }>;
  getFile(fileId: string): Promise<TelegramFileRef>;
  downloadFile(path: string): Promise<Uint8Array>;
}

// One file of a sendFiles call.
export interface TelegramSendFile {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

// How long a sendFiles call may take: an upload of up to 50 MB.
export const TELEGRAM_UPLOAD_TIMEOUT_MS = 5 * 60_000;

export const TELEGRAM_API_BASE = "https://api.telegram.org";
export const TELEGRAM_FILE_BASE = "https://api.telegram.org/file";

interface TelegramEnvelope<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

// One place decides what a refusal means. 401 is the token; 409 is another
// poller; 429 carries the wait; 5xx and a dropped connection are retryable;
// everything else is a bug in what we sent and retrying it changes nothing.
function failure(
  status: number,
  body: TelegramEnvelope<unknown>,
  token: string,
): TelegramApiError {
  const description = redactTelegramToken(
    body.description ?? `http ${status}`,
    token,
  ).slice(0, 200);
  if (status === 401) return new TelegramApiError("unauthorized", description);
  if (status === 409) return new TelegramApiError("conflict", description);
  if (status === 429) {
    const after = body.parameters?.retry_after;
    return new TelegramApiError(
      "rate_limited",
      description,
      typeof after === "number" && after > 0 ? after : 1,
    );
  }
  if (status >= 500) return new TelegramApiError("server", description);
  return new TelegramApiError("bad_request", description);
}

// A multipart/form-data body, built by hand: FormData turns each line break
// of a text field into CRLF, and a caption must reach Telegram as written.
// A name or file name has its quotes and line breaks percent-encoded, as
// FormData does.
class MultipartBody {
  readonly contentType: string;
  readonly body: Uint8Array<ArrayBuffer>;
  constructor(fields: [string, string][], files: [string, TelegramSendFile][]) {
    const boundary = `isomux-${randomBytes(16).toString("hex")}`;
    const quoted = (v: string) =>
      v.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    const head = (name: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"`;
    for (const [name, value] of fields)
      parts.push(enc.encode(`${head(name)}\r\n\r\n${value}\r\n`));
    for (const [name, file] of files)
      parts.push(
        enc.encode(
          `${head(name)}; filename="${quoted(file.name)}"\r\nContent-Type: ${file.mediaType.replace(/[\r\n]/g, "")}\r\n\r\n`,
        ),
        file.data,
        enc.encode("\r\n"),
      );
    parts.push(enc.encode(`--${boundary}--\r\n`));
    const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      body.set(p, at);
      at += p.length;
    }
    this.body = body;
    this.contentType = `multipart/form-data; boundary=${boundary}`;
  }
}

// The message a send answers; the send still goes out when it was deleted.
const replyParameters = (replyTo: string) => ({
  message_id: Number(replyTo),
  allow_sending_without_reply: true,
});

export interface TelegramApiOptions {
  fetch?: typeof fetch;
  // A call that Telegram never answers must not hold the poll loop forever.
  requestTimeoutMs?: number;
}

export function createTelegramApi(
  token: string,
  options: TelegramApiOptions = {},
): TelegramApi {
  const doFetch = options.fetch ?? fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000;

  // A fetch error can quote the URL, which holds the token: redact before
  // the cut, so no part of it survives.
  function networkError(error: unknown): TelegramApiError {
    const message = error instanceof Error ? error.message : String(error);
    return new TelegramApiError(
      "network",
      redactTelegramToken(message, token).slice(0, 200),
    );
  }

  async function call<T>(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    return post<T>(method, params ?? {}, requestTimeoutMs, signal);
  }

  // A JSON call, or a multipart one (MultipartBody).
  async function post<T>(
    method: string,
    params: Record<string, unknown> | MultipartBody,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> {
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const form = params instanceof MultipartBody;
      response = await doFetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
        method: "POST",
        headers: {
          "content-type": form ? params.contentType : "application/json",
        },
        body: form ? params.body : JSON.stringify(params),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      // An aborted long poll is how a shutdown looks, not a failure.
      throw networkError(error);
    }
    let body: TelegramEnvelope<T>;
    try {
      body = (await response.json()) as TelegramEnvelope<T>;
    } catch {
      throw new TelegramApiError(
        "bad_request",
        `${method}: answer was not JSON (http ${response.status})`,
      );
    }
    if (!response.ok || !body.ok) throw failure(response.status, body, token);
    return body.result as T;
  }

  return {
    getMe: () => call<TelegramUser>("getMe"),

    getUpdates: async (offset, timeoutSeconds, signal) => {
      // The long-poll window plus the request timeout: Telegram holds the
      // connection for `timeout` seconds, so the client must wait longer.
      const updates = await call<TelegramUpdate[]>(
        "getUpdates",
        {
          offset,
          timeout: timeoutSeconds,
          allowed_updates: ["message", "edited_message"],
        },
        signal,
      );
      return Array.isArray(updates) ? updates : [];
    },

    sendMessage: async (req) => {
      const sent = await call<TelegramMessage>("sendMessage", {
        chat_id: req.chat,
        text: req.text,
        ...(req.replyTo
          ? { reply_parameters: replyParameters(req.replyTo) }
          : {}),
        ...(req.disablePreview
          ? { link_preview_options: { is_disabled: true } }
          : {}),
      });
      if (!sent || typeof sent.message_id !== "number")
        throw new TelegramApiError("bad_request", "sendMessage: no message id");
      return { messageId: sent.message_id };
    },

    sendFiles: async (req) => {
      const fields: [string, string][] = [["chat_id", req.chat]];
      if (req.replyTo)
        fields.push([
          "reply_parameters",
          JSON.stringify(replyParameters(req.replyTo)),
        ]);
      if (req.files.length === 1) {
        fields.push(["caption", req.caption]);
        const sent = await post<TelegramMessage>(
          "sendDocument",
          new MultipartBody(fields, [["document", req.files[0]]]),
          TELEGRAM_UPLOAD_TIMEOUT_MS,
        );
        if (!sent || typeof sent.message_id !== "number")
          throw new TelegramApiError(
            "bad_request",
            "sendDocument: no message id",
          );
        return { messageId: sent.message_id };
      }
      // One part per file, named in the media list; the caption on the last.
      const last = req.files.length - 1;
      fields.push([
        "media",
        JSON.stringify(
          req.files.map((_, i) => ({
            type: "document",
            media: `attach://file${i}`,
            ...(i === last ? { caption: req.caption } : {}),
          })),
        ),
      ]);
      const sent = await post<TelegramMessage[]>(
        "sendMediaGroup",
        new MultipartBody(
          fields,
          req.files.map((f, i): [string, TelegramSendFile] => [`file${i}`, f]),
        ),
        TELEGRAM_UPLOAD_TIMEOUT_MS,
      );
      const first = Array.isArray(sent) ? sent[0] : undefined;
      if (!first || typeof first.message_id !== "number")
        throw new TelegramApiError(
          "bad_request",
          "sendMediaGroup: no message id",
        );
      return { messageId: first.message_id };
    },

    getFile: async (fileId) => {
      const file = await call<TelegramFileRef>("getFile", { file_id: fileId });
      if (!file?.file_path)
        throw new TelegramApiError("bad_request", "getFile: no file path");
      return file;
    },

    downloadFile: async (path) => {
      let response: Response;
      try {
        response = await doFetch(`${TELEGRAM_FILE_BASE}/bot${token}/${path}`, {
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok)
        throw failure(
          response.status,
          { ok: false, description: "file" },
          token,
        );
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
