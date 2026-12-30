// The files of WhatsApp messages (task cd526c01): the office fetches the
// encrypted file and opens it with the message's key. The reference comes
// from an outside sender, so it never chooses where the office connects, and
// what comes back is refused unless the key signed it. sealed() below is
// written from WhatsApp's scheme, not from media.ts.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createCipheriv, createHmac, hkdfSync, randomBytes } from "crypto";
import {
  WHATSAPP_FILE_MAX_BYTES,
  WHATSAPP_MEDIA_HOST,
  downloadWhatsAppMedia,
  mediaFileName,
} from "./media.ts";
import type { WhatsAppMediaRef, WhatsAppMessageKind } from "./protocol.ts";

type MediaType = WhatsAppMediaRef["type"];
const INFO: Record<MediaType, string> = {
  image: "WhatsApp Image Keys",
  video: "WhatsApp Video Keys",
  audio: "WhatsApp Audio Keys",
  document: "WhatsApp Document Keys",
};
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 7 * i + 1));

function keysOf(type: MediaType, key: Uint8Array) {
  const k = Buffer.from(hkdfSync("sha256", key, "", INFO[type], 112));
  return {
    iv: k.subarray(0, 16),
    cipher: k.subarray(16, 48),
    mac: k.subarray(48, 80),
  };
}

// The body with the first 10 bytes of its HMAC, as the media server holds it.
function signed(body: Uint8Array, type: MediaType = "image"): Buffer {
  const { iv, mac } = keysOf(type, KEY);
  const tag = createHmac("sha256", mac).update(iv).update(body).digest();
  return Buffer.concat([body, tag.subarray(0, 10)]);
}

function sealed(
  plain: Uint8Array,
  type: MediaType = "image",
  padding = true,
): Buffer {
  const { iv, cipher } = keysOf(type, KEY);
  const aes = createCipheriv("aes-256-cbc", cipher, iv);
  aes.setAutoPadding(padding);
  return signed(Buffer.concat([aes.update(plain), aes.final()]), type);
}

const PATH = "/v/t62.7118-24/abc?ccb=11-4&oh=SECRETOH";
const ref = (over: Partial<WhatsAppMediaRef> = {}): WhatsAppMediaRef => ({
  type: "image",
  key: KEY.toString("base64"),
  path: PATH,
  host: null,
  mediaType: "image/jpeg",
  size: null,
  ...over,
});

// The body in pieces of an odd size, as a socket gives it.
const pieces = (bytes: Uint8Array, size = 60_001) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let at = 0; at < bytes.length; at += size)
        c.enqueue(bytes.slice(at, at + size));
      c.close();
    },
  });

const body = (bytes: Uint8Array, status = 200) =>
  new Response(new Uint8Array(bytes), { status });

function server(answer: () => Response | Promise<Response>) {
  const calls: { url: URL; init: RequestInit }[] = [];
  return {
    calls,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url: new URL(url), init });
      return answer();
    },
  };
}
const holding = (bytes: Uint8Array) =>
  server(() => new Response(pieces(bytes)));

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const s of spies.splice(0)) s.mockRestore();
});

