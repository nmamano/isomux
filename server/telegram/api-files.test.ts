// The Bot API call for a reply's files (task 7ba3ea5d), against a fake
// fetch that reads the multipart form as Telegram would: one file is one
// sendDocument, 2 to 10 are one sendMediaGroup of documents, the caption is
// on the last file, and the answer is the first message's id. An upload is
// not held to the short request timeout of the other calls.

import { describe, expect, test } from "bun:test";
import {
  createTelegramApi,
  TelegramApiError,
  type TelegramSendFile,
} from "./api.ts";

const TOKEN = "123456789:AAHtest-token-value-that-is-long-enough";
const BASE = `https://api.telegram.org/bot${TOKEN}`;

interface Call {
  url: string;
  form: FormData;
}

// Answers each call with `answer`, after reading its body as a form.
function fakeFetch(answer: (call: Call) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const form = await new Request(url, init).formData();
    const call = { url, form };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { fetch: impl, calls };
}

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

const message = (id: number) => ({
  message_id: id,
  date: 1,
  chat: { id: -100, type: "group" },
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0, 255, 7]);
const NOTES = new TextEncoder().encode("notes\n");
// Each file's bytes, and the files as a send carries them.
const raw = [PNG, NOTES, PNG];
const files: TelegramSendFile[] = [
  { name: "shot.png", mediaType: "image/png", data: new Blob([PNG]) },
  { name: "notes.txt", mediaType: "text/plain", data: new Blob([NOTES]) },
  {
    name: "data.bin",
    mediaType: "application/octet-stream",
    data: new Blob([PNG]),
  },
];

// A form field as a file: its name, type and bytes.
async function fileOf(form: FormData, key: string) {
  const v = form.get(key);
  if (!(v instanceof Blob)) return null;
  return {
    name: v instanceof File ? v.name : null,
    type: v.type.split(";")[0],
    bytes: Array.from(new Uint8Array(await v.arrayBuffer())),
  };
}

const expected = (i: number) => ({
  name: files[i].name,
  type: files[i].mediaType,
  bytes: Array.from(raw[i]),
});

// A JSON field of the form (Telegram reads them as JSON text).
const jsonField = (form: FormData, key: string): unknown => {
  const v = form.get(key);
  return typeof v === "string" ? JSON.parse(v) : null;
};

describe("telegram api: sendFiles", () => {
  test("one file is one sendDocument with the caption and the reply target; the answer is its id", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: message(51) }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    const sent = await api.sendFiles({
      chat: "-100",
      caption: "Office\nthe office",
      replyTo: "77",
      files: [files[0]],
    });
    expect(sent).toEqual({ messageId: 51, messageIds: [51] });
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/sendDocument`]);
    const form = calls[0].form;
    expect(form.get("chat_id")).toBe("-100");
    expect(form.get("caption")).toBe("Office\nthe office");
    expect(await fileOf(form, "document")).toEqual(expected(0));
    expect(jsonField(form, "reply_parameters")).toMatchObject({
      message_id: 77,
    });
  });

  test("2 to 10 files are one sendMediaGroup of documents, in order, each its own part; the caption is on the last; the answer is the first id and every id", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: [message(61), message(62), message(63)] }),
    );
    const api = createTelegramApi(TOKEN, { fetch });
    const sent = await api.sendFiles({
      chat: "-100",
      caption: "the office",
      replyTo: "77",
      files,
    });
    expect(sent).toEqual({ messageId: 61, messageIds: [61, 62, 63] });
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/sendMediaGroup`]);
    const form = calls[0].form;
    expect(form.get("chat_id")).toBe("-100");
    expect(jsonField(form, "reply_parameters")).toMatchObject({
      message_id: 77,
    });
    const media = jsonField(form, "media") as {
      type: string;
      media: string;
      caption?: string;
    }[];
    expect(media.map((m) => m.type)).toEqual([
      "document",
      "document",
      "document",
    ]);
    expect(media.map((m) => m.caption ?? null)).toEqual([
      null,
      null,
      "the office",
    ]);
    // Each item names its own part of the form, which holds its file.
    const parts = media.map((m) => m.media.replace(/^attach:\/\//, ""));
    expect(media.every((m) => m.media.startsWith("attach://"))).toBe(true);
    expect(new Set(parts).size).toBe(files.length);
    const got = [];
    for (const p of parts) got.push(await fileOf(form, p));
    expect(got).toEqual(files.map((_, i) => expected(i)));
  });

  test("no reply target sends no reply_parameters", async () => {
    const { fetch, calls } = fakeFetch(() =>
      json(200, { ok: true, result: message(51) }),
    );
    await createTelegramApi(TOKEN, { fetch }).sendFiles({
      chat: "-100",
      caption: "hi",
      files: [files[1]],
    });
    expect(calls[0].form.has("reply_parameters")).toBe(false);
  });

  test("a refusal keeps its kind: 413 (too large for Telegram) is bad_request, 429 rate_limited; a fetch error is network", async () => {
    const kindOf = async (answer: () => Response | Promise<Response>) => {
      const { fetch } = fakeFetch(answer);
      try {
        await createTelegramApi(TOKEN, { fetch }).sendFiles({
          chat: "-100",
          caption: "hi",
          files: files.slice(0, 2),
        });
      } catch (error) {
        return error instanceof TelegramApiError ? error.kind : "other";
      }
      return "resolved";
    };
    expect(
      await kindOf(() =>
        json(413, {
          ok: false,
          error_code: 413,
          description: "Request Entity Too Large",
        }),
      ),
    ).toBe("bad_request");
    expect(
      await kindOf(() =>
        json(429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 3",
          parameters: { retry_after: 3 },
        }),
      ),
    ).toBe("rate_limited");
    expect(
      await kindOf(() => {
        throw new TypeError("fetch failed");
      }),
    ).toBe("network");
  });

  test("an upload is not cut by the request timeout of the other calls", async () => {
    // Answers after `ms`, unless the call's signal aborts first.
    const slow =
      (ms: number) => async (input: RequestInfo | URL, init?: RequestInit) => {
        await new Request(String(input), init).arrayBuffer();
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve(json(200, { ok: true, result: message(9) })),
            ms,
          );
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "TimeoutError"));
          });
        });
      };
    const api = createTelegramApi(TOKEN, {
      fetch: slow(150) as typeof fetch,
      requestTimeoutMs: 20,
    });
    // The instrument: a plain message is cut at the short timeout.
    const cut = await api
      .sendMessage({ chat: "-100", text: "hi" })
      .then(() => "resolved")
      .catch((e: unknown) =>
        e instanceof TelegramApiError ? e.kind : "other",
      );
    expect(cut).toBe("network");
    expect(
      await api.sendFiles({ chat: "-100", caption: "hi", files: [files[0]] }),
    ).toEqual({ messageId: 9, messageIds: [9] });
  });
});
