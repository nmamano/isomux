// The host paths a container program mounts or writes through the value of
// one option (task a28a1539): the source of a bind mount (-v, --mount), the
// device of a volume bound to a host folder, and the dest of a build output.
// The check reads each as a write target with the folder rule.

import { posix } from "path";
import { deny, type PolicyDecision } from "./safety-policy-core.ts";
import { expandVariables } from "./safety-policy-expansion.ts";
import type {
  EffectiveCommand,
  ShellWord,
  Variables,
} from "./safety-policy-words.ts";
import { wordFrom } from "./safety-policy-unlisted.ts";

/** The programs that take docker's mount options. */
const MOUNT_PROGRAMS: readonly string[] = [
  "docker",
  "podman",
  "podman-remote",
  "finch",
  "nerdctl",
  "docker-compose",
  "podman-compose",
  "buildah",
];

/** k3d binds a host path into its node containers with -v SRC:DST[:OPTS],
 *  then an optional @NODEFILTER (task 33781106). */
const K3D = "k3d";

/** What an option value holds: a -v spec, a --mount spec, a build output
 *  (-o, --output, --cache-to), a volume option (-o, --opt) or a k3d -v
 *  spec. */
export type MountKind = "volume" | "mount" | "output" | "opt" | "node";

/** The long options that take a mount value, by name. */
const LONG_OPTIONS: Record<string, MountKind[]> = {
  "--volume": ["volume"],
  "--mount": ["mount"],
  "--output": ["output"],
  "--cache-to": ["output"],
  "--opt": ["opt"],
};

/** The short options that take a mount value. With no subcommand parse, -o
 *  is a build output (docker build) or a volume option (docker volume
 *  create). */
const SHORT_OPTIONS: Record<string, MountKind[]> = {
  v: ["volume"],
  o: ["output", "opt"],
};

/** k3d's options that take a mount value. */
const K3D_LONG: Record<string, MountKind[]> = { "--volume": ["node"] };
const K3D_SHORT: Record<string, MountKind[]> = { v: ["node"] };

/** A mount value in a call: the word at k from offset start. */
type MountValue = { k: number; start: number; kinds: MountKind[] };

/**
 * The mount values of a call of a MOUNT_PROGRAMS program, by the index of
 * their word in args (redirects removed). Each option word counts wherever
 * it stands: the check does not parse the subcommand, so it may read more
 * than the program does. A short option may end a cluster of flags (-itv X)
 * or take the rest of the word (-vX, and -v=X: pflag drops one =). Only an
 * option name the check knows counts.
 */
function mountValues(args: ShellWord[], program: string): MountValue[] {
  const long = program === K3D ? K3D_LONG : LONG_OPTIONS;
  const short = program === K3D ? K3D_SHORT : SHORT_OPTIONS;
  const out: MountValue[] = [];
  args.forEach((word, k) => {
    const text = word.text;
    // The offset of the first part of the word the check does not know.
    const hole = Math.min(
      text.length,
      ...(word.refs ?? []).map((ref) => ref.at),
      ...(word.outputAt ?? []).map((output) => output.at),
    );
    const next = (kinds: MountKind[]) => {
      if (k + 1 < args.length) out.push({ k: k + 1, start: 0, kinds });
    };
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const name = eq === -1 ? text : text.slice(0, eq);
      if (name.length > hole || !Object.hasOwn(long, name)) return;
      if (eq === -1) next(long[name]);
      else out.push({ k, start: eq + 1, kinds: long[name] });
      return;
    }
    if (!/^-[A-Za-z]/.test(text)) return;
    for (let i = 1; i < hole && /[A-Za-z]/.test(text[i]); i++) {
      if (!Object.hasOwn(short, text[i])) continue;
      const kinds = short[text[i]];
      if (i + 1 === text.length) next(kinds);
      else out.push({ k, start: text[i + 1] === "=" ? i + 2 : i + 1, kinds });
    }
  });
  return out;
}

/** The fields of a CSV line as Go's encoding/csv reads them: a field that
 *  starts with " is quoted, and "" in it is one ". */
