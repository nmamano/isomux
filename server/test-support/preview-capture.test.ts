// preview-capture unit tests (task dcfd5a97) - the capturePreview seam with
// injected deps. The "browser" is a fake shell script (via deps.findBrowser),
// so the REAL spawn / group-kill / temp-dir-cleanup paths run deterministically
// without Chrome; a fetchFn fake keeps the suite network-free. Zero LLM.
//
// What this freezes:
//   - strict validation (no clamping): url/viewport/wait violations are 400
//     invalid_request BEFORE any network or process work. Syntax-only: any
//     http(s) host - loopback, private, or public - is accepted (the
//     local/private-only input policy was dropped in task fb02f521).
//   - engine/no_browser, pre-flight/unreachable, child nonzero + stderr tail,
//     no/invalid PNG, timeout kill, and busy (429, no queueing) all map to
//     the distinct codes the design pinned - and the temp dir is gone and the
//     concurrency slot released on every path.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  capturePreview,
  isBlankPng,
  BROWSER_CANDIDATES,
  BROWSER_ABSOLUTE_PATHS,
  type PreviewCaptureDeps,
  type PreviewResult,
} from "../preview-capture.ts";
import {
  encodePng,
  ihdr,
  image,
  PNG_SIG,
  pngChunk,
  type PngImage,
} from "./png-fixture.ts";
import { deflateSync } from "zlib";

let scriptDir: string;
let tmpBase: string;
let fakeBrowser: string; // writes a valid PNG to the --screenshot path
let slowBrowser: string; // sleeps forever (until killed)
let hangingBrowser: string; // writes a valid PNG, then hangs instead of exiting
let lateWriterBrowser: string; // writes a valid PNG only after 0.3s
let stubbornBrowser: string; // ignores SIGTERM and sleeps forever
let failingBrowser: string; // exits 3 with stderr, writes nothing
let junkBrowser: string; // writes a non-PNG file

