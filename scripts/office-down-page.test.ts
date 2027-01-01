// The page that Caddy shows while nothing answers behind it (task b1fe91a7),
// on a real Caddy: the error handling is the one deploy/install.sh writes, and
// the page is a Go template that only Caddy can fill in. Only the paths are
// the test's: the page, the updater's records and /proc.
//
// Without a caddy on PATH (or in CADDY) the cases skip, except where
// CADDY_REQUIRED=1: the gate and CI install the pinned one.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  errorBlock,
  renderCaddyfile,
  siteBlock,
} from "../deploy/caddyfile-fixture.ts";
import {
  CONTAINER_PROGRESS_DIR,
  PUBLIC_PROGRESS_DIR,
} from "../server/update-progress.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import {
  languageFromAcceptLanguage,
  type SupportedLanguageCode,
} from "../shared/languages.ts";
import {
  UPDATE_RESTART_NOTICE_AFTER_SECONDS,
  UPDATE_SLOW_AFTER_SECONDS,
  UPDATE_STEP_KEYS,
} from "../shared/update-steps.ts";
import { elapsedClock } from "../ui/elapsed-clock.ts";
import { OFFICE_DOWN_SCRIPT, officeDownPage } from "./office-down-page.ts";

const CADDY = process.env.CADDY || Bun.which("caddy");
if (!CADDY && process.env.CADDY_REQUIRED === "1")
  throw new Error("CADDY_REQUIRED=1 and there is no caddy on PATH");

const dir = mkdtempSync(join(tmpdir(), "isomux-office-down-"));
const socket = join(dir, "caddy.sock");
const lib = join(dir, "lib");
const page = join(lib, "office-down.html");
const proc = join(dir, "proc");
const records = [join(dir, "first.json"), join(dir, "second.json")] as const;

const BOOT = "0f0e0d0c-0b0a-0908-0706-050403020100";
const PID = 4242;
const TICKS = "777";

let caddy: ReturnType<typeof Bun.spawn> | null = null;
let upstream: ReturnType<typeof Bun.serve> | null = null;

// The hosts of the test: <kind>-<office|app> has nothing behind it, and "live"
// is the hosted office with something that answers.
function caddyfile(): string {
  const handler = (kind: "hosted" | "self-hosted", site: string) =>
    errorBlock(
      siteBlock(renderCaddyfile("office.example", kind), site),
    ).replaceAll("/usr/local/lib/isomux", lib);
  const site = (host: string, behind: string, errors: string) =>
    `http://${host} {\n\tbind unix/${socket}\n\treverse_proxy ${behind}\n${errors}\n}\n`;
  // Port 1 of loopback: nothing listens there.
  const nobody = "127.0.0.1:1";
  return [
    `{\n\tadmin off\n\tauto_https off\n\tpersist_config off\n\tstorage file_system ${dir}/storage\n}\n`,
    site("hosted-office", nobody, handler("hosted", "office.example")),
    site("hosted-app", nobody, handler("hosted", "*.office.example")),
    site(
      "self-hosted-office",
      nobody,
      handler("self-hosted", "office.example"),
    ),
    site("self-hosted-app", nobody, handler("self-hosted", "*.office.example")),
    site(
      "live",
      `unix/${join(dir, "upstream.sock")}`,
      handler("hosted", "office.example"),
    ),
  ].join("\n");
}

interface Answer {
  status: number;
  headers: Headers;
  html: string;
  /** What a visitor reads with no script running. */
  text: string;
}

const HIDDEN_LINE = /<p\b[^>]*\shidden\b[^>]*>([\s\S]*?)<\/p>/g;

function visibleText(html: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/g, " ")
    .replace(HIDDEN_LINE, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, dec, name) =>
      hex
        ? String.fromCodePoint(parseInt(hex, 16))
        : dec
          ? String.fromCodePoint(Number(dec))
          : (entities[name] ?? all),
    )
    .replace(/\s+/g, " ");
}

const BROWSER =
  "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

