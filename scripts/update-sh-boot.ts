// A machine around the updater's sandbox (scripts/update-sh-fixture.ts), for
// an update that a power cut, a kill or a shutdown ends: what is on the disk
// (the release of the checkout, of node_modules and of the built UI, and the
// Bun), an office that answers only when these are one release, and a boot
// that starts the units the updater left as systemd does.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  bunVersion,
  fx,
  journalPath,
  OLD_BUN,
  readJournal,
  serviceState,
  sh,
  UPDATE_SH,
} from "./update-sh-fixture.ts";
import { parseExec, unitValues } from "./update-sh-units.ts";

export const TAG = "v2026.7.20";
const RESUME = "isomux-update-resume";
const UNITS = new URL("./update-sh-units.ts", import.meta.url).pathname;

export type Release = "old" | "new";
export interface World {
  app: string;
  modules: string;
  ui: string;
  bun: string;
}
// One start of the office: what it loaded, and the progress record then.
export interface OfficeStart extends World {
  progress: string;
  updater: "alive" | "dead";
}

const worldLog = () => join(fx.base, "office-starts.log");
const read = (path: string) =>
  existsSync(path) ? readFileSync(path, "utf8").trim() : "-";

// Call it after buildFixture: the box runs the old release, whole.
// `newBun`: the Bun the new release pins. `bad`: a release that never answers.
export function trackWorld(
  opts: { newBun?: string; bad?: Release } = {},
): void {
  appendFileSync(
    join(fx.repo, ".git", "info", "exclude"),
    "node_modules\nui/dist\n",
  );
  writeRelease("node_modules", "old\n");
  writeRelease(join("ui", "dist"), "old\n");
  writeFileSync(fx.readyFlag, "");
  const bin = join(fx.base, "bin");
  writeFileSync(
    join(bin, "office-start"),
    `#!/usr/bin/env bash
[[ $(cat "$STUB_STATE") != active ]] || exit 0
if ! "${process.execPath}" "${UNITS}" "$XDG_CONFIG_HOME/systemd/user/isomux.service.d"; then
  echo refused >> "$WORLD_LOG"
  exit 0
fi
cd "${fx.repo}" || exit 1
of() { cat "$1" 2>/dev/null || echo -; }
app=$(of app.txt | tr -d '\\0') modules=$(of node_modules/release) ui=$(of ui/dist/release)
bun=$(STUB_LOG="" PROGRESS_FILE="" SIGNAL_AT="" "${join(bin, "bun")}" --version)
progress=$(sed -n 's/.*"result":"\\([a-z]*\\)".*/\\1/p' "$PROGRESS_FILE" 2>/dev/null)
pid=$(sed -n 's/.*"pid":\\([0-9]*\\).*/\\1/p' "$PROGRESS_FILE" 2>/dev/null)
updater=dead; [[ -z $pid || ! -d /proc/$pid ]] || updater=alive
echo "\${app:--} $modules $ui $bun \${progress:-none} $updater" >> "$WORLD_LOG"
echo active > "$STUB_STATE"
date +%s > "$OFFICE_SINCE"
want=${OLD_BUN}; [[ $app != new ]] || want=${opts.newBun ?? OLD_BUN}
whole=; [[ $app != "$modules" || $app != "$ui" || $bun != "$want" ]] || whole=1
# MIX_ANSWERS: a mix can also answer, and fail later.
if [[ -n $whole\${MIX_ANSWERS:-} && $app != "\${BAD_RELEASE:-}" ]]; then
  touch "$READY_FLAG"
  # A test's own office, which decides by its state whether it answers.
  if [[ -x $ON_START ]]; then "$ON_START"; fi
else
  rm -f "$READY_FLAG"
fi
`,
    { mode: 0o755 },
  );
  // At a boot, READY=1 is when systemd starts the office, which is ordered
  // after the resume.
  writeFileSync(
    join(bin, "systemd-notify"),
    `#!/usr/bin/env bash
[[ " $* " == *" --ready "* || " $* " == *" READY=1 "* ]] || exit 0
[[ -n \${BOOTING:-} && ! -e "${fx.base}/notified" ]] || exit 0
: > "${fx.base}/notified"
[[ -n \${STUB_DISABLED:-} ]] || office-start
`,
    { mode: 0o755 },
  );
  fx.env.WORLD_LOG = worldLog();
  // The office has run for an hour.
  fx.env.OFFICE_SINCE = join(fx.base, "office-since");
  writeFileSync(
    fx.env.OFFICE_SINCE,
    `${Math.floor(Date.now() / 1000) - 3600}\n`,
  );
  if (opts.bad) fx.env.BAD_RELEASE = opts.bad;
}

