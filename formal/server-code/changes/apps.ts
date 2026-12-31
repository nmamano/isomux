// The apps: their ports are in stand-ins/app-net.ts, and no timer runs by itself.
import type { Changes } from "../code.ts";
import { replaceFunction } from "../text.ts";

export const apps: Changes = {
  globals: {
    fetch: "app-net.ts",
    ReadableStream: "app-net.ts",
    DOMException: "app-net.ts",
    setTimeout: "timers.ts",
    clearTimeout: "timers.ts",
    setInterval: "timers.ts",
    clearInterval: "timers.ts",
  },
  files: {
    "server/app-ws-upstream.ts": replaceFunction(
      "dialAppUpstream",
      `export { dialAppUpstream } from "${import.meta.dir}/../stand-ins/app-net.ts";`,
    ),
    // The office has a public address, so its apps have host names.
    "server/public-origin.ts": replaceFunction(
      "buildPublicOrigin",
      'export function buildPublicOrigin(): any {\n  return { origin: "https://office.x", isHttps: true, source: "config" };\n}',
    ),
    // Every port is free.
    "server/app-registry.ts": replaceFunction(
      "bindProbe",
      "export function bindProbe(_port: number): boolean {\n  return true;\n}",
    ),
    // No limit for strangers: a count of the requests would make each one a new state.
    "server/stranger-limits.ts": replaceFunction(
      "countStrangerRequest",
      "export function countStrangerRequest(_key: string, _now: number): boolean {\n  return true;\n}",
    ),
    "server/app-auth.ts": (text) =>
      `${text}\n/** How many sign-in codes wait. */\nexport const codesWaiting = () => pendingCodes.size;\n`,
  },
};