async function ask(
  host: string,
  init: {
    path?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Answer> {
  const res = await fetch(`http://${host}${init.path ?? "/"}`, {
    unix: socket,
    method: init.method ?? "GET",
    headers: { Accept: BROWSER, ...init.headers },
    redirect: "manual",
  });
  const html = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    html,
    text: visibleText(html),
  };
}

const now = () => Math.floor(Date.now() / 1000);

function record(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attempt: "a".repeat(32),
    phase: "build",
    result: "running",
    pid: PID,
    pidStart: TICKS,
    boot: BOOT,
    target: "v2026.12.30",
    started: now() - 83,
    phases: [["build", now() - 10]],
    ...over,
  };
}

function writeRecord(content: unknown, at: 0 | 1 = 1): void {
  writeFileSync(
    records[at],
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

// /proc/<pid>/stat: the start ticks are field 22, after a name that can hold
// spaces and parentheses.
function writeProcess(pid: number, ticks: string, name = "bash"): void {
  mkdirSync(join(proc, String(pid)), { recursive: true });
  const rest = Array.from({ length: 30 }, (_, i) => (i === 18 ? ticks : i));
  writeFileSync(
    join(proc, String(pid), "stat"),
    `${pid} (${name}) S ${rest.join(" ")}\n`,
  );
}

// The words of a catalog text, without its tags.
function words(
  key: Parameters<ReturnType<typeof translatorFor>["t"]>[0],
  language: SupportedLanguageCode = "en",
  vars: Record<string, string> = {},
): string {
  const t = translatorFor(language).t as (
    key: string,
    vars?: Record<string, string>,
  ) => string;
  return visibleText(t(key, { host: "cloud.isomux.com", ...vars })).trim();
}

function expectPage(answer: Answer): void {
  expect({
    status: answer.status,
    marker: answer.headers.get("x-isomux-page"),
    cache: answer.headers.get("cache-control"),
    type: answer.headers.get("content-type")?.toLowerCase(),
  }).toEqual({
    status: 502,
    marker: "down",
    cache: "no-store",
    type: "text/html; charset=utf-8",
  });
  expect(answer.html).toContain("<main");
}

function expectUpdating(answer: Answer, step: keyof typeof UPDATE_STEP_KEYS) {
  expectPage(answer);
  expect(answer.text).toContain(words("update.screen.title"));
  expect(answer.text).toContain(words(UPDATE_STEP_KEYS[step]));
  expect(answer.text).toContain(words("update.screen.noRestart"));
  expect(answer.text).not.toContain(words("officeDown.title"));
  expect(answer.text).not.toContain(words("officeDown.hosted"));
}

// A running update that offers a restart in place of "you do not need to".
function expectRestartOffer(
  answer: Answer,
  kind: "hosted" | "self-hosted",
  language: SupportedLanguageCode = "en",
) {
  expectPage(answer);
  const hosted = words("update.screen.restartHosted", language);
  const own = words("update.screen.restartSelfHosted", language);
  expect(answer.text).toContain(words("update.screen.title", language));
  expect(answer.text).toContain(kind === "hosted" ? hosted : own);
  expect(answer.text).not.toContain(kind === "hosted" ? own : hosted);
  expect(answer.text).toContain(words("officeDown.opens", language));
  expect(answer.text).not.toContain(words("update.screen.noRestart", language));
}

// The line with the two times, which the page's script fills in and shows
// (office-down-page.dom.test.ts). The server does not know the visitor's time
// zone, so without the script the visitor reads the line before it.
function timedLine(answer: Answer): { started: string; text: string } | null {
  const all = [...answer.html.matchAll(HIDDEN_LINE)];
  if (!all.length) return null;
  expect(all.length).toBe(1);
  const before = answer.html.slice(0, all[0].index).trimEnd();
  const language = /<html[^>]* lang="([^"]*)"/.exec(answer.html)?.[1];
  expect(before.endsWith("</p>")).toBe(true);
  expect(visibleText(before.slice(before.lastIndexOf("<p")))).toContain(
    words("update.screen.noRestart", language as SupportedLanguageCode),
  );
  return {
    started: /\sdata-started="([^"]*)"/.exec(all[0][0])?.[1] ?? "none",
    text: visibleText(
      all[0][1].replace(/<time data-after="(\d+)"><\/time>/g, "[+$1]"),
    ),
  };
}

