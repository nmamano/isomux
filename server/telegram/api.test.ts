// The Bot API client, against a fake fetch: every refusal Telegram can send
// must come out as a kind the poll loop can act on, and an aborted long poll
// must not read as a refusal.

import { describe, expect, test } from "bun:test";
import {
  createTelegramApi,
  TelegramApiError,
  type TelegramUpdate,
} from "./api.ts";

const TOKEN = "123456789:AAHtest-token-value-that-is-long-enough";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

function fakeFetch(
  answer: (url: string, body: Record<string, unknown>) => Response,
): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, body });
    return answer(url, body);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function kindOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof TelegramApiError ? error.kind : "other";
  }
  return "resolved";
}

describe("createTelegramApi", () => {
  test("getUpdates sends the offset, the long-poll window and the update kinds", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: [{ update_id: 9 }] }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    const updates = await api.getUpdates(9, 25);
    expect(updates).toEqual([{ update_id: 9 }] as TelegramUpdate[]);
    expect(calls[0]?.url).toBe(
      `https://api.telegram.org/bot${TOKEN}/getUpdates`,
    );
    expect(calls[0]?.body).toEqual({
      offset: 9,
      timeout: 25,
      allowed_updates: ["message", "edited_message", "callback_query"],
    });
  });

  test("a 401 is the token, a 409 is another poller, a 429 carries its wait", async () => {
    const unauthorized = fakeFetch(() =>
      json(401, { ok: false, error_code: 401, description: "Unauthorized" }),
    );
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch: unauthorized.fetch }).getMe(),
      ),
    ).toBe("unauthorized");

    const conflict = fakeFetch(() =>
      json(409, {
        ok: false,
        error_code: 409,
        description: "Conflict: terminated by other getUpdates request",
      }),
    );
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch: conflict.fetch }).getUpdates(0, 0),
      ),
    ).toBe("conflict");

    const limited = fakeFetch(() =>
      json(429, {
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 7",
        parameters: { retry_after: 7 },
      }),
    );
    try {
      await createTelegramApi(TOKEN, { fetch: limited.fetch }).getMe();
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(TelegramApiError);
      expect((error as TelegramApiError).kind).toBe("rate_limited");
      expect((error as TelegramApiError).retryAfterSeconds).toBe(7);
    }
  });

  test("a 5xx is retryable and a bad payload is not", async () => {
    const server = fakeFetch(() =>
      json(502, { ok: false, error_code: 502, description: "Bad Gateway" }),
    );
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch: server.fetch }).getMe(),
      ),
    ).toBe("server");

    const garbage = fakeFetch(
      () => new Response("<html>", { status: 200 }),
    );
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch: garbage.fetch }).getMe(),
      ),
    ).toBe("bad_request");
  });

  test("a dropped connection is network, not a refusal", async () => {
    const dropped = (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch: dropped }).getMe(),
      ),
    ).toBe("network");
  });

  test("sendMessage carries the inline keyboard as JSON and returns the id", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: { message_id: 42 } }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    const sent = await api.sendMessage({
      chat: "-1001234567890",
      text: "Which one?",
      keyboard: {
        inline_keyboard: [
          [{ text: "A", callback_data: "a:abcd:1" }],
          [{ text: "B", callback_data: "a:abcd:2" }],
        ],
      },
    });
    expect(sent).toEqual({ messageId: 42 });
    const body = calls[0]?.body as { reply_markup: string; chat_id: string };
    expect(body.chat_id).toBe("-1001234567890");
    expect(JSON.parse(body.reply_markup)).toEqual({
      inline_keyboard: [
        [{ text: "A", callback_data: "a:abcd:1" }],
        [{ text: "B", callback_data: "a:abcd:2" }],
      ],
    });
  });

  test("an answer to a tap is cut to Telegram's 200-character limit", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: true }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    await api.answerCallbackQuery("cb1", "x".repeat(400));
    expect(String(calls[0]?.body.text)).toHaveLength(190);
  });

  test("getFile without a path is a bug, not an empty file", async () => {
    const { fetch } = fakeFetch(() =>
      json(200, { ok: true, result: { file_id: "f1" } }),
    );
    expect(
      await kindOf(() =>
        createTelegramApi(TOKEN, { fetch }).getFile("f1"),
      ),
    ).toBe("bad_request");
  });

  test("downloadFile returns the bytes from the file host", async () => {
    const fileFetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        `https://api.telegram.org/file/bot${TOKEN}/documents/a.pdf`,
      );
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as typeof fetch;
    const api = createTelegramApi(TOKEN, { fetch: fileFetch });
    expect(await api.downloadFile("documents/a.pdf")).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
