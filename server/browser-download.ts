// The browser `download` action: a file the page fetches, saved to the
// server path the agent names (upload in reverse). The page keeps the bytes;
// the session pulls them in chunks and writes each one as it comes
// (server/download-file.ts), so the office holds one chunk at a time.
import { lstat } from "node:fs/promises";
import { basename, dirname, join, normalize } from "node:path";
import type { AgentHost } from "./agent-host.ts";
import { browserUploadExtraMs, validUploadPath } from "./browser-upload";
import {
  DOWNLOAD_EXISTS_ERROR,
  DownloadFile,
  DownloadFileError,
  MAX_DOWNLOAD_FILE_BYTES,
} from "./download-file.ts";
import { evaluateProposedAction } from "./safety-policy";

// The same sanity cap as an upload.
export const MAX_BROWSER_DOWNLOAD_BYTES = MAX_DOWNLOAD_FILE_BYTES;
export class BrowserDownloadError extends Error {}
export interface DownloadedFile {
  path: string;
  size: number;
  mimeType: string;
}
const MAX_DOWNLOAD_URL = 2048;
const DOWNLOAD_SCHEMES = ["http:", "https:", "blob:", "data:"];
const OCTET_STREAM = "application/octet-stream";
// The longest a runner may take to write a download: the action's base
// deadline (BROWSER_ACTION_DEADLINE_MS, not imported: browser-actions
// imports this module) plus the transfer time of a file at the cap, inside the front
// door's idle timeout.
const RUNNER_WRITE_MS = 30_000 + browserUploadExtraMs(MAX_DOWNLOAD_FILE_BYTES);

/** A page `url` the download action takes: http, https, blob or data,
 *  relative to the page allowed, no URL credentials, max 2048 chars. */
export function validDownloadUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw || raw.length > MAX_DOWNLOAD_URL)
    return false;
  let url: URL;
  try {
    url = new URL(raw, "https://page.invalid/");
  } catch {
    return false;
  }
  if (!DOWNLOAD_SCHEMES.includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  if (url.protocol === "blob:") {
    // blob:<origin>/<id>: the origin carries no credentials either.
    try {
      const inner = new URL(url.pathname);
      if (inner.username || inner.password) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The response's Content-Type when it is a type/subtype token (parameters
 *  cut, at most 127 chars), else application/octet-stream. */
export function downloadMimeType(raw: unknown): string {
  if (typeof raw !== "string") return OCTET_STREAM;
  const type = raw.split(";")[0].trim().toLowerCase();
  return type.length <= 127 &&
    /^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/.test(type)
    ? type
    : OCTET_STREAM;
}

/** The file being written: a temp file in the real parent folder, linked
 *  at the path by finish(). close() removes the temp file; always call it. */
export interface DownloadTarget {
  write(chunk: Uint8Array): Promise<void>;
  /** Links the file at the path; "path already exists" when it does. */
  finish(): Promise<void>;
  close(): Promise<void>;
}

/** The checks before the page fetches anything: the path is valid, the
 *  write policy allows it, the parent folder exists and the path does not.
 *  `host`: the host of the agent's manager (hostFor). */
export interface PreparedDownload {
  /** Opens the temp file for a file of `size` bytes (at most the cap). */
  open(size: number): Promise<DownloadTarget>;
}

function checkWrite(path: string): void {
  if (
    evaluateProposedAction({
      kind: "write-files",
      toolName: "Write",
      input: { file_path: path },
    }).decision === "deny"
  )
    throw new BrowserDownloadError("The write policy refuses this path");
}

// Whether an entry is at `path`, a dangling link too. A runner host has no
// lstat: there the link at finish() refuses such an entry, never following it.
async function taken(path: string, host: AgentHost): Promise<boolean> {
  if (host.kind !== "local") return host.fs.exists(path);
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
  );
}

export async function prepareBrowserDownload(
  path: string,
  host: AgentHost,
): Promise<PreparedDownload> {
  if (!validUploadPath(path))
    throw new BrowserDownloadError(
      "path must be an absolute office-server file path (max 4096 characters)",
    );
  const normal = normalize(path);
  const name = basename(normal);
  if (!name || name === "." || name === ".." || normal.endsWith("/"))
    throw new BrowserDownloadError("path must name a file");
  checkWrite(normal);
  let parent: string;
  try {
    parent = await host.fs.realpath(dirname(normal));
    if ((await host.fs.stat(parent)).type !== "dir") throw new Error();
  } catch {
    throw new BrowserDownloadError("The folder of path does not exist");
  }
  const target = join(parent, name);
  checkWrite(target);
  let exists: boolean;
  try {
    exists = await taken(target, host);
  } catch {
    throw new BrowserDownloadError("The folder of path cannot be read");
  }
  if (exists) throw new BrowserDownloadError(DOWNLOAD_EXISTS_ERROR);
  return {
    open: (size) =>
      host.kind === "local"
        ? openLocal(target, parent, size)
        : Promise.resolve(openOnRunner(host, target, parent, size)),
  };
}

function capped(size: number): void {
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > MAX_BROWSER_DOWNLOAD_BYTES
  )
    throw new BrowserDownloadError(
      `File exceeds the ${MAX_BROWSER_DOWNLOAD_BYTES / 1024 / 1024} MiB limit`,
    );
}

