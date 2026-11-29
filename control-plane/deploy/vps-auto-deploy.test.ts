// auto-deploy.sh, one tick at a time, against a local bare origin, a stub of
// GitHub's Build-runs API, a stub deploy.sh committed in the fixture repository
// and a stub of the check of what runs. Nothing here touches Docker, systemd or
// the network beyond loopback.
//
// The repositories are built once and copied for each test: the git setup costs
// more than a tick. A tick runs dozens of small processes and is slow on a
// loaded box, so a case runs only the ticks its behavior needs.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const VPS = path.join(import.meta.dir, "vps");
const SCRIPT = path.join(VPS, "auto-deploy.sh");
const UNITS = [
  "isomux-hosted-autodeploy.service",
  "isomux-hosted-autodeploy.timer",
];

const GIT_ENV = {
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

// The stubs run in every tick: they read files with builtins, not cat.
const STUB_DEPLOY = `#!/usr/bin/env bash
# The fixture's deploy.sh: records its call, and acts as the test says.
[[ -v ISOMUX_HOSTED_GITHUB_TOKEN ]] && echo deploy.sh >>"$STUB_DIR/token-seen"
held=free
flock -n "$ISOMUX_HOSTED_ROOT/deploy.lock" true || held=held
echo "$1 inherited=\${ISOMUX_HOSTED_LOCK_INHERITED:-} fd9=$(readlink /proc/$$/fd/9 2>/dev/null) lock=$held" >>"$STUB_DIR/deploy-calls"
code=0
[[ -f $STUB_DIR/deploy-exit ]] && code=$(<"$STUB_DIR/deploy-exit")
if [[ $code == 0 ]]; then
  mkdir -p "$ISOMUX_HOSTED_ROOT/releases/$1"
  ln -sfn "$ISOMUX_HOSTED_ROOT/releases/$1" "$ISOMUX_HOSTED_ROOT/current"
  echo "$1" >"$STUB_DIR/running"
fi
if [[ -f $STUB_DIR/running-after ]]; then echo "$(<"$STUB_DIR/running-after")" >"$STUB_DIR/running"; fi
exit "$code"
`;

const STUB_PROBE = `#!/usr/bin/env bash
[[ -v ISOMUX_HOSTED_GITHUB_TOKEN ]] && echo probe >>"$STUB_DIR/token-seen"
running=$(<"$STUB_DIR/running")
[[ $running != none ]] && echo "$running"
`;

const STUB_SYSTEMCTL = `#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/systemctl-calls"
fail=""
[[ -f $STUB_DIR/systemctl-fail ]] && fail=$(<"$STUB_DIR/systemctl-fail")
[[ $1 != "$fail" ]]
`;

interface RunJson {
  head_sha: string;
  run_number: number;
  status: string;
  conclusion: string | null;
}

interface Status {
  tick_at: string;
  deployed: string | null;
  result: string;
  phase: string;
  target: string | null;
  stopped: boolean;
  held: boolean;
  waiting: boolean;
  waiting_since: string | null;
  tick_error_since: string | null;
  units: string;
  last_attempt: {
    at: string | null;
    target: string | null;
    result: string | null;
  };
}

// The stub API: pages of runs, newest first, or a forced answer.
const api = {
  runs: [] as RunJson[],
  answer: null as null | {
    status: number;
    body: string;
    headers?: Record<string, string>;
  },
  requests: 0,
  // The authorization header of each request, null when there is none.
  auth: [] as (string | null)[],
};
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    api.requests++;
    api.auth.push(request.headers.get("authorization"));
    const url = new URL(request.url);
    if (
      url.pathname !== "/repos/owner/repo/actions/workflows/build.yml/runs" ||
      url.searchParams.get("branch") !== "main" ||
      url.searchParams.get("event") !== "push"
    ) {
      return new Response("unexpected", { status: 404 });
    }
    if (api.answer) {
      return new Response(api.answer.body, {
        status: api.answer.status,
        headers: api.answer.headers,
      });
    }
    const per = Number(url.searchParams.get("per_page"));
    const page = Number(url.searchParams.get("page"));
    return Response.json({
      workflow_runs: api.runs.slice((page - 1) * per, page * per),
    });
  },
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  }).trim();
}