function csvFields(text: string): string[] {
  const fields: string[] = [];
  let k = 0;
  for (;;) {
    let field = "";
    if (text[k] === '"') {
      k++;
      while (k < text.length) {
        if (text[k] === '"') {
          if (text[k + 1] === '"') {
            field += '"';
            k += 2;
            continue;
          }
          k++;
          break;
        }
        field += text[k++];
      }
      // Text after the closing quote stays in the field.
      while (k < text.length && text[k] !== ",") field += text[k++];
    } else {
      const end = text.indexOf(",", k);
      field = text.slice(k, end === -1 ? text.length : end);
      k = end === -1 ? text.length : end;
    }
    fields.push(field);
    if (k >= text.length) return fields;
    k++;
  }
}

/** A field's key in lower case (docker lowercases keys) and its value;
 *  null for a bare key. */
function keyValue(field: string): [string, string | null] {
  const eq = field.indexOf("=");
  return eq === -1
    ? [field.toLowerCase(), null]
    : [field.slice(0, eq).toLowerCase(), field.slice(eq + 1)];
}

/** Whether a source is a volume name, not a host path: no / and no ., and
 *  no leading ~. */
const volumeName = (source: string) =>
  !/[/.]/.test(source) && !source.startsWith("~");

/** A true value of a flag key: bare, true or 1. */
const isTrue = (value: string | null) =>
  value === null || ["true", "1"].includes(value.toLowerCase());

/** The keys that make a mount read-only, and the ones that write the host
 *  source even so: podman's chown (U, chown) and relabel (z, Z, relabel). */
const READ_ONLY_KEYS = ["readonly", "ro"];
const SOURCE_WRITERS = ["rw", "u", "chown", "z", "relabel"];

/** The host source of a -v spec, SRC:DST[:OPTS]. No : is an anonymous
 *  volume. A read-only mount (ro, and no rw, U, z or Z) writes nothing. */
function volumeTargets(text: string): string[] {
  const fields = text.split(":");
  if (fields.length < 2) return [];
  const [source] = fields;
  if (!source || volumeName(source)) return [];
  const options = fields.slice(2).join(":").split(",");
  const readOnly =
    options.includes("ro") &&
    !options.some((one) => ["rw", "U", "z", "Z"].includes(one));
  return readOnly ? [] : [source];
}

/** The host paths of a --mount spec: each source and src (docker takes the
 *  last, the check reads each), unless the mount is read-only, and each
 *  device of a volume option (a volume bound to a host folder). */
function mountSpecTargets(text: string): string[] {
  const sources: string[] = [];
  const devices: string[] = [];
  let readOnly = false;
  let written = false;
  for (const field of csvFields(text)) {
    const [key, value] = keyValue(field);
    // The type is not read: a source with no / is a relative path to a
    // bind mount.
    if ((key === "source" || key === "src") && value) sources.push(value);
    else if (key === "volume-opt" && value) {
      const [option, device] = keyValue(value);
      if (option === "device" && device) devices.push(device);
    } else if (READ_ONLY_KEYS.includes(key)) {
      if (isTrue(value)) readOnly = true;
      else written = true;
    } else if (SOURCE_WRITERS.includes(key)) written = true;
  }
  return [...(readOnly && !written ? [] : sources), ...devices];
}

/** The dest of each build output or cache export: type=local,dest=PATH. */
function outputTargets(text: string): string[] {
  return csvFields(text).flatMap((field) => {
    const [key, value] = keyValue(field);
    return key === "dest" && value ? [value] : [];
  });
}

/** The device of a volume option, device=PATH (docker splits it at the
 *  first =). */
function optTargets(text: string): string[] {
  const [key, value] = keyValue(text);
  return key === "device" && value ? [value] : [];
}

/** A k3d -v spec without its @NODEFILTER. */
const nodeSpec = (text: string) =>
  text.includes("@") ? text.slice(0, text.indexOf("@")) : text;

/** The host paths a literal option value of `kind` names that the container
 *  may write; empty when it names none (a named volume, a read-only mount). */
export function mountTargets(kind: MountKind, text: string): string[] {
  switch (kind) {
    case "volume":
      return volumeTargets(text);
    case "node":
      return volumeTargets(nodeSpec(text));
    case "mount":
      return mountSpecTargets(text);
    case "output":
      return outputTargets(text);
    case "opt":
      return optTargets(text);
  }
}

