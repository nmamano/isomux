// The browser extension ZIP (server/zip.ts).
import { storedZip } from "../server/zip";

export function extensionZip(
  entries: { name: string; data: Uint8Array }[],
): Buffer {
  return storedZip(entries);
}