// Built once: a bare origin whose main is the deployed commit, a work clone
// to commit from, and the decider's clone.
let template: string;
let deployed: string;
beforeAll(() => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), "auto-deploy-template-"));
  const origin = path.join(template, "origin.git");
  const work = path.join(template, "work");
  git(template, "init", "-q", "--bare", "-b", "main", origin);
  git(template, "init", "-q", "-b", "main", work);
  const files: Record<string, string> = {
    "README.md": "fixture\n",
    "control-plane/store.ts": "export {};\n",
    "control-plane/deploy/vps/compose.yaml": "services: {}\n",
    "control-plane/deploy/vps/deploy.sh": STUB_DEPLOY,
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), content);
  }
  fs.chmodSync(path.join(work, "control-plane/deploy/vps/deploy.sh"), 0o755);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "deployed");
  // Relative, so a copy of the template points at its own origin.
  git(work, "remote", "add", "origin", "../origin.git");
  git(work, "push", "-q", "origin", "HEAD:main");
  git(
    template,
    "clone",
    "-q",
    "-b",
    "main",
    origin,
    path.join(template, "src"),
  );
  git(
    path.join(template, "src"),
    "remote",
    "set-url",
    "origin",
    "../origin.git",
  );
  deployed = git(work, "rev-parse", "HEAD");
});

afterAll(() => {
  void server.stop(true);
  fs.rmSync(template, { recursive: true, force: true });
});

let dir: string;
let work: string;
let src: string;
let root: string;
let envDir: string;
let stub: string;
let units: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-deploy-test-"));
  execFileSync("cp", ["-a", `${template}/.`, dir]);
  work = path.join(dir, "work");
  src = path.join(dir, "src");
  root = path.join(dir, "root");
  envDir = path.join(dir, "env");
  stub = path.join(dir, "stub");
  units = path.join(dir, "units");
  for (const d of [root, stub, units]) fs.mkdirSync(d);
  fs.mkdirSync(path.join(envDir, "generated"), {
    recursive: true,
    mode: 0o700,
  });
  fs.chmodSync(envDir, 0o700);
  fs.writeFileSync(path.join(envDir, "generated", "installed"), "");
  fs.writeFileSync(
    path.join(envDir, "auto-deploy.env"),
    `ISOMUX_HOSTED_SRC=${src}\nISOMUX_HOSTED_GITHUB_REPO=owner/repo\n`,
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(root, "release.env"),
    "ISOMUX_HOSTED_PROJECT=fixture\n",
  );
  fs.writeFileSync(path.join(stub, "probe"), STUB_PROBE, { mode: 0o755 });
  fs.writeFileSync(path.join(stub, "systemctl"), STUB_SYSTEMCTL, {
    mode: 0o755,
  });
  deployAt(deployed);
  api.runs = [];
  api.answer = null;
  api.requests = 0;
  api.auth = [];
  log = "";
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Commit the given files (null deletes) in the work clone and push main. */
function commit(files: Record<string, string | null>): string {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(work, file);
    if (content === null) fs.rmSync(full);
    else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "change");
  git(work, "push", "-q", "origin", "HEAD:main");
  return git(work, "rev-parse", "HEAD");
}

const change = (n = 1) =>
  commit({ "control-plane/store.ts": `export const a = ${n};\n` });

function green(sha: string, run_number = 1): RunJson {
  return {
    head_sha: sha,
    run_number,
    status: "completed",
    conclusion: "success",
  };
}

function deployAt(commit: string) {
  fs.mkdirSync(path.join(root, "releases", commit), { recursive: true });
  fs.rmSync(path.join(root, "current"), { force: true });
  fs.symlinkSync(
    path.join(root, "releases", commit),
    path.join(root, "current"),
  );
  fs.writeFileSync(path.join(stub, "running"), `${commit}\n`);
}

/** What the last tick wrote to stdout and stderr. */
let log = "";

