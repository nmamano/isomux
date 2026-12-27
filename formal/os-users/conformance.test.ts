// The conformance block of OsUsers.tla against the code it copies: the root
// command deploy/isomux-member-user.sh, the runner unit and
// scripts/rescue-root.sh. The model's verdicts (formal/os-users/README.md)
// hold only for the step order in this block, so a step that the script adds,
// drops or moves fails here until the spec decides about it.
//
// The order of root's steps is the safety property (H1, G2 in the README),
// and the shim test of the script (deploy/isomux-member-user.test.ts) logs
// only external commands, not the file writes (the marks, the env file).
// So this test reads the order from the script text: one logical line per
// command, comments, messages and undo entries removed, and each step found
// by its command.

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  afterBlock,
  parseConformanceBlock,
  str,
  stringSet,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const HERE = import.meta.dir;
const REPO = join(HERE, "..", "..");
const SPEC = readFileSync(join(HERE, "OsUsers.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);
const SCRIPT = readFileSync(
  join(REPO, "deploy", "isomux-member-user.sh"),
  "utf8",
);
const RESCUE = readFileSync(join(REPO, "scripts", "rescue-root.sh"), "utf8");
const UNIT = readFileSync(
  join(REPO, "deploy", "isomux-member-runner@.service"),
  "utf8",
);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

function tuple(name: string): string[] {
  const value = def(name);
  if (value.kind !== "seq") throw new Error(`${name} is not a tuple`);
  return strings(value, name);
}

// The body of a shell function as logical lines: a line that ends in ||, &&,
// | or \ joins the next one. Comment lines go; so do the text of echo, fail
// and die (a message can name a command) and undo entries (UNDO+=(...) runs
// only on a failure).
function body(source: string, name: string): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line === `${name}() {`);
  if (start < 0) throw new Error(`no function ${name}`);
  const end = lines.findIndex((line, i) => i > start && line === "}");
  if (end < 0) throw new Error(`function ${name} has no end`);
  const out: string[] = [];
  let pending = "";
  for (const raw of lines.slice(start + 1, end)) {
    if (/^\s*#/.test(raw)) continue;
    const line = pending ? `${pending} ${raw.trim()}` : raw;
    if (/(\|\||&&|\||\\)\s*$/.test(line)) {
      pending = line;
      continue;
    }
    pending = "";
    out.push(
      line
        .replace(/\b(echo|fail|die) "(?:[^"\\]|\\.)*"/g, "$1")
        .replace(/UNDO\+=\(.*\)\s*$/, ""),
    );
  }
  if (pending) throw new Error(`function ${name} ends in a joined line`);
  return out;
}

// The lines without the branch of `if <test>; then ... else` (the
// container's), and without the else and the fi of that if.
function withoutBranch(lines: string[], test: RegExp): string[] {
  const at = lines.findIndex((line) => test.test(line));
  if (at < 0) throw new Error(`no branch ${test}`);
  const indent = lines[at].match(/^\s*/)![0];
  const elseAt = lines.findIndex((l, i) => i > at && l === `${indent}else`);
  const fiAt = lines.findIndex((l, i) => i > at && l === `${indent}fi`);
  if (elseAt < 0 || fiAt < elseAt)
    throw new Error(`branch ${test} has no else`);
  return [
    ...lines.slice(0, at),
    ...lines.slice(elseAt + 1, fiAt),
    ...lines.slice(fiAt + 1),
  ];
}

const CONTAINER = /^\s*if \[\[ -n \$IN_CONTAINER \]\]; then$/;
const CONTAINER_KIND = /^\s*if \[\[ \$DEPLOYMENT_KIND == container \]\]; then$/;

