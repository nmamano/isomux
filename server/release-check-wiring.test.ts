// checkForReleaseNow through startUpdateChecker (task 24605cc1): each mode's
// check goes through the gate, and the status and the time of the check reach
// the tabs in one update_status. The checker keeps its state and its timers
// for the life of the process, so each case is a child process, with a fake
// fetch: zero network.

import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const RESET_S = 2_000_000_000;

// `BREAK`: "limit:<part of a URL>" or "error:<part of a URL>".
const CHILD = `
const [kind, part] = (process.env.PROBE_BREAK ?? ":").split(":");
const urls = [];
globalThis.fetch = async (input) => {
  const url = String(input);
  urls.push(url);
  if (kind && url.includes(part))
    return kind === "limit"
      ? new Response("{}", { status: 403, headers: {
          "x-ratelimit-remaining": "0", "x-ratelimit-reset": "${RESET_S}" } })
      : new Response("{}", { status: 500 });
  const release = { tag_name: "v2099.1.1", published_at: null, html_url: null };
  if (url.endsWith("/releases/latest")) return Response.json(release);
  if (url.includes("/releases?")) return Response.json([release]);
  if (url.includes("/compare/")) return Response.json({ ahead_by: 3, behind_by: 0 });
  throw new Error("unexpected url " + url);
};
const m = await import(${JSON.stringify(join(ROOT, "server/update-checker.ts"))});
m.startUpdateChecker();
const frames = [];
m.onUpdateChange((s) => frames.push(s));
const from = Date.now();
const result = await m.checkForReleaseNow();
const to = Date.now();
console.log("PROBE " + JSON.stringify({
  result, frames, from, to, urls, status: m.getUpdateStatus() }));
process.exit(0);
`;

interface Probe {
  result: { ok: boolean; code?: string; checkedAt?: number; retryAt?: number };
  frames: { checkedAt?: number; latest: { tag: string } | null }[];
  status: {
    mode: string;
    checkedAt?: number;
    checksOff?: true;
    latest: { tag: string } | null;
  };
  from: number;
  to: number;
  urls: string[];
}

let dir = "";
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "release-check-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HOST = "REPO_URL=https://github.com/example/fork.git\n";

// conf null: no update.conf, a source checkout.
async function probe(conf: string | null, broken = ""): Promise<Probe> {
  const path = join(dir, `${crypto.randomUUID()}.conf`);
  if (conf !== null) writeFileSync(path, conf);
  const proc = Bun.spawn([process.execPath, "-e", CHILD], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      ISOMUX_HOME: join(dir, "state"),
      ISOMUX_UPDATE_CONF: path,
      PROBE_BREAK: broken,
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
  return JSON.parse(line.slice(6)) as Probe;
}

it.each([
  ["release", HOST],
  ["commit", null],
] as const)(
  "%s mode: the new release and the time of the check go out in one update",
  async (mode, conf) => {
    const p = await probe(conf);
    expect(p.result).toEqual({ ok: true, checkedAt: p.status.checkedAt! });
    expect(p.status.mode).toBe(mode);
    expect(p.status.checkedAt).toBeGreaterThanOrEqual(p.from);
    expect(p.status.checkedAt).toBeLessThanOrEqual(p.to);
    expect(p.status.latest?.tag).toBe("v2099.1.1");
    expect(p.status.checksOff).toBeUndefined();
    expect(p.frames.length).toBe(1);
    expect(p.frames[0]).toEqual(p.status);
  },
);

// The gate learns of GitHub's limit from the response, so a call that goes
// around it reads as a plain failure (and is not counted).
it.each([
  ["release", "/releases/latest", HOST],
  ["release", "/releases?", HOST],
  ["commit", "/releases/latest", null],
  ["commit", "/compare/", null],
] as const)(
  "%s mode: the GitHub call to %s goes through the gate",
  async (_mode, part, conf) => {
    const p = await probe(conf, `limit:${part}`);
    expect(p.urls.at(-1)).toContain(part);
    expect(p.result).toEqual({
      ok: false,
      code: "check_limit",
      retryAt: RESET_S * 1000,
    });
    expect(p.frames.length).toBe(0);
  },
);

it("a check that fails halfway keeps the status, with no time", async () => {
  const p = await probe(HOST, "error:/releases?");
  expect(p.urls.length).toBe(2);
  expect(p.result).toEqual({ ok: false, code: "check_failed" });
  expect(p.status.checkedAt).toBeUndefined();
  expect(p.status.latest).toBeNull();
  expect(p.frames.length).toBe(0);
});

it.each([
  [
    "a repository that is not on GitHub",
    "REPO_URL=https://git.example.com/a/b\n",
  ],
  ["a damaged update.conf", "not a key value line\n"],
])(
  "%s: checks are off, the status says so, and no call goes out",
  async (_n, conf) => {
    const p = await probe(conf);
    expect(p.result).toEqual({ ok: false, code: "check_off" });
    expect(p.status.checksOff).toBe(true);
    expect(p.urls).toEqual([]);
  },
);
