// deploy/container/install-update-support.sh, which a container update runs
// from the target release while the office is stopped: it brings the page for
// an office that does not answer, and the Caddyfile that shows it (task
// b1fe91a7). The whole script runs, with its absolute paths moved into a
// fixture. systemctl, caddy and curl are stubs.

import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CaddyRenderer, renderCaddyfile } from "../caddyfile-fixture.ts";

const HERE = new URL(".", import.meta.url).pathname;
const SCRIPT = readFileSync(join(HERE, "install-update-support.sh"), "utf8");
const PAGE = readFileSync(join(HERE, "../office-down.html"), "utf8");
const DOMAIN = "office.example.com";

// What container_render_caddy (deploy/install.sh) writes.
const container = (renderer?: CaddyRenderer, domain = DOMAIN) =>
  renderCaddyfile(domain, "self-hosted", renderer).replaceAll(
    "127.0.0.1:4000",
    "127.0.0.1:10000",
  );
const OLDER = [
  "render_caddyfile_without_down_page",
  "render_caddyfile_self_hosted_default_issuer",
] as const;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const ROOTED = /(?<![\w.}/])\/(usr\/local|etc|var\/lib|opt|run)\//g;

function run(options: {
  caddyfile: string | null;
  symlink?: boolean;
  caddyInactive?: boolean;
  caddyRefuses?: boolean;
  // The new Caddyfile stops the front door; the old one serves.
  newFrontDoorDead?: boolean;
  // Which updater's record is there: none before v2026.10.8.
  record?: "container" | "server" | "none";
  noDomain?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), "isomux-container-support-"));
  roots.push(root);
  const at = (path: string) => join(root, path);
  for (const path of [
    "bin",
    "assets",
    "usr/local/sbin",
    "etc/systemd/system",
    "etc/caddy",
    "var/lib/isomux-update-public",
    "opt/isomux-container",
    "run/isomux-update",
  ])
    mkdirSync(at(path), { recursive: true });
  for (const name of [
    "update-helper.py",
    "isomux-container-update.socket",
    "isomux-container-update@.service",
  ])
    copyFileSync(join(HERE, name), at(`assets/${name}`));
  copyFileSync(join(HERE, "../../scripts/update.sh"), at("assets/update.sh"));
  const stub = (name: string, body: string) => {
    writeFileSync(at(`bin/${name}`), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(at(`bin/${name}`), 0o755);
  };
  const caddyfile = at("etc/caddy/Caddyfile");
  stub(
    "systemctl",
    `echo "systemctl $*" >> "$CALLS"
[[ "$*" != *is-active* || "$*" != *caddy* ]] || exit ${options.caddyInactive ? 3 : 0}`,
  );
  stub(
    "caddy",
    `echo "caddy $1" >> "$CALLS"; exit ${options.caddyRefuses ? 1 : 0}`,
  );
  // The front door answers with Caddy's redirect.
  stub(
    "curl",
    `if [[ ${options.newFrontDoorDead ? 1 : 0} == 1 ]] && grep -q office-down "${caddyfile}"; then echo 000; exit 7; fi
echo 308`,
  );
  stub("sleep", ":");
  // The one that names a file: what a rename puts in place after it.
  stub("sync", `(($# == 0)) || echo "sync $*" >> "$CALLS"`);
  stub("chown", `echo "chown $*" >> "$CALLS"`);
  // The test is not root: an owner in the call is dropped.
  stub(
    "install",
    `args=(); while (($#)); do case $1 in -o | -g) shift 2 ;; *) args+=("$1"); shift ;; esac; done
exec /usr/bin/install "\${args[@]}"`,
  );
  if (!options.noDomain)
    writeFileSync(at("opt/isomux-container/domain"), `${DOMAIN}\n`);
  const record = options.record ?? "container";
  if (record !== "none")
    writeFileSync(
      at(
        record === "container"
          ? "run/isomux-update/progress.json"
          : "var/lib/isomux-update-public/progress.json",
      ),
      "{}",
    );
  if (options.caddyfile !== null) {
    const real = options.symlink ? at("etc/caddy/mine") : caddyfile;
    // With the script's paths moved, so are those of the text it writes.
    writeFileSync(real, options.caddyfile.replace(ROOTED, `${root}/$1/`));
    chmodSync(real, 0o644);
    if (options.symlink) symlinkSync(real, caddyfile);
  }
  const guard = "$EUID == 0 && ";
  expect(SCRIPT.split(guard)).toHaveLength(2);
  writeFileSync(
    at("support.sh"),
    SCRIPT.replace(guard, "").replace(ROOTED, `${root}/$1/`),
  );
  const proc = Bun.spawnSync(["bash", at("support.sh"), at("assets")], {
    env: {
      PATH: `${at("bin")}:${process.env.PATH}`,
      HOME: root,
      CALLS: at("calls"),
    },
    timeout: 20_000,
  });
  const read = (path: string) =>
    existsSync(path)
      ? readFileSync(path, "utf8").replaceAll(`${root}/`, "/")
      : null;
  const page = at("usr/local/lib/isomux/office-down.html");
  const calls = (read(at("calls")) ?? "").split("\n").filter(Boolean);
  return {
    code: proc.exitCode,
    out: `${proc.stdout.toString()}${proc.stderr.toString()}`.replaceAll(
      `${root}/`,
      "/",
    ),
    caddyfile: read(caddyfile),
    isLink: lstatSync(caddyfile, { throwIfNoEntry: false })?.isSymbolicLink(),
    // Nothing staged stays beside it.
    caddyDir: readdirSync(at("etc/caddy")).sort(),
    mode: existsSync(caddyfile) ? statSync(caddyfile).mode & 0o777 : null,
    page: read(page),
    pageMode: existsSync(page) ? statSync(page).mode & 0o777 : null,
    restarts: calls.filter((c) => /^systemctl restart caddy/.test(c)).length,
    validated: calls.includes("caddy validate"),
    calls,
    // The script's last step, which the update needs.
    finished: calls.at(-1),
  };
}