export function writeRelease(dir: string, content: string): void {
  mkdirSync(join(fx.repo, dir), { recursive: true });
  writeFileSync(join(fx.repo, dir, "release"), content);
}

export function world(): World {
  return {
    app: read(join(fx.repo, "app.txt")),
    modules: read(join(fx.repo, "node_modules", "release")),
    ui: read(join(fx.repo, "ui", "dist", "release")),
    bun: bunVersion(),
  };
}

export const whole = (release: Release, bun = OLD_BUN): World => ({
  app: release,
  modules: release,
  ui: release,
  bun,
});

// Each start of the office since trackWorld, or "refused" for one that the
// unit's own condition stopped.
export function officeStarts(): (OfficeStart | "refused")[] {
  if (!existsSync(worldLog())) return [];
  return readFileSync(worldLog(), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      if (line === "refused") return line;
      const [app, modules, ui, bun, progress, updater] = line.split(" ");
      return { app, modules, ui, bun, progress, updater } as OfficeStart;
    });
}

// The starts that loaded parts of two releases, or a release on another
// one's Bun.
export function mixedStarts(newBun = OLD_BUN): OfficeStart[] {
  return officeStarts().filter(
    (s): s is OfficeStart =>
      s !== "refused" &&
      !(
        s.app === s.modules &&
        s.app === s.ui &&
        s.bun === (s.app === "new" ? newBun : OLD_BUN)
      ),
  );
}

export const answers = () =>
  serviceState() === "active" && existsSync(fx.readyFlag);

export function officeDown(): void {
  writeFileSync(join(fx.base, "service-state"), "inactive\n");
  rmSync(fx.readyFlag, { force: true });
}

// The value of one key of the journal; null with no journal or no such key.
export function journalValue(key: string): string | null {
  const line = (readJournal() ?? "")
    .split("\n")
    .find((l) => l.startsWith(`${key}=`));
  return line === undefined ? null : line.slice(key.length + 1);
}

export function writeJournal(fields: {
  commit?: string;
  bun?: string;
  target?: string;
  target_commit?: string;
  prev?: string;
  started?: number;
  phase: string;
}): void {
  const f = {
    commit: fx.oldCommit,
    bun: OLD_BUN,
    target: TAG,
    target_commit: fx.newCommit,
    prev: "",
    started: Math.floor(Date.now() / 1000),
    ...fields,
  };
  mkdirSync(fx.statusDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    journalPath(),
    `commit=${f.commit}\nbun=${f.bun}\ntarget=${f.target}\ntarget_commit=${f.target_commit}\nprev=${f.prev}\nstarted=${f.started}\nphase=${f.phase}\n`,
  );
}

export interface Ended {
  code: number;
  signal: ReturnType<typeof Bun.spawn>["signalCode"];
  out: string;
  // The signals signal-point sent, one per line.
  sent: string[];
}

