// Ubuntu asks for a restart of the whole server with a file (task b0cf7085).
// The office reads it at the start and each hour, on a Hosted office only,
// and puts serverRestartDue on update_status. The checker keeps its state and
// its timers for the life of the process, so each of its cases is a child
// process, with fake timers and a fake fetch: zero network, zero LLM.

import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { saveServerConfig } from "../persistence.ts";
import * as checker from "../update-checker.ts";
import { startTestServer, type TestServer } from "./harness.ts";

const ROOT = resolve(import.meta.dir, "../..");
const HOUR = 60 * 60 * 1000;

let dir = "";
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "server-restart-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Runs the steps of PROBE_STEPS and reports, after each one, the flag on the
// status and the frames that went out since the step before.
const CHILD = `
const { rmSync, writeFileSync } = await import("node:fs");
const flag = process.env.PROBE_FLAG;
let online = false;
globalThis.fetch = async (input) => {
  const url = String(input);
  if (!online) return new Response("{}", { status: 500 });
  const release = { tag_name: "v2099.1.1", published_at: null, html_url: null };
  if (url.endsWith("/releases/latest")) return Response.json(release);
  if (url.includes("/releases?")) return Response.json([release]);
  if (url.includes("/compare/")) return Response.json({ ahead_by: 3, behind_by: 0 });
  throw new Error("unexpected url " + url);
};
const hourly = [];
globalThis.setInterval = (fn, ms) => (ms === ${HOUR} && hourly.push(fn), 0);
globalThis.setTimeout = () => 0;
const m = await import(${JSON.stringify(join(ROOT, "server/update-checker.ts"))});
let hosted = false;
let frames = [];
m.onUpdateChange((s) => frames.push(s));
const act = {
  file: () => writeFileSync(flag, "*** System restart required ***\\n"),
  "no file": () => rmSync(flag),
  hosted: () => void (hosted = true),
  start: () => m.startUpdateChecker({ hosted: () => hosted, rebootRequiredPath: flag }),
  hour: () => { for (const fn of hourly) fn(); },
  "release check": async () => { online = true; await m.checkForReleaseNow(); online = false; },
};
const report = [];
for (const step of JSON.parse(process.env.PROBE_STEPS)) {
  await act[step]();
  report.push({ step, status: m.getUpdateStatus(), frames });
  frames = [];
}
console.log("PROBE " + JSON.stringify({ report, timers: hourly.length }));
process.exit(0);
`;

type Step = "file" | "no file" | "hosted" | "start" | "hour" | "release check";
type Status = {
  mode: string;
  checksOff?: true;
  latest: { tag: string } | null;
  serverRestartDue?: true;
};

const RELEASE = "REPO_URL=https://github.com/example/fork.git\n";
const CHECKS_OFF = "REPO_URL=https://git.example.com/a/b\n";

// conf null: no update.conf, a source checkout.
async function probe(conf: string | null, steps: Step[]) {
  const id = crypto.randomUUID();
  const path = join(dir, `${id}.conf`);
  if (conf !== null) writeFileSync(path, conf);
  const proc = Bun.spawn([process.execPath, "-e", CHILD], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      ISOMUX_HOME: join(dir, "state"),
      ISOMUX_UPDATE_CONF: path,
      PROBE_FLAG: join(dir, `${id}.reboot-required`),
      PROBE_STEPS: JSON.stringify(steps),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const line = out.split("\n").find((l) => l.startsWith("PROBE "));
  if (!line) throw new Error(`the child gave no result: ${err.slice(0, 2000)}`);
  const { report, timers } = JSON.parse(line.slice(6)) as {
    report: { step: Step; status: Status; frames: Status[] }[];
    timers: number;
  };
  // The fake timers hold the hourly work, so "hour" does something.
  expect(timers).toBeGreaterThan(0);
  return report;
}

// "due" or "-" for the status after each step, then one "due"/"-" per frame.
const shown = (s: Status) =>
  s.serverRestartDue === true
    ? "due"
    : "serverRestartDue" in s
      ? `wrong value ${s.serverRestartDue}`
      : "-";
const summary = (r: Awaited<ReturnType<typeof probe>>) =>
  r.map((x) => [x.step, shown(x.status), ...x.frames.map(shown)].join(" "));

it.each([
  ["a release office", RELEASE, "release", false],
  ["a source checkout", null, "commit", false],
  ["an office with release checks off", CHECKS_OFF, "release", true],
] as const)(
  "%s says at once that the server needs a restart, and only on a change",
  async (_name, conf, mode, checksOff) => {
    const r = await probe(conf, [
      "hosted",
      "file",
      "start",
      "hour",
      "no file",
      "hour",
      "hour",
      "file",
      "hour",
    ]);
    expect(summary(r)).toEqual([
      "hosted -",
      "file -",
      "start due due",
      "hour due",
      "no file due",
      "hour - -",
      "hour -",
      "file -",
      "hour due due",
    ]);
    // The first frame already has this office's mode: the open tabs never get
    // the empty source-checkout status the checker starts from.
    const first = r[2].frames[0];
    expect([first.mode, first.checksOff === true]).toEqual([mode, checksOff]);
  },
);

it("an office that is not Hosted never says it, until it becomes Hosted", async () => {
  const r = await probe(RELEASE, ["file", "start", "hour", "hosted", "hour"]);
  expect(summary(r)).toEqual([
    "file -",
    "start -",
    "hour -",
    "hosted -",
    "hour due due",
  ]);
});

it.each([
  ["release", RELEASE],
  ["commit", null],
] as const)("%s mode: a release check keeps the flag", async (mode, conf) => {
  const r = await probe(conf, ["hosted", "file", "start", "release check"]);
  const last = r[3];
  expect([last.status.mode, last.status.latest?.tag]).toEqual([
    mode,
    "v2099.1.1",
  ]);
  expect(summary([last])).toEqual(["release check due due"]);
});

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

it.each(["hosted", "self-hosted"] as const)(
  "a %s marker: the office tells the checker whether it is Hosted, also by its current address",
  async (installKind) => {
    let opts: checker.UpdateCheckerOptions | undefined;
    const spy = spyOn(checker, "startUpdateChecker").mockImplementation(
      (o = {}) => void (opts = o),
    );
    try {
      server = await startTestServer({
        startServer: { installKind, skipUpdateChecker: false },
      });
    } finally {
      spy.mockRestore();
    }
    const answers = [opts!.hosted?.()];
    // The first access save can come after boot.
    saveServerConfig({
      publicOrigin: "https://acme.isomux.app",
      externalAccess: true,
    });
    answers.push(opts!.hosted?.());
    expect(answers).toEqual([installKind === "hosted", true]);
    // Production reads Ubuntu's own file.
    expect(opts!.rebootRequiredPath).toBeUndefined();
  },
);