/**
 * The host paths of an option value whose text the check knows only up to
 * `known`, then a part it does not know. targets: whole paths; open: the
 * known start of a path the unknown part goes on. null: the unknown part
 * may add any path (a --mount or output key, a source that starts unknown),
 * so the value is refused.
 */
export function mountOpenTargets(
  kind: MountKind,
  known: string,
): { targets: string[]; open?: string } | null {
  if (kind === "volume" || kind === "node") {
    const colon = known.indexOf(":");
    if (colon === -1) return known ? { targets: [], open: known } : null;
    const source = known.slice(0, colon);
    return { targets: source && !volumeName(source) ? [source] : [] };
  }
  if (kind === "opt") {
    const eq = known.indexOf("=");
    if (eq === -1)
      return "device=".startsWith(known.toLowerCase()) ? null : { targets: [] };
    if (known.slice(0, eq).toLowerCase() !== "device") return { targets: [] };
    const value = known.slice(eq + 1);
    return value ? { targets: [], open: value } : null;
  }
  return null;
}

/** The host paths a container program mounts or writes through its mount
 *  options (args without redirects). A value with a part the check does
 *  not know is read after its expansion (checkPossible). */
export function mountWrites(name: string, args: ShellWord[]): ShellWord[] {
  if (!MOUNT_PROGRAMS.includes(name) && name !== K3D) return [];
  const out: ShellWord[] = [];
  for (const { k, start, kinds } of mountValues(args, name)) {
    const value = start === 0 ? args[k] : wordFrom(args[k], start);
    if (value.refs?.length || value.outputAt?.length) {
      out.push({
        ...value,
        possible: "word",
        ended: true,
        written: true,
        mount: kinds,
      });
      continue;
    }
    for (const kind of kinds)
      for (const text of mountTargets(kind, value.text))
        out.push({
          text,
          quoted: true,
          possible: "word",
          ended: true,
          written: true,
        });
  }
  return out;
}

/** The capabilities a container may add that give it no reach outside
 *  it (task 33781106): docker's defaults and the ones that touch only the
 *  network, time, scheduling and the container's own files. Any other
 *  (SYS_ADMIN, SYS_MODULE, SYS_PTRACE, DAC_READ_SEARCH, ALL, a name the
 *  check does not know) is refused. */
const SAFE_CAPABILITIES = new Set([
  "CHOWN",
  "DAC_OVERRIDE",
  "FSETID",
  "FOWNER",
  "MKNOD",
  "NET_RAW",
  "SETGID",
  "SETUID",
  "SETFCAP",
  "SETPCAP",
  "NET_BIND_SERVICE",
  "SYS_CHROOT",
  "KILL",
  "AUDIT_WRITE",
  "NET_ADMIN",
  "NET_BROADCAST",
  "SYS_NICE",
  "SYS_TIME",
  "SYS_RESOURCE",
  "SYS_TTY_CONFIG",
  "SYS_PACCT",
  "IPC_LOCK",
  "IPC_OWNER",
  "LEASE",
  "WAKE_ALARM",
  "BLOCK_SUSPEND",
  "AUDIT_READ",
  "AUDIT_CONTROL",
  "SYSLOG",
  "LINUX_IMMUTABLE",
]);

/** Host devices a container may get that hold no disk or memory. */
const SAFE_DEVICES = new Set([
  "/dev/fuse",
  "/dev/kvm",
  "/dev/net/tun",
  "/dev/null",
  "/dev/zero",
  "/dev/full",
  "/dev/random",
  "/dev/urandom",
  "/dev/tty",
]);
const SAFE_DEVICE_TREES = ["/dev/dri", "/dev/snd"];
const SAFE_DEVICE_NAMES =
  /^\/dev\/(?:nvidia[\w-]*|video\d+|tty(?:USB|ACM)\d+)$/;

/** How an option's value is read (grantedBy); "always": the option
 *  alone grants host power. */
export type GrantRule = "privileged" | "cap" | "device" | "pid" | "always";

/** An option of a container program that can give the container host
 *  power: the option as written, and its value word (from offset start)
 *  when it takes one. */
export type HostGrant = {
  option: string;
  rule: GrantRule;
  value?: { word: ShellWord; start: number };
};

/** The options that can give host power, by name, with the rule their
 *  value is read by. --privileged takes a value only after =. */
