// Whether a glob or a path segment may name the office's state folder.

import { homedir } from "os";
import { resolve } from "path";
import { ISOMUX_DIR, STATE_PATH_VARIABLES } from "./safety-policy-core.ts";
import { expandBraces } from "./safety-policy-scan.ts";
import { globMatches } from "./safety-policy-glob.ts";

const PATH_DELIMITERS = /[/)"'}\s(=`;|&<>]/;

/**
 * The path segments of a target. An unbraced $NAME ends where its name ends,
 * like ${NAME}: the name may be unset, so $x.isomux can be .isomux.
 */
function pathSegments(text: string): string[] {
  return text
    .replace(/\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/g, "$&/")
    .split(PATH_DELIMITERS);
}

export function namesIsomuxSegment(text: string): boolean {
  return pathSegments(text).includes(".isomux");
}

// A glob segment: *, ?, [...] or an extglob group @( !( +( *( ?(.
const GLOB_SYNTAX = /[*?[]|[@!+]\(/;
const EXTGLOB = /[@!+*?]\(/;

export function hasGlob(text: string): boolean {
  return GLOB_SYNTAX.test(text);
}

/**
 * True when a path segment can be `name`. A glob matches with case or
 * without (nocaseglob can be on), and its * a leading dot (dotglob); an
 * extglob group can be any name. A literal segment matches only itself.
 */
export function segmentMayBe(segment: string, name: string): boolean {
  if (segment === name) return true;
  if (!hasGlob(segment)) return false;
  if (EXTGLOB.test(segment)) return true;
  return globMatches(segment, name);
}

/** Like namesIsomuxSegment, for a segment that is a glob. */
export function mayNameIsomuxSegment(text: string): boolean {
  return pathSegments(text).some((segment) => segmentMayBe(segment, ".isomux"));
}

const STATE_VARIABLE = new RegExp(
  `\\b(?:${STATE_PATH_VARIABLES.join("|")})\\b`,
);

/**
 * True when a command line names a folder the write rules protect: the
 * state root, a segment that may be .isomux or one of systemd's folders (a
 * bare * names nothing), or a variable that holds a state path. Quotes and
 * escapes in the name are read both ways, and a brace list as its words.
 */
export function namesProtectedFolder(line: string): boolean {
  const words = line.replace(/[{},:]/g, " ");
  return [line, words, words.replace(/['"\\]/g, "")].some(
    (text) =>
      text.includes(ISOMUX_DIR) ||
      pathSegments(text).some(
        (segment) =>
          !/^\*+$/.test(segment) &&
          [".isomux", "systemd", "environment.d"].some((name) =>
            segmentMayBe(segment, name),
          ),
      ) ||
      STATE_VARIABLE.test(text),
  );
}

/**
 * True when a glob segment can match . or .., which the lexical resolve cannot
 * fold: only one that starts with a literal dot can (globskipdots off).
 */
export function mayBeDotSegment(text: string): boolean {
  return text.split("/").some((segment) => dotNames(segment).length > 0);
}

/** Which of . and .. a glob segment can match. */
function dotNames(segment: string): string[] {
  return segment.startsWith(".") &&
    !/^\.[^.*?[@!+]/.test(segment) &&
    hasGlob(segment)
    ? [".", ".."].filter((name) => segmentMayBe(segment, name))
    : [];
}

/** The most readings of one word: three segments that match both. */
const WORD_DOT_CAP = 27;

/**
 * The paths a glob path can be where at least one segment matches . or ..
 * (mayBeDotSegment). null past the cap.
 */
export function dotReadings(text: string): string[] | null {
  let readings = [""];
  for (const [k, segment] of text.split("/").entries()) {
    const names = [segment, ...dotNames(segment)];
    if (readings.length * names.length > WORD_DOT_CAP) return null;
    readings = readings.flatMap((path) =>
      names.map((name) => (k ? `${path}/${name}` : name)),
    );
  }
  return readings.filter((path) => path !== text);
}

/**
 * The words bash makes of a word's brace expansion. A ${...} reference is no
 * brace group. null past the sanity limit.
 */
export function expandWordBraces(text: string): string[] | null {
  const references: string[] = [];
  const masked = text.replace(/\$\{[^}]*\}/g, (reference) => {
    references.push(reference);
    return `\uE000${references.length - 1}\uE000`;
  });
  if (!/\{[^}]*,/.test(masked)) return [text];
  const words = expandBraces(masked);
  return (
    words?.map((word) =>
      word.replace(/\uE000(\d+)\uE000/g, (_, index) => references[+index]),
    ) ?? null
  );
}

// One [name], [name op value] of a CSS attribute selector: the name, and the
// quoted value.
const SELECTOR_BRACKET =
  /^\[([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9][A-Za-z0-9_]*)*)(?:[~|^$*]?=(?:"([^"'\\$`[\]]*)"|'([^"'\\$`[\]]*)'|[A-Za-z0-9_]+))?\]/;

/**
 * A word that is, as a whole, a CSS attribute selector (`[data-ask="a"]`,
 * `[role="tab"]:hover,`) and that bash cannot match to a name of two or
 * more characters that starts with - or + (task 2cdefe82). null: any other
 * word. dash: it can match the name `-`. Only listed shapes count: text
 * after a bracket could make a key or a subcommand (dd [o]f=x, git [p]ush),
 * and an empty quote can hide a negation ([""!a]x).
 */
export function attributeSelector(raw: string): { dash: boolean } | null {
  const first = SELECTOR_BRACKET.exec(raw);
  if (!first) return null;
  const value = (match: RegExpExecArray) => match[2] ?? match[3];
  let rest = raw.slice(first[0].length);
  // A - in the name is a range, or itself after a range (a-b-c). After _ it
  // counts as itself, to be careful.
  const sign =
    /_-|[A-Za-z0-9]-[A-Za-z0-9]-/.test(first[1]) ||
    /[-+]/.test(value(first) ?? "");
  if (!rest) return { dash: sign };
  const second = SELECTOR_BRACKET.exec(rest);
  if (second) {
    if (value(first) === undefined || value(second) === undefined) return null;
    rest = rest.slice(second[0].length);
  }
  return !sign && /^(?::[a-z-]+)*,?$/.test(rest) ? { dash: false } : null;
}

/** Whether text starts with a glob: * ?, a [...] class or an extglob. */
export function startsWithGlob(text: string): boolean {
  return /^(?:[*?]|[@!+]\()/.test(text) || /^\[[^]*\]/.test(text);
}

/**
 * True when a glob path can match a path at or below the state root: the
 * state root itself, or the .isomux in the home folder that resolvePath maps
 * to it. `**` spans any number of segments.
 */
export function globMayReachStateRoot(pattern: string, home: string): boolean {
  return stateRoots(home).some((root) =>
    globDepths(pattern, root).has(root.split("/").filter(Boolean).length),
  );
}

/**
 * True when a glob path can match a folder above the state root, which a
 * program that writes below each folder it names may write into
 * (holdsStateRoot for a literal path).
 */
export function globMayHoldStateRoot(pattern: string, home: string): boolean {
  return stateRoots(home).some((root) => {
    const depth = root.split("/").filter(Boolean).length;
    return [...globDepths(pattern, root)].some((at) => at < depth);
  });
}

/** How many leading segments of root a match of the glob path can be:
 *  root's length for a match at or below root. `**` spans any number of
 *  segments. */
function globDepths(pattern: string, root: string): Set<number> {
  const parts = pattern.split("/").filter(Boolean);
  const names = root.split("/").filter(Boolean);
  let reached = new Set([0]);
  for (const part of parts) {
    const next = new Set<number>();
    for (const at of reached) {
      if (at === names.length) next.add(at);
      else if (part.includes("**"))
        for (let k = at; k <= names.length; k++) next.add(k);
      else if (segmentMayBe(part, names[at])) next.add(at + 1);
    }
    reached = next;
    if (reached.size === 0) break;
  }
  return reached;
}

/** The paths that hold office state (globMayReachStateRoot). */
function stateRoots(home: string): string[] {
  return [
    ...new Set([
      ISOMUX_DIR,
      resolve(homedir(), ".isomux"),
      resolve(home, ".isomux"),
    ]),
  ];
}

/** True when a literal absolute path is a folder above office state:
 *  the state root is below it (task 024ad5ad). */
export function holdsStateRoot(path: string, home: string): boolean {
  const folder = path.replace(/\/+$/, "");
  return stateRoots(home).some((root) => root.startsWith(`${folder}/`));
}