function expectNotAnswering(answer: Answer) {
  expectPage(answer);
  expect(answer.text).toContain(words("officeDown.title"));
  expect(answer.text).toContain(words("officeDown.hosted"));
  expect(answer.text).not.toContain(words("update.screen.title"));
  expect(answer.text).not.toContain(words("update.screen.noRestart"));
}

function elapsedOf(answer: Answer): { seconds: number; label: string } | null {
  const m = /data-elapsed="([^"]*)"[^>]*>([^<]*)</.exec(answer.html);
  return m && { seconds: Number(m[1]), label: m[2] };
}

const onCaddy = CADDY ? describe : describe.skip;

onCaddy("the page Caddy shows while the office does not answer", () => {
  beforeAll(async () => {
    mkdirSync(lib);
    writeFileSync(page, officeDownPage({ records: [...records], proc }));
    writeFileSync(join(dir, "Caddyfile"), caddyfile());
    upstream = Bun.serve({
      unix: join(dir, "upstream.sock"),
      fetch: (req) => {
        const status = Number(new URL(req.url).pathname.slice(1));
        return new Response(`the office's own ${status}`, { status });
      },
    });
    caddy = Bun.spawn(
      [
        CADDY!,
        "run",
        "--config",
        join(dir, "Caddyfile"),
        "--adapter",
        "caddyfile",
      ],
      {
        env: { PATH: process.env.PATH, HOME: dir, XDG_DATA_HOME: dir },
        stdout: "ignore",
        stderr: Bun.file(join(dir, "caddy.log")),
      },
    );
    const deadline = Date.now() + 8_000;
    for (;;) {
      const up = await ask("live", { path: "/200" }).catch(() => null);
      if (up?.status === 200) break;
      if (caddy.exitCode !== null || Date.now() > deadline)
        throw new Error(
          `caddy did not start: ${await Bun.file(join(dir, "caddy.log")).text()}`,
        );
      await Bun.sleep(20);
    }
  }, 10_000);

  // A running update: the updater is process PID of this boot. A case removes
  // what it needs gone.
  beforeEach(() => {
    for (const path of records) rmSync(path, { force: true });
    rmSync(proc, { recursive: true, force: true });
    mkdirSync(join(proc, "sys/kernel/random"), { recursive: true });
    writeFileSync(join(proc, "sys/kernel/random/boot_id"), `${BOOT}\n`);
    writeProcess(1, "1", "systemd");
    writeProcess(PID, TICKS);
  });

  afterAll(async () => {
    caddy?.kill();
    await caddy?.exited;
    await upstream?.stop(true);
  });

  it("names the one step to take for each kind of office, and an app nothing", async () => {
    expectNotAnswering(await ask("hosted-office"));
    const own = await ask("self-hosted-office");
    expectPage(own);
    expect(own.text).toContain(words("officeDown.title"));
    expect(own.text).toContain(words("officeDown.selfHosted"));
    expect(own.text).not.toContain(words("officeDown.hosted"));

    // An app's visitors learn nothing about the office, also in an update.
    const idle = [await ask("hosted-app"), await ask("self-hosted-app")];
    writeRecord(record());
    expectUpdating(await ask("hosted-office"), "install");
    const updating = [await ask("hosted-app"), await ask("self-hosted-app")];
    for (const app of [...idle, ...updating]) {
      expectPage(app);
      expect(app.text).toContain(words("officeDown.app.title"));
      expect(app.text).not.toMatch(/office|isomux|updat/i);
      expect(app.text).toBe(idle[0].text);
    }
  });

  it.each([
    ["validate", "prepare"],
    ["image", "prepare"],
    ["deps", "install"],
    ["stop", "restart"],
    ["readiness", "restart"],
  ] as const)("a running update in phase %s: step %s", async (phase, step) => {
    writeRecord(record({ phase }));
    const answer = await ask("hosted-office");
    expectUpdating(answer, step);
    expect(answer.text).toContain(words("update.screen.hint"));
    for (const other of ["prepare", "install", "restart"] as const)
      if (other !== step)
        expect(answer.text).not.toContain(words(UPDATE_STEP_KEYS[other]));
  });

  it("reads both records: the first with a running update wins", async () => {
    writeRecord(record({ phase: "validate" }), 0);
    writeRecord(record({ phase: "build" }), 1);
    expectUpdating(await ask("hosted-office"), "prepare");
    writeRecord(record({ phase: "validate", result: "ok" }), 0);
    expectUpdating(await ask("hosted-office"), "install");
    writeRecord("[1,2]", 0);
    expectUpdating(await ask("hosted-office"), "install");
  });

  it("an updater whose name holds spaces and parentheses still counts as running", async () => {
    writeProcess(PID, TICKS, "a) S 1 (b c)");
    writeRecord(record());
    expectUpdating(await ask("hosted-office"), "install");
  });

  describe("no update runs", () => {
    it.each([
      ["finished", { result: "ok", ended: 1 }],
      ["failed", { result: "failed", ended: 1, message: "no" }],
      ["from before the last boot", { boot: BOOT.replace("0f", "1f") }],
      ["killed", { pid: PID + 1 }],
      ["killed, and its pid taken by another process", { pidStart: "778" }],
    ])("a record that is %s", async (_, over) => {
      writeRecord(record(over));
      expectNotAnswering(await ask("hosted-office"));
    });

    // A template error answers with an empty page, so each of these must stop
    // before the value is used.
    it.each([
      ["empty", ""],
      ["cut short", '{"attempt":"aaaa","pha'],
      ["an array", "[1,2]"],
      ["a number", "7"],
      ["null", "null"],
      ["an empty object", "{}"],
      ["pid as text", record({ pid: "4242" })],
      ["pid as a path", record({ pid: "../4242" })],
      ["pid below 1", record({ pid: -1 })],
      ["pid out of range", record({ pid: 1e300 })],
      ["pid null", record({ pid: null })],
      ["pidStart as a number", record({ pidStart: 777 })],
      ["pidStart as an object", record({ pidStart: {} })],
      ["boot as a number", record({ boot: 1 })],
      ["phase as an array", record({ phase: ["build"] })],
      ["a phase that no updater has", record({ phase: "reboot" })],
      ["result as an object", record({ result: {} })],
      ["started as text", record({ started: "<b>soon</b>" })],
      ["started as an array", record({ started: [1] })],
    ])("a record that the updater did not write: %s", async (_, content) => {
      writeRecord(content);
      expectNotAnswering(await ask("hosted-office"));
    });

    it("a process file with no start time in it", async () => {
      writeFileSync(join(proc, String(PID), "stat"), "4242 (bash");
      writeRecord(record());
      expectNotAnswering(await ask("hosted-office"));
    });
  });

  // Where /proc hides the processes of other users (hidepid), a missing one
  // proves nothing. Only the time then ends "updating".
  it("counts an updater it cannot see as running, up to the time limit", async () => {
    rmSync(join(proc, "1"), { recursive: true });
    rmSync(join(proc, String(PID)), { recursive: true });
    writeRecord(record({ started: now() - UPDATE_SLOW_AFTER_SECONDS + 60 }));
    expectUpdating(await ask("hosted-office"), "install");
    writeRecord(record({ started: now() - UPDATE_SLOW_AFTER_SECONDS - 1 }));
    expectNotAnswering(await ask("hosted-office"));
    writeRecord(record({ started: undefined }));
    expectNotAnswering(await ask("hosted-office"));
    writeRecord(record({ pid: "4242" }));
    expectNotAnswering(await ask("hosted-office"));
  });

  it("changes its words when a running update takes long", async () => {
    writeRecord(record({ started: now() - UPDATE_SLOW_AFTER_SECONDS + 60 }));
    const usual = await ask("hosted-office");
    expectUpdating(usual, "install");
    expect(usual.text).toContain(words("update.screen.hint"));
    expect(usual.text).not.toContain(words("update.screen.slow"));
    writeRecord(record({ started: now() - UPDATE_SLOW_AFTER_SECONDS - 1 }));
    const long = await ask("hosted-office");
    expectUpdating(long, "install");
    expect(long.text).toContain(words("update.screen.slow"));
    expect(long.text).not.toContain(words("update.screen.hint"));
  });

  // First the line with the two times, then, from the moment the page says that
  // the update takes long, the offer itself. Only on the word of the updater
  // that runs: with an older one, a restart in the middle of its update can
  // break the office.
  describe("the offer to restart the server", () => {
    const NOTICE = UPDATE_RESTART_NOTICE_AFTER_SECONDS;
    const LONG = UPDATE_SLOW_AFTER_SECONDS;
    const offered = { started: now() - LONG - 60, restartSafe: true };
    const soon = { started: now() - NOTICE - 60, restartSafe: true };

    // The whole line, as the script leaves it but for the two times.
    const timed = (
      kind: "hosted" | "self-hosted",
      language: SupportedLanguageCode = "en",
    ) =>
      [
        words(
          kind === "hosted"
            ? "update.screen.restartHostedBy"
            : "update.screen.restartSelfHostedBy",
          language,
          { start: "[+0]", end: `[+${LONG}]` },
        ),
        words("officeDown.opens", language),
      ].join(language === "zh" ? "" : " ");

    it("names the start and the time to restart before the offer", async () => {
      writeRecord(record({ ...soon, started: now() - NOTICE + 60 }));
      for (const kind of ["hosted", "self-hosted"] as const) {
        const early = await ask(`${kind}-office`);
        expectUpdating(early, "install");
        expect(timedLine(early)).toBeNull();
      }
      for (const started of [now() - NOTICE - 5, now() - LONG + 60]) {
        writeRecord(record({ ...soon, started }));
        for (const kind of ["hosted", "self-hosted"] as const) {
          const answer = await ask(`${kind}-office`);
          expectUpdating(answer, "install");
          expect(timedLine(answer)).toEqual({
            started: String(started),
            text: timed(kind),
          });
        }
        // An app's visitors learn nothing about the office.
        expect((await ask("hosted-app")).html).not.toContain("data-started=");
      }
      const html = (await ask("hosted-office")).html;
      const [line] = html.match(HIDDEN_LINE) ?? [];
      expect(line).toContain('<a href="https://cloud.isomux.com">');
    });

    it("names the start of the update that runs, not of the other record", async () => {
      const [mine, other] = [now() - NOTICE - 300, now() - NOTICE - 60];
      const old = { started: other, restartSafe: true };
      const runs = record({ ...soon, started: mine });
      writeRecord(runs, 0);
      writeRecord(record(old), 1);
      expect(timedLine(await ask("hosted-office"))?.started).toBe(`${mine}`);
      writeRecord(record({ ...old, result: "ok" }), 0);
      writeRecord(runs, 1);
      expect(timedLine(await ask("hosted-office"))?.started).toBe(`${mine}`);
    });

    it("comes when the update takes long, with the way of each kind of office", async () => {
      writeRecord(record({ ...offered, started: now() - LONG + 60 }));
      expectUpdating(await ask("hosted-office"), "install");
      expectUpdating(await ask("self-hosted-office"), "install");
      const app = await ask("hosted-app");
      writeRecord(record(offered));
      const hosted = await ask("hosted-office");
      expectRestartOffer(hosted, "hosted");
      expect(/<main[^]*<a href="([^"]*)"/.exec(hosted.html)?.[1]).toBe(
        "https://cloud.isomux.com",
      );
      expectRestartOffer(await ask("self-hosted-office"), "self-hosted");
      expect(timedLine(hosted)).toBeNull();
      // An app's visitors learn nothing about the office.
      expect((await ask("hosted-app")).text).toBe(app.text);
    });

    it.each([
      ["no word", {}],
      ["false", { restartSafe: false }],
      ["a text", { restartSafe: "true" }],
      ["a number", { restartSafe: 1 }],
      ["null", { restartSafe: null }],
      ["an object", { restartSafe: { a: true } }],
      ["an array", { restartSafe: [true] }],
      ["true, and no start time", { restartSafe: true, started: undefined }],
    ])("does not come with %s", async (_, over) => {
      for (const { started } of [soon, offered]) {
        writeRecord(record({ started, ...over }));
        for (const kind of ["hosted", "self-hosted"] as const) {
          const answer = await ask(`${kind}-office`);
          expectUpdating(answer, "install");
          expect(timedLine(answer)).toBeNull();
        }
      }
    });

    it("comes from the record of the update that runs, not from the other one", async () => {
      const old = record({ started: offered.started });
      writeRecord(old, 0);
      writeRecord(record(offered), 1);
      expectUpdating(await ask("hosted-office"), "install");
      writeRecord(record({ ...offered, result: "failed" }), 0);
      writeRecord(old, 1);
      expectUpdating(await ask("hosted-office"), "install");
      writeRecord(record(offered), 1);
      expectRestartOffer(await ask("hosted-office"), "hosted");
    });

    it.each(["ca", "es", "zh"] as const)("speaks %s", async (language) => {
      writeRecord(record(offered));
      const headers = { "Accept-Language": language };
      for (const kind of ["hosted", "self-hosted"] as const)
        expectRestartOffer(
          await ask(`${kind}-office`, { headers }),
          kind,
          language,
        );
      writeRecord(record(soon));
      for (const kind of ["hosted", "self-hosted"] as const)
        expect(timedLine(await ask(`${kind}-office`, { headers }))?.text).toBe(
          timed(kind, language),
        );
    });
  });

  it("counts the time by the server's clock, as the office's own screen writes it", async () => {
    for (const ago of [0, 83, 3723]) {
      writeRecord(record({ started: now() - ago }));
      const elapsed = elapsedOf(await ask("hosted-office"));
      if (!elapsed) throw new Error(`no time for ${ago} s`);
      expect(elapsed.seconds).toBeGreaterThanOrEqual(ago);
      expect(elapsed.seconds).toBeLessThan(ago + 5);
      expect(elapsed.label).toBe(elapsedClock(elapsed.seconds * 1000));
    }
    // A clock that stepped back.
    writeRecord(record({ started: now() + 600 }));
    expect(elapsedOf(await ask("hosted-office"))).toEqual({
      seconds: 0,
      label: "0:00",
    });
    // An updater before v2026.11.5.2 writes no start.
    writeRecord(record({ started: undefined }));
    const none = await ask("hosted-office");
    expectUpdating(none, "install");
    expect(elapsedOf(none)).toBeNull();
    expect(none.text).not.toMatch(/\d:\d\d/);
  });

  // Anyone can open the page, and Caddy's templates escape nothing.
  it("shows nothing of the record or the request", async () => {
    const bad = "<script>LEAK</script>";
    const headers = {
      "Accept-Language": `en,${bad}`,
      "User-Agent": bad,
      Referer: `http://hosted-office/${bad}`,
      Cookie: `a=${bad}`,
    };
    writeRecord(
      record({ attempt: bad, target: bad, message: bad, phases: [[bad, 1]] }),
    );
    const updating = await ask("hosted-office", {
      path: "/i/LEAK?code=LEAK",
      headers,
    });
    expectUpdating(updating, "install");
    expect(updating.html).not.toContain("LEAK");
    expect(updating.html).not.toContain(dir);
    writeRecord(
      record({
        result: "failed",
        phase: bad,
        pid: bad,
        pidStart: bad,
        boot: bad,
        started: bad,
        message: bad,
      }),
    );
    const down = await ask("hosted-office", { path: "/i/LEAK", headers });
    expectNotAnswering(down);
    expect(down.html).not.toContain("LEAK");
    expect(down.html).not.toContain(dir);
  });

  it.each([
    "en-US,en;q=0.9,ca;q=0.8",
    "ca-ES,ca;q=0.9,en;q=0.8",
    "es-419,es;q=0.9",
    "zh-CN,zh;q=0.9,en;q=0.8",
    "ZH-tw",
    // The first language there is wins, not the first in the list.
    "fr-FR,fr;q=0.9,es;q=0.8,en;q=0.7",
    // "est" is Estonian, not Spanish.
    "est,ca;q=0.5",
    "de-DE,de;q=0.9",
    "*",
    "",
  ])("speaks the language the office would choose: %s", async (header) => {
    const language = languageFromAcceptLanguage(header);
    const headers = { "Accept-Language": header };
    const down = await ask("hosted-office", { headers });
    expect(/<html[^>]* lang="([^"]*)"/.exec(down.html)?.[1]).toBe(language);
    expect(down.text).toContain(words("officeDown.title", language));
    expect(down.text).toContain(words("officeDown.hosted", language));
    writeRecord(record());
    const updating = await ask("hosted-office", { headers });
    expect(updating.text).toContain(words("update.screen.title", language));
    expect(updating.text).toContain(words("update.screen.noRestart", language));
    const app = await ask("hosted-app", { headers });
    expect(app.text).toContain(words("officeDown.app.title", language));
  });

  it("is only for a browser that asks for a page: the rest reads the bare 502", async () => {
    const bare = {
      "an API call": { headers: { Accept: "application/json" } },
      "a program": { headers: { Accept: "*/*" } },
      "a form post": { method: "POST" },
      "the health check": { path: "/readyz" },
      "a WebSocket": {
        headers: {
          Accept: "*/*",
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==",
        },
      },
    };
    for (const [name, init] of Object.entries(bare)) {
      const answer = await ask("hosted-office", init);
      expect({
        name,
        status: answer.status,
        marker: answer.headers.get("x-isomux-page"),
        body: answer.html,
      }).toEqual({ name, status: 502, marker: null, body: "" });
    }
    // The same requests' browser form does get it.
    expectPage(await ask("hosted-office", { path: "/room/x" }));
    const head = await ask("hosted-office", { method: "HEAD" });
    expect(head.status).toBe(502);
    expect(head.headers.get("x-isomux-page")).toBe("down");
  });

  it("leaves what the office itself answers alone", async () => {
    for (const status of [200, 404, 502, 503, 504]) {
      const answer = await ask("live", { path: `/${status}` });
      expect({
        status: answer.status,
        body: answer.html,
        marker: answer.headers.get("x-isomux-page"),
      }).toEqual({
        status,
        body: `the office's own ${status}`,
        marker: null,
      });
    }
  });

  it("without the page file, the answer is the bare 502", async () => {
    expectPage(await ask("hosted-office"));
    renameSync(page, `${page}.away`);
    try {
      const answer = await ask("hosted-office");
      expect({
        status: answer.status,
        marker: answer.headers.get("x-isomux-page"),
        body: answer.html,
      }).toEqual({ status: 502, marker: null, body: "" });
    } finally {
      renameSync(`${page}.away`, page);
    }
  });

  it("is one file: it loads nothing, tells no other site its address, and runs its own script", async () => {
    writeRecord(record());
    const pages = [
      await ask("hosted-office"),
      await ask("hosted-app"),
      await ask("self-hosted-office"),
    ];
    rmSync(records[1]);
    pages.push(await ask("hosted-office"), await ask("self-hosted-office"));
    expect(OFFICE_DOWN_SCRIPT).not.toBe("");
    for (const { html } of pages) {
      const csp =
        /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/i.exec(
          html,
        )?.[1];
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("connect-src 'self'");
      expect(html).toMatch(/<meta name="referrer" content="no-referrer"/i);
      expect(html).toMatch(/<meta name="viewport"/i);
      expect(html).toContain(OFFICE_DOWN_SCRIPT);
      // With no script, the browser asks again by itself.
      expect(html).toMatch(/<noscript>\s*<meta http-equiv="refresh"/i);
      expect(html).not.toMatch(/\bsrc=|<link\b|@import|url\(/i);
      for (const [, href] of html.matchAll(/\bhref="([^"]*)"/g))
        expect(new URL(href, "http://page").host).toBe("cloud.isomux.com");
    }
  });
});

describe("the page file", () => {
  it("reads the records of a container and of a server, and the real /proc", () => {
    const built = officeDownPage();
    expect(built).not.toBe("");
    expect(built).toBe(
      officeDownPage({
        records: [
          `${CONTAINER_PROGRESS_DIR}/progress.json`,
          `${PUBLIC_PROGRESS_DIR}/progress.json`,
        ],
        proc: "/proc",
      }),
    );
  });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));