async function tick(
  options: {
    script?: string;
    probe?: boolean;
    // The runtime for build-runs.ts; null runs it through docker.
    bun?: string | null;
    // A directory put first on PATH.
    pathFirst?: string;
  } = {},
): Promise<Status> {
  const basePath = process.env.PATH ?? "/usr/bin:/bin";
  const bun = options.bun === undefined ? process.execPath : options.bun;
  const proc = Bun.spawn(["bash", options.script ?? SCRIPT], {
    env: {
      PATH: options.pathFirst ? `${options.pathFirst}:${basePath}` : basePath,
      ...GIT_ENV,
      STUB_DIR: stub,
      ISOMUX_HOSTED_ENV_DIR: envDir,
      ISOMUX_HOSTED_ROOT: root,
      ISOMUX_HOSTED_GITHUB_API: `http://127.0.0.1:${server.port}`,
      ...(bun === null ? {} : { ISOMUX_HOSTED_BUN: bun }),
      ...(options.probe === false
        ? {}
        : { ISOMUX_HOSTED_PROBE: path.join(stub, "probe") }),
      ISOMUX_HOSTED_UNIT_DIR: units,
      ISOMUX_HOSTED_SYSTEMCTL: path.join(stub, "systemctl"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  log = out + err;
  expect(code).toBe(0);
  return JSON.parse(
    fs.readFileSync(path.join(root, "auto-deploy", "status.json"), "utf8"),
  ) as Status;
}

function lines(file: string): string[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").trim().split("\n")
    : [];
}
const deployCalls = () => lines(path.join(stub, "deploy-calls"));
const failedList = () => lines(path.join(root, "auto-deploy", "failed"));
const systemctlCalls = () => lines(path.join(stub, "systemctl-calls"));

describe("which commits deploy", () => {
  test("a change outside the Hosted inputs deploys nothing and asks no API", async () => {
    commit({
      "README.md": "changed\n",
      "server/index.ts": "x\n",
      "deploy/other.sh": "x\n",
    });
    expect(await tick()).toMatchObject({
      result: "up_to_date",
      deployed,
      waiting: false,
    });
    expect(api.requests).toBe(0);
    expect(deployCalls()).toEqual([]);
  });

  test.each<[string, Record<string, string | null>]>([
    ["a web file", { "control-plane/web/app/page.tsx": "x\n" }],
    ["a test file", { "control-plane/store.test.ts": "x\n" }],
    ["the installer", { "deploy/install.sh": "x\n" }],
    ["the root .dockerignore", { ".dockerignore": "*\n" }],
    ["a deleted file", { "control-plane/store.ts": null }],
  ])("%s is a Hosted input", async (_what, files) => {
    const t = commit(files);
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: t });
  });

  test("a rename into control-plane and one out of it are both inputs", async () => {
    commit({ "docs/moved.md": "x\n" });
    const docs = git(work, "rev-parse", "HEAD");
    git(work, "mv", "docs/moved.md", "control-plane/moved.md");
    git(work, "commit", "-q", "-m", "in");
    const into = git(work, "rev-parse", "HEAD");
    git(work, "mv", "control-plane/moved.md", "docs/moved.md");
    git(work, "commit", "-q", "-m", "out");
    git(work, "push", "-q", "origin", "HEAD:main");
    const out = git(work, "rev-parse", "HEAD");
    // Deployed at the commit after the move in: only the move out is left.
    deployAt(into);
    api.runs = [green(out)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: out });
    // Deployed before it: only the move in.
    deployAt(docs);
    git(work, "reset", "-q", "--hard", into);
    git(work, "push", "-q", "-f", "origin", "HEAD:main");
    api.runs = [green(into)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: into });
  });

  test("an input change waits for a green Build", async () => {
    const t = change();
    api.runs = [
      { head_sha: t, run_number: 1, status: "in_progress", conclusion: null },
    ];
    const status = await tick();
    expect(status).toMatchObject({
      result: "waiting",
      waiting: true,
      deployed,
    });
    expect(status.waiting_since).not.toBeNull();
    expect(deployCalls()).toEqual([]);
  });

  test("a green input change deploys with T's deploy.sh under the held lock", async () => {
    const t = change();
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({
      result: "deployed",
      deployed: t,
      target: t,
      waiting: false,
      waiting_since: null,
      last_attempt: { target: t, result: "deployed" },
    });
    const lock = fs.realpathSync(path.join(root, "deploy.lock"));
    expect(deployCalls()).toEqual([`${t} inherited=1 fd9=${lock} lock=held`]);
    expect(git(src, "rev-parse", "HEAD")).toBe(t);
  });

  test("the newest green commit in main's ancestry wins, not the newest run", async () => {
    const older = change(1);
    const newer = change(2);
    // The older commit's run is listed first, as a rerun would put it.
    api.runs = [green(older, 9), { ...green(newer, 8), conclusion: "failure" }];
    // The newer commit's input change still waits.
    expect(await tick()).toMatchObject({
      result: "deployed",
      deployed: older,
      waiting: true,
    });
  });

  test("a sha's newest run decides: a red rerun is red, a green rerun is green", async () => {
    const t = change();
    api.runs = [{ ...green(t, 11), conclusion: "failure" }, green(t, 10)];
    expect(await tick()).toMatchObject({ result: "waiting", deployed });
    api.runs = [green(t, 12), { ...green(t, 11), conclusion: "failure" }];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: t });
  });

  test("a green commit with no input change since the deployed one waits for the next", async () => {
    const docs = commit({ "README.md": "x\n" });
    change();
    api.runs = [green(docs)];
    expect(await tick()).toMatchObject({ result: "waiting", deployed });
    expect(deployCalls()).toEqual([]);
  });

  const other = (n: number) =>
    green(n.toString(16).padStart(40, "0"), 1000 - n);

  test("runs are read page by page", async () => {
    const t = change();
    api.runs = [...Array.from({ length: 100 }, (_, n) => other(n)), green(t)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: t });
    expect(api.requests).toBe(2);
  });

  test("a candidate beyond three pages is not green", async () => {
    const t = change();
    api.runs = [...Array.from({ length: 300 }, (_, n) => other(n)), green(t)];
    expect(await tick()).toMatchObject({ result: "waiting", deployed });
    expect(api.requests).toBe(3);
  });

  test("a commit that changes compose.yaml is left for a manual deploy", async () => {
    const t = commit({
      "control-plane/deploy/vps/compose.yaml": "services: {a: {}}\n",
    });
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({
      result: "manual_deploy_needed",
      target: t,
      waiting: true,
    });
    expect(deployCalls()).toEqual([]);
  });

  // Task 8e6cd05d: the check read `git diff --name-only | grep -qx` under
  // pipefail. With compose.yaml early in a long list, grep stopped at it, git
  // died of SIGPIPE, and the commit deployed.
  test("a compose.yaml change early in a long diff is still left for a manual deploy", async () => {
    const files: Record<string, string> = {
      "control-plane/deploy/vps/compose.yaml": "services: {a: {}}\n",
    };
    for (let n = 0; n < 2000; n++)
      files[`zz/${"long-name-".repeat(6)}${n}.txt`] = "x\n";
    const t = commit(files);
    const names = git(work, "diff", "--name-only", deployed, t);
    // The diff the script reads: compose.yaml in the first pipe read, and
    // more than a pipe buffer after it.
    expect({
      composeAt: names.indexOf("control-plane/deploy/vps/compose.yaml"),
      overPipeBuffer: names.length > 128 * 1024,
    }).toEqual({ composeAt: 0, overPipeBuffer: true });
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({
      result: "manual_deploy_needed",
      target: t,
    });
    expect(deployCalls()).toEqual([]);
  });

  test("a deployed commit that is not on main deploys nothing", async () => {
    const side = git(
      work,
      "commit-tree",
      "-p",
      deployed,
      "-m",
      "side",
      `${deployed}^{tree}`,
    );
    git(work, "push", "-q", "origin", `${side}:refs/heads/side`);
    git(src, "fetch", "-q", "origin", "side");
    deployAt(side);
    change();
    expect(await tick()).toMatchObject({ result: "diverged", deployed: side });
    expect(api.requests).toBe(0);
  });
});