// The office's own errors become the agent's; a failed system call reads
// as a failed write.
async function asDownloadError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BrowserDownloadError) throw error;
    if (error instanceof DownloadFileError)
      throw new BrowserDownloadError(error.message);
    throw new BrowserDownloadError("The file could not be written");
  }
}

async function openLocal(
  target: string,
  parent: string,
  size: number,
): Promise<DownloadTarget> {
  capped(size);
  const file = await asDownloadError(() =>
    DownloadFile.open(target, parent, size),
  );
  return {
    write: (chunk) => asDownloadError(() => file.write(chunk)),
    finish: () => asDownloadError(() => file.finish()),
    close: () => file.close(),
  };
}

// The runner's "file-write" entry takes the bytes as its body. Each write
// waits until the runner took the chunk, so one chunk at a time is in the
// office. A download closed before it finished ends the body short: the
// entry refuses it and removes its temp file.
function openOnRunner(
  host: AgentHost,
  target: string,
  parent: string,
  size: number,
): DownloadTarget {
  capped(size);
  if (!host.runEntryStream)
    throw new BrowserDownloadError("The file could not be written");
  // open: takes chunks; ending: the body ends after the last chunk (finish
  // or close); finished: the runner linked the file; failed: the entry
  // failed before that.
  let phase: "open" | "ending" | "finished" | "failed" = "open";
  let pending: { chunk: Uint8Array; taken: () => void } | null = null;
  let signal: (() => void) | null = null;
  const notify = () => {
    const wake = signal;
    signal = null;
    wake?.();
  };
  async function* body(): AsyncGenerator<Uint8Array> {
    for (;;) {
      if (pending) {
        const next = pending;
        pending = null;
        yield next.chunk;
        next.taken();
        continue;
      }
      if (phase !== "open") return;
      await new Promise<void>((resolve) => {
        signal = resolve;
      });
    }
  }
  const written = host.runEntryStream(
    "file-write",
    { path: target, parent, size },
    body(),
    RUNNER_WRITE_MS,
  );
  const settled = written.then(
    () => {},
    () => {
      if (phase !== "finished") phase = "failed";
    },
  );
  let count = 0;
  return {
    async write(chunk) {
      if (phase !== "open")
        throw new BrowserDownloadError("The file could not be written");
      if (count + chunk.length > size)
        throw new BrowserDownloadError(
          "The page sent more bytes than it reported",
        );
      count += chunk.length;
      await Promise.race([
        new Promise<void>((resolve) => {
          pending = { chunk, taken: resolve };
          notify();
        }),
        settled.then(() => {
          throw new BrowserDownloadError("The file could not be written");
        }),
      ]);
    },
    async finish() {
      if (phase !== "open")
        throw new BrowserDownloadError("The file could not be written");
      if (count !== size)
        throw new BrowserDownloadError(
          "The page sent fewer bytes than it reported",
        );
      phase = "ending";
      notify();
      try {
        await written;
      } catch {
        throw new BrowserDownloadError(
          "The file could not be written, or path already exists",
        );
      }
      phase = "finished";
    },
    async close() {
      if (phase === "finished") return;
      if (phase === "open") phase = "ending";
      pending = null;
      notify();
      await settled;
    },
  };
}

// The page side. Playwright sends each function's source, so none of them
// may use a name from this module.
export interface PageDownload {
  bytes: Uint8Array<ArrayBuffer>;
  size: number;
  type: string;
}
/** Runs in the page: fetches `url` (null: the page's own URL, from the cache
 *  when it can, so a one-time URL gives what the tab shows) with the page's
 *  cookies and keeps the bytes. Throws past `cap` bytes. */
export async function fetchPageDownload(args: {
  url: string | null;
  cap: number;
}): Promise<PageDownload> {
  const response = await fetch(args.url ?? location.href, {
    credentials: "include",
    ...(args.url === null ? { cache: "force-cache" as const } : {}),
  });
  if (!response.ok) throw new Error(`download-status:${response.status}`);
  const tooLarge = () => new Error("download-too-large");
  if (Number(response.headers.get("content-length")) > args.cap)
    throw tooLarge();
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > args.cap) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      parts.push(value);
    }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, size, type: response.headers.get("content-type") ?? "" };
}
/** Runs in the page: the size and Content-Type the page received. */
export function pageDownloadMeta(download: PageDownload): {
  size: number;
  type: string;
} {
  return { size: download.size, type: download.type };
}
/** Runs in the page: one piece of the bytes. */
export function pageDownloadChunk(
  download: PageDownload,
  range: { offset: number; length: number },
): Uint8Array<ArrayBuffer> {
  return download.bytes.slice(range.offset, range.offset + range.length);
}

/** The agent's message for a failed page fetch. */
export function pageFetchFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const status = /download-status:(\d{3})/.exec(message)?.[1];
  if (status) return `The page's fetch of the file got HTTP ${status}.`;
  if (message.includes("download-too-large"))
    return `File exceeds the ${MAX_BROWSER_DOWNLOAD_BYTES / 1024 / 1024} MiB limit.`;
  return "The page could not fetch the file. If the URL is on another site, open it in the tab and download it from there.";
}