type Result = ReturnType<typeof run>;

function expectUpdateGoesOn(result: Result) {
  expect({ code: result.code, last: result.finished }).toEqual({
    code: 0,
    last: "systemctl enable --now isomux-container-update.socket",
  });
}

describe("a container update and the page for an office that does not answer", () => {
  it.each(OLDER)("brings the page and replaces the text of %s", (renderer) => {
    const before = container(renderer);
    const result = run({ caddyfile: before });
    expectUpdateGoesOn(result);
    expect(result.page).toBe(PAGE);
    expect(result.pageMode).toBe(0o644);
    // A repair run of the installer accepts these bytes only.
    expect(result.caddyfile).toBe(container());
    expect(result.caddyfile).not.toBe(before);
    expect(result.mode).toBe(0o644);
    expect(result.validated).toBe(true);
    expect(result.restarts).toBe(1);
    expect(result.caddyDir).toEqual(["Caddyfile"]);
  });

  it("on the next update, renews the page and leaves Caddy alone", () => {
    const result = run({ caddyfile: container() });
    expectUpdateGoesOn(result);
    expect(result.page).toBe(PAGE);
    expect(result.caddyfile).toBe(container());
    expect(result.restarts).toBe(0);
    expect(result.out).toBe("");
  });

  // "caddy validate" runs as root and creates a missing log file. Caddy cannot
  // open one that root owns, and then neither text starts.
  it("gives Caddy its access logs back before it restarts it", () => {
    const { calls } = run({ caddyfile: container(OLDER[0]) });
    const chown = calls.findIndex((call) => call.startsWith("chown "));
    expect(chown).toBeGreaterThan(calls.indexOf("caddy validate"));
    expect(chown).toBeLessThan(calls.indexOf("systemctl restart caddy"));
    expect(calls[chown]).toContain("--reference=/var/log/caddy ");
    const logs = container().match(/\/var\/log\/caddy\/\S+/g) ?? [];
    expect(logs).toHaveLength(2);
    for (const log of logs) expect(calls[chown]).toContain(log);
  });

  // Nothing puts a Caddyfile back that a power cut left empty.
  it("writes the new Caddyfile to the disk before it takes the old one's place", () => {
    const { calls } = run({ caddyfile: container(OLDER[0]) });
    const synced = calls.findIndex((call) =>
      /^sync .*\/etc\/caddy\/\.Caddyfile\.isomux\./.test(call),
    );
    expect(synced).toBeGreaterThanOrEqual(0);
    expect(synced).toBeLessThan(calls.indexOf("systemctl restart caddy"));
  });

  it("an updater that writes no record gets the Caddyfile and no page", () => {
    // Its page could not know of the update, and would ask for a restart in
    // the middle of it.
    const old = run({ caddyfile: container(OLDER[0]), record: "none" });
    expectUpdateGoesOn(old);
    expect(old.page).toBeNull();
    expect(old.caddyfile).toBe(container());
    // One before v2026.11.5.2 writes it where the server installs do.
    const newer = run({ caddyfile: container(OLDER[0]), record: "server" });
    expect(newer.page).toBe(PAGE);
  });

  it.each([
    ["a changed line", (text: string) => text.replace("14\n", "15\n")],
    [
      "another domain, with a character where this one has a dot",
      () => container(OLDER[0], "office-example.com"),
    ],
  ])("keeps a Caddyfile with %s, and says so", (_, change) => {
    const before = change(container(OLDER[0]));
    expect(before).not.toBe(container(OLDER[0]));
    const result = run({ caddyfile: before });
    expectUpdateGoesOn(result);
    expect(result.caddyfile).toBe(before);
    expect(result.restarts).toBe(0);
    expect(result.out).toContain("/etc/caddy/Caddyfile");
    expect(result.page).toBe(PAGE);
  });

  it("keeps a Caddyfile that is a link, or that Isomux did not write", () => {
    const link = run({ caddyfile: container(OLDER[0]), symlink: true });
    expectUpdateGoesOn(link);
    expect(link.isLink).toBe(true);
    expect(link.caddyfile).toBe(container(OLDER[0]));
    expect(link.restarts).toBe(0);
    // A first install runs this script before it writes the Caddyfile and the
    // domain: nothing to say yet.
    const first = run({
      caddyfile: ":80 {\n\troot * /usr/share/caddy\n\tfile_server\n}\n",
      noDomain: true,
    });
    expectUpdateGoesOn(first);
    expect(first.caddyfile).toContain("file_server");
    expect(first.restarts).toBe(0);
    expect(first.out).toBe("");
    const own = "office.example.com {\n\treverse_proxy 127.0.0.1:10000\n}\n";
    const theirs = run({ caddyfile: own });
    expectUpdateGoesOn(theirs);
    expect(theirs.caddyfile).toBe(own);
    expect(theirs.out).toBe("");
    const none = run({ caddyfile: null, noDomain: true });
    expectUpdateGoesOn(none);
    expect(none.caddyfile).toBeNull();
  });

  it("does not start a Caddy that is stopped", () => {
    const result = run({
      caddyfile: container(OLDER[0]),
      caddyInactive: true,
    });
    expectUpdateGoesOn(result);
    expect(result.caddyfile).toBe(container(OLDER[0]));
    expect(result.restarts).toBe(0);
  });

  it("a Caddy that refuses the new text keeps the old one, with no restart", () => {
    const result = run({ caddyfile: container(OLDER[0]), caddyRefuses: true });
    expectUpdateGoesOn(result);
    expect(result.validated).toBe(true);
    expect(result.caddyfile).toBe(container(OLDER[0]));
    expect(result.restarts).toBe(0);
    expect(result.caddyDir).toEqual(["Caddyfile"]);
    expect(result.out).not.toBe("");
  });

  it("puts the old text back when the new one does not serve", () => {
    const result = run({
      caddyfile: container(OLDER[0]),
      newFrontDoorDead: true,
    });
    expectUpdateGoesOn(result);
    expect(result.caddyfile).toBe(container(OLDER[0]));
    expect(result.mode).toBe(0o644);
    expect(result.restarts).toBe(2);
    expect(result.caddyDir).toEqual(["Caddyfile"]);
    expect(result.out).not.toBe("");
  });
});