describe("downloadWhatsAppMedia", () => {
  test("opens a file of each type, at the sizes around a cipher block, with one plain GET to WhatsApp's media server", async () => {
    for (const type of Object.keys(INFO) as MediaType[])
      for (const size of [1, 15, 16, 17, 200_000]) {
        const plain = randomBytes(size);
        const s = holding(sealed(plain, type));
        const got = await downloadWhatsAppMedia(ref({ type }), s);
        const same = got instanceof Uint8Array && plain.equals(got);
        expect({ type, size, same }).toEqual({
          type,
          size,
          same: true,
        });
        expect(s.calls.map((c) => c.url.href)).toEqual([
          `https://${WHATSAPP_MEDIA_HOST}${PATH}`,
        ]);
        expect(s.calls[0].init.method ?? "GET").toBe("GET");
      }
  });

  test("connects to whatsapp.net or a subdomain of it, over https on its own port, whatever host the sender names", async () => {
    const own = WHATSAPP_MEDIA_HOST;
    const cases: [string | null, string][] = [
      [null, own],
      ["", own],
      ["whatsapp.net", "whatsapp.net"],
      ["media-sea1-1.cdn.whatsapp.net", "media-sea1-1.cdn.whatsapp.net"],
      ["evil.example", own],
      ["evilwhatsapp.net", own],
      ["whatsapp.net.evil.example", own],
      ["a.whatsapp.net@evil.example", own],
      ["evil.example/.whatsapp.net", own],
      ["evil.example?.whatsapp.net", own],
      ["evil.example#.whatsapp.net", own],
      ["evil.example\\.whatsapp.net", own],
      ["127.0.0.1:4000/a.whatsapp.net", own],
      ["user:pass@a.whatsapp.net", own],
      ["127.0.0.1", own],
      ["localhost:4000", own],
    ];
    for (const [host, want] of cases) {
      const s = holding(sealed(Buffer.from("x")));
      expect(await downloadWhatsAppMedia(ref({ host }), s)).not.toBeNull();
      const { protocol, hostname, port, username, password } = s.calls[0].url;
      expect({
        host,
        at: { protocol, hostname, port, username, password },
      }).toEqual({
        host,
        at: {
          protocol: "https:",
          hostname: want,
          port: "",
          username: "",
          password: "",
        },
      });
    }
  });

  test("a path never moves the request to another host; one that does not start with a slash is not fetched", async () => {
    for (const path of [
      "//evil.example/x",
      "/\\evil.example/x",
      "/@evil.example/x",
      "/../../x",
    ]) {
      const s = holding(sealed(Buffer.from("x")));
      await downloadWhatsAppMedia(ref({ path }), s);
      for (const c of s.calls)
        expect({ path, host: c.url.host }).toEqual({
          path,
          host: WHATSAPP_MEDIA_HOST,
        });
    }
    for (const path of [
      "@evil.example/x",
      ".evil.example/x",
      ":8443/x",
      "https://evil.example/x",
      "",
    ]) {
      const s = holding(sealed(Buffer.from("x")));
      expect(await downloadWhatsAppMedia(ref({ path }), s)).toBeNull();
      expect({ path, calls: s.calls.length }).toEqual({ path, calls: 0 });
    }
  });

  test("takes a file of exactly the limit, and none that is one byte longer; the sender's size only stops a fetch, it never lets one through", async () => {
    const max = Buffer.alloc(WHATSAPP_FILE_MAX_BYTES, 5);
    const at = holding(sealed(max));
    const got = await downloadWhatsAppMedia(ref({ size: max.length }), at);
    expect(got instanceof Uint8Array && max.equals(got)).toBe(true);

    const over = holding(sealed(Buffer.concat([max, Buffer.from([1])])));
    for (const size of [null, 1])
      expect(await downloadWhatsAppMedia(ref({ size }), over)).toBe(
        "too_large",
      );
    expect(over.calls).toHaveLength(2);

    const said = holding(sealed(Buffer.from("x")));
    expect(
      await downloadWhatsAppMedia(ref({ size: max.length + 1 }), said),
    ).toBe("too_large");
    expect(said.calls).toHaveLength(0);
  });

  test("a body with no end is dropped soon after the limit", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let given = 0;
    let cancelled = false;
    const s = server(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              // A reader that never stops ends here, not in the box's memory.
              if (++given > 60) c.close();
              else c.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    expect(await downloadWhatsAppMedia(ref(), s)).toBe("too_large");
    expect(given).toBeGreaterThan(19);
    expect(given).toBeLessThan(25);
    expect(cancelled).toBe(true);
  });

  test("anything but the file the key signed gives null, never a throw, and no log line holds the key or the path", async () => {
    const plain = randomBytes(1000);
    const good = sealed(plain);
    const flip = (at: number) => {
      const b = Buffer.from(good);
      b[at < 0 ? b.length + at : at] ^= 1;
      return b;
    };
    const lines: string[] = [];
    for (const m of ["log", "warn", "error", "info", "debug"] as const)
      spies.push(
        spyOn(console, m).mockImplementation((...a: unknown[]) => {
          lines.push(
            a.map((x) => (x instanceof Error ? x.stack : x)).join(" "),
          );
        }),
      );
    const failing = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: (c) => c.enqueue(good.subarray(0, 100)),
          pull: (c) => c.error(new Error(`reset ${PATH}`)),
        }),
      );
    const cases: Record<string, () => Response | Promise<Response>> = {
      "a changed first byte": () => body(flip(0)),
      "a changed last byte of the body": () => body(flip(-11)),
      "a changed signature": () => body(flip(-1)),
      "a cut body": () => body(good.subarray(0, -16)),
      "a body with more after it": () =>
        body(Buffer.concat([good, Buffer.alloc(16)])),
      "no body": () => new Response(null),
      "less than a signature": () => body(good.subarray(0, 5)),
      "a signature of nothing": () => body(signed(Buffer.alloc(0))),
      "signed, but not whole blocks": () => body(signed(randomBytes(17))),
      "signed, but with no valid padding": () =>
        body(sealed(Buffer.alloc(32), "image", false)),
      "a file of another type": () => body(sealed(plain, "video")),
      // The right bytes with a status that is no success.
      "gone (404)": () => body(good, 404),
      "gone (410)": () => body(good, 410),
      "a server error": () => body(good, 500),
      "a fetch that fails": () => Promise.reject(new Error(`no ${PATH}`)),
      "a connection that breaks": failing,
    };
    for (const [name, answer] of Object.entries(cases)) {
      const s = server(answer);
      expect({ name, got: await downloadWhatsAppMedia(ref(), s) }).toEqual({
        name,
        got: null,
      });
      expect({ name, calls: s.calls.length }).toEqual({ name, calls: 1 });
    }
    for (const secret of [KEY.toString("base64"), "SECRETOH"])
      expect(lines.filter((l) => l.includes(secret))).toEqual([]);
    // The condition: the bytes they start from do open.
    const opened = await downloadWhatsAppMedia(ref(), holding(good));
    expect(opened instanceof Uint8Array && plain.equals(opened)).toBe(true);
  });

  // A real server and Bun's own fetch: the two rests on what fetch does.
  test("does not follow a redirect, and gives up in time when the headers or the body do not come", async () => {
    const good = sealed(Buffer.from("elsewhere"));
    const hits: string[] = [];
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch(req) {
        const { pathname } = new URL(req.url);
        hits.push(pathname);
        if (pathname === "/moved")
          return new Response(null, {
            status: 302,
            headers: { location: "/good" },
          });
        if (pathname === "/no-headers") return new Promise<Response>(() => {});
        if (pathname === "/no-end")
          return new Response(
            new ReadableStream<Uint8Array>({
              start: (c) => c.enqueue(good.subarray(0, 8)),
            }),
          );
        return body(good);
      },
    });
    try {
      const local = (url: string, init: RequestInit) =>
        fetch(new URL(new URL(url).pathname, srv.url), init);
      const get = (path: string, timeoutMs?: number) =>
        downloadWhatsAppMedia(ref({ path }), { fetch: local, timeoutMs });
      expect(await get("/moved")).toBeNull();
      expect(hits).toEqual(["/moved"]);
      expect(await get("/no-headers", 100)).toBeNull();
      expect(await get("/no-end", 100)).toBeNull();
      expect(hits).toEqual(["/moved", "/no-headers", "/no-end"]);
      // The condition: the same server and fetch give a file.
      const got = await get("/good");
      expect(got && Buffer.from(got).toString()).toBe("elsewhere");
    } finally {
      await srv.stop(true);
    }
  });
});