describe("the API quota", () => {
  // Fixture values in a real token's alphabet.
  const TOKEN = "github_pat_fixture0TOKEN_value9";

  function setToken(value: string) {
    fs.appendFileSync(
      path.join(envDir, "auto-deploy.env"),
      `ISOMUX_HOSTED_GITHUB_TOKEN=${value}\n`,
    );
  }

  // Runs build-runs.ts with the real runtime, and records its arguments.
  function bunWrapper(): string {
    const file = path.join(stub, "bun");
    fs.writeFileSync(
      file,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >>"$STUB_DIR/bun-argv"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    return file;
  }

  test("a token from the env file goes to the API, and to no other command", async () => {
    setToken(TOKEN);
    const t = change();
    api.runs = [green(t)];
    expect(await tick({ bun: bunWrapper() })).toMatchObject({
      result: "deployed",
      deployed: t,
    });
    // The tick ran deploy.sh and the check of what runs.
    expect(deployCalls()).toHaveLength(1);
    expect(api.requests).toBeGreaterThan(0);
    expect(api.auth.every((h) => h === `Bearer ${TOKEN}`)).toBe(true);
    expect(lines(path.join(stub, "bun-argv")).length).toBeGreaterThan(0);
    expect(
      lines(path.join(stub, "bun-argv")).some((a) => a.includes(TOKEN)),
    ).toBe(false);
    expect(lines(path.join(stub, "token-seen"))).toEqual([]);
    expect(log.includes(TOKEN)).toBe(false);
  });

  test.each<[string, string | null]>([
    ["no token", null],
    ["an empty token", ""],
  ])("with %s, the API gets no authorization", async (_what, value) => {
    if (value !== null) setToken(value);
    const t = change();
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: t });
    expect(api.requests).toBeGreaterThan(0);
    expect(api.auth.every((h) => h === null)).toBe(true);
  });

  test("a token value outside a token's alphabet refuses, and the log does not show it", async () => {
    const bad = "github_pat_fixture;value";
    setToken(bad);
    api.runs = [green(change())];
    expect(await tick()).toMatchObject({ result: "error", phase: "config" });
    expect(api.requests).toBe(0);
    expect(deployCalls()).toEqual([]);
    // The key name is the protocol value that tells the operator what to fix.
    expect(log.includes("ISOMUX_HOSTED_GITHUB_TOKEN")).toBe(true);
    expect(log.includes(bad)).toBe(false);
  });

  test("in the provisioner image, the token reaches the container through the environment, not the command line", async () => {
    setToken(TOKEN);
    change();
    fs.appendFileSync(
      path.join(root, "release.env"),
      "ISOMUX_PROVISIONER_IMAGE=fixture-image\n",
    );
    // A docker that records its arguments and builds the container's
    // environment as `docker run -e` does: NAME=value as given, a bare NAME
    // from docker's own environment when it has that variable.
    const bin = path.join(stub, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "docker"),
      `#!/usr/bin/env bash
printf '%s\\n' "$@" >>"$STUB_DIR/docker-argv"
while (($#)); do
  if [[ $1 == -e ]]; then
    if [[ $2 == *=* ]]; then echo "$2" >>"$STUB_DIR/container-env"
    elif [[ -v $2 ]]; then echo "$2=\${!2}" >>"$STUB_DIR/container-env"; fi
    shift
  fi
  shift
done
echo none
`,
      { mode: 0o755 },
    );
    expect(await tick({ bun: null, pathFirst: bin })).toMatchObject({
      result: "waiting",
    });
    expect(lines(path.join(stub, "docker-argv")).length).toBeGreaterThan(0);
    expect(
      lines(path.join(stub, "docker-argv")).some((a) => a.includes(TOKEN)),
    ).toBe(false);
    expect(lines(path.join(stub, "container-env"))).toContain(
      `ISOMUX_HOSTED_GITHUB_TOKEN=${TOKEN}`,
    );
  });

  const other = (n: number) =>
    green(n.toString(16).padStart(40, "0"), 1000 - n);
  const many = () => Array.from({ length: 300 }, (_, n) => other(n));

  test("a waiting tick reads one page when the deployed commit's green run is on it", async () => {
    const t = change();
    api.runs = [
      {
        head_sha: t,
        run_number: 2000,
        status: "in_progress",
        conclusion: null,
      },
      green(deployed, 1999),
      ...many(),
    ];
    expect(await tick()).toMatchObject({ result: "waiting", deployed });
    expect(api.requests).toBe(1);
    expect(deployCalls()).toEqual([]);
  });

  test("a green candidate on the first page ends the read", async () => {
    const t = change();
    api.runs = [green(t, 2000), ...many()];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: t });
    expect(api.requests).toBe(1);
  });

  test("the deployed commit's run listed first does not hide a newer green commit", async () => {
    const older = change(1);
    change(2);
    // As a rerun of the deployed commit would list it.
    api.runs = [green(deployed, 9), green(older, 8)];
    expect(await tick()).toMatchObject({
      result: "deployed",
      deployed: older,
      waiting: true,
    });
  });

  // GitHub's answer when the quota is used up: 403 or 429, no requests left,
  // and the epoch second it refills.
  test.each([403, 429])(
    "a %i with no requests left is a tick error that names when the quota refills",
    async (status) => {
      change();
      const reset = Math.floor(Date.now() / 1000) + 900;
      api.answer = {
        status,
        body: '{"message":"API rate limit exceeded"}',
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      };
      const tickStatus = await tick();
      expect(tickStatus).toMatchObject({ result: "tick_error", phase: "api" });
      expect(tickStatus.tick_error_since).not.toBeNull();
      expect(deployCalls()).toEqual([]);
      expect(failedList()).toEqual([]);
      // The FAIL line carries the reset time, to the second, in UTC.
      const fail = log.split("\n").filter((l) => / FAIL /.test(l));
      expect(fail).toHaveLength(1);
      const times = fail[0]
        .split(" FAIL ")[1]
        .match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g);
      expect(times).not.toBeNull();
      expect(times!.map((at) => Date.parse(at))).toContain(reset * 1000);
    },
  );

  test.each<[string, Record<string, string>]>([
    [
      "requests left",
      { "x-ratelimit-remaining": "5", "x-ratelimit-reset": "1900000000" },
    ],
    [
      "a reset that is not a time",
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "soon" },
    ],
    ["no quota headers", {}],
  ])(
    "a 403 with %s is a tick error that names no reset time",
    async (_what, headers) => {
      change();
      api.answer = { status: 403, body: "{}", headers };
      expect(await tick()).toMatchObject({
        result: "tick_error",
        phase: "api",
      });
      const fail = log.split("\n").filter((l) => / FAIL /.test(l));
      expect(fail).toHaveLength(1);
      expect(/\d{4}-\d\d-\d\dT/.test(fail[0].split(" FAIL ")[1])).toBe(false);
    },
  );
});