function script(name: string, body: string): string {
  const p = join(scriptDir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

// Shared arg-parsing preamble: extracts the --screenshot=<path> value.
const FIND_OUT = `out=""
for a in "$@"; do case "$a" in --screenshot=*) out="\${a#--screenshot=}";; esac; done`;
// A minimal COMPLETE png as far as isCompletePng is concerned: the 8-byte
// signature (89 50 4E 47 0D 0A 1A 0A), some body, and a trailing IEND chunk
// (len + "IEND" + CRC). Octal escapes for the non-ASCII bytes.
const WRITE_PNG = `printf '\\211PNG\\r\\n\\032\\n' > "$out"
printf 'IHDRfakepixels' >> "$out"
printf '\\0\\0\\0\\0IEND\\256B\\140\\202' >> "$out"`;

beforeAll(() => {
  scriptDir = mkdtempSync(join(tmpdir(), "preview-test-scripts-"));
  tmpBase = mkdtempSync(join(tmpdir(), "preview-test-tmpbase-"));
  fakeBrowser = script(
    "fake-browser.sh",
    `
for a in "$@"; do
  case "$a" in
    --no-sandbox|--disable-namespace-sandbox|--disable-seccomp-filter-sandbox)
      echo "browser sandbox disabled" >&2
      exit 1
      ;;
  esac
done
${FIND_OUT}\n${WRITE_PNG}`,
  );
  slowBrowser = script("slow-browser.sh", "sleep 600");
  hangingBrowser = script(
    "hanging-browser.sh",
    `${FIND_OUT}\n${WRITE_PNG}\nsleep 600`,
  );
  lateWriterBrowser = script(
    "late-writer-browser.sh",
    `${FIND_OUT}\nsleep 0.3\n${WRITE_PNG}\nsleep 600`,
  );
  stubbornBrowser = script("stubborn-browser.sh", `trap '' TERM\nsleep 600`);
  failingBrowser = script(
    "failing-browser.sh",
    'echo "chrome exploded: boom" >&2\nexit 3',
  );
  junkBrowser = script("junk-browser.sh", `${FIND_OUT}\necho notapng > "$out"`);
});

afterAll(() => {
  rmSync(scriptDir, { recursive: true, force: true });
  rmSync(tmpBase, { recursive: true, force: true });
});

const okFetch: typeof fetch = (() =>
  Promise.resolve(new Response("ok"))) as unknown as typeof fetch;

function deps(overrides: Partial<PreviewCaptureDeps> = {}): PreviewCaptureDeps {
  return {
    findBrowser: () => fakeBrowser,
    fetchFn: okFetch,
    tmpBase,
    ...overrides,
  };
}

function expectFail(
  r: PreviewResult,
  status: number,
  code: string,
): asserts r is Extract<PreviewResult, { ok: false }> {
  if (r.ok) throw new Error(`expected ${code}, got ok`);
  expect(r.status).toBe(status as never);
  expect(r.code).toBe(code as never);
}

function tmpLeftovers(): string[] {
  return readdirSync(tmpBase).filter((d) => d.startsWith("isomux-preview-"));
}

describe("preview-capture: validation (strict, no clamping)", () => {
  const cases: Array<[string, unknown]> = [
    // A missing url and embedded credentials: the route test owns them.
    ["unparseable url", { url: "not a url" }],
    // An allow-list: any scheme but http(s) is refused, not just file:.
    ["non-http scheme", { url: "ftp://localhost/x" }],
    ["file scheme", { url: "file:///etc/passwd" }],
    ["url too long", { url: `http://localhost/${"a".repeat(2050)}` }],
    [
      "viewport not an object",
      { url: "http://127.0.0.1:3000/", viewport: "big" },
    ],
    [
      "viewport non-integer",
      {
        url: "http://127.0.0.1:3000/",
        viewport: { width: 800.5, height: 600 },
      },
    ],
    [
      "viewport under min",
      { url: "http://127.0.0.1:3000/", viewport: { width: 100, height: 600 } },
    ],
    [
      "viewport over max",
      { url: "http://127.0.0.1:3000/", viewport: { width: 800, height: 9000 } },
    ],
    ["wait negative", { url: "http://127.0.0.1:3000/", wait: -1 }],
    ["wait over max", { url: "http://127.0.0.1:3000/", wait: 10001 }],
    ["wait non-integer", { url: "http://127.0.0.1:3000/", wait: 3.5 }],
  ];
  for (const [name, body] of cases) {
    it(`rejects ${name} with 400 invalid_request`, async () => {
      expectFail(await capturePreview(body, deps()), 400, "invalid_request");
    });
  }
});

describe("preview-capture: any host passes validation (policy dropped, fb02f521)", () => {
  // Syntax-only validation now: no host is refused. findBrowser:null stops
  // the run cheaply right after validation - reaching no_browser PROVES the
  // URL was accepted. A public named host is the case a host policy would
  // refuse first.
  it("accepts an https URL to a public named host", async () => {
    const r = await capturePreview(
      { url: "https://example.com/some/page" },
      deps({ findBrowser: () => null }),
    );
    expectFail(r, 500, "no_browser");
  });
});

describe("preview-capture: engine, pre-flight, and capture failures", () => {
  it("no browser found -> 500 no_browser, naming every place probed", async () => {
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => null }),
    );
    expectFail(r, 500, "no_browser");
    // The absolute-path fallbacks exist because a systemd unit's PATH is
    // minimal (/snap/bin, where Ubuntu 24.04 puts chromium, is never on it),
    // so an installed browser could otherwise read as "not installed". The
    // message has to name them, or an operator can't tell what was tried.
    for (const name of [...BROWSER_CANDIDATES, ...BROWSER_ABSOLUTE_PATHS]) {
      expect(r.error).toContain(name);
    }
  });

  it("pre-flight network failure -> 500 unreachable, no temp dir left", async () => {
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({
        fetchFn: (() =>
          Promise.reject(
            new Error("connect ECONNREFUSED"),
          )) as unknown as typeof fetch,
      }),
    );
    expectFail(r, 500, "unreachable");
    expect(r.error).toContain("ECONNREFUSED");
    expect(tmpLeftovers()).toEqual([]);
  });

  it("child nonzero exit -> 500 capture_failed with stderr tail; temp dir removed", async () => {
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => failingBrowser }),
    );
    expectFail(r, 500, "capture_failed");
    expect(r.error).toContain("code 3");
    expect(r.error).toContain("chrome exploded: boom");
    expect(tmpLeftovers()).toEqual([]);
  });

  it("child writes a non-PNG -> capture_failed (signature check)", async () => {
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => junkBrowser }),
    );
    expectFail(r, 500, "capture_failed");
    expect(r.error).toContain("invalid");
  });

  it("deadline exceeded -> capture_timeout, child killed, temp dir removed", async () => {
    const started = Date.now();
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => slowBrowser, deadlineMs: 100 }),
    );
    expectFail(r, 500, "capture_timeout");
    // SIGTERM at the 100ms deadline; sh dies on it, so no grace needed.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(tmpLeftovers()).toEqual([]);
  });

  it("PNG completed only AFTER the deadline -> capture_timeout, not success", async () => {
    // The deadline must win permanently: a screenshot landing post-deadline
    // (here at ~0.3s vs a 100ms deadline) cannot resurrect the capture.
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => lateWriterBrowser, deadlineMs: 100 }),
    );
    expectFail(r, 500, "capture_timeout");
    expect(tmpLeftovers()).toEqual([]);
  });

  it("SIGTERM-ignoring child -> capture_timeout bounded by deadline + kill grace", async () => {
    const started = performance.now();
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      // Long enough for sh to install its trap before the SIGTERM.
      deps({
        findBrowser: () => stubbornBrowser,
        deadlineMs: 250,
        killGraceMs: 500,
      }),
    );
    expectFail(r, 500, "capture_timeout");
    // SIGTERM at 250ms is ignored; SIGKILL lands after the grace. The
    // documented bound is deadline + grace (+ scheduling slack). At least
    // the grace proves the trap held and the SIGKILL path ran.
    // 749: the capture counts its deadline in whole milliseconds, so the
    // first wait can be up to 1 ms short.
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(749);
    expect(elapsed).toBeLessThan(2_750);
    expect(tmpLeftovers()).toEqual([]);
  });
});

