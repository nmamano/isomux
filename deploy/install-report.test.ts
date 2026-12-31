// deploy/install.sh - the final report's handling of the owner invite.
//
// The invite is a live credential. Printed to a terminal it is read once and
// gone; printed into cloud-init's log, a `| tee`, or an agent's transcript it
// sits there. So report() prints the link only when stdout is a terminal, and
// names the file it saved it to otherwise. Both branches are RUN here, the
// terminal one through a real pty (`script`), so the test exercises the actual
// `[[ -t 1 ]]` decision rather than pattern-matching the source. Nothing is
// installed. Zero LLM.
//
// Then report_office_https, which runs after it in both install modes: it says
// that the office is ready only when its address answers over HTTPS.

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { spawnSync } from "child_process";

const INSTALL_SH = new URL("./install.sh", import.meta.url).pathname;
const SRC = readFileSync(INSTALL_SH, "utf8");

const INVITE = "https://office.example.com/i/SECRET-INVITE-TOKEN";
const INVITE_FILE = "/var/lib/isomux-install/invite-url";

let base: string;

// The command the report tells the operator to run once a key is on the box.
const HARDEN_TOOL = SRC.match(/^HARDEN_TOOL=(\S+)$/m)?.[1] ?? "";

interface ReportOptions {
  sshHardeningSkipped?: boolean;
  callbackUrl?: string;
}

// report() with everything around it stubbed: the real function, the real
// output_is_watched, fake state. curl is a stub on PATH that saves its argv and
// its stdin.
function driver(opts: ReportOptions): string {
  return `
set -Eeuo pipefail
eval "$(sed -n '/^report()/,/^}/p' "${INSTALL_SH}")"
eval "$(sed -n '/^output_is_watched()/,/^}/p' "${INSTALL_SH}")"
log() { printf '[isomux-install] %s\\n' "$*"; }
step() { :; }
PATH=${join(base, "bin")}:$PATH
FAILURE_SENTINEL=""
DOMAIN=office.example.com
INVITE_URL=${INVITE}
INVITE_FILE=${INVITE_FILE}
RESOLVED_OWNER_NAME=Owner
SSH_HARDENING_SKIPPED=${opts.sshHardeningSkipped ? "1" : '""'}
INSTALL_CALLBACK_URL=${opts.callbackUrl ?? '""'}
DRY_RUN=""
trap 'echo STOP-FAILS-INSTALL' TERM INT HUP
report
trap -p
`;
}

/** Run report() with stdout on a pipe (no terminal) or on a real pty. */
function runReport(onATerminal: boolean, opts: ReportOptions = {}): string {
  const path = join(base, "driver.sh");
  writeFileSync(path, driver(opts));
  const res = onATerminal
    ? // script(1) gives the child a real pty, so `[[ -t 1 ]]` is true for the
      // same reason it is true for an operator watching over ssh.
      spawnSync("script", ["-qec", `bash ${path}`, "/dev/null"], {
        encoding: "utf8",
      })
    : spawnSync("bash", [path], { encoding: "utf8" });
  expect(res.status).toBe(0);
  // A pty echoes CRLF; normalize so the assertions read the same either way.
  return `${res.stdout}${res.stderr}`.replaceAll("\r", "");
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "isomux-install-report-test-"));
  mkdirSync(join(base, "bin"));
  writeFileSync(
    join(base, "bin", "curl"),
    `#!/bin/sh\nprintf '%s\\n' "$@" >"${base}/curl.argv"\ncat >"${base}/curl.stdin"\n`,
    { mode: 0o755 },
  );
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("install.sh report(): the owner invite", () => {
  it("prints the link when a terminal is watching", () => {
    const out = runReport(true);
    expect(out).toContain(`Owner invite: ${INVITE}`);
    expect(out).toContain("single-use and valid for");
    // Still says where it was saved, so the operator can find it again.
    expect(out).toContain(INVITE_FILE);
  });

  it("names the file instead of the link when nothing is watching", () => {
    const out = runReport(false);
    // The credential itself must not be in output that lands on disk.
    expect(out).not.toContain(INVITE);
    expect(out).not.toContain("SECRET-INVITE-TOKEN");
    expect(out).toContain(`Owner invite: saved at ${INVITE_FILE}`);
    // And the operator is told how to read it.
    expect(out).toContain(`cat ${INVITE_FILE}`);
    expect(out).toContain("single-use and valid for");
  });

  it("still hands the full link to the callback channel", () => {
    // INSTALL_CALLBACK_URL is how the hosted flow delivers the invite. Muting
    // the printed link must not mute that, or an unattended install has no way
    // to hand the office over. The link goes through stdin: argv shows in ps.
    const url = "https://cb.example/install";
    runReport(false, { callbackUrl: url });
    const argv = readFileSync(join(base, "curl.argv"), "utf8").split("\n");
    expect(argv).toContain(url);
    expect(argv.join(" ")).not.toContain("SECRET-INVITE-TOKEN");
    const body = JSON.parse(readFileSync(join(base, "curl.stdin"), "utf8"));
    expect(body).toEqual({ inviteUrl: INVITE, status: "ok" });
  });

  it("ends the time in which a stop signal fails the install", () => {
    // The HTTPS wait follows and can take minutes. Ctrl+C in it stops the wait
    // of an installed office.
    const out = runReport(false);
    expect(out).toContain("https://office.example.com");
    expect(out).not.toContain("STOP-FAILS-INSTALL");
  });

  it("names the hardening command only when hardening was skipped", () => {
    // A box with no SSH key yet keeps password logins; whoever adds a key
    // later needs the one command to run, not a whole installer.
    const tool = basename(HARDEN_TOOL);
    expect(tool).not.toBe("");
    expect(runReport(false, { sshHardeningSkipped: true })).toContain(
      `sudo ${tool}`,
    );
    expect(runReport(false)).not.toContain(tool);
  });
});