async function run(
  argv: string[],
  env: Record<string, string>,
  at: string[],
): Promise<Ended> {
  const dir = join(fx.base, "signal");
  for (const f of readdirSync(dir)) rmSync(join(dir, f));
  const proc = Bun.spawn(argv, {
    env: { ...fx.env, CUT: "1", SIGNAL_AT: at.join("\n"), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  writeFileSync(join(dir, "pid.tmp"), String(proc.pid));
  renameSync(join(dir, "pid.tmp"), join(dir, "updater.pid"));
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  // A child that outlives a killed updater holds the inherited lock.
  if (existsSync(join(fx.statusDir, "lock")))
    await sh(fx.base, `flock -w 10 ${join(fx.statusDir, "lock")} true`);
  const sent = join(dir, "sent.log");
  return {
    code,
    signal: proc.signalCode,
    out: `${out}\n${err}`,
    sent: existsSync(sent) ? readFileSync(sent, "utf8").trim().split("\n") : [],
  };
}

// The update, with "SIG|nth|glob" lines for signal-point.
export function update(at: string[] = [], tag = TAG): Promise<Ended> {
  return run(["bash", UPDATE_SH, tag], {}, at);
}

// What the target release's dependency sync runs during an update that an
// older updater began.
export function armResume(): Promise<Ended> {
  return run(["bash", UPDATE_SH, "--arm-resume"], {}, []);
}

// The office died and systemd starts it again (Restart=always).
export async function officeCrashes(): Promise<void> {
  officeDown();
  await Bun.spawn([join(fx.base, "bin", "office-start")], { env: fx.env })
    .exited;
}

// A release after the target, on the origin only. Returns its commit.
export async function laterRelease(tag: string): Promise<string> {
  const dir = join(fx.base, "later");
  await sh(
    fx.base,
    `git clone -q origin.git later && cd later && git checkout -q ${fx.newCommit}`,
  );
  writeFileSync(join(dir, "app.txt"), "later\n");
  return await sh(
    dir,
    `git -c user.name=T -c user.email=t@t commit -qam later && git tag ${tag} && git push -q origin ${tag} && git rev-parse HEAD`,
  );
}

const unitDir = () => join(fx.env.XDG_CONFIG_HOME!, "systemd", "user");
function resumeUnit(): string | null {
  const path = join(unitDir(), `${RESUME}.service`);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export interface Resumed extends Ended {
  // systemd runs the unit again after this end.
  again: boolean;
}

// One run of the resume unit with no boot: what OnFailure= of the update's
// unit or the unit's own Restart= does. Null when systemd would skip it.
export async function resume(
  at: string[] = [],
  env: Record<string, string> = {},
): Promise<Resumed | null> {
  const unit = resumeUnit();
  if (unit === null) return null;
  const met = unitValues(unit, "ConditionPathExists").every((p) =>
    existsSync(p),
  );
  if (!met) return null;
  // The updater of before this key refuses it, so it is set only here.
  if (!readFileSync(fx.conf, "utf8").includes("RESUME_READY_TIMEOUT_S"))
    appendFileSync(fx.conf, "RESUME_READY_TIMEOUT_S=0\n");
  const start = unitValues(unit, "ExecStart");
  if (start.length !== 1) throw new Error("the resume unit has no one command");
  const ended = await run(
    parseExec(start[0]!),
    { NOTIFY_SOCKET: join(fx.base, "notify"), ...env },
    at,
  );
  const restart = unitValues(unit, "Restart").at(-1);
  return {
    ...ended,
    again:
      ended.code !== 0 && (restart === "on-failure" || restart === "always"),
  };
}

// The machine starts. The office starts from the disk; an enabled resume unit
// that is ordered before it holds it until READY=1 or until the resume ends,
// also with a failure (measured on systemd 255).
export async function boot(at: string[] = []): Promise<Resumed | null> {
  officeDown();
  rmSync(join(fx.base, "notified"), { force: true });
  const startOffice = async () => {
    if (fx.env.STUB_DISABLED || existsSync(join(fx.base, "notified"))) return;
    writeFileSync(join(fx.base, "notified"), "");
    await Bun.spawn([join(fx.base, "bin", "office-start")], { env: fx.env })
      .exited;
  };
  const unit = resumeUnit() ?? "";
  const wants = join(unitDir(), "default.target.wants", `${RESUME}.service`);
  const enabled =
    existsSync(join(fx.base, "enabled", RESUME)) || existsSync(wants);
  const holds =
    unitValues(unit, "Type").at(-1) === "notify" &&
    unitValues(unit, "Before")
      .join(" ")
      .split(/\s+/)
      .includes("isomux.service");
  if (!enabled || !holds) await startOffice();
  const r = enabled ? await resume(at, { BOOTING: "1" }) : null;
  await startOffice();
  return r;
}

// Fills a tracked file with NUL bytes, as a power cut leaves a file whose
// data never reached the disk, in a way that git's index calls unchanged.
export async function tearTracked(name: string): Promise<void> {
  const path = join(fx.repo, name);
  const past = new Date(Date.now() - 3_600_000);
  await sh(
    fx.repo,
    "git config core.trustctime false && git config core.checkStat minimal",
  );
  utimesSync(path, past, past);
  await sh(fx.repo, "git update-index -q --refresh");
  writeFileSync(path, "\0".repeat(readFileSync(path).length));
  utimesSync(path, past, past);
  if ((await sh(fx.repo, "git status --porcelain -- " + name)) !== "")
    throw new Error(`git sees that ${name} changed`);
}
