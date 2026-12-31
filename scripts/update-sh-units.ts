// What systemd does with the units that scripts/update.sh writes, for the
// updater's sandbox (scripts/update-sh-fixture.ts): it splits a command line
// as systemd does and runs a unit's ExecCondition lines. As a program, it
// answers for the systemctl stub: exit 0 when the unit may start.
//
//   bun scripts/update-sh-units.ts <drop-in folder>
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";

// The values of one key in a unit's text, in order. An empty value drops the
// ones before it, as for each list setting of systemd.
export function unitValues(unit: string, key: string): string[] {
  let out: string[] = [];
  for (const line of unit.split("\n")) {
    if (!line.startsWith(`${key}=`)) continue;
    const value = line.slice(key.length + 1).trim();
    out = value === "" ? [] : [...out, value];
  }
  return out;
}

// One Exec line as argv (systemd.service(5), "Command lines"). A `$` or `%`
// that is not doubled is a variable or a specifier: it throws, because the
// sandbox does not know its value.
export function parseExec(line: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote = "";
  const rest = line.replace(/^[-@:+!]+/, "");
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (c === "\\") {
      const next = rest[++i]!;
      const plain: Record<string, string> = { n: "\n", t: "\t", s: " " };
      word = (word ?? "") + (plain[next] ?? next);
    } else if (c === "$" || c === "%") {
      if (rest[i + 1] !== c)
        throw new Error(`a single ${c} in an Exec line: ${line}`);
      i++;
      word = (word ?? "") + c;
    } else if (quote) {
      if (c === quote) quote = "";
      else word = (word ?? "") + c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word = word ?? "";
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? "") + c;
    }
  }
  if (quote) throw new Error(`an open quote in an Exec line: ${line}`);
  if (word !== null) words.push(word);
  return words;
}

// True when every ExecCondition in the folder's drop-ins passes.
export function mayStart(dropinDir: string): boolean {
  if (!existsSync(dropinDir)) return true;
  const text = readdirSync(dropinDir)
    .filter((f) => f.endsWith(".conf"))
    .sort()
    .map((f) => readFileSync(join(dropinDir, f), "utf8"))
    .join("\n");
  return unitValues(text, "ExecCondition").every(
    (line) => Bun.spawnSync(parseExec(line)).exitCode === 0,
  );
}

if (import.meta.main) process.exit(mayStart(process.argv[2]!) ? 0 : 1);