describe("preview-capture: happy path + concurrency", () => {
  it("returns a PNG with sanitized caption/filename (query stripped)", async () => {
    const r = await capturePreview(
      {
        url: "http://127.0.0.1:5173/rooms/dev?token=SECRET#frag",
        viewport: { width: 800, height: 600 },
        wait: 500,
      },
      deps(),
    );
    if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
    expect(r.png.subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    expect(r.caption).toBe("http://127.0.0.1:5173/rooms/dev");
    expect(r.caption).not.toContain("SECRET");
    expect(r.filename).toBe("preview-127.0.0.1-5173-rooms-dev.png");
    expect(tmpLeftovers()).toEqual([]);
  });

  it("browser that hangs AFTER writing the PNG -> success via poll-then-kill, well before the deadline", async () => {
    // Regression for the real-Chrome behavior observed on a headless box: the
    // screenshot lands in a few seconds, then process teardown hangs 20s+.
    // Success must key off the complete file, not the exit.
    const started = Date.now();
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => hangingBrowser, deadlineMs: 15_000 }),
    );
    if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
    // Poll interval is 100ms and the kill grace is 2s; anything near the
    // 15s deadline means we waited for the hang instead of killing.
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(tmpLeftovers()).toEqual([]);
  });

  it("third concurrent capture -> immediate 429 capture_busy; slots recover", async () => {
    const slow = deps({ findBrowser: () => slowBrowser, deadlineMs: 200 });
    // Each call takes its slot before its first await.
    const a = capturePreview({ url: "http://127.0.0.1:3000/" }, slow);
    const b = capturePreview({ url: "http://127.0.0.1:3000/" }, slow);
    const c = await capturePreview({ url: "http://127.0.0.1:3000/" }, deps());
    expectFail(c, 429, "capture_busy");
    const [ra, rb] = await Promise.all([a, b]);
    expectFail(ra, 500, "capture_timeout");
    expectFail(rb, 500, "capture_timeout");
    // Slots released: a fresh capture succeeds.
    const again = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps(),
    );
    expect(again.ok).toBe(true);
    expect(tmpLeftovers()).toEqual([]);
  });
});

