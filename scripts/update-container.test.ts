import { expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = readFileSync(new URL("./update.sh", import.meta.url), "utf8");
// Everything but the call to main: the tests call the functions themselves.
const mainAt = source.lastIndexOf('\nmain "$@"');
if (mainAt < 0) throw new Error('update.sh no longer ends with main "$@"');
const definitions = source.slice(0, mainAt);

async function fixture(script: string) {
  const dir = mkdtempSync(join(tmpdir(), "isomux-container-ops-"));
  try {
    mkdirSync(join(dir, "status"));
    writeFileSync(
      join(dir, "run.sh"),
      definitions +
        `
DEPLOYMENT_KIND=container
SERVICE_KIND=system
SERVICE_NAME=isomux-container
# An enabled unit; a test that needs another redefines it.
systemctl() { case "$*" in *is-enabled*) echo enabled ;; esac; return 0; }
# A sync of the whole disk takes seconds on a busy machine.
sync() { :; }
STATUS_DIR="$FIXTURE/status"
CONTAINER_DIR="$FIXTURE"
JOURNAL="$STATUS_DIR/update-journal"
CONTAINER_PREVIOUS="$STATUS_DIR/container-previous"
TARGET_TAG=v2099.1.2
OLD_DESC=v2099.1.1
OLD_COMMIT=${"a".repeat(40)}
target_commit=${"b".repeat(40)}
READY_TIMEOUT_S=1
` +
        script,
    );
    const proc = Bun.spawn(["bash", join(dir, "run.sh")], {
      env: { ...process.env, FIXTURE: dir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const statusFile = join(dir, "status", "status.json");
    const status = existsSync(statusFile)
      ? (JSON.parse(readFileSync(statusFile, "utf8")) as {
          phase: string;
          result: string;
          message: string;
        })
      : null;
    // What a test's stand-ins recorded, one call per line.
    const callsFile = join(dir, "calls");
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, "utf8").trimEnd().split("\n")
      : [];
    return { code, output: out + err, status, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// An image built from another source is never deployed: the image phase
// refuses it, and the release's own image goes on to the assets phase (which
// this fixture cannot complete).
test.each([
  ["another commit", "image", "$OLD_COMMIT"],
  ["the release's commit", "assets", "$target_commit"],
])(
  "an image labelled with %s stops in the %s phase",
  async (_, phase, label) => {
    const result = await fixture(`
docker() {
  if [[ $1 == pull ]]; then return; fi
  if [[ "$*" == *RepoDigests* ]]; then printf '["ghcr.io/nmamano/isomux@sha256:${"c".repeat(64)}"]'; else echo "${label}"; fi
}
container_prepare
`);
    expect(result.code).not.toBe(0);
    expect(result.status?.phase).toBe(phase);
    if (phase === "image") expect(result.status?.result).toBe("failed");
  },
);

// Runs the image phase with a docker whose first <faults> pulls of the tag or
// of the digest fail with <error>. Calls hold each pull, and each wait between
// them. The run ends in the assets phase when both pulls work.
async function pullImage(
  faults: { tag?: number; digest?: number },
  error: string,
) {
  const result = await fixture(`
trap on_error ERR
echo ${faults.tag ?? 0} > "$FIXTURE/tag-faults"
echo ${faults.digest ?? 0} > "$FIXTURE/digest-faults"
sleep() { echo wait >> "$FIXTURE/calls"; }
docker() {
  if [[ $1 == pull ]]; then
    local kind=tag left
    [[ $2 != *@* ]] || kind=digest
    echo "$kind" >> "$FIXTURE/calls"
    left=$(cat "$FIXTURE/$kind-faults")
    ((left > 0)) || return 0
    echo $((left - 1)) > "$FIXTURE/$kind-faults"
    printf '%s\\n' '${error}' >&2
    return 1
  fi
  if [[ "$*" == *RepoDigests* ]]; then printf '["ghcr.io/nmamano/isomux@sha256:${"c".repeat(64)}"]'; else echo "$target_commit"; fi
}
container_prepare
`);
  expect(result.code).not.toBe(0);
  return result;
}
const RESET =
  "failed to copy: read tcp 192.0.2.1:50000->192.0.2.2:443: read: connection reset by peer";

test.each([
  ["tag", ["tag", "wait", "tag", "wait", "tag", "digest"]],
  ["digest", ["tag", "digest", "wait", "digest", "wait", "digest"]],
])(
  "a container update retries the pull by %s after a network fault",
  async (kind, calls) => {
    const result = await pullImage({ [kind]: 2 }, RESET);
    expect(result.calls).toEqual(calls);
    expect(result.status?.phase).toBe("assets");
  },
);

// The failed record is what the office shows, so it names the cause.
test.each([
  [
    "a network that stays down",
    RESET,
    [...Array(5).fill(["tag", "wait"]).flat(), "tag"],
    "ghcr.io/nmamano/isomux:v2099.1.2",
  ],
  [
    "a missing version",
    "failed to resolve reference: ghcr.io/nmamano/isomux:v2099.1.2: not found",
    ["tag"],
    "not found",
  ],
  [
    "a refused sign-in",
    "Error response from daemon: error from registry: denied",
    ["tag"],
    "denied",
  ],
])(
  "a container update stops in the image phase on %s",
  async (_, error, calls, cause) => {
    const result = await pullImage({ tag: 1000 }, error);
    expect(result.calls).toEqual(calls);
    expect(result.status).toMatchObject({ phase: "image", result: "failed" });
    expect(result.status?.message).toContain(cause);
  },
);

// Each script runs alone, so each holds its own copy of the pull. The table of
// docker's texts in deploy/install-container.test.ts runs the installer's.
test("the updater and the installer pull an image by the same rule", () => {
  const rule = (script: string) =>
    script.match(
      /^IMAGE_PULL_\w+=.*$|^container_pull_\w+\(\) \{\n[\s\S]*?^\}$/gm,
    ) ?? [];
  const installer = readFileSync(
    new URL("../deploy/install.sh", import.meta.url),
    "utf8",
  );
  expect(rule(source).join("\n")).toContain("container_pull_image() {");
  expect(rule(source)).toEqual(rule(installer));
});

// HTTP readiness alone cannot accept an incorrect running image identity.
test.each([
  ["the release's", 0, "b".repeat(40), "v2099.1.2"],
  ["an old release's", 1, "b".repeat(40), "v2099.1.1"],
  ["another commit's", 1, "a".repeat(40), "v2099.1.2"],
])(
  "a ready office that reports %s identity exits %d",
  async (_, code, commit, release) => {
    let probes = 0;
    const ready = Bun.serve({
      port: 0,
      fetch: () => {
        probes++;
        return new Response("ok");
      },
    });
    try {
      const result = await fixture(`
BASE_URL=http://127.0.0.1:${ready.port}
container_compose() { printf '{"commit":"${commit}","release":"${release}"}'; }
container_ready
`);
      expect(probes).toBeGreaterThan(0);
      expect(result.code).toBe(code);
    } finally {
      await ready.stop(true);
    }
  },
);

const OLD_IMAGE = `ghcr.io/nmamano/isomux@sha256:${"1".repeat(64)}`;
const NEW_IMAGE = `ghcr.io/nmamano/isomux@sha256:${"2".repeat(64)}`;

// Docker stand-in: IDS maps each present reference to its image id, and every
// removal is recorded. FAIL_RM makes removal fail as an in-use image does.
function finalize(ids: Record<string, string>, failRemoval = false) {
  return fixture(`
mkdir -p "$FIXTURE/stage"
echo checksum > "$FIXTURE/stage/installer.sha256"
CONTAINER_STAGE="$FIXTURE/stage"
CONTAINER_DIGEST=${NEW_IMAGE}
echo ${OLD_IMAGE} > "$FIXTURE/image"
echo v2099.1.1 > "$FIXTURE/release"
declare -A IDS=(${Object.entries(ids)
    .map(([ref, id]) => `["${ref}"]=${id}`)
    .join(" ")})
docker() {
  if [[ $1 == image && $2 == inspect ]]; then [[ -n \${IDS[$5]:-} ]] && echo "\${IDS[$5]}"; return; fi
  if [[ $1 == image && $2 == rm ]]; then echo "REMOVED $3" >&2; ${failRemoval ? "return 1" : 'unset "IDS[$3]"'}; return; fi
  return 1
}
container_finalize
echo "RECORDED $(cat "$FIXTURE/release") $(cat "$FIXTURE/image")"
echo "PREVIOUS $(cat "$FIXTURE/status/previous-release" 2>/dev/null)"
`);
}

const removed = (output: string) =>
  output
    .split("\n")
    .filter((line) => line.startsWith("REMOVED "))
    .map((line) => line.slice("REMOVED ".length));

test("a container update removes the replaced release's image references", async () => {
  const result = await finalize({
    [NEW_IMAGE]: "sha256:new",
    "ghcr.io/nmamano/isomux:v2099.1.2": "sha256:new",
    "ghcr.io/nmamano/isomux:v2099.1.1": "sha256:old",
    [OLD_IMAGE]: "sha256:old",
  });
  expect(result.code).toBe(0);
  expect(removed(result.output)).toEqual([
    "ghcr.io/nmamano/isomux:v2099.1.1",
    OLD_IMAGE,
  ]);
  expect(result.output).toContain(`RECORDED v2099.1.2 ${NEW_IMAGE}`);
});

test("a container update never removes the image it now runs", async () => {
  const result = await finalize({
    [NEW_IMAGE]: "sha256:new",
    "ghcr.io/nmamano/isomux:v2099.1.1": "sha256:new",
  });
  expect(result.code).toBe(0);
  expect(removed(result.output)).toEqual([]);
  expect(result.output).toContain(`RECORDED v2099.1.2 ${NEW_IMAGE}`);
});

test("a refused image removal does not fail a finished update", async () => {
  const result = await finalize(
    {
      [NEW_IMAGE]: "sha256:new",
      "ghcr.io/nmamano/isomux:v2099.1.1": "sha256:old",
      [OLD_IMAGE]: "sha256:old",
    },
    true,
  );
  expect(result.code).toBe(0);
  expect(removed(result.output)).toEqual([
    "ghcr.io/nmamano/isomux:v2099.1.1",
    OLD_IMAGE,
  ]);
  expect(result.output).toContain(`RECORDED v2099.1.2 ${NEW_IMAGE}`);
});

// The host's updater publishes progress where the container office reads it:
// /run/isomux-update, which the container mounts at the same path (pinned in
// deploy/install-container.test.ts; the server side in
// server/update-progress.test.ts). A git box on the same kind keeps the
// public directory.
test("a container update publishes its progress into the directory the container mounts", async () => {
  const container = await fixture(`
SERVICE_KIND=system
printf '<%s>' "$(progress_path)"
`);
  expect(container.code).toBe(0);
  expect(container.output).toContain("</run/isomux-update/progress.json>");
  const git = await fixture(`
DEPLOYMENT_KIND=git
SERVICE_KIND=system
printf '<%s>' "$(progress_path)"
`);
  expect(git.output).toContain("</var/lib/isomux-update-public/progress.json>");
});

// isomux-rescue rollback reads the release the last update replaced.
test("a container update records the release it replaced", async () => {
  const result = await finalize({ [NEW_IMAGE]: "sha256:new" });
  expect(result.code).toBe(0);
  expect(result.output).toContain("PREVIOUS v2099.1.1\n");
});

// A release from before locked mode reads no marker: on a locked office it
// would start everything again. A container has no marker root can see, so
// /readyz says it; the gate runs before the image is pulled. A container that
// lockdown --stop disabled answers nothing and shows no marker: a disabled
// unit is refused, since the update would start it.
const LOCK_GATE_CASES: [string, boolean, string, boolean][] = [
  ["locked", false, "enabled", false],
  ["locked", true, "enabled", true],
  ["ok", false, "enabled", true],
  ["nothing", false, "disabled", false],
  ["nothing", true, "disabled", false],
];
for (const [body, lockedMode, enabled, pulls] of LOCK_GATE_CASES)
  test(`/readyz answers ${body}, a release ${lockedMode ? "with" : "without"} locked mode, the unit ${enabled}: ${pulls ? "pulls" : "refused before the pull"}`, async () => {
    const ready = Bun.serve({
      port: 0,
      fetch: () =>
        body === "nothing"
          ? new Response("down", { status: 503 })
          : new Response(`${body}\n`),
    });
    try {
      const result = await fixture(`
CONF="$FIXTURE/update.conf"
BASE_URL=http://127.0.0.1:${ready.port}
TRUST_REPO="$FIXTURE/trust"
git init -q "$TRUST_REPO"
${lockedMode ? 'mkdir -p "$TRUST_REPO/server" && echo "// locked mode" > "$TRUST_REPO/server/lockdown.ts"' : 'echo x > "$TRUST_REPO/app.txt"'}
git -C "$TRUST_REPO" add -A
git -C "$TRUST_REPO" -c user.email=t@t -c user.name=T commit -qm c
target_commit=$(git -C "$TRUST_REPO" rev-parse HEAD)
systemctl() { case "$*" in *is-enabled*) echo ${enabled}; [[ ${enabled} == enabled ]]; return ;; *is-active*) echo active ;; esac; return 0; }
docker() { echo "DOCKER $*" >&2; return 1; }
container_prepare
`);
      expect(result.code).not.toBe(0);
      expect(result.output.includes("DOCKER pull")).toBe(pulls);
    } finally {
      await ready.stop(true);
    }
  });
