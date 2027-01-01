// The conformance block of Update.tla against the two shell scripts it
// copies: scripts/update.sh and deploy/install.sh (deps-only mode and the
// units it writes). A phase, recovery arm, record order, deps-only step,
// firewall constant, trap or unit setting that changes in the scripts fails
// here until the spec decides about it. Each action's
// `\* code: <path> <function>` line must name a function that still exists.
// The guards themselves are not compared: formal/update/README.md says how
// they are kept honest.
//
// The scripts are read as text. Heredoc bodies are blanked first, so the
// scripts install.sh embeds (each with its own traps and its own main) never
// count as the installer's code.

import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseConformanceBlock,
  str,
  stringMap,
  stringSet,
  strings,
  type TlaValue,
} from "../tla-literal.ts";

const ROOT = join(import.meta.dir, "../..");
const SPEC = readFileSync(join(import.meta.dir, "Update.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);

function def(name: string): TlaValue {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}
const seqOf = (name: string): string[] => {
  const v = def(name);
  if (v.kind !== "seq") throw new Error(`${name}: expected a sequence`);
  return strings(v, name);
};
const setOf = (name: string): string[] => stringSet(def(name), name);
const mapOf = (name: string): Record<string, string> =>
  stringMap(def(name), name);
const strOf = (name: string): string => str(def(name), name);
const sorted = (items: Iterable<string>): string[] => [...items].sort();

// ---- Shell side ----

// The script with every heredoc body blanked (line numbers kept). Throws
// when a heredoc never ends: a false opener would blank the rest of the
// file and every later check would read nothing.
function blankHeredocs(text: string, path: string): string {
  const lines = text.split("\n");
  const pending: { delim: string; strip: boolean }[] = [];
  const out: string[] = [];
  for (const line of lines) {
    const open = pending[0];
    if (open) {
      const probe = open.strip ? line.replace(/^\t+/, "") : line;
      if (probe === open.delim) pending.shift();
      out.push("");
      continue;
    }
    out.push(line);
    if (/^\s*#/.test(line)) continue;
    for (const m of line.matchAll(
      /(?<!<)<<(?!<)(-?)\s*\\?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/g,
    )) {
      pending.push({ delim: m[3]!, strip: m[1] === "-" });
    }
  }
  if (pending.length > 0)
    throw new Error(`${path}: heredoc ${pending[0]!.delim} never ends`);
  return out.join("\n");
}

const scripts = new Map<string, string>();
function script(path: string): string {
  let text = scripts.get(path);
  if (text === undefined) {
    text = blankHeredocs(readFileSync(join(ROOT, path), "utf8"), path);
    scripts.set(path, text);
  }
  return text;
}
// The raw text, heredocs included (for the unit files install.sh writes).
const raw = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The body of shell function `name` in `path`: the lines after its header up
// to the closing brace at the header's indent (a top-level function may close
// with " }"). A one-line function is its header line. Throws unless the
// function is defined exactly once.
function body(path: string, name: string): string {
  const lines = script(path).split("\n");
  const header = new RegExp(`^(\\s*)${escape(name)}\\(\\)\\s*\\{(.*)$`);
  const hits = lines
    .map((line, i) => ({ m: header.exec(line), i }))
    .filter((h) => h.m);
  if (hits.length !== 1)
    throw new Error(`${path}: ${name} is defined ${hits.length} times`);
  const { m, i } = hits[0]!;
  if (/\}\s*$/.test(m![2]!)) return m![2]!;
  const indent = m![1]!;
  const close = new RegExp(
    indent === "" ? "^ ?\\}\\s*$" : `^${escape(indent)}\\}\\s*$`,
  );
  const end = lines.findIndex((line, j) => j > i && close.test(line));
  if (end < 0) throw new Error(`${path}: ${name} has no closing brace`);
  return lines.slice(i + 1, end).join("\n");
}

const defined = (path: string, name: string): boolean =>
  new RegExp(`^\\s*${escape(name)}\\(\\)\\s*\\{`, "m").test(script(path));

// The names of `phase X` calls in text, in order.
const phaseCalls = (text: string): string[] =>
  [...text.matchAll(/^\s*phase ([a-z-]+)\s*$/gm)].map((m) => m[1]!);

// The arms of the `case $failed_phase in ... esac` in text: each label (a
// `*` arm is "*") with the text of its arm.
function caseArms(text: string): { label: string; text: string }[] {
  const start = text.indexOf("case $failed_phase in");
  const end = text.indexOf("esac", start);
  if (start < 0 || end < 0) throw new Error("no case $failed_phase");
  const arms: { labels: string[]; text: string }[] = [];
  let open: { labels: string[]; text: string } | null = null;
  for (const line of text.slice(start, end).split("\n").slice(1)) {
    if (!open) {
      const m = /^\s*([a-z*-]+(?:\s*\|\s*[a-z*-]+)*)\)(.*)$/.exec(line);
      if (!m) {
        if (line.trim() !== "") throw new Error(`not an arm label: ${line}`);
        continue;
      }
      open = { labels: m[1]!.split("|").map((l) => l.trim()), text: m[2]! };
    } else {
      open.text += "\n" + line;
    }
    if (open.text.includes(";;")) {
      arms.push(open);
      open = null;
    }
  }
  if (open) throw new Error("an arm with no ;;");
  return arms.flatMap((a) =>
    a.labels.map((label) => ({ label, text: a.text })),
  );
}

// The recovery an arm runs: the first of `recoveries` it calls, or "die"
// when it calls none of them.
function recoveryOf(text: string, recoveries: string[]): string {
  return (
    recoveries.find((r) =>
      new RegExp(`(^|[\\s;&|(])${escape(r)}(\\s|;|$)`, "m").test(text),
    ) ?? "die"
  );
}

const UPDATE = "scripts/update.sh";
const INSTALL = "deploy/install.sh";

// ---- The block ----

describe("Update.tla conformance block", () => {
  it("holds exactly the definitions this test compares", () => {
    expect(sorted(DEFS.keys())).toEqual(
      sorted([
        "PHASES",
        "KEEP_BEFORE",
        "REPAIR_PHASES",
        "ON_ERROR_ARMS",
        "REPAIR_ERROR_ARMS",
        "REPAIR_ERROR_RESTORES",
        "ERR_TRAP_OFF_PHASE",
        "FINALIZE_ORDER",
        "REPAIR_FINALIZE_ORDER",
        "DEPS_ONLY_ORDER",
        "WEB_RULES",
        "FIREWALL_RECORD_KINDS",
        "UPDATER_SIGNALS",
        "ON_SIGNAL_RECOVERY",
        "ON_SIGNAL_RETURN_PHASE",
        "RECOVERY_FUNCTIONS",
        "SIGNALS_IGNORED_IN_RECOVERY",
        "INSTALLER_TRAPS",
        "UPDATE_UNIT_TYPE",
        "SERVICE_RESTART",
        "SERVICE_WANTED_BY",
      ]),
    );
  });

  // main's phases with git_prepare's moving path in place of the prepare
  // call. git_prepare's already-on-target arm exits before that path.
  it("PHASES is update.sh's phase order for an update that moves the checkout", () => {
    const main = body(UPDATE, "main");
    const prepare = body(UPDATE, "git_prepare");
    const armEnd = prepare.indexOf(
      "trap - ERR",
      prepare.indexOf("trap repair_error ERR"),
    );
    const exit = prepare.indexOf("exit 0", armEnd);
    expect(armEnd).toBeGreaterThan(0);
    expect(exit).toBeGreaterThan(armEnd);
    const moving = phaseCalls(prepare.slice(exit));
    const call = main.indexOf('"${DEPLOYMENT_KIND}_prepare"');
    expect(call).toBeGreaterThan(0);
    const order = [
      ...phaseCalls(main.slice(0, call)),
      ...moving,
      ...phaseCalls(main.slice(call)),
    ];
    expect(order).toEqual(seqOf("PHASES"));
  });

  // After the already-on-target arm's exit, so only an update that moves the
  // checkout runs it.
  it("KEEP_BEFORE is where git_prepare keeps the commits it replaces", () => {
    const [keep, phase] = seqOf("KEEP_BEFORE");
    const prepare = body(UPDATE, "git_prepare");
    const moving = prepare.slice(prepare.lastIndexOf("exit 0"));
    const at = moving.search(new RegExp(`^\\s*${escape(keep!)}\\s*$`, "m"));
    expect(at).toBeGreaterThan(0);
    expect(phaseCalls(moving.slice(0, at))).toEqual([]);
    expect(phaseCalls(moving.slice(at))[0]).toBe(phase!);
  });

  // The arm enters deps once for the Bun switch and once for the system
  // dependencies; the model holds one deps phase.
  it("REPAIR_PHASES is the already-on-target arm's phase order", () => {
    const prepare = body(UPDATE, "git_prepare");
    const from = prepare.indexOf("trap repair_error ERR");
    const to = prepare.indexOf("trap - ERR", from);
    expect(from).toBeGreaterThan(0);
    const calls = phaseCalls(prepare.slice(from, to));
    const once = calls.filter((p, i) => p !== calls[i - 1]);
    expect(once).toEqual(seqOf("REPAIR_PHASES"));
  });

  it("ON_ERROR_ARMS is on_error's recovery per phase, every other phase a plain die", () => {
    const arms = caseArms(body(UPDATE, "on_error"));
    const recoveries = [
      "fail_build",
      "fail_deps",
      "fail_ready",
      "restore_bun",
      "restore_old_code",
    ];
    const got: Record<string, string> = {};
    for (const { label, text } of arms) {
      const r = recoveryOf(text, recoveries);
      if (label === "*") expect(r).toBe("die");
      else if (r !== "die") got[label] = r;
    }
    expect(got).toEqual(mapOf("ON_ERROR_ARMS"));
    expect(arms.some((a) => a.label === "*")).toBe(true);
  });

  it("the main recoveries rebuild the old code (restore_old_code)", () => {
    expect(recoveryOf(body(UPDATE, "fail_build"), ["restore_old_code"])).toBe(
      "restore_old_code",
    );
    expect(recoveryOf(body(UPDATE, "fail_ready"), ["restore_old_code"])).toBe(
      "restore_old_code",
    );
  });

  // repair_error first puts the provisional tag back, then runs its arm:
  // deps goes on to on_error, restart stops and starts the service once,
  // and every other phase is a plain die (no rollback of any kind).
  it("REPAIR_ERROR_ARMS and REPAIR_ERROR_RESTORES match repair_error", () => {
    const text = body(UPDATE, "repair_error");
    const caseAt = text.indexOf("case $failed_phase in");
    const restores = strOf("REPAIR_ERROR_RESTORES");
    const restoreAt = text.indexOf(restores);
    expect(restoreAt).toBeGreaterThanOrEqual(0);
    expect(restoreAt).toBeLessThan(caseAt);
    const got: Record<string, string> = {};
    for (const { label, text: arm } of caseArms(text)) {
      const r = recoveryOf(arm, ["on_error", "svc start"]);
      if (label === "*") expect(r).toBe("die");
      else if (r !== "die") got[label] = r;
    }
    expect(got).toEqual(mapOf("REPAIR_ERROR_ARMS"));
  });

  // main turns the ERR trap off when it enters this phase, before the
  // finalize call: a failure there exits under set -e with no final status.
  it("ERR_TRAP_OFF_PHASE is where main drops its ERR trap", () => {
    const main = body(UPDATE, "main");
    const off = [...main.matchAll(/^\s*trap - ERR\s*$/gm)];
    expect(off.length).toBe(1);
    const before = phaseCalls(main.slice(0, off[0]!.index));
    expect(before.at(-1)).toBe(strOf("ERR_TRAP_OFF_PHASE"));
    expect(main.indexOf('"${DEPLOYMENT_KIND}_finalize"')).toBeGreaterThan(
      off[0]!.index!,
    );
  });

  // Each step of a finalize order is a function of update.sh, called in
  // that order, and the body calls no other record, prune, refresh, write,
  // clear or drop function.
  function expectFinalizeOrder(fn: string, constant: string): void {
    const text = body(UPDATE, fn);
    const order = seqOf(constant);
    for (const name of order) expect(defined(UPDATE, name)).toBe(true);
    const at = order.map((name) =>
      text.search(new RegExp(`^\\s*${escape(name)}\\b`, "m")),
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const calls = [
      ...text.matchAll(
        /^\s*((?:record|prune|refresh|write|clear|settle|drop)_[a-z_]+)\b/gm,
      ),
    ].map((m) => m[1]!);
    expect(sorted(new Set(calls))).toEqual(sorted(order));
  }

  it("FINALIZE_ORDER is git_finalize's writes, in order and complete", () => {
    expectFinalizeOrder("git_finalize", "FINALIZE_ORDER");
  });

  // The already-on-target arm's finalize (after a restart, or for a record
  // that lags) is one function, called after the arm's `phase finalize`.
  it("REPAIR_FINALIZE_ORDER is repair_finalize's writes, in order and complete", () => {
    expectFinalizeOrder("repair_finalize", "REPAIR_FINALIZE_ORDER");
    const prepare = body(UPDATE, "git_prepare");
    const from = prepare.indexOf("trap repair_error ERR");
    const to = prepare.indexOf("trap - ERR", from);
    const arm = prepare.slice(from, to);
    const fin = arm.search(/^\s*phase finalize\s*$/m);
    expect(fin).toBeGreaterThan(0);
    expect(arm.slice(fin).search(/^\s*repair_finalize\b/m)).toBeGreaterThan(0);
  });

  it("DEPS_ONLY_ORDER is deps_only's order of the steps the model holds", () => {
    const text = body(INSTALL, "deps_only");
    const at = seqOf("DEPS_ONLY_ORDER").map((name) => {
      expect(defined(INSTALL, name)).toBe(true);
      return text.search(new RegExp(`^\\s*${escape(name)}\\b`, "m"));
    });
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("WEB_RULES and FIREWALL_RECORD_KINDS match the installer", () => {
    const text = script(INSTALL);
    const rules = ["WEB_HTTP_RULE", "WEB_HTTPS_RULE"].map((n) => {
      const m = new RegExp(`^${n}=(\\S+)$`, "m").exec(text);
      if (!m) throw new Error(`no ${n}`);
      return m[1]!;
    });
    expect(sorted(rules)).toEqual(setOf("WEB_RULES"));
    const kinds = [
      ...body(INSTALL, "restore_recorded_firewall_rules").matchAll(
        /\$kind == (kind=[a-z]+)/g,
      ),
    ].map((m) => m[1]!);
    expect(sorted(new Set(kinds))).toEqual(setOf("FIREWALL_RECORD_KINDS"));
  });

  it("UPDATER_SIGNALS are the signals main sends to on_signal", () => {
    const traps = [
      ...body(UPDATE, "main").matchAll(/^\s*trap '?on_signal'? ([A-Z ]+)$/gm),
    ];
    expect(traps.length).toBe(1);
    expect(sorted(traps[0]![1]!.trim().split(/\s+/))).toEqual(
      setOf("UPDATER_SIGNALS"),
    );
  });

  // The recoveries on_signal goes on to; the rest of what it does is
  // traps, a log line, die or return.
  it("ON_SIGNAL_RECOVERY is the recoveries on_signal runs", () => {
    const text = body(UPDATE, "on_signal");
    const candidates = [
      "on_error",
      "repair_error",
      "fail_build",
      "fail_deps",
      "fail_ready",
      "restore_old_code",
      "restore_bun",
      "restore_repair_tag",
    ];
    const calls = candidates.filter((f) =>
      new RegExp(`(^|[\\s;&|({])${escape(f)}(\\s|;|$)`, "m").test(text),
    );
    expect(sorted(calls)).toEqual(setOf("ON_SIGNAL_RECOVERY"));
    for (const f of calls) expect(defined(UPDATE, f) ? f : `${f}?`).toBe(f);
  });

  // on_signal returns, and so lets the run go on, only in a branch that
  // tests the phase.
  it("ON_SIGNAL_RETURN_PHASE is the phase in which on_signal returns", () => {
    const lines = body(UPDATE, "on_signal").split("\n");
    const phases = new Set<string>();
    lines.forEach((line, i) => {
      if (!/(^|[\s;{])return(\s|;|$)/.test(line)) return;
      const test = lines
        .slice(0, i + 1)
        .findLast((l) => /\$\{?PHASE\}?"? == /.test(l));
      if (!test) throw new Error(`a return outside a phase test: ${line}`);
      for (const m of test.matchAll(/\$\{?PHASE\}?"? == "?([a-z-]+)/g))
        phases.add(m[1]!);
    });
    expect(sorted(phases)).toEqual([strOf("ON_SIGNAL_RETURN_PHASE")]);
  });

  // Every recovery goes on through the stop signals before it does anything
  // else, so a second signal does not cut it short: its handler only returns,
  // except in a shutdown of the machine, and its commands ignore them
  // (scripts/update-sh-stop.test.ts and update-sh-resume.test.ts run both).
  // on_signal ignores them before it runs a recovery or returns.
  it("SIGNALS_IGNORED_IN_RECOVERY: begin_recovery ignores them outside a shutdown, and every recovery and on_signal ignore them first", () => {
    const ignored = (text: string): string[] => {
      const m = /^\s*(?:\S.*?\s)?trap '' ([A-Z ]+?)\s*(?:;|\}|$)/m.exec(text);
      return m ? sorted(m[1]!.trim().split(/\s+/)) : [];
    };
    const signals = setOf("SIGNALS_IGNORED_IN_RECOVERY");
    expect(signals).toEqual(setOf("UPDATER_SIGNALS"));
    const handlers = [
      ...body(UPDATE, "begin_recovery").matchAll(
        /^\s*trap '([^']*)' ([A-Z ]+)$/gm,
      ),
    ];
    expect(handlers.map((m) => m[1])).toEqual([
      "shutting_down && stop_for_shutdown",
    ]);
    expect(sorted(handlers[0]![2]!.trim().split(/\s+/))).toEqual(signals);
    expect(ignored(body(UPDATE, "shielded"))).toEqual(signals);
    for (const f of setOf("RECOVERY_FUNCTIONS")) {
      const first = body(UPDATE, f)
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l !== "" && !l.startsWith("#") && !l.startsWith("local "));
      expect([f, first]).toEqual([f, "begin_recovery"]);
    }
    const onSignal = body(UPDATE, "on_signal");
    expect(ignored(onSignal)).toEqual(signals);
    const trapAt = onSignal.search(/trap '' /);
    const after = [
      ...setOf("ON_SIGNAL_RECOVERY").map((f) =>
        onSignal.search(new RegExp(`(^|[\\s;&|({])${escape(f)}(\\s|;|$)`, "m")),
      ),
      onSignal.search(/(^|[\s;{])return(\s|;|$)/m),
    ];
    for (const at of after) expect(at).toBeGreaterThan(trapAt);
  });

  // The installer's own traps (heredoc bodies are other scripts). Only the
  // top level sets one that lasts. Each stop signal has one there (F4), and
  // it runs report_failure, which restores Caddy.
  it("INSTALLER_TRAPS are the installer's top-level traps, one for each stop signal, each running report_failure", () => {
    const text = script(INSTALL);
    const traps = [
      ...text.matchAll(/^trap (?!- )('[^']*'|\S+) ([A-Z ]+)$/gm),
    ].flatMap((m) =>
      m[2]!
        .trim()
        .split(/\s+/)
        .map((signal) => ({ signal, action: m[1]!.replace(/^'|'$/g, "") })),
    );
    expect(sorted(new Set(traps.map((t) => t.signal)))).toEqual(
      setOf("INSTALLER_TRAPS"),
    );
    for (const stop of ["TERM", "INT", "HUP"]) {
      expect(setOf("INSTALLER_TRAPS")).toContain(stop);
      const actions = traps.filter((t) => t.signal === stop);
      expect(actions.length).toBe(1);
      // The action, or the installer function it calls first.
      const fn = actions[0]!.action.split(/\s+/)[0]!;
      const runs = defined(INSTALL, fn)
        ? body(INSTALL, fn)
        : actions[0]!.action;
      expect(`${stop}: ${/\breport_failure\b/.test(runs)}`).toBe(
        `${stop}: true`,
      );
    }
  });

  // The system unit install_updater (and deps_only, on a box that has it)
  // writes for the in-UI trigger.
  it("UPDATE_UNIT_TYPE matches isomux-update@.service, with the default kill mode", () => {
    expect(script(INSTALL)).toMatch(
      /^UPDATE_UNIT=\/etc\/systemd\/system\/isomux-update@\.service$/m,
    );
    expect(body(INSTALL, "install_updater")).toMatch(
      /^\s*write_update_unit\b/m,
    );
    const unit = unitText(raw(INSTALL), '"$UPDATE_UNIT"', "write_update_unit");
    expect(/^Type=(\S+)$/m.exec(unit)?.[1]).toBe(strOf("UPDATE_UNIT_TYPE"));
    expect(unit).not.toMatch(/^KillMode=/m);
    expect(unit).not.toMatch(/^KillSignal=/m);
  });

  it("SERVICE_RESTART and SERVICE_WANTED_BY match isomux.service", () => {
    const unit = unitText(
      raw(INSTALL),
      "/etc/systemd/system/isomux.service",
      "install_service",
    );
    expect(/^Restart=(\S+)$/m.exec(unit)?.[1]).toBe(strOf("SERVICE_RESTART"));
    expect(/^WantedBy=(\S+)$/m.exec(unit)?.[1]).toBe(
      strOf("SERVICE_WANTED_BY"),
    );
  });

  // Each action's `\* code: <path> <function>` line names a function that
  // exists, so a rename or a removal sends the reader back to the spec.
  it("names, for each model action, a function that still exists", () => {
    const refs = [...SPEC.matchAll(/\\\* code: (\S+) (\S+)/g)].map(
      ([, path, name]) => ({ path: path!, name: name! }),
    );
    expect(refs.length).toBeGreaterThan(0);
    const missing = refs
      .filter(({ path, name }) =>
        !existsSync(join(ROOT, path))
          ? true
          : path.endsWith(".sh")
            ? !defined(path, name)
            : !new RegExp(`(function|const|let)\\s+${escape(name)}\\b`).test(
                raw(path),
              ),
      )
      .map(({ path, name }) => `${path} ${name}`);
    expect(missing).toEqual([]);
  });
});

// The text of the heredoc that writes `file` inside function `fn` of the raw
// installer: from the `write_file <file> ... <<DELIM` line to DELIM.
function unitText(text: string, file: string, fn: string): string {
  const lines = text.split("\n");
  const header = lines.findIndex((l) =>
    new RegExp(`^${escape(fn)}\\(\\)\\s*\\{`).test(l),
  );
  if (header < 0) throw new Error(`no ${fn}`);
  const open = lines.findIndex(
    (l, i) =>
      i > header &&
      l.includes(`write_file ${file} `) &&
      /<<-?\s*['"]?[A-Z_]+/.test(l),
  );
  if (open < 0) throw new Error(`${fn} writes no ${file}`);
  const delim = /<<-?\s*['"]?([A-Z_]+)/.exec(lines[open]!)![1]!;
  const close = lines.findIndex((l, i) => i > open && l === delim);
  if (close < 0) throw new Error(`${file}: heredoc ${delim} never ends`);
  return lines.slice(open + 1, close).join("\n");
}