// Task 0ad1666c: a pre-flight that times out is a slow server, not a stopped
// one. The capture goes on to the browser with the rest of the deadline, and
// a capture_timeout after it says the page was slow. A refused connection
// keeps `unreachable` (the "pre-flight network failure" test above).
describe("preview-capture: a slow pre-flight", () => {
  const PAGE = "http://127.0.0.1:3000/";
  let marker: string;
  let markedSlowBrowser: string; // records that it started, then sleeps
  beforeAll(() => {
    marker = join(scriptDir, "browser-started");
    markedSlowBrowser = script(
      "marked-slow-browser.sh",
      `touch "${marker}"\nsleep 600`,
    );
  });
  const browserRan = () => existsSync(marker);

  // A fetch that times out at once, as bun's fetch rejects on
  // AbortSignal.timeout.
  const timedOutFetch: typeof fetch = (() =>
    Promise.reject(
      new DOMException("The operation timed out.", "TimeoutError"),
    )) as unknown as typeof fetch;
  // A fetch that waits for the real timeout signal, rejects with its reason
  // `extraMs` later, and counts its calls.
  let calls = 0;
  const waitingFetch = (extraMs: number): typeof fetch =>
    ((_url: string, init?: RequestInit) => {
      calls++;
      const signal = init!.signal!;
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () =>
          setTimeout(() => reject(signal.reason), extraMs),
        ),
      );
    }) as unknown as typeof fetch;
  // A fetch that answers only after `ms`, whatever its signal does.
  const lateFetch = (ms: number): typeof fetch =>
    (() =>
      new Promise((resolve) =>
        setTimeout(() => resolve(new Response("ok")), ms),
      )) as unknown as typeof fetch;

  async function timeoutText(
    fetchFn: typeof fetch,
    deadlineMs: number,
  ): Promise<{ error: string; ran: boolean }> {
    rmSync(marker, { force: true });
    const r = await capturePreview(
      { url: PAGE },
      deps({ fetchFn, findBrowser: () => markedSlowBrowser, deadlineMs }),
    );
    expectFail(r, 500, "capture_timeout");
    expect(tmpLeftovers()).toEqual([]);
    return { error: r.error, ran: browserRan() };
  }

  // MUTANT: every pre-flight error kept as unreachable (dies: expected
  // capture to succeed, got unreachable).
  it("captures the page after a pre-flight that timed out", async () => {
    const r = await capturePreview(
      { url: PAGE },
      deps({ fetchFn: timedOutFetch }),
    );
    if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
    expect(r.png.subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    expect(tmpLeftovers()).toEqual([]);
  });

  // The browser-run site. MUTANTS: no note at this site (dies: the texts
  // are equal); the note after every pre-flight (dies on startsWith).
  it("says the page was slow when the browser runs past the deadline after a slow pre-flight", async () => {
    const slow = await timeoutText(timedOutFetch, 300);
    const answered = await timeoutText(okFetch, 300);
    // The enabling condition: both reached the browser run.
    expect(slow.ran).toBe(true);
    expect(answered.ran).toBe(true);
    expect(slow.error).not.toBe(answered.error);
    // The note follows the plain text, so an answered pre-flight has none.
    expect(slow.error.startsWith(answered.error)).toBe(true);
    expect(slow.error).toContain("300ms");
  });

  // The site before the browser starts: the real timeout signal used all of
  // the deadline. MUTANT: no note at this site (dies: the texts are equal).
  it("says the page was slow when the pre-flight used all of the deadline", async () => {
    calls = 0;
    const slow = await timeoutText(waitingFetch(50), 150);
    expect(calls).toBe(1);
    const answered = await timeoutText(lateFetch(200), 150);
    // The enabling condition: neither reached the browser run.
    expect(slow.ran).toBe(false);
    expect(answered.ran).toBe(false);
    expect(slow.error).not.toBe(answered.error);
    // The note follows the plain text, so an answered pre-flight has none.
    expect(slow.error.startsWith(answered.error)).toBe(true);
    expect(slow.error).toContain("150ms");
  });
});

