// The files of company sign-in, in ~/.isomux/company-sign-in/ (mode 0600 in a
// 0700 folder). Damaged is never empty: "unreadable" makes the callers close.

import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "fs";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { atomicWriteFileSync } from "../persistence.ts";

const DIR = join(STATE_ROOT, "company-sign-in");

export type CompanyFile =
  "settings.json" | "client-secret" | "links.json" | "refresh-tokens.json";

export type Json = Record<string, unknown>;
export function isJson(v: unknown): v is Json {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// Every visit to the wall reads a damaged file again, so it is logged once,
// and again after a good read.
const logged = new Set<CompanyFile>();
export function noteDamaged(name: CompanyFile): "unreadable" {
  // The name only: the content is a secret or personal data.
  if (!logged.has(name))
    console.error(`[company-sign-in] could not read ${name}`);
  logged.add(name);
  return "unreadable";
}

// A damaged file as it was when it was last read, by its stat. Each question
// about a member asks again, and only another file can have another answer.
const damaged = new Map<CompanyFile, string>();
function statOf(path: string): string | null {
  const s = statSync(path, { bigint: true, throwIfNoEntry: false });
  return s ? [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(" ") : null;
}

// Null when there is no file. `parse` throws when the content is not right.
export function readCompanyFile<T>(
  name: CompanyFile,
  parse: (content: Json) => T,
): T | null | "unreadable" {
  const path = join(DIR, name);
  let stat: string | null;
  let text: string;
  try {
    stat = statOf(path);
    if (stat === null) return null;
    if (damaged.get(name) === stat) return "unreadable";
    text = readFileSync(path, "utf8");
  } catch {
    return noteDamaged(name);
  }
  try {
    const content: unknown = JSON.parse(text);
    if (!isJson(content)) throw new Error("not an object");
    const parsed = parse(content);
    logged.delete(name);
    damaged.delete(name);
    return parsed;
  } catch {
    damaged.set(name, stat);
    return noteDamaged(name);
  }
}

export function writeCompanyFile(name: CompanyFile, content: Json): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  atomicWriteFileSync(join(DIR, name), JSON.stringify(content, null, 2), 0o600);
}

// "Start with empty records" keeps the damaged file as `<name>.damaged` this
// long: without a backup nothing else says who was refused. As long as a removed
// member stays, whose account it can name.
export const DAMAGED_COPY_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const COPIED = ["links.json", "settings.json"] as const;
const copyOf = (name: CompanyFile) => join(DIR, `${name}.damaged`);

// As far as it can: a file that is gone or that the disk does not give back has
// no copy, and the owner starts again without it.
export function copyDamagedFile(name: (typeof COPIED)[number]): void {
  try {
    copyFileSync(join(DIR, name), copyOf(name));
    chmodSync(copyOf(name), 0o600);
  } catch {
    console.error(`[company-sign-in] no copy of the damaged ${name}`);
  }
}
export function dropOldDamagedCopies(): void {
  for (const name of COPIED)
    try {
      const at = statSync(copyOf(name), { throwIfNoEntry: false })?.mtimeMs;
      if (at !== undefined && Date.now() - at >= DAMAGED_COPY_KEEP_MS)
        rmSync(copyOf(name));
    } catch {
      console.error(`[company-sign-in] an old copy of ${name} was not removed`);
    }
}

export function _testResetCompanyFiles(): void {
  logged.clear();
  damaged.clear();
}
