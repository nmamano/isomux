// The Bot API, as this server uses it: five calls and one file download.
//
// Everything goes through an injected `fetch`, so the tests never touch the
// network and the transport's failure handling can be exercised exactly
// (429 with retry_after, 409 conflict, 401 unauthorized, a timeout).
//
// Telegram answers `{ ok: true, result }` or `{ ok: false, error_code,
// description, parameters: { retry_after } }`. A network failure is not an
// answer at all, and is a different kind: the caller retries it, and never
// treats it as the bot being refused.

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

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  first_name?: string;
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
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  document?: TelegramFileRef;
  photo?: TelegramFileRef[];
  voice?: TelegramFileRef;
  audio?: TelegramFileRef;
  video?: TelegramFileRef;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramInlineKeyboard {
  inline_keyboard: TelegramInlineButton[][];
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
    keyboard?: TelegramInlineKeyboard;
    disablePreview?: boolean;
  }): Promise<{ messageId: number }>;
  answerCallbackQuery(id: string, text: string): Promise<void>;
  getFile(fileId: string): Promise<TelegramFileRef>;
  downloadFile(path: string): Promise<Uint8Array>;
}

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
function failure(status: number, body: TelegramEnvelope<unknown>): TelegramApiError {
  const description = (body.description ?? `http ${status}`).slice(0, 200);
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

  async function call<T>(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(requestTimeoutMs);
      response = await doFetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params ?? {}),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // An aborted long poll is how a shutdown looks, not a failure.
      throw new TelegramApiError("network", message.slice(0, 200));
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
    if (!response.ok || !body.ok) throw failure(response.status, body);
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
          allowed_updates: ["message", "edited_message", "callback_query"],
        },
        signal,
      );
      return Array.isArray(updates) ? updates : [];
    },

    sendMessage: async (req) => {
      const sent = await call<TelegramMessage>("sendMessage", {
        chat_id: req.chat,
        text: req.text,
        ...(req.keyboard
          ? { reply_markup: JSON.stringify(req.keyboard) }
          : {}),
        ...(req.disablePreview
          ? { link_preview_options: JSON.stringify({ is_disabled: true }) }
          : {}),
      });
      if (!sent || typeof sent.message_id !== "number")
        throw new TelegramApiError("bad_request", "sendMessage: no message id");
      return { messageId: sent.message_id };
    },

    answerCallbackQuery: async (id, text) => {
      await call<boolean>("answerCallbackQuery", {
        callback_query_id: id,
        text: text.slice(0, 190),
      });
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
        response = await doFetch(
          `${TELEGRAM_FILE_BASE}/bot${token}/${path}`,
          { signal: AbortSignal.timeout(requestTimeoutMs) },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new TelegramApiError("network", message.slice(0, 200));
      }
      if (!response.ok)
        throw failure(response.status, { ok: false, description: "file" });
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