describe("install.sh report_office_https()", () => {
  const ENROLLMENT = "/etc/isomux/renewal/enrollment.json";
  const definitions = SRC.slice(0, SRC.lastIndexOf('\nmain "$@"'));
  const LOG_COMMAND = "journalctl -u caddy";
  // What one failed request costs on the fake clock.
  const CURL_SECONDS = 9;

  // The whole installer up to main, so its real ERR trap is on, then
  // report_office_https with a fake clock: sleep and curl move bash's own
  // SECONDS, so no case waits.
  function runHttps(opts: {
    // The request that the address first answers; never when absent.
    answersAt?: number;
    noAddress?: boolean;
    hosted?: boolean;
    dryRun?: boolean;
    // curl, getent and ip are not on the box.
    noTools?: boolean;
    // The address of this machine's own network interface.
    localIp?: string;
  }) {
    const dir = mkdtempSync(join(base, "https-"));
    const enrollment = join(dir, "enrollment.json");
    if (opts.hosted) writeFileSync(enrollment, "{}\n");
    const script = `${definitions.replaceAll(ENROLLMENT, enrollment)}
DOMAIN=Office.Example.com
DRY_RUN=${opts.dryRun ? "1" : ""}
CADDYFILE=${join(dir, "Caddyfile")}
curl() {
  printf '%s\\n' "$*" >> ${dir}/curl
  ${opts.noTools ? "return 127" : ""}
  (( $(wc -l < ${dir}/curl) != ${opts.answersAt ?? 0} )) || return 0
  SECONDS=$((SECONDS + ${CURL_SECONDS}))
  return 35
}
getent() { ${opts.noTools ? "return 127" : opts.noAddress ? "return 2" : "echo 203.0.113.9 STREAM"}; }
ip() { ${opts.noTools ? "return 127" : `echo "1.1.1.1 via 203.0.113.1 dev eth0 src ${opts.localIp ?? "203.0.113.9"} uid 0"`}; }
sleep() { SECONDS=$((SECONDS + $1)); echo WAITED; }
SECONDS=0
report_office_https
echo "elapsed=$SECONDS"
`;
    const path = join(dir, "driver.sh");
    writeFileSync(path, script);
    const res = spawnSync("bash", [path], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: dir },
    });
    const curlLog = join(dir, "curl");
    const requests = existsSync(curlLog)
      ? readFileSync(curlLog, "utf8").trimEnd().split("\n")
      : [];
    const elapsed = res.stdout.match(/^elapsed=(\d+)$/m)?.[1];
    const said = res.stdout.replace(/^elapsed=.*\n/m, "");
    // The function returned under errexit, and nothing reported a failure.
    expect({ code: res.status, elapsed: elapsed !== undefined }).toEqual({
      code: 0,
      elapsed: true,
    });
    expect(res.stdout).not.toContain("INSTALL FAILED");
    return {
      requests,
      waits: said.split("\n").filter((l) => l === "WAITED").length,
      // Printed before the first wait, and after the last one.
      before: said.split("WAITED\n")[0]!,
      last: said.split("WAITED\n").at(-1)!,
      elapsed: Number(elapsed),
    };
  }
  const LIMIT = Number(SRC.match(/^HTTPS_WAIT_SECONDS=(\d+)$/m)?.[1]);

  it("says at once that an office with HTTPS is ready", () => {
    const r = runHttps({ answersAt: 1 });
    expect(r).toMatchObject({ waits: 0, elapsed: 0 });
    expect(r.requests).toHaveLength(1);
    expect(r.last).toContain("https://office.example.com");
    expect(r.last).not.toContain(LOG_COMMAND);
    // On this machine, past any proxy in the environment, with the
    // certificate checked as a browser does.
    const args = r.requests[0]!.split(" ");
    expect(r.requests[0]).toContain(
      "--resolve office.example.com:443:127.0.0.1",
    );
    expect(r.requests[0]).toContain("--noproxy *");
    expect(args).toContain("--max-time");
    expect(args).toContain("https://office.example.com/");
    expect(args.filter((a) => /^(--insecure|-[a-zA-Z]*k.*)$/.test(a))).toEqual(
      [],
    );
  });

  it("says that it waits, and then that the office is ready", () => {
    const r = runHttps({ answersAt: 4 });
    expect(r.requests).toHaveLength(4);
    expect(r.waits).toBeGreaterThan(0);
    // Said before the first wait, or the terminal looks frozen.
    expect(r.before).toContain("https://office.example.com");
    expect(r.last).toContain("https://office.example.com");
    expect(r.last).not.toContain(LOG_COMMAND);
  });

  it("does not wait for an address that is not in DNS", () => {
    const r = runHttps({ noAddress: true });
    expect(r.requests).toHaveLength(1);
    expect(r.waits).toBe(0);
    expect(r.last).toContain(LOG_COMMAND);
    // The address that the DNS record must hold.
    expect(r.last).toContain("203.0.113.9");
  });

  it("does not offer a private address for the DNS record", () => {
    // Behind NAT, as on EC2, the interface has an address that no visitor can
    // reach. The last two are public, just past a private range.
    const offered = [
      "10.0.0.5",
      "172.31.0.5",
      "192.168.1.5",
      "100.64.0.5",
      "172.32.0.5",
      "100.128.0.5",
    ].filter((localIp) => {
      const r = runHttps({ noAddress: true, localIp });
      expect(r.last).toContain(LOG_COMMAND);
      return r.last.includes(localIp);
    });
    expect(offered).toEqual(["172.32.0.5", "100.128.0.5"]);
  });

  it("asks first and looks at DNS after, so a present certificate counts", () => {
    const r = runHttps({ noAddress: true, answersAt: 1 });
    expect(r.requests).toHaveLength(1);
    expect(r.last).toContain("https://office.example.com");
    expect(r.last).not.toContain(LOG_COMMAND);
  });

  it("stops at the limit, counted in time and not in tries", () => {
    // Long enough for Caddy's third try, which ends about 212 s after the
    // first one starts.
    expect(LIMIT).toBeGreaterThanOrEqual(220);
    const r = runHttps({});
    expect(r.elapsed).toBeGreaterThanOrEqual(LIMIT - 2 * CURL_SECONDS);
    expect(r.elapsed).toBeLessThanOrEqual(LIMIT + 2 * CURL_SECONDS);
    expect(r.last).toContain(LOG_COMMAND);
    expect(r.last).toContain("203.0.113.9");
  });

  it("does not fail an install on a box without the tools it asks", () => {
    const r = runHttps({ noTools: true });
    expect(r.requests.length).toBeGreaterThan(0);
    expect(r.last).toContain(LOG_COMMAND);
  });

  it("asks and says nothing on a hosted box and in a dry run", () => {
    // Hosted uses certificate files, so Caddy asks for no certificate there.
    for (const opts of [{ hosted: true }, { dryRun: true }]) {
      const r = runHttps({ ...opts, answersAt: 1 });
      expect(r.requests).toEqual([]);
      expect(r.last).toBe("");
    }
  });
});
