// The files of an agent's chat.
import { join } from "path";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  createReadStream,
} from "fs";
import { createHash, randomBytes } from "crypto";
import {
  mkdir,
  open,
  rename,
  stat,
  unlink,
  type FileHandle,
} from "fs/promises";
import type { Attachment } from "../../shared/types.ts";
import { MAX_UPLOAD_BYTES } from "../../shared/types.ts";
import { errMessage } from "../../shared/errors.ts";
import { isSafeId, requireSafeId } from "../safe-id.ts";
import { agentLogDir } from "./base.ts";

/** Sanitize a filename: strip path components, replace unsafe chars, fallback to hash. */
export function sanitizeFilename(name: string): string {
  const base = name.replace(/.*[/\\]/, "");
  const clean = base.replace(/[^a-zA-Z0-9.\-_ ]/g, "_");
  return clean || "file";
}

/** Save a file buffer to disk. Returns an Attachment object or null on failure. */
export function saveFile(
  agentId: string,
  data: Buffer,
  mediaType: string,
  originalName: string,
): Attachment | null {
  try {
    if (data.length > MAX_UPLOAD_BYTES) return null;

    const dir = join(agentLogDir(requireSafeId(agentId)), "files");
    mkdirSync(dir, { recursive: true });

    let filename = sanitizeFilename(originalName);
    let filepath = join(dir, filename);

    // If file with same name and content exists, reuse it (same upload repeated).
    // If same name but different content, add a numeric suffix.
    if (existsSync(filepath)) {
      const existingHash = createHash("sha256")
        .update(readFileSync(filepath))
        .digest("hex");
      const newHash = createHash("sha256").update(data).digest("hex");
      if (existingHash === newHash) {
        return { filename, originalName, mediaType, size: data.length };
      }
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : "";
      let i = 2;
      while (existsSync(filepath)) {
        filename = `${stem}_${i}${ext}`;
        filepath = join(dir, filename);
        i++;
      }
    }

    writeFileSync(filepath, data);
    return { filename, originalName, mediaType, size: data.length };
  } catch (err) {
    console.error("Failed to save file:", err);
    return null;
  }
}

export type SaveFileStreamResult =
  | { ok: true; attachment: Attachment }
  // More than maxBytes came: `size` is maxBytes + 1.
  | { ok: false; kind: "too_large"; size: number }
  // The chunks failed (the source's read).
  | { ok: false; kind: "read_failed"; message: string }
  // The files dir could not take the copy.
  | { ok: false; kind: "save_failed" };

// saveFile for bytes that arrive in chunks, so a large file is never whole
// in memory (task 9074113e): the same names, and a copy with the same name
// and content reuses the file. The chunks go to a temp file in the files
// dir, whose name sanitizeFilename never makes, which is removed on every
// path. The copy reserves its name with an exclusive create before the
// temp moves over it, so two copies at once never take the same name.
export async function saveFileStream(
  agentId: string,
  chunks: AsyncIterable<Uint8Array>,
  mediaType: string,
  originalName: string,
  maxBytes: number,
): Promise<SaveFileStreamResult> {
  const saveFailed = (err: unknown): SaveFileStreamResult => {
    console.error("Failed to save file:", err);
    return { ok: false, kind: "save_failed" };
  };
  if (!isSafeId(agentId)) return saveFailed(new Error("bad agent id"));
  const dir = join(agentLogDir(agentId), "files");
  const temp = join(dir, `#copy-${randomBytes(8).toString("hex")}`);
  let out: FileHandle | null = null;
  try {
    try {
      await mkdir(dir, { recursive: true });
      out = await open(temp, "wx");
    } catch (err) {
      return saveFailed(err);
    }
    const hash = createHash("sha256");
    let size = 0;
    const source = chunks[Symbol.asyncIterator]();
    try {
      for (;;) {
        let next: IteratorResult<Uint8Array>;
        try {
          next = await source.next();
        } catch (err) {
          return { ok: false, kind: "read_failed", message: errMessage(err) };
        }
        if (next.done) break;
        size += next.value.length;
        if (size > maxBytes)
          return { ok: false, kind: "too_large", size: maxBytes + 1 };
        hash.update(next.value);
        try {
          for (let at = 0; at < next.value.length;) {
            const { bytesWritten } = await out.write(
              next.value,
              at,
              next.value.length - at,
            );
            at += bytesWritten;
          }
        } catch (err) {
          return saveFailed(err);
        }
      }
    } finally {
      await source.return?.().catch(() => {});
    }
    const digest = hash.digest("hex");
    try {
      await out.close();
      out = null;
      const base = sanitizeFilename(originalName);
      const dot = base.lastIndexOf(".");
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : "";
      for (let i = 1; ; i++) {
        const filename = i === 1 ? base : `${stem}_${i}${ext}`;
        // The name is taken with an exclusive create, then the temp moves
        // over it: no hard link, which some file systems lack.
        const dest = join(dir, filename);
        try {
          await (await open(dest, "wx")).close();
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
          // As saveFile: only the name as sent is reused, when its bytes
          // match.
          if (i === 1 && (await sameFile(dest, size, digest)))
            return {
              ok: true,
              attachment: { filename, originalName, mediaType, size },
            };
          continue;
        }
        try {
          await rename(temp, dest);
        } catch (err) {
          // The reserved name must not stay as an empty file.
          await unlink(dest).catch(() => {});
          throw err;
        }
        return {
          ok: true,
          attachment: { filename, originalName, mediaType, size },
        };
      }
    } catch (err) {
      return saveFailed(err);
    }
  } finally {
    await out?.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

// Whether the file at `path` has this size and sha256, read in chunks.
async function sameFile(
  path: string,
  size: number,
  digest: string,
): Promise<boolean> {
  try {
    if ((await stat(path)).size !== size) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path))
      hash.update(chunk as Buffer);
    return hash.digest("hex") === digest;
  } catch {
    return false;
  }
}

/** Resolve a filename to its disk path, or null if invalid/missing. */
export function getFilePath(agentId: string, filename: string): string | null {
  // Block path traversal.
  if (/[/\\]/.test(filename) || !isSafeId(agentId)) return null;
  if (["", ".", ".."].includes(filename)) return null;
  const filePath = join(agentLogDir(agentId), "files", filename);
  if (existsSync(filePath)) return filePath;
  const legacyPath = join(agentLogDir(agentId), "images", filename);
  return existsSync(legacyPath) ? legacyPath : null;
}
