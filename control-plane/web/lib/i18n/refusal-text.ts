// The catalog words for a code the control plane sends, shared by the office
// page (a client component) and the Isomux Cloud MCP (server). Neither reads
// the request, so both can import this.

import { en } from "./en";
import type { PlainMessageKey, Translator } from "./translate";

/** `prefix` plus `id` as one PascalCase segment, if English holds that key. */
export function derivedKey(
  prefix: string,
  id: string,
): PlainMessageKey | undefined {
  const pascal = id
    .replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase())
    .replace(/^\w/, (c) => c.toUpperCase());
  const key = `${prefix}${pascal}`;
  return Object.hasOwn(en, key) ? (key as PlainMessageKey) : undefined;
}

/** The control-plane table a refusal code comes from. Codes repeat across
 * tables with different words, so the table is part of the key. */
export type RefusalTable = "request" | "cancel" | "reinstatement" | "signup";

/**
 * The catalog text for a refusal `code`, or the English the server sent.
 *
 * The server sends a code beside every refusal its tables word (control-plane/
 * requests.ts, cancel.ts, reinstatement.ts), and the key is derived from it the
 * way the office page derives a step's: `refusals.<table><Code>`. A code we
 * have no key for reads as the server's English, never as a key.
 */
export function refusalText(
  i18n: Translator,
  table: RefusalTable,
  code: unknown,
  delivered: string,
): string {
  const key =
    typeof code === "string" && code
      ? derivedKey(`refusals.${table}`, code)
      : undefined;
  return key ? i18n.t(key) : delivered;
}
