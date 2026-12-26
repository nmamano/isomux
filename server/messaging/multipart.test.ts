// The multipart body of a reply's files (task 9074113e): the files stream
// from disk, so a large reply is never whole in server memory. Seams: the
// body as a form parser reads it, the files' open descriptors in
// /proc/self/fd, and a real local HTTP server that Telegram's and Discord's
// uploads reach through their own post code.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createDiscordRest } from "../discord/rest.ts";
import { createTelegramApi, TELEGRAM_API_BASE } from "../telegram/api.ts";
import { multipartBody, type MultipartFile } from "./multipart.ts";

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "t-9074113e-multipart-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Bytes that are not text and span many read chunks.
function bigBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 131 + (i >> 9)) & 0xff;
  return b;
}

function onDisk(name: string, bytes: Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

async function readAll(
  stream: ReadableStream<Uint8Array>,
): Promise<Buffer<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts) as Buffer<ArrayBuffer>;
}

const formOf = (contentType: string, body: Uint8Array<ArrayBuffer>) =>
  new Request("http://form.test/", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  }).formData();

async function fileOf(form: FormData, key: string) {
  const part = form.get(key);
  if (!(part instanceof File)) return null;
  return {
    name: part.name,
    type: part.type,
    bytes: Buffer.from(await part.arrayBuffer()),
  };
}

// How many descriptors this process holds open on `path`.
const openOn = (path: string) =>
  readdirSync("/proc/self/fd").filter((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) === path;
    } catch {
      return false;
    }
  }).length;

describe("multipartBody", () => {
  test("the body parses as a form: each field as written, each file under its part with its name, type and bytes; length is the bytes the stream gives", async () => {
    const big = bigBytes(2_500_000);
    const path = onDisk("big.bin", big);
    const small = new Uint8Array([0x89, 0x50, 0x0d, 0x0a, 0, 255]);
    const caption = 'Office\nthe office\r\nsays "hi"';
    const files: [string, MultipartFile][] = [
      [
        "file0",
        {
          name: "big.bin",
          mediaType: "application/octet-stream",
          data: Bun.file(path),
        },
      ],
      [
        "file1",
        {
          name: 'my "shot"\nété.png',
          mediaType: "image/png",
          data: new Blob([small]),
        },
      ],
    ];
    const body = multipartBody(
      [
        ["chat_id", "-100"],
        ["caption", caption],
      ],
      files,
    );
    expect(body.contentType).toMatch(/^multipart\/form-data; boundary=\S+$/);
    const bytes = await readAll(body.stream());
    expect(bytes.length).toBe(body.length);
    const form = await formOf(body.contentType, bytes);
    expect([...form.keys()]).toEqual(["chat_id", "caption", "file0", "file1"]);
    expect(form.get("chat_id")).toBe("-100");
    // A caption reaches the app as written: no line break becomes CRLF.
    expect(form.get("caption")).toBe(caption);
    const first = await fileOf(form, "file0");
    expect(first?.name).toBe("big.bin");
    expect(first?.type).toBe("application/octet-stream");
    expect(first?.bytes.equals(Buffer.from(big))).toBe(true);
    // A quote or line break in a file name is percent-encoded, as the
    // HTML form encoding does, so it cannot end the part's header.
    expect(await fileOf(form, "file1")).toEqual({
      name: "my %22shot%22%0Aété.png",
      type: "image/png",
      bytes: Buffer.from(small),
    });
  });

  test("each stream() is a new stream of the same bytes, so a retry sends the whole body again", async () => {
    const path = onDisk("again.bin", bigBytes(1_200_000));
    const body = multipartBody(
      [["payload_json", "{}"]],
      [
        [
          "files[0]",
          { name: "again.bin", mediaType: "text/plain", data: Bun.file(path) },
        ],
      ],
    );
    const one = await readAll(body.stream());
    const two = await readAll(body.stream());
    expect(one.length).toBe(body.length);
    expect(two.equals(one)).toBe(true);
  });

  test("a file that shrank or grew after the body was built errors the stream: no body goes out with fewer or more bytes than its length", async () => {
    const outcome = async (change: (path: string) => void) => {
      const path = onDisk("changes.bin", bigBytes(300_000));
      const body = multipartBody(
        [],
        [
          [
            "document",
            {
              name: "changes.bin",
              mediaType: "application/octet-stream",
              data: Bun.file(path),
            },
          ],
        ],
      );
      change(path);
      try {
        const got = await readAll(body.stream());
        return `ended at ${got.length} of ${body.length}`;
      } catch {
        return "errored";
      }
    };
    // The instrument: an unchanged file streams to its end.
    expect(await outcome(() => {})).toMatch(/^ended at (\d+) of \1$/);
    expect(await outcome((p) => truncateSync(p, 1000))).toBe("errored");
    expect(await outcome((p) => appendFileSync(p, new Uint8Array(5000)))).toBe(
      "errored",
    );
  });

  test("a cancelled stream (an upload cut by its timeout) closes the file it was reading", async () => {
    const path = onDisk("cancel.bin", bigBytes(8 * 1024 * 1024));
    const body = multipartBody(
      [["chat_id", "-100"]],
      [
        [
          "document",
          {
            name: "cancel.bin",
            mediaType: "application/octet-stream",
            data: Bun.file(path),
          },
        ],
      ],
    );
    const reader = body.stream().getReader();
    let read = 0;
    for (let i = 0; i < 20 && openOn(path) === 0; i++) {
      const next = await reader.read();
      if (next.done) break;
      read += next.value.length;
    }
    // The condition: the stream is part way through the file, with it open.
    expect(openOn(path)).toBeGreaterThan(0);
    expect(read).toBeLessThan(body.length);
    await reader.cancel();
    const deadline = Date.now() + 1000;
    while (openOn(path) > 0 && Date.now() < deadline) await Bun.sleep(10);
    expect(openOn(path)).toBe(0);
  });
});