const GRANT_OPTIONS: Record<string, GrantRule> = {
  "--privileged": "privileged",
  "--cap-add": "cap",
  "--device": "device",
  "--device-cgroup-rule": "always",
  "--pid": "pid",
};

/**
 * The options of a container program's call that can give the container
 * power over the host (task 33781106): --privileged, --cap-add, --device,
 * --device-cgroup-rule and --pid, wherever they stand (the check does not
 * parse the subcommand, as for mounts).
 */
export function hostGrants(name: string, args: ShellWord[]): HostGrant[] {
  if (!MOUNT_PROGRAMS.includes(name)) return [];
  const out: HostGrant[] = [];
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word.redirect || !word.text.startsWith("--")) continue;
    const text = word.text;
    const eq = text.indexOf("=");
    const option = eq === -1 ? text : text.slice(0, eq);
    const hole = Math.min(
      text.length,
      ...(word.refs ?? []).map((ref) => ref.at),
      ...(word.outputAt ?? []).map((output) => output.at),
    );
    if (option.length > hole || !Object.hasOwn(GRANT_OPTIONS, option)) continue;
    const rule = GRANT_OPTIONS[option];
    if (eq !== -1) out.push({ option, rule, value: { word, start: eq + 1 } });
    else if (rule === "privileged" || rule === "always")
      out.push({ option, rule });
    else {
      let at = k + 1;
      while (args[at]?.redirect) at++;
      if (at < args.length) {
        out.push({ option, rule, value: { word: args[at], start: 0 } });
        k = at;
      } else out.push({ option, rule });
    }
  }
  return out;
}

/** The part of a known option value that grants host power, or null.
 *  privileged: any value pflag reads as true (only a false one passes).
 *  cap: each comma part off SAFE_CAPABILITIES. device: a host device
 *  (before the first :) off the safe lists; a CDI name passes. pid: host
 *  or a namespace path. */
export function grantedBy(rule: GrantRule, value: string): string | null {
  switch (rule) {
    case "always":
      return "";
    case "privileged":
      return ["0", "f", "false"].includes(value.toLowerCase()) ? null : "";
    case "pid":
      // ns:PATH joins the namespace at PATH; /proc/1/ns/pid is the host's.
      return value === "host" || value.startsWith("ns:") ? value : null;
    case "cap": {
      for (const part of value.split(","))
        if (!SAFE_CAPABILITIES.has(part.toUpperCase().replace(/^CAP_/, "")))
          return part;
      return null;
    }
    case "device": {
      const host = value.split(":")[0];
      // A CDI name: vendor/class=name.
      if (!host.startsWith("/") && /^[^=/]+\/[^=]+=.+$/.test(host)) return null;
      const path = posix.normalize(host);
      if (
        SAFE_DEVICES.has(path) ||
        SAFE_DEVICE_NAMES.test(path) ||
        SAFE_DEVICE_TREES.some(
          (tree) => path === tree || path.startsWith(`${tree}/`),
        )
      )
        return null;
      return host;
    }
  }
}

/** Each host path a literal mount value of `kind` binds into the
 *  container, read-only or not: a -v or --mount source and the device of
 *  a volume bound to a host folder. A build output is no mount. */
export function mountSources(kind: MountKind, text: string): string[] {
  switch (kind) {
    case "volume":
    case "node": {
      const spec = kind === "node" ? nodeSpec(text) : text;
      const fields = spec.split(":");
      const [source] = fields;
      return fields.length < 2 || !source || volumeName(source) ? [] : [source];
    }
    case "mount": {
      const out: string[] = [];
      for (const field of csvFields(text)) {
        const [key, value] = keyValue(field);
        if ((key === "source" || key === "src") && value) out.push(value);
        else if (key === "volume-opt" && value) {
          const [option, device] = keyValue(value);
          if (option === "device" && device) out.push(device);
        }
      }
      return out;
    }
    case "opt":
      return optTargets(text);
    case "output":
      return [];
  }
}

/** The mount values of a container program's call (k3d's too), as
 *  ShellWords from their start, with what each holds. */
export function mountValueWords(
  name: string,
  args: ShellWord[],
): { word: ShellWord; kinds: MountKind[] }[] {
  if (!MOUNT_PROGRAMS.includes(name) && name !== K3D) return [];
  return mountValues(args, name).map(({ k, start, kinds }) => ({
    word: start === 0 ? args[k] : wordFrom(args[k], start),
    kinds,
  }));
}