describe("fail closed", () => {
  // A refused status carries a usable body, so only the status refuses it.
  const runs = '{"workflow_runs":[]}';
  test.each<[string, { status: number; body: string }]>([
    ["a 500", { status: 500, body: runs }],
    ["a rate limit", { status: 403, body: runs }],
    ["an answer that is not JSON", { status: 200, body: "not json" }],
    [
      "a run without its fields",
      { status: 200, body: '{"workflow_runs":[{"head_sha":"zz"}]}' },
    ],
    ["an answer without runs", { status: 200, body: '{"runs":[]}' }],
  ])(
    "an API answer it cannot use (%s) is a tick error that marks no commit",
    async (_what, answer) => {
      change();
      api.answer = answer;
      const status = await tick();
      expect(status).toMatchObject({ result: "tick_error", phase: "api" });
      expect(status.tick_error_since).not.toBeNull();
      expect(deployCalls()).toEqual([]);
      expect(failedList()).toEqual([]);
    },
  );

  test("a tick error keeps its start, and clears on the next run that reads the API", async () => {
    const t = change();
    api.answer = { status: 500, body: "{}" };
    // An earlier tick failed. An old stamp shows a rewrite, which a stamp
    // from the same second would hide.
    const since = "2001-01-01T00:00:00Z";
    fs.mkdirSync(path.join(root, "auto-deploy"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "auto-deploy", "tick-error-since"),
      `${since}\n`,
    );
    expect(await tick()).toMatchObject({
      result: "tick_error",
      tick_error_since: since,
    });
    api.answer = null;
    api.runs = [green(t)];
    expect(await tick()).toMatchObject({
      result: "deployed",
      tick_error_since: null,
    });
  });

  test("a failed fetch is a tick error", async () => {
    change();
    git(src, "remote", "set-url", "origin", path.join(dir, "missing.git"));
    expect(await tick()).toMatchObject({
      result: "tick_error",
      phase: "fetch",
    });
  });

  test("a clone with local changes is not deployed from", async () => {
    api.runs = [green(change())];
    fs.writeFileSync(path.join(src, "README.md"), "local edit\n");
    expect(await tick()).toMatchObject({
      result: "tick_error",
      phase: "clone",
    });
    expect(deployCalls()).toEqual([]);
  });

  test("an install that --prepare left deploys nothing", async () => {
    api.runs = [green(change())];
    fs.writeFileSync(path.join(envDir, "generated", "prepared"), "");
    expect(await tick()).toMatchObject({
      result: "refused",
      phase: "install",
    });
    expect(deployCalls()).toEqual([]);
  });

  test("a held lock deploys nothing and leaves the units alone", async () => {
    api.runs = [green(change())];
    for (const name of UNITS) fs.writeFileSync(path.join(units, name), "old\n");
    // One process holds the lock and says so; killing it frees the lock.
    const holder = Bun.spawn(
      [
        "bash",
        "-c",
        'exec 9>"$0"; flock 9; echo ready; exec sleep 30',
        path.join(root, "deploy.lock"),
      ],
      { stdout: "pipe" },
    );
    const ready = await holder.stdout.getReader().read();
    expect(new TextDecoder().decode(ready.value)).toBe("ready\n");
    try {
      expect(await tick()).toMatchObject({
        result: "locked",
        units: "unchecked",
      });
    } finally {
      holder.kill();
      await holder.exited;
    }
    expect(deployCalls()).toEqual([]);
    for (const name of UNITS) {
      expect(fs.readFileSync(path.join(units, name), "utf8")).toBe("old\n");
    }
  });

  test("a config file that is not private refuses", async () => {
    fs.chmodSync(path.join(envDir, "auto-deploy.env"), 0o644);
    expect(await tick()).toMatchObject({ result: "error", phase: "config" });
    expect(deployCalls()).toEqual([]);
  });
});