describe("mediaFileName", () => {
  test("a document keeps its own name; the others get one from the kind and a known media type", () => {
    const cases: [WhatsAppMessageKind, string, string | undefined, string][] = [
      ["photo", "image/jpeg", undefined, "photo.jpg"],
      ["photo", "image/png", undefined, "photo.png"],
      ["photo", "image/webp", undefined, "photo.webp"],
      ["video", "video/mp4", undefined, "video.mp4"],
      ["voice note", "audio/ogg; codecs=opus", undefined, "voice.ogg"],
      ["audio", "audio/ogg; codecs=opus", undefined, "audio.ogg"],
      ["audio", "audio/mpeg", undefined, "audio.mp3"],
      ["audio", "audio/mp4", undefined, "audio.m4a"],
      ["file", "application/pdf", "bill 2026.pdf", "bill 2026.pdf"],
    ];
    for (const [kind, type, own, want] of cases)
      expect({ kind, type, name: mediaFileName(kind, type, own) }).toEqual({
        kind,
        type,
        name: want,
      });
  });

  test("a media type outside the table never gives a part of the name", () => {
    const bases = {
      photo: "photo",
      video: "video",
      "voice note": "voice",
      audio: "audio",
      file: "document",
    } as const;
    for (const [kind, base] of Object.entries(bases))
      for (const type of [
        "",
        "image/x-evil",
        "image/../../evil",
        "evil.exe",
        "constructor",
        "__proto__",
      ])
        expect({
          kind,
          type,
          ok: new RegExp(`^${base}(\\.(jpg|mp4|ogg))?$`).test(
            mediaFileName(kind as WhatsAppMessageKind, type),
          ),
        }).toEqual({ kind, type, ok: true });
  });
});