// Each step of the block and the command that does it, the first match wins
// (linger-restore holds a disable-linger).
const STEPS: [string, RegExp][] = [
  ["useradd", /\buseradd --create-home\b/],
  ["home-close", /\bchmod \d+ "\$home"/],
  ["made-mark", />"\$ETC_DIR\/\$os_user\.made"/],
  ["adopt-mark", />"\$ETC_DIR\/\$os_user\.adopted"/],
  ["share", /\bmake_share "\$os_user"/],
  ["prepare", /\bprepare "\$user_id"/],
  ["env", /printf 'ISOMUX_OFFICE_UID=/],
  ["linger", /\bloginctl enable-linger\b/],
  ["unit-start", /\bsystemctl enable --now\b/],
  ["root-check", /\b(?:cannot_become_root|can_become_root) "\$os_user"/],
  ["go-on", /\bgo_on "\$user_id"/],
  ["unexpire", /\busermod --expiredate ''/],
  ["office-disable", /^\s*office_disable "/],
  // Task 0b07e33e: both do nothing when the office's answer names no app, as
  // at a disable without --keep-files.
  ["apps-stop", /^\s*stop_apps "\$os_user"/],
  ["apps-check", /^\s*stop_apps_again "\$os_user"/],
  ["unit-stop", /\bsystemctl disable --now\b/],
  ["terminate-user", /\bloginctl terminate-user\b/],
  ["linger-restore", /\bgrep -qx 'linger=1'/],
  ["disable-linger", /\bloginctl disable-linger\b/],
  // Task 41ecf13c: one kill -1 as the user (kill_all_of); a pkill or a
  // pgrep-pkill loop is the model's kill-loop, whose rounds a forking
  // process outlives (G3).
  ["kill-all", /^\s*kill_all_of "\$os_user"/],
  ["kill-loop", /\bwhile pgrep -u\b|\bpkill\b/],
  ["crontab-remove", /\bcrontab -r\b/],
  ["at-remove", /\bfor job in \$\(atq\b/],
  [
    "share-remove",
    /\brm -rf --one-file-system "\$\{SHARE_ROOT:\?\}\/\$os_user"/,
  ],
  ["env-remove", /\brm -f "\$ETC_DIR\/\$os_user\.env"/],
  ["expire", /\busermod --lock --expiredate 1\b/],
];

const RESCUE_STEPS: [string, RegExp][] = [
  ["office-stop", /\bsystemctl stop "\$SERVICE_NAME"/],
  ["kill-leftovers", /^\s*kill_leftovers\s*$/],
  ["member-managers", /^\s*stop_member_managers\s*$/],
  ["linger-off", /\bloginctl disable-linger "\$user"/],
  ["manager-stop", /\bsystemctl stop "user@/],
  ["linger-on-recorded", /^\s*start_member_managers\s*$/],
  ["office-start", /^\s*start_again\s*$/],
];

// The steps of the lines, in order.
function stepsOf(lines: string[], table = STEPS): string[] {
  return lines.flatMap((line) => {
    const hit = table.find(([, pattern]) => pattern.test(line));
    return hit ? [hit[0]] : [];
  });
}

// The steps of a disable whose answer names no app.
const plain = (steps: string[]): string[] =>
  steps.filter((step) => step !== "apps-check");

// The lines after the first line that matches.
function after(lines: string[], marker: RegExp): string[] {
  const at = lines.findIndex((line) => marker.test(line));
  if (at < 0) throw new Error(`no line ${marker}`);
  return lines.slice(at + 1);
}

describe("OsUsers.tla copies the steps of the root command in order", () => {
  it("a new user: enable_systemd, then enable's root check and go-on", () => {
    const enable = body(SCRIPT, "enable");
    expect([
      ...stepsOf(body(SCRIPT, "enable_systemd")),
      ...stepsOf(after(enable, /^\s*enable_systemd "\$user_id"/)),
    ]).toEqual(tuple("ENABLE_NEW_STEPS"));
  });

  it("a reopen and a resume (their systemd branch)", () => {
    expect(stepsOf(withoutBranch(body(SCRIPT, "reopen"), CONTAINER))).toEqual(
      tuple("REOPEN_STEPS"),
    );
    expect(stepsOf(withoutBranch(body(SCRIPT, "resume"), CONTAINER))).toEqual(
      tuple("RESUME_STEPS"),
    );
  });

  it("an existing user (enable_existing; its join is a resume)", () => {
    expect(stepsOf(body(SCRIPT, "enable_existing"))).toEqual(
      tuple("ENABLE_EXISTING_STEPS"),
    );
  });

  it("a disable: the office first, then the teardown by the mark's kind, or nothing when the user stays", () => {
    const all = body(SCRIPT, "disable");
    expect(body(SCRIPT, "office_disable")[0]).toBe('  admin disable "$1"');
    // The branch of an answer that names apps: the office refused, root stops
    // them and asks again.
    const named = all.findIndex((l) => /^ {2}if \(\(\$\{#APP_NAMES/.test(l));
    const namedEnd = all.findIndex((l, i) => i > named && l === "  fi");
    expect(named).toBeGreaterThan(-1);
    const keep = all.slice(named, namedEnd);
    expect(stepsOf(all.slice(0, named))).toEqual(["office-disable"]);
    expect(stepsOf(keep)).toEqual(["apps-stop", "office-disable"]);
    const disable = [...all.slice(0, named), ...all.slice(namedEnd + 1)];
    // disable() itself changes nothing on the user but through the office.
    expect(plain(stepsOf(disable))).toEqual(["office-disable"]);
    const office = disable.findIndex((l) => /\boffice_disable\b/.test(l));
    const stays = disable.findIndex((l) => /\.userStays\b/.test(l));
    const made = disable.findIndex((l) =>
      /^\s*disable_systemd "\$member"/.test(l),
    );
    const adopted = disable.findIndex((l) =>
      /^\s*disable_adopted "\$member"/.test(l),
    );
    expect(office).toBeGreaterThan(-1);
    expect(stays).toBeGreaterThan(office);
    expect(made).toBeGreaterThan(stays);
    expect(adopted).toBeGreaterThan(stays);
    // The userStays branch returns before any teardown.
    const staysEnd = disable.findIndex((l, i) => i > stays && l === "  fi");
    expect(disable.slice(stays, staysEnd)).toContain("    return 0");
    for (const [kind, steps] of [
      ["SHARED_", stepsOf(disable.slice(stays, staysEnd + 1))],
      ["", stepsOf(body(SCRIPT, "disable_systemd"))],
      ["ADOPTED_", stepsOf(body(SCRIPT, "disable_adopted"))],
    ] as const) {
      expect(tuple(`KEEP_${kind}STEPS`)).toEqual([...stepsOf(keep), ...steps]);
      expect(tuple(`DISABLE_${kind}STEPS`)).toEqual([
        "office-disable",
        ...plain(steps),
      ]);
    }
  });

  // The model's kill-all ends every process of the uid in one step: kill -1
  // from a process of that uid (setpriv --reuid, real and effective), which
  // the kernel delivers with no fork in between. procps signals nothing for
  // `-s KILL -- -1`, so that form is not a kill.
  it("kill-all: one kill -1 as the user, with no loop", () => {
    const lines = body(SCRIPT, "kill_all_of");
    const kills = lines.filter((l) =>
      /\bsetpriv\b.*--reuid[= ]"?\$\w+"?.*\bkill -(KILL|SIGKILL|9) -- -1\b/.test(
        l,
      ),
    );
    expect(kills.length).toBe(1);
    expect(lines.filter((l) => /\b(pkill|while|until|for)\b/.test(l))).toEqual(
      [],
    );
  });
});

describe("OsUsers.tla copies the modes and groups of the root command", () => {
  it("the privileged groups", () => {
    const groups = SCRIPT.match(/^PRIVILEGED_GROUPS=\(([^)]*)\)$/m)?.[1];
    expect(groups).toBeDefined();
    expect(stringSet(def("PRIVILEGED_GROUPS"), "PRIVILEGED_GROUPS")).toEqual(
      groups!.trim().split(/\s+/).sort(),
    );
  });

  it("the share: the user's primary group from every caller, and its mode", () => {
    const share = body(SCRIPT, "make_share");
    expect(share).toContain("  local os_user=$1 gid=$2 share=$SHARE_ROOT/$1");
    const mode = share
      .map((l) =>
        l.match(
          /\binstall -d -o "\$SERVICE_USER" -g "\$gid" -m (\d+) "\$share"/,
        ),
      )
      .find(Boolean)?.[1];
    expect(mode).toBeDefined();
    expect(str(def("SHARE_MODE"), "SHARE_MODE")).toBe(mode!);

    // Every call passes "$gid", and each caller sets gid only from id -g.
    const callers = [...SCRIPT.matchAll(/^([a-z_]+)\(\) \{$/gm)]
      .map((m) => m[1])
      .filter((name) => name !== "make_share")
      .filter((name) =>
        body(SCRIPT, name).some((l) => /\bmake_share\b/.test(l)),
      );
    expect(callers.length).toBeGreaterThan(0);
    const primary = callers.every((name) => {
      const lines = body(SCRIPT, name);
      const calls = lines.filter((l) => /\bmake_share\b/.test(l));
      const sets = lines.flatMap((l) => l.match(/\bgid=/g) ?? []).length;
      const fromId = lines.flatMap(
        (l) => l.match(/\bgid=\$\(id -g "\$os_user"\)/g) ?? [],
      ).length;
      return (
        calls.every((l) => /\bmake_share "\$os_user" "\$gid"/.test(l)) &&
        sets > 0 &&
        fromId === sets
      );
    });
    expect(str(def("SHARE_GROUP"), "SHARE_GROUP")).toBe(
      primary ? "primary" : "not only the primary group",
    );
  });

  it("the mode of a new home", () => {
    const mode = body(SCRIPT, "enable_systemd")
      .map((l) => l.match(/\bchmod (\d+) "\$home"/))
      .find(Boolean)?.[1];
    expect(mode).toBeDefined();
    expect(str(def("HOME_MODE"), "HOME_MODE")).toBe(mode!);
  });
});

describe("OsUsers.tla copies the runner unit", () => {
  const value = (key: string): string[] =>
    UNIT.split("\n")
      .filter((line) => line.startsWith(`${key}=`))
      .map((line) => line.slice(key.length + 1));

  it("the user, the run dir and its socket, no new privileges and the restart", () => {
    expect([str(def("UNIT_USER"), "UNIT_USER")]).toEqual(value("User"));
    expect([
      str(def("UNIT_RUNTIME_DIR_MODE"), "UNIT_RUNTIME_DIR_MODE"),
    ]).toEqual(value("RuntimeDirectoryMode"));
    expect([
      str(def("UNIT_NO_NEW_PRIVILEGES"), "UNIT_NO_NEW_PRIVILEGES"),
    ]).toEqual(value("NoNewPrivileges"));
    expect([str(def("UNIT_RESTART"), "UNIT_RESTART")]).toEqual(
      value("Restart"),
    );
    const [exec] = value("ExecStart");
    const argv = exec.split(" ");
    const flag = (name: string) => argv[argv.indexOf(name) + 1];
    expect(str(def("UNIT_SOCKET_MODE"), "UNIT_SOCKET_MODE")).toBe(
      flag("--socket-mode"),
    );
    // K2 and K5: the socket is in the unit's own RuntimeDirectory, which
    // systemd makes under /run and removes when the unit stops.
    const [dir] = value("RuntimeDirectory");
    expect(dir).toBeDefined();
    expect(flag("--socket")).toBe(`/run/${dir}/runner.sock`);
  });
});

describe("OsUsers.tla copies the rescue lockdown and unlock", () => {
  it("lockdown --stop on a host install, in order", () => {
    const host = withoutBranch(body(RESCUE, "cmd_lockdown"), CONTAINER_KIND);
    const managers = stepsOf(
      body(RESCUE, "stop_member_managers"),
      RESCUE_STEPS,
    );
    expect(
      stepsOf(host, RESCUE_STEPS).flatMap((step) =>
        step === "member-managers" ? managers : [step],
      ),
    ).toEqual(tuple("LOCKDOWN_STOP_STEPS"));
  });

  it("unlock on a host install, in order", () => {
    const host = withoutBranch(body(RESCUE, "cmd_unlock"), CONTAINER_KIND);
    expect(stepsOf(host, RESCUE_STEPS)).toEqual(tuple("UNLOCK_STEPS"));
  });
});

describe("the model reads what the block copies", () => {
  // The models check.sh runs bind the step orders in their .cfg files
  // (DisableOrder <- DISABLE_STEPS); every other name must appear in the
  // model itself. A copied constant that nothing reads proves nothing.
  it("uses every name of the block", () => {
    const names = [...DEFS.keys()];
    expect(names.length).toBeGreaterThan(0);
    const model = afterBlock(SPEC);
    const cfgs = readdirSync(HERE)
      .filter((f) => f.endsWith(".cfg"))
      .map((f) => readFileSync(join(HERE, f), "utf8"))
      .join("\n");
    const unused = names.filter(
      (name) =>
        !new RegExp(`\\b${name}\\b`).test(model) &&
        !new RegExp(`<-\\s*${name}\\b`).test(cfgs),
    );
    expect(unused).toEqual([]);
  });

  // The models whose verdict is about the code take the code's orders. The
  // MCEnable* models are the ones in which each kind of enable runs to go-on
  // (their witnesses, check.sh).
  // Task 41ecf13c: the code is fixed, so the models of its findings (H1,
  // G2, G1) check the code and hold; each finding keeps a mutant with the
  // old shape (MCCloseAtomic, MCCloseFixedLoop, MCRootGrantLate,
  // MCAdoptedSharedGroupNoCheck).
  it.each([
    "MCCode",
    "MCClose",
    "MCEnableNew",
    "MCEnableReopen",
    "MCEnableExisting",
    "MCEnableResume",
    "MCRootGrant",
    "MCAdoptedSharedGroup",
    "MCReopenOther",
    "MCAppsShared",
    "MCAppsAdopted",
    "MCAppsReopen",
  ])("%s runs the code's step orders", (model) => {
    const cfg = readFileSync(join(HERE, `${model}.cfg`), "utf8");
    const bound = (constant: string) =>
      cfg.match(new RegExp(`^\\s*${constant}\\s*<-\\s*(\\w+)\\s*$`, "m"))?.[1];
    expect({
      DisableOrder: bound("DisableOrder"),
      ReopenOrder: bound("ReopenOrder"),
      ResumeOrder: bound("ResumeOrder"),
      NewOrder: bound("NewOrder"),
      ExistingOrder: bound("ExistingOrder"),
      KeepOrder: bound("KeepOrder"),
    }).toEqual({
      DisableOrder: "DISABLE_STEPS",
      ReopenOrder: "REOPEN_STEPS",
      ResumeOrder: "RESUME_STEPS",
      NewOrder: "ENABLE_NEW_STEPS",
      ExistingOrder: "ENABLE_EXISTING_STEPS",
      KeepOrder: "KEEP_STEPS",
    });
    // Task 41ecf13c: the code refuses a primary group that is not the
    // user's own (check_existing_user and the trusted check).
    expect(cfg).toMatch(/^\s*PrivateGroupCheck\s*=\s*TRUE\s*$/m);
    // Task 7db754d2: the code reopens a made user only for a member that
    // ran on it (enable, ran_on).
    expect(cfg).toMatch(/^\s*ReopenOnlyRan\s*=\s*TRUE\s*$/m);
    // Task 0b07e33e: the code stops the apps, twice, when it keeps the files.
    expect(cfg).toMatch(/^\s*StopApps\s*=\s*TRUE\s*$/m);
    expect(cfg).toMatch(/^\s*CheckApps\s*=\s*TRUE\s*$/m);
  });

  // MCAdoptedSharedGroup holds only if go-on's refusal runs in it (a model
  // in which the member never reaches go-on holds by default): its witness
  // is checked on it.
  it("the private group refusal is reached in MCAdoptedSharedGroup", () => {
    const check = readFileSync(join(HERE, "check.sh"), "utf8");
    expect(check).toMatch(/\[W_PrivateGroupRefused\]=MCAdoptedSharedGroup\b/);
    expect(check).toMatch(/\bW_PrivateGroupRefused\b(?![\]=])/);
  });

  // Task 7db754d2: likewise MCReopenOther holds only if mB's enable reaches
  // the reopen refusal.
  it("the reopen refusal is reached in MCReopenOther", () => {
    const check = readFileSync(join(HERE, "check.sh"), "utf8");
    expect(check).toMatch(/\[W_ReopenRefused\]=MCReopenOther\b/);
    expect(check).toMatch(/\bW_ReopenRefused\b(?![\]=])/);
  });

  // Task 0b07e33e: each apps model holds only if a disable that keeps the
  // files finds an app in it. Task c59d2df1: and only if a disable meets a
  // runner that is down, refused without --keep-files and passed with it.
  it.each([
    ["W_AppsStopRefused", "MCAppsShared"],
    ["W_AppsCheckedShared", "MCAppsShared"],
    ["W_AppsCheckedAdopted", "MCAppsAdopted"],
    ["W_AppsCheckedLast", "MCAppsReopen"],
    ["W_AppsAfterReopen", "MCAppsReopen"],
    ["W_DisableRefusedApp", "MCAppsShared"],
    ["W_DisableRefusedNoApp", "MCAppsShared"],
    ["W_KeepRunnerDown", "MCAppsShared"],
  ])("%s is reached in %s", (witness, model) => {
    const check = readFileSync(join(HERE, "check.sh"), "utf8");
    expect(check).toContain(`[${witness}]=${model}`);
    expect(check).toMatch(new RegExp(`\\b${witness}\\b(?![\\]=])`));
  });
});