// isBlankPng (task 9bd377fb): a screenshot of one color is a page that did
// not render. The PNGs come from ./png-fixture.ts, an encoder that shares no
// code with the decoder.
describe("isBlankPng", () => {
  // Odd sizes, so no row or pixel count lines up by luck. Channel values over
  // 127, so an Average filter that sums in 8 bits decodes them wrong.
  const W = 7;
  const H = 5;
  const COLORS = { RGB: [200, 250, 180], RGBA: [200, 250, 180, 230] };
  const lastChannelOff = (c: number[]) =>
    c.map((v, i) => (i === c.length - 1 ? v - 1 : v));
  const shapes: Array<[string, (c: number[]) => PngImage, boolean]> = [
    ["one color", (c) => image(W, H, c), true],
    [
      "last pixel of the last row off in its last channel",
      (c) => image(W, H, c, [[W - 1, H - 1, lastChannelOff(c)]]),
      false,
    ],
    [
      "first pixel of the second row off in its first channel",
      (c) => image(W, H, c, [[0, 1, [c[0]! - 1, ...c.slice(1)]]]),
      false,
    ],
  ];
  const filterSets: Record<string, number[]> = {
    none: [0],
    sub: [1],
    up: [2],
    average: [3],
    paeth: [4],
    mixed: [4, 3, 2, 1, 0],
  };

  // MUTANTS: a filter decoded wrong (a one-color image no longer decodes to
  // one color), bpp 4 for RGB, a check that stops before the last pixel or
  // compares only the first channel.
  it("decodes every filter type, RGB and RGBA, to the right verdict", async () => {
    const wrong: string[] = [];
    for (const [colorName, color] of Object.entries(COLORS))
      for (const [filterName, filters] of Object.entries(filterSets))
        for (const [shapeName, make, blank] of shapes) {
          const got = await isBlankPng(encodePng(make(color), { filters }));
          if (got !== blank)
            wrong.push(`${colorName} ${filterName} ${shapeName}: ${got}`);
        }
    expect(wrong).toEqual([]);
  });

  // Chrome splits its IDAT data and may write other chunks before it.
  // MUTANT: only the first IDAT read (dies: false).
  it("joins split IDAT chunks and skips other chunks", async () => {
    const png = encodePng(image(W, H, COLORS.RGB), {
      filters: [4, 1],
      idatChunk: 5,
      extraChunks: [
        pngChunk("sRGB", new Uint8Array([0])),
        pngChunk("tEXt", Buffer.from("Software\0test")),
      ],
    });
    expect(await isBlankPng(png)).toBe(true);
  });

  // A blank PNG written straight from raw rows (filter 0), fast at any size.
  function uniformRgb(width: number, height: number): Buffer {
    const rowLen = 1 + width * 3;
    const raw = Buffer.alloc(rowLen * height, 0x7f);
    for (let y = 0; y < height; y++) raw[y * rowLen] = 0;
    return Buffer.concat([
      PNG_SIG,
      ihdr({ width, height }),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", new Uint8Array(0)),
    ]);
  }

  // The host path reads a PNG that the member's host wrote: the decoder never
  // inflates for a size the office cannot capture.
  // MUTANT: no size check before the inflate (dies on 2561 and 0).
  it("reads a blank PNG of the largest viewport, and none larger or empty", async () => {
    expect(await isBlankPng(uniformRgb(2560, 2560))).toBe(true);
    expect(await isBlankPng(uniformRgb(2561, 1))).toBe(false);
    expect(await isBlankPng(uniformRgb(1, 2561))).toBe(false);
    expect(await isBlankPng(uniformRgb(0, 1))).toBe(false);
    expect(await isBlankPng(uniformRgb(1, 0))).toBe(false);
  });

  // A PNG the decoder cannot read is not blank: the capture never fails
  // because of the decoder. Each file below would read as one color if the
  // decoder ignored what makes it unreadable.
  // MUTANTS: the interlace, color type or bit depth not checked; an unknown
  // filter read as filter 0; short data padded instead of refused.
  it("calls every file it cannot read not blank, and never throws", async () => {
    const blank = (
      o: { colorType?: number; bitDepth?: number; interlace?: number },
      raw: Buffer,
    ) =>
      Buffer.concat([
        PNG_SIG,
        ihdr({ width: 2, height: 2, ...o }),
        ...(o.colorType === 3
          ? [pngChunk("PLTE", new Uint8Array([9, 9, 9]))]
          : []),
        pngChunk("IDAT", deflateSync(raw)),
        pngChunk("IEND", new Uint8Array(0)),
      ]);
    const good = encodePng(image(2, 2, COLORS.RGB));
    const files: Record<string, Buffer> = {
      empty: Buffer.alloc(0),
      "not a png": Buffer.from("notapng"),
      // What the fake browsers of these tests write.
      "signature and IEND only": Buffer.concat([
        PNG_SIG,
        Buffer.from("IHDRfakepixels"),
        Buffer.from([0, 0, 0, 0]),
        Buffer.from("IEND"),
        Buffer.from([0xae, 0x42, 0x60, 0x82]),
      ]),
      "no IDAT": Buffer.concat([
        PNG_SIG,
        ihdr({ width: 2, height: 2 }),
        pngChunk("IEND", new Uint8Array(0)),
      ]),
      "cut in the middle of a chunk": good.subarray(0, good.length - 20),
      "IDAT not zlib": Buffer.concat([
        PNG_SIG,
        ihdr({ width: 2, height: 2 }),
        pngChunk("IDAT", Buffer.from("not zlib data at all")),
        pngChunk("IEND", new Uint8Array(0)),
      ]),
      palette: blank({ colorType: 3 }, Buffer.from([0, 0, 0, 0, 0, 0])),
      gray: blank({ colorType: 0 }, Buffer.from([0, 9, 9, 0, 9, 9])),
      "16-bit": blank(
        { bitDepth: 16 },
        Buffer.concat([
          Buffer.from([0]),
          Buffer.alloc(12, 9),
          Buffer.from([0]),
          Buffer.alloc(12, 9),
        ]),
      ),
      interlaced: blank(
        { interlace: 1 },
        Buffer.from([0, 9, 9, 9, 9, 9, 9, 0, 9, 9, 9, 9, 9, 9]),
      ),
      "unknown filter type": blank(
        {},
        Buffer.from([5, 9, 9, 9, 9, 9, 9, 0, 9, 9, 9, 9, 9, 9]),
      ),
      "one row short": blank({}, Buffer.from([0, 9, 9, 9, 9, 9, 9])),
    };
    const wrong: string[] = [];
    for (const [name, png] of Object.entries(files)) {
      const got = await isBlankPng(png).catch(
        (err: unknown) => `threw ${String(err)}`,
      );
      if (got !== false) wrong.push(`${name}: ${got}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe("preview-capture: a one-color screenshot", () => {
  function copyBrowser(name: string, png: Buffer): string {
    const file = join(scriptDir, `${name}.png`);
    writeFileSync(file, png);
    return script(`${name}.sh`, `${FIND_OUT}\ncp "${file}" "$out"`);
  }

  // MUTANT: no blank check after the read (dies: expected page_blank, got ok).
  it("fails as page_blank and removes the temp dir", async () => {
    const browser = copyBrowser(
      "blank-browser",
      encodePng(image(64, 48, [255, 255, 255])),
    );
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/#comments" },
      deps({ findBrowser: () => browser }),
    );
    expectFail(r, 500, "page_blank");
    expect(tmpLeftovers()).toEqual([]);
  });

  // MUTANT: every decoded PNG called blank (dies: expected ok).
  it("returns a screenshot with a second color as it is", async () => {
    const png = encodePng(
      image(64, 48, [255, 255, 255], [[63, 47, [254, 255, 255]]]),
    );
    const browser = copyBrowser("two-color-browser", png);
    const r = await capturePreview(
      { url: "http://127.0.0.1:3000/" },
      deps({ findBrowser: () => browser }),
    );
    if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
    expect(Buffer.compare(r.png, png)).toBe(0);
    expect(tmpLeftovers()).toEqual([]);
  });
});

// A real browser run, found by the production lookup. Opt-in, because most
// machines that run the suite have no Chrome; the macOS CI job turns it on.
describe.skipIf(process.env.ISOMUX_TEST_REAL_PREVIEW !== "1")(
  "preview-capture: installed browser",
  () => {
    it("captures a local page with the browser this machine has", async () => {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () =>
          new Response("<h1>preview</h1>", {
            headers: { "content-type": "text/html" },
          }),
      });
      try {
        const r = await capturePreview({
          url: `http://127.0.0.1:${server.port}/`,
        });
        if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
        expect(r.png.subarray(1, 4).toString()).toBe("PNG");
      } finally {
        void server.stop(true);
      }
    }, 30_000);

    // Task 9bd377fb. A #fragment scrolls the page. With --window-size, the
    // browser shoots the top of the page, which it never painted: one color.
    // MUTANT: --window-size back in the argv (dies: page_blank).
    it("shows the part of a long page that a #fragment scrolls to", async () => {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () =>
          new Response(
            `<body style="margin:0;background:#fff"><div style="height:4000px"></div><div id="target" style="width:200px;height:200px;background:#c00"></div><div style="height:4000px"></div></body>`,
            { headers: { "content-type": "text/html" } },
          ),
      });
      try {
        const r = await capturePreview({
          url: `http://127.0.0.1:${server.port}/#target`,
          viewport: { width: 390, height: 844 },
        });
        if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.error}`);
      } finally {
        void server.stop(true);
      }
    }, 30_000);

    // The blank check reads what this browser really writes.
    // MUTANT: isBlankPng refuses the color type the browser writes (dies: ok).
    it("fails a page of one color as page_blank", async () => {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () =>
          new Response(`<body style="background:#2a6"></body>`, {
            headers: { "content-type": "text/html" },
          }),
      });
      try {
        const r = await capturePreview({
          url: `http://127.0.0.1:${server.port}/`,
        });
        if (r.ok) throw new Error("expected page_blank, got ok");
        expect(r.code).toBe("page_blank");
      } finally {
        void server.stop(true);
      }
    }, 30_000);
  },
);
