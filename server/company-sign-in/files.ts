// The files of company sign-in, in ~/.isomux/company-sign-in/ (mode 0600 in a
// 0700 folder). Damaged is never empty: "unreadable" makes the callers close.

import { existsSync, mkdirSync, readFileSync } from "fs";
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

// Null when there is no file. `parse` throws when the content is not right.
export function readCompanyFile<T>(
  name: CompanyFile,
  parse: (content: Json) => T,
): T | null | "unreadable" {
  const path = join(DIR, name);
  try {
    if (!existsSync(path)) return null;
    const content: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isJson(content)) return noteDamaged(name);
    const parsed = parse(content);
    logged.delete(name);
    return parsed;
  } catch {
    return noteDamaged(name);
  }
}

export function writeCompanyFile(name: CompanyFile, content: Json): void {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  atomicWriteFileSync(join(DIR, name), JSON.stringify(content, null, 2), 0o600);
}

export function _testResetCompanyFiles(): void {
  logged.clear();
}