describe("a failed deploy", () => {
  test("a rollback marks the commit failed, and it is never tried again", async () => {
    const t = change();
    api.runs = [green(t)];
    fs.writeFileSync(path.join(stub, "deploy-exit"), "5");
    expect(await tick()).toMatchObject({
      result: "rolled_back",
      deployed,
      target: t,
      stopped: false,
      last_attempt: { target: t, result: "rolled_back" },
    });
    expect(failedList()).toEqual([t]);
    // The attempt stays in the status after a run that does not deploy.
    expect(await tick()).toMatchObject({
      result: "failed_target",
      target: t,
      last_attempt: { target: t, result: "rolled_back" },
    });
    expect(deployCalls()).toHaveLength(1);
  });

  test("a newer green commit deploys after a failed one", async () => {
    const t = change(1);
    const next = change(2);
    fs.mkdirSync(path.join(root, "auto-deploy"), { recursive: true });
    fs.writeFileSync(path.join(root, "auto-deploy", "failed"), `${t}\n`);
    api.runs = [green(next), green(t)];
    expect(await tick()).toMatchObject({ result: "deployed", deployed: next });
  });

  test("when the old release does not run healthy afterwards, unattended deploys stop", async () => {
    api.runs = [green(change())];
    fs.writeFileSync(path.join(stub, "deploy-exit"), "5");
    fs.writeFileSync(path.join(stub, "running-after"), "none\n");
    expect(await tick()).toMatchObject({
      result: "rollback_failed",
      stopped: true,
    });
    fs.rmSync(path.join(stub, "running-after"));
    fs.writeFileSync(path.join(stub, "running"), `${deployed}\n`);
    expect(await tick()).toMatchObject({ result: "stopped", stopped: true });
    expect(deployCalls()).toHaveLength(1);
  });

  test("deleting the stopped marker lets the next run deploy", async () => {
    const t = change();
    api.runs = [green(t)];
    fs.mkdirSync(path.join(root, "auto-deploy"), { recursive: true });
    fs.writeFileSync(path.join(root, "auto-deploy", "stopped"), "");
    expect(await tick()).toMatchObject({ result: "stopped" });
    fs.rmSync(path.join(root, "auto-deploy", "stopped"));
    expect(await tick()).toMatchObject({
      result: "deployed",
      deployed: t,
      stopped: false,
    });
  });

  test("a deploy.sh that reports success while the new release does not run stops too", async () => {
    api.runs = [green(change())];
    fs.writeFileSync(path.join(stub, "running-after"), `${deployed}\n`);
    expect(await tick()).toMatchObject({
      result: "rollback_failed",
      stopped: true,
    });
  });

  test("a failure before the swap is retried twice before the commit is marked", async () => {
    const t = change();
    api.runs = [green(t)];
    fs.writeFileSync(path.join(stub, "deploy-exit"), "1");
    expect(await tick()).toMatchObject({ result: "build_failed" });
    expect(failedList()).toEqual([]);
    // The second failure takes the same path as the first; start from it.
    fs.writeFileSync(path.join(root, "auto-deploy", "attempts", t), "2\n");
    expect(await tick()).toMatchObject({ result: "failed", phase: "build" });
    expect(failedList()).toEqual([t]);
    expect(deployCalls()).toHaveLength(2);
  });

  test("the check of what runs comes from the release that started the run", async () => {
    // The run starts through `current`, as the service does. The deployed
    // release's check reads the stub; the candidate's would pass anything.
    const vps = (commit: string) =>
      path.join(root, "releases", commit, "control-plane", "deploy", "vps");
    fs.mkdirSync(vps(deployed), { recursive: true });
    for (const file of ["auto-deploy.sh", "build-runs.ts", ...UNITS]) {
      fs.copyFileSync(path.join(VPS, file), path.join(vps(deployed), file));
    }
    fs.writeFileSync(
      path.join(vps(deployed), "running.sh"),
      'release_healthy() { [[ $(cat "$STUB_DIR/running") == "$1" ]]; }\n',
    );
    const t = change();
    fs.mkdirSync(vps(t), { recursive: true });
    fs.writeFileSync(
      path.join(vps(t), "running.sh"),
      "release_healthy() { return 0; }\n",
    );
    api.runs = [green(t)];
    fs.writeFileSync(path.join(stub, "running-after"), "none\n");
    const viaCurrent = path.join(
      root,
      "current",
      "control-plane",
      "deploy",
      "vps",
      "auto-deploy.sh",
    );
    expect(await tick({ script: viaCurrent, probe: false })).toMatchObject({
      result: "rollback_failed",
      stopped: true,
    });
  });
});

