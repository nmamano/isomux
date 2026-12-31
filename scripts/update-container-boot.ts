// A machine with a container install, for scripts/update-container-resume.test.ts.
// The whole updater and the release's own install-update-support.sh run, with
// their absolute paths moved into a folder. systemctl, docker and curl are
// stand-ins, and every other command is real. A cut holds one call: it kills the
// updater there, before the call's effect, and empties what no sync had written.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseExec, unitValues } from "./update-sh-units.ts";

const HERE = new URL(".", import.meta.url).pathname;
const CONTAINER = join(HERE, "..", "deploy", "container");
const ROOTED = /(?<![\w.}/])\/(usr\/local|etc|var\/lib|opt|run)\//g;
const IMAGE = "ghcr.io/nmamano/isomux";
const RESUME = "isomux-update-resume.service";

export const OLD = "v2099.1.1";
export const NEW = "v2099.1.2";
export const LATER = "v2099.1.3";
const TAGS = [OLD, NEW, LATER];
const digest = (tag: string) =>
  `${IMAGE}@sha256:${String(TAGS.indexOf(tag) + 1).repeat(64)}`;

// Real commands that a cut can name. Only such a cut puts the wrapper on PATH.
const REAL = ["mv", "cp", "install", "rm", "git"];
function which(name: string): string {
  const real = Bun.which(name, { PATH: "/usr/bin:/bin" });
  if (!real) throw new Error(`no ${name}`);
  return real;
}

const roots: string[] = [];
export function removeMachines(): void {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
}

