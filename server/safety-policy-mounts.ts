// The host paths a container program mounts or writes through the value of
// one option (task a28a1539): the source of a bind mount (-v, --mount), the
// device of a volume bound to a host folder, and the dest of a build output.
// The check reads each as a write target with the folder rule.

import type { ShellWord } from "./safety-policy-shell.ts";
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

/** What an option value holds: a -v spec, a --mount spec, a build output
 *  (-o, --output, --cache-to) or a volume option (-o, --opt). */
export type MountKind = "volume" | "mount" | "output" | "opt";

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
function mountValues(args: ShellWord[]): MountValue[] {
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
      if (name.length > hole || !Object.hasOwn(LONG_OPTIONS, name)) return;
      if (eq === -1) next(LONG_OPTIONS[name]);
      else out.push({ k, start: eq + 1, kinds: LONG_OPTIONS[name] });
      return;
    }
    if (!/^-[A-Za-z]/.test(text)) return;
    for (let i = 1; i < hole && /[A-Za-z]/.test(text[i]); i++) {
      if (!Object.hasOwn(SHORT_OPTIONS, text[i])) continue;
      const kinds = SHORT_OPTIONS[text[i]];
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

/** The host paths a literal option value of `kind` names that the container
 *  may write; empty when it names none (a named volume, a read-only mount). */
export function mountTargets(kind: MountKind, text: string): string[] {
  switch (kind) {
    case "volume":
      return volumeTargets(text);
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
  if (kind === "volume") {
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
  if (!MOUNT_PROGRAMS.includes(name)) return [];
  const out: ShellWord[] = [];
  for (const { k, start, kinds } of mountValues(args)) {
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