// What the local server saw of each upload.
interface Seen {
  path: string;
  contentLength: string | null;
  transferEncoding: string | null;
  received: number;
  form: FormData;
}

describe("an upload of a reply's files reaches a real server", () => {
  let server: ReturnType<typeof Bun.serve>;
  const seen: Seen[] = [];
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const raw = new Uint8Array(await req.arrayBuffer());
        const url = new URL(req.url);
        seen.push({
          path: url.pathname,
          contentLength: req.headers.get("content-length"),
          transferEncoding: req.headers.get("transfer-encoding"),
          received: raw.length,
          form: await formOf(req.headers.get("content-type") ?? "", raw),
        });
        const answer = url.pathname.startsWith("/bot")
          ? {
              ok: true,
              result: { message_id: 5, date: 1, chat: { id: -100 } },
            }
          : { id: "1800000000000000001" };
        return Response.json(answer);
      },
    });
  });
  afterAll(() => server.stop(true));

  const origin = () => `http://127.0.0.1:${server.port}`;
  const big = bigBytes(2_500_000);

  // A sized body, not a chunked one: the server reads a content-length that
  // is the bytes it got, and the file arrives whole.
  async function expectSized(s: Seen | undefined, key: string) {
    expect(s?.transferEncoding ?? null).toBeNull();
    expect(s?.contentLength).toBe(String(s?.received));
    const file = await fileOf(s!.form, key);
    expect(file?.bytes.equals(Buffer.from(big))).toBe(true);
  }

  test("Telegram: sendDocument streams the copy with its content-length", async () => {
    seen.length = 0;
    const path = onDisk("telegram.bin", big);
    const api = createTelegramApi("123456789:AAHtest-token-long-enough-here", {
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        fetch(
          String(input).replace(TELEGRAM_API_BASE, origin()),
          init,
        )) as typeof fetch,
    });
    expect(
      await api.sendFiles({
        chat: "-100",
        caption: "Office\nthe office",
        files: [
          {
            name: "telegram.bin",
            mediaType: "application/octet-stream",
            data: Bun.file(path),
          },
        ],
      }),
    ).toEqual({ messageId: 5, messageIds: [5] });
    expect(seen.map((s) => s.path.split("/").pop())).toEqual(["sendDocument"]);
    expect(seen[0].form.get("caption")).toBe("Office\nthe office");
    await expectSized(seen[0], "document");
  });

  test("Discord: a post with files streams the copy with its content-length", async () => {
    seen.length = 0;
    const path = onDisk("discord.bin", big);
    const rest = createDiscordRest({
      baseUrl: `${origin()}/api`,
      fetch: (url, init) => fetch(url, init),
      sleep: async () => {},
      redact: (t) => t,
    });
    expect(
      await rest.postMessage("bot-token", "1300000000000000002", {
        content: "the office",
        nonce: "n-1",
        files: [
          {
            name: "discord.bin",
            mediaType: "application/octet-stream",
            data: Bun.file(path),
          },
        ],
      }),
    ).toEqual({ ok: true, id: "1800000000000000001" });
    expect(seen.map((s) => s.path)).toEqual([
      "/api/channels/1300000000000000002/messages",
    ]);
    expect(
      JSON.parse(String(seen[0].form.get("payload_json"))).attachments,
    ).toEqual([{ id: 0, filename: "discord.bin" }]);
    await expectSized(seen[0], "files[0]");
  });
});
