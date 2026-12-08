// The Bot API client, against a fake fetch: every refusal Telegram can send
// must come out as a kind the poll loop can act on, and an aborted long poll
// must not read as a refusal.

import { describe, expect, test } from "bun:test";
import {
  createTelegramApi,
  redactTelegramToken,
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
      allowed_updates: ["message", "edited_message"],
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

    const garbage = fakeFetch(() => new Response("<html>", { status: 200 }));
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
      await kindOf(() => createTelegramApi(TOKEN, { fetch: dropped }).getMe()),
    ).toBe("network");
  });

  test("sendMessage answers the message it names and returns the id", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: { message_id: 42 } }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    const sent = await api.sendMessage({
      chat: "-1001234567890",
      text: "Which one?",
      replyTo: "41",
    });
    expect(sent).toEqual({ messageId: 42 });
    const body = calls[0]?.body as {
      chat_id: string;
      reply_parameters?: unknown;
    };
    expect(body.chat_id).toBe("-1001234567890");
    const parameters =
      typeof body.reply_parameters === "string"
        ? JSON.parse(body.reply_parameters)
        : body.reply_parameters;
    expect(parameters).toMatchObject({ message_id: 41 });
  });

  test("getFile without a path is a bug, not an empty file", async () => {
    const { fetch } = fakeFetch(() =>
      json(200, { ok: true, result: { file_id: "f1" } }),
    );
    expect(
      await kindOf(() => createTelegramApi(TOKEN, { fetch }).getFile("f1")),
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

  // Every Bot API and file URL holds the token (task efd4f9dd). An error a
  // fetch throws may quote its URL; the error the client throws goes to the
  // log and to the card's status, so it must not carry any part of the token.
  test("a fetch error that quotes its URL leaves no part of the token in the thrown error", async () => {
    const secret = TOKEN.split(":")[1];
    const thrown: unknown[] = [];
    // With no head the whole URL is in the message; a 130-character head
    // puts the token across a 200-character cut.
    for (const head of ["", "x".repeat(130)]) {
      const quoting = (async (input: RequestInfo | URL) => {
        throw new Error(`${head} failed to fetch ${String(input)}`);
      }) as unknown as typeof fetch;
      const api = createTelegramApi(TOKEN, { fetch: quoting });
      for (const run of [
        () => api.getMe(),
        () => api.downloadFile("documents/a.pdf"),
      ])
        await run().catch((error: unknown) => thrown.push(error));
    }
    expect(thrown.length).toBe(4);
    for (const error of thrown) {
      expect(error instanceof TelegramApiError).toBe(true);
      const text = [
        (error as TelegramApiError).message,
        (error as TelegramApiError).description,
        String(error),
      ].join(" ");
      // No run of 8 characters of the secret part survives, cut or whole.
      for (let i = 0; i + 8 <= secret.length; i += 1)
        expect({
          at: i,
          leaked: text.includes(secret.slice(i, i + 8)),
        }).toEqual({ at: i, leaked: false });
    }
  });

  test("redactTelegramToken removes each copy of the token and keeps the rest", () => {
    const text = `a https://api.telegram.org/bot${TOKEN}/getMe b ${TOKEN} c`;
    const out = redactTelegramToken(text, TOKEN);
    expect(out.includes(TOKEN.split(":")[1])).toBe(false);
    expect(out.startsWith("a https://api.telegram.org/bot")).toBe(true);
    expect(out.endsWith(" c")).toBe(true);
    expect(redactTelegramToken("nothing here", TOKEN)).toBe("nothing here");
  });
});