describe("the installed units", () => {
  test("installed units follow the release's copies", async () => {
    for (const name of UNITS) fs.writeFileSync(path.join(units, name), "old\n");
    expect((await tick()).units).toBe("ok");
    for (const name of UNITS) {
      expect(fs.readFileSync(path.join(units, name), "utf8")).toBe(
        fs.readFileSync(path.join(VPS, name), "utf8"),
      );
    }
    expect(systemctlCalls()).toEqual([
      "daemon-reload",
      "restart isomux-hosted-autodeploy.timer",
    ]);
    expect((await tick()).units).toBe("ok");
    expect(systemctlCalls()).toHaveLength(2);
  });

  test("a failed write is retried", async () => {
    for (const name of UNITS) fs.writeFileSync(path.join(units, name), "old\n");
    fs.chmodSync(units, 0o500);
    try {
      expect((await tick()).units).toBe("error");
    } finally {
      fs.chmodSync(units, 0o700);
    }
    expect((await tick()).units).toBe("ok");
    expect(systemctlCalls()).toEqual([
      "daemon-reload",
      "restart isomux-hosted-autodeploy.timer",
    ]);
  });

  test("a failed reload, and then a failed timer restart, are each retried", async () => {
    for (const name of UNITS) fs.writeFileSync(path.join(units, name), "old\n");
    fs.writeFileSync(path.join(stub, "systemctl-fail"), "daemon-reload");
    expect((await tick()).units).toBe("error");
    expect(systemctlCalls()).toEqual(["daemon-reload"]);
    fs.writeFileSync(path.join(stub, "systemctl-fail"), "restart");
    expect((await tick()).units).toBe("error");
    expect(systemctlCalls()).toEqual([
      "daemon-reload",
      "daemon-reload",
      "restart isomux-hosted-autodeploy.timer",
    ]);
    fs.rmSync(path.join(stub, "systemctl-fail"));
    expect((await tick()).units).toBe("ok");
    expect(systemctlCalls()).toHaveLength(5);
    expect((await tick()).units).toBe("ok");
    expect(systemctlCalls()).toHaveLength(5);
  });
});

