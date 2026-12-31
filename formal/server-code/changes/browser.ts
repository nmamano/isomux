// The browser extension and its office: Chrome, the sockets and the timers of both sides are in stand-ins/chrome.ts.
import type { Changes } from "../code.ts";

const NAMES = [
  "chrome",
  "WebSocket",
  "crypto",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
];

export const browser: Changes = {
  globals: Object.fromEntries(NAMES.map((name) => [name, "chrome.ts"])),
  files: {
    // The setting that the popup shows.
    "browser-extension/background.ts": (text) =>
      `${text}\nexport { accessOf };\n`,
    "browser-extension/disk-files.ts": () =>
      "// No newer files on the disk.\nexport const newerFiles = async (): Promise<string | undefined> => undefined;\n",
    "browser-extension/i18n.ts": () =>
      "export const t = (key: string) => key;\n",
  },
};