/** Whether a resolved host path is an engine socket, or a folder that is
 *  or holds a place engines keep their sockets in: /run, /var/run, and
 *  below home ~/.docker (Docker Desktop) and ~/.local/share/containers
 *  (podman machine). A socket works through a read-only mount. */
export function engineSocketPath(path: string, home: string): boolean {
  if (path.endsWith(".sock")) return true;
  const below = (inner: string, outer: string) =>
    inner === outer || inner.startsWith(outer === "/" ? "/" : `${outer}/`);
  if (["/run", "/var/run"].some((place) => below(path, place))) return true;
  return [
    "/run",
    "/var/run",
    posix.join(home, ".docker"),
    posix.join(home, ".local/share/containers"),
  ].some((place) => below(place, path) || below(path, place));
}

/** What a refusal of host power asks for (task 33781106). */
const HOST_POWER_STEP =
  "Run the container without it, or tell the member which command Isomux refused.";

/** A container option that gives the container power over the host. */
function denyHostPower(grant: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: \`${grant}\` gives the container power over the host, so it can write office state (~/.isomux/) from inside, and Isomux cannot check what the container runs.\n\n` +
      HOST_POWER_STEP,
  );
}

/** A value of such an option that Isomux cannot read. */
function denyUnreadGrant(option: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not read the value of ${option}, which can give the container power over the host.\n\n` +
      `Write the value as literal text.`,
  );
}

/** A mount of a container engine socket, or of a folder that holds one. */
function denySocketMount(path: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: The mount of \`${path}\` can give the container a Docker or Podman socket, even read-only. Through it the container can start another container that mounts any host folder, ~/.isomux/ too.\n\n` +
      `Mount a folder that holds no engine socket, or tell the member which command Isomux refused.`,
  );
}

/** The texts a value word may have, or null when the line gives it a
 *  value the check cannot read. A name the line does not set stays as
 *  written. */
function valueTexts(word: ShellWord, variables: Variables): string[] | null {
  if (word.outputAt?.length) return null;
  if (!word.refs?.length) return [word.text];
  const expansion = expandVariables(word, variables);
  if (expansion.unknown || expansion.unresolvable) return null;
  return expansion.results.map((result) => result.text);
}

/**
 * A container program's option that gives the container power over the
 * host, or a mount of an engine socket (task 33781106), as a refusal.
 * resolve: a host path in each folder the command may run in (null where
 * the check does not know the folder); home: the shell's home.
 */
export function containerRefusal(
  candidate: EffectiveCommand,
  variables: Variables,
  home: string,
  resolve: (path: string) => (string | null)[],
): PolicyDecision | null {
  for (const grant of hostGrants(candidate.name, candidate.args)) {
    if (!grant.value) {
      if (grant.rule === "privileged" || grant.rule === "always")
        return denyHostPower(grant.option);
      continue;
    }
    const value = wordFrom(grant.value.word, grant.value.start);
    const texts = valueTexts(value, variables);
    if (texts === null) return denyUnreadGrant(grant.option);
    for (const text of texts) {
      const part = grantedBy(grant.rule, text);
      if (part !== null)
        return denyHostPower(part ? `${grant.option} ${part}` : grant.option);
    }
  }
  for (const { word, kinds } of mountValueWords(candidate.name, candidate.args))
    // A value the line sets but the check cannot read is refused as a
    // write target; a name the line does not set is trusted there too.
    for (const text of valueTexts(word, variables) ?? [])
      for (const kind of kinds)
        for (const source of mountSources(kind, text)) {
          // A name the line does not set: its known end or start can
          // still name a socket (`"$XDG_RUNTIME_DIR"/docker.sock`).
          if (/[$`]/.test(source)) {
            if (
              source.endsWith(".sock") ||
              /^\/(?:var\/)?run(?:\/|$)/.test(source)
            )
              return denySocketMount(source);
            continue;
          }
          for (const resolved of resolve(source)) {
            if (resolved === null && !source.startsWith("/"))
              return denySocketMount(source);
            if (resolved !== null && engineSocketPath(resolved, home))
              return denySocketMount(resolved);
          }
        }
  return null;
}