function sh(cwd: string, cmd: string): string {
  const r = Bun.spawnSync(["bash", "-c", cmd], { cwd });
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

// The update.sh and the install-update-support.sh of this tree, for the folder.
function rooted(root: string, path: string, guard: string): string {
  const text = readFileSync(path, "utf8");
  if (!text.includes(guard)) throw new Error(`${path} has no ${guard}`);
  return text.replaceAll(guard, "0 ").replace(ROOTED, `${root}/$1/`);
}

export interface Ended {
  code: number | null;
  out: string;
  // The held call was reached.
  held: boolean;
}

export interface Cut {
  // A glob over "command arguments", and which match of it.
  at: string;
  nth?: number;
  // "kill": the power goes. "fail": the call fails. "term": a stop signal
  // comes, and the call goes on.
  how?: "kill" | "fail" | "term";
}

export class Machine {
  readonly root = mkdtempSync(join(tmpdir(), "isomux-container-boot-"));
  readonly commits: Record<string, string> = {};
  readonly status = this.at("var/lib/isomux-update");
  readonly journalPath = join(this.status, "update-journal");
  readonly copy = join(this.status, "container-previous");
  private before: Record<string, string>;

  constructor() {
    roots.push(this.root);
    for (const dir of [
      "bin",
      "ctl/images",
      "usr/local/bin",
      "usr/local/sbin",
      "usr/local/lib/isomux",
      "etc/isomux",
      "etc/systemd/system",
      "var/lib/isomux-update",
      "opt/isomux-container/seccomp",
      "run/isomux-update",
    ])
      mkdirSync(this.at(dir), { recursive: true });
    this.stubs();
    this.releases();
    writeFileSync(
      this.at("etc/isomux/update.conf"),
      `DEPLOYMENT_KIND=container\nSERVICE_KIND=system\nSERVICE_NAME=isomux-container\nREPO_URL=${this.at("src")}\nSTATUS_DIR=${this.status}\nBASE_URL=http://127.0.0.1:1\nREADY_TIMEOUT_S=0\nRESUME_READY_TIMEOUT_S=0\n`,
    );
    this.install();
    this.startOffice();
    this.before = this.files();
  }

  at(path: string): string {
    return join(this.root, path);
  }
  private ctl(name: string): string {
    return this.at(`ctl/${name}`);
  }
  read(path: string): string | null {
    return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
  }

  private stubs(): void {
    const write = (path: string, body: string) => {
      writeFileSync(this.at(path), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(this.at(path), 0o755);
    };
    const ctl = this.at("ctl");
    // Holds the call that the cut names, until the machine says how it ends.
    write(
      "ctl/hold",
      `hold() {
  local call="\${0##*/} $*" nth glob n=0
  printf '%s\\n' "\${call//$'\\n'/ }" >>"${ctl}/calls"
  [[ -e "${ctl}/cut" ]] || return 0
  { read -r nth; IFS= read -r glob; } <"${ctl}/cut"
  [[ $call == $glob ]] || return 0
  [[ ! -e "${ctl}/count" ]] || read -r n <"${ctl}/count"
  echo "$((n + 1))" >"${ctl}/count"
  ((n + 1 == nth)) || return 0
  : >"${ctl}/at"
  until [[ -s "${ctl}/go" ]]; do /usr/bin/sleep 0.01; done
  [[ $(<"${ctl}/go") == on ]]
}`,
    );
    const hold = `. "${ctl}/hold"; hold "$@" || exit 1`;
    for (const name of REAL)
      write(`ctl/${name}`, `${hold}\nexec ${which(name)} "$@"`);
    // What a sync wrote: everything, or the files it names.
    write(
      "bin/sync",
      `${hold}\nif (($# == 0)); then : >"${ctl}/synced"; else stat -c %i -- "$@" >>"${ctl}/inodes" 2>/dev/null; fi; exit 0`,
    );
    write("bin/curl", `${hold}\n[[ -e "${ctl}/answers" ]]`);
    write("bin/sleep", "exec /usr/bin/sleep 0.01");
    write(
      "bin/systemd-notify",
      `[[ -e "${ctl}/booting" ]] || exit 0\nrm -f "${ctl}/booting"\n[[ -e "${ctl}/disabled" ]] || "${ctl}/office-start"`,
    );
    write(
      "bin/systemctl",
      `${hold}
unit=\${*: -1}; unit=\${unit%.service}
case "$1 $unit" in
  "is-system-running "*) echo running ;;
  "stop isomux-container") rm -f "${ctl}/running" "${ctl}/answers" ;;
  "start isomux-container") exec "${ctl}/office-start" ;;
  "is-enabled isomux-container") [[ ! -e "${ctl}/disabled" ]] ;;
  "is-active isomux-container") if [[ -e "${ctl}/running" ]]; then echo active; else echo inactive; exit 3; fi ;;
  "is-enabled isomux-update-resume") [[ -e "${ctl}/resume-enabled" ]] ;;
  "enable isomux-update-resume") : >"${ctl}/resume-enabled" ;;
  *" caddy") exit 3 ;;
esac`,
    );
    // The office runs what is on the disk. It answers when that is one release,
    // docker has its image, and the release works.
    write(
      "ctl/office-start",
      `[[ ! -e "${ctl}/running" ]] || exit 0
if ! "${process.execPath}" "${join(HERE, "update-sh-units.ts")}" "${this.at("etc/systemd/system/isomux-container.service.d")}"; then
  echo refused >>"${ctl}/starts"; exit 1
fi
cd "${this.at("opt/isomux-container")}" || exit 1
releases=$(for f in compose.yaml seccomp/chromium.json mount-check.sh "${this.at("etc/systemd/system/isomux-container.service")}"; do
  sed -n 's/^# release //p' "$f" | grep . || echo torn; done; cat "${ctl}/images/$(sed -n 's/^ISOMUX_IMAGE=.*://p' office.env)" 2>/dev/null || echo no-image)
releases=$(sort -u <<<"$releases" | tr '\\n' ' '); releases=\${releases% }
echo "$releases" >>"${ctl}/starts"
echo "$releases" >"${ctl}/running"
[[ $releases == *" "* || $releases == *-* || " $(cat "${ctl}/bad" 2>/dev/null) " == *" $releases "* ]] || : >"${ctl}/answers"`,
    );
    write(
      "usr/local/bin/docker",
      `${hold}
images="${ctl}/images"
of() { local r=\${1##*:}; [[ -f $images/$r ]] && cat "$images/$r"; }
tag_of() { grep -lx "$1" "$images"/v* 2>/dev/null; }
case "$1 $2" in
  "pull "*) cp "${ctl}/registry/\${2##*:}" "$images/\${2##*:}" ;;
  "image rm") of "$3" >/dev/null && rm -f "$images/\${3##*:}" ;;
  "image inspect")
    ref=$3 format=$5; [[ $3 != --format ]] || { ref=$5 format=$4; }
    release=$(of "$ref") || exit 1
    case $format in
      *RepoDigests*) cat "${ctl}/registry/$release.digest" ;;
      *revision*) cat "${ctl}/registry/$release.commit" ;;
      *Id*) echo "sha256:$release" ;;
    esac ;;
  "compose "*)
    [[ "$*" == *" exec "* ]] || exit 0
    release=$(cat "${ctl}/running") || exit 1
    printf '{"commit":"%s","release":"%s"}\\n' "$(cat "${ctl}/registry/$release.commit")" "$release" ;;
esac`,
    );
    cpSync(this.at("usr/local/bin/docker"), this.at("bin/docker"));
  }

  // One commit and tag for each release, with every file named by its release.
  private releases(): void {
    const src = this.at("src");
    mkdirSync(join(src, "scripts"), { recursive: true });
    mkdirSync(this.at("ctl/registry"));
    sh(
      src,
      "git init -q -b main && git config user.email t@t && git config user.name T",
    );
    const support = join(CONTAINER, "install-update-support.sh");
    const files: [string, string][] = [
      [
        "scripts/update.sh",
        rooted(this.root, join(HERE, "update.sh"), "$EUID "),
      ],
      [
        "deploy/container/install-update-support.sh",
        rooted(this.root, support, "$EUID "),
      ],
      ["deploy/install.sh", "#!/usr/bin/env bash\n"],
      ...[
        "compose.yaml",
        "isomux-container.service",
        "seccomp/chromium.json",
        "seccomp/LICENSE",
        "update-helper.py",
        "isomux-container-update.socket",
        "isomux-container-update@.service",
      ].map((f): [string, string] => [
        `deploy/container/${f}`,
        readFileSync(join(CONTAINER, f), "utf8"),
      ]),
      ["deploy/container/mount-check.sh", "#!/usr/bin/env bash\n"],
    ];
    for (const tag of TAGS) {
      for (const [name, text] of files) {
        mkdirSync(dirname(join(src, name)), { recursive: true });
        writeFileSync(join(src, name), `${text}\n# release ${tag}\n`);
      }
      // The heredocs of the support script: the tools it holds change too.
      const path = join(src, "deploy/container/install-update-support.sh");
      writeFileSync(
        path,
        readFileSync(path, "utf8")
          .replace(
            "Description=Isomux update to release %i",
            `$&\n# release ${tag}`,
          )
          .replace(/^main "\$@"$/m, `# release ${tag}\n$&`),
      );
      sh(src, `git add . && git commit -qm ${tag} && git tag ${tag}`);
      const commit = sh(src, "git rev-parse HEAD");
      this.commits[tag] = commit;
      const registry = this.at("ctl/registry");
      writeFileSync(join(registry, tag), `${tag}\n`);
      writeFileSync(join(registry, digest(tag).split(":").at(-1)!), `${tag}\n`);
      writeFileSync(join(registry, `${tag}.commit`), `${commit}\n`);
      writeFileSync(join(registry, `${tag}.digest`), `["${digest(tag)}"]\n`);
    }
  }

  // The old release, as an update to it leaves it.
  private install(): void {
    const dir = this.at("opt/isomux-container");
    const src = this.at("src");
    sh(src, `git checkout -q ${OLD}`);
    cpSync(join(src, "deploy/container"), dir, { recursive: true });
    cpSync(join(src, "scripts/update.sh"), join(dir, "update.sh"));
    chmodSync(join(dir, "mount-check.sh"), 0o755);
    const record = (name: string, text: string) =>
      writeFileSync(join(dir, name), `${text}\n`);
    record("release", OLD);
    record("revision", this.commits[OLD]!);
    record("image", digest(OLD));
    record("installer.sha256", "0".repeat(64));
    record("domain", "office.example.com");
    record("client-update.conf", "DEPLOYMENT_KIND=container");
    record("office.env", `ISOMUX_IMAGE=${digest(OLD)}\nISOMUX_SETUP_KEY=kept`);
    cpSync(
      join(dir, "isomux-container.service"),
      this.at("etc/systemd/system/isomux-container.service"),
    );
    for (const ref of [OLD, digest(OLD).split(":").at(-1)!])
      writeFileSync(this.at(`ctl/images/${ref}`), `${OLD}\n`);
    sh(
      this.root,
      `env PATH="${this.at("bin")}:$PATH" bash ${join(dir, "install-update-support.sh")} ${dir}`,
    );
    rmSync(this.ctl("calls"), { force: true });
  }

  private startOffice(): void {
    Bun.spawnSync([this.ctl("office-start")]);
  }

  // Every file outside the updater's own folder, but the resume unit and gate.
  private files(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const top of ["opt", "etc", "usr"])
      for (const f of readdirSync(this.at(top), { recursive: true })) {
        const name = join(top, String(f));
        const stat = statSync(this.at(name));
        if (
          !stat.isFile() ||
          name.endsWith(RESUME) ||
          name.includes("service.d/")
        )
          continue;
        out[name] =
          `${(stat.mode & 0o777).toString(8)} ${readFileSync(this.at(name), "utf8")}`;
      }
    return out;
  }

  // Which files differ from the machine of before the update. A cut can leave a
  // tool's .new file, which nothing reads and the next update replaces.
  changed(): string[] {
    const now = this.files();
    return [...new Set([...Object.keys(now), ...Object.keys(this.before)])]
      .filter(
        (f) =>
          now[f] !== this.before[f] &&
          !/\/isomux-(update|rescue)\.new$/.test(f),
      )
      .sort();
  }

  private async run(
    argv: string[],
    cut: Cut | undefined,
    env: Record<string, string> = {},
  ): Promise<Ended> {
    for (const f of ["cut", "count", "at", "go", "inodes"])
      rmSync(this.ctl(f), { force: true });
    writeFileSync(this.ctl("synced"), "");
    for (const name of REAL) {
      rmSync(this.at(`bin/${name}`), { force: true });
      if (cut && ["*", name].includes(cut.at.split(" ")[0]!))
        cpSync(this.at(`ctl/${name}`), this.at(`bin/${name}`));
    }
    if (cut) writeFileSync(this.ctl("cut"), `${cut.nth ?? 1}\n${cut.at}\n`);
    const proc = Bun.spawn(argv, {
      env: {
        PATH: `${this.at("bin")}:/usr/bin:/bin`,
        HOME: this.root,
        ISOMUX_UPDATE_CONF: this.at("etc/isomux/update.conf"),
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    let ended = false;
    void proc.exited.then(() => (ended = true));
    while (!ended && !existsSync(this.ctl("at"))) await Bun.sleep(3);
    const held = existsSync(this.ctl("at"));
    if (held) {
      const how = cut?.how ?? "kill";
      if (how === "kill") {
        proc.kill("SIGKILL");
        await proc.exited;
      } else if (how === "term") proc.kill("SIGTERM");
      writeFileSync(this.ctl("go"), how === "term" ? "on\n" : "off\n");
    }
    const [out, err] = await output;
    await proc.exited;
    if (held && (cut?.how ?? "kill") === "kill") this.losePower();
    return {
      code: proc.signalCode ? null : proc.exitCode,
      out: out + err,
      held,
    };
  }

  // A file that no sync wrote since its last change is empty after the cut. A
  // record that was renamed into place can also be the old one; the model
  // (formal/update/Container.tla) holds that case.
  private losePower(): void {
    const synced = statSync(this.ctl("synced")).ctimeMs;
    const inodes = new Set((this.read(this.ctl("inodes")) ?? "").split("\n"));
    for (const top of ["opt", "etc", "usr", "var/lib/isomux-update"])
      for (const f of readdirSync(this.at(top), { recursive: true })) {
        const path = this.at(join(top, String(f)));
        const stat = statSync(path);
        if (
          stat.isFile() &&
          stat.ctimeMs > synced &&
          !path.includes("/trust.git/") &&
          !inodes.has(String(stat.ino))
        )
          truncateSync(path, 0);
      }
    for (const f of ["running", "answers"])
      rmSync(this.ctl(f), { force: true });
  }

  update(cut?: Cut, tag = NEW, ...flags: string[]): Promise<Ended> {
    return this.run(
      ["bash", this.at("usr/local/sbin/isomux-update"), tag, ...flags],
      cut,
    );
  }

  // One run of the resume unit; null when systemd would skip it.
  async resume(cut?: Cut): Promise<Ended | null> {
    const unit = this.read(this.at(`etc/systemd/system/${RESUME}`));
    if (
      !unit ||
      !unitValues(unit, "ConditionPathExists").every((p) => existsSync(p))
    )
      return null;
    return this.run(parseExec(unitValues(unit, "ExecStart")[0]!), cut, {
      NOTIFY_SOCKET: this.at("ctl/notify"),
    });
  }

  // The machine starts: the resume, which holds the office until READY=1 or its
  // end, and the office.
  async boot(cut?: Cut): Promise<Ended | null> {
    for (const f of ["running", "answers"])
      rmSync(this.ctl(f), { force: true });
    writeFileSync(this.ctl("booting"), "");
    const r = existsSync(this.ctl("resume-enabled"))
      ? await this.resume(cut)
      : null;
    if (existsSync(this.ctl("booting"))) {
      rmSync(this.ctl("booting"));
      if (!existsSync(this.ctl("disabled"))) this.startOffice();
    }
    return r;
  }

  // The old release has no such file.
  lacks(path: string): void {
    rmSync(this.at(path));
    this.before = this.files();
  }
  // Releases that never answer.
  breaks(...tags: string[]): void {
    writeFileSync(this.ctl("bad"), tags.join(" "));
  }
  enabled(on: boolean): void {
    if (on) rmSync(this.ctl("disabled"), { force: true });
    else writeFileSync(this.ctl("disabled"), "");
  }

  phase(): string | null {
    const journal = this.read(this.journalPath);
    return journal === null ? null : (/^phase=(.*)$/m.exec(journal)?.[1] ?? "");
  }
  record(name: string): string | null {
    return this.read(this.at(`opt/isomux-container/${name}`));
  }
  previousRelease(): string | null {
    return this.read(join(this.status, "previous-release"));
  }
  result(): { result: string; phase: string; message: string } {
    return JSON.parse(readFileSync(join(this.status, "status.json"), "utf8"));
  }
  // The release that the running office serves; null when it does not answer.
  serves(): string | null {
    return existsSync(this.ctl("answers"))
      ? this.read(this.ctl("running"))
      : null;
  }
  // What each start of the office loaded, "refused" for one that the gate
  // stopped.
  starts(): string[] {
    return (this.read(this.ctl("starts")) ?? "").split("\n");
  }
  images(): string[] {
    return readdirSync(this.at("ctl/images"))
      .filter((f) => f.startsWith("v"))
      .sort();
  }
  calls(): string[] {
    return (this.read(this.ctl("calls")) ?? "").split("\n");
  }
}