test("the status file holds exactly the documented fields, and uninstalled units are left alone", async () => {
  // Every kept field gets its own value, so a field in the wrong place shows.
  // A held tick stops before the fetch and keeps them all.
  const state = path.join(root, "auto-deploy");
  const attempted = "f".repeat(40);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(state, "tick-error-since"),
    "2001-01-01T00:00:01Z\n",
  );
  fs.writeFileSync(path.join(state, "attempt-at"), "2001-01-01T00:00:02Z\n");
  fs.writeFileSync(path.join(state, "attempt-target"), `${attempted}\n`);
  fs.writeFileSync(path.join(state, "attempt-result"), "rolled_back\n");
  fs.writeFileSync(path.join(envDir, "auto-deploy.hold"), "");
  expect((await tick()).units).toBe("absent");
  expect(fs.readdirSync(units)).toEqual([]);
  // The bytes, not the parsed object: local-proof.sh reads the file as text.
  const raw = fs.readFileSync(path.join(state, "status.json"), "utf8");
  const tickAt = /^\{"tick_at":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ",/;
  expect(raw).toMatch(tickAt);
  expect(raw.replace(tickAt, "{")).toBe(
    `{"deployed":"${deployed}","result":"held","phase":"marker","target":null,` +
      `"stopped":false,"held":true,"waiting":false,"waiting_since":null,` +
      `"tick_error_since":"2001-01-01T00:00:01Z","units":"absent",` +
      `"last_attempt":{"at":"2001-01-01T00:00:02Z","target":"${attempted}","result":"rolled_back"}}\n`,
  );
});

test("a hold deploys nothing, and waiting_since is shown only while waiting", async () => {
  const t = change();
  expect((await tick()).waiting_since).not.toBeNull();
  // Now deployable, but held.
  api.runs = [green(t)];
  fs.writeFileSync(path.join(envDir, "auto-deploy.hold"), "");
  expect(await tick()).toMatchObject({
    result: "held",
    held: true,
    deployed,
    waiting: false,
    waiting_since: null,
  });
  expect(deployCalls()).toEqual([]);
});
