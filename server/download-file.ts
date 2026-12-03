// The file a browser download writes (server/browser-download.ts), on the
// office host or in the runner's "file-write" entry. The bytes go to a new
// temp file in the target's folder; finish() links it at the target, which
// never replaces an entry there, and close() removes the temp file. So a
// failed or dropped download leaves nothing, and the writer holds no more
// than the chunk it is given.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

// The same sanity cap as a browser upload (MAX_BROWSER_UPLOAD_BYTES).
export const MAX_DOWNLOAD_FILE_BYTES = 100 * 1024 * 1024;
export const DOWNLOAD_EXISTS_ERROR = "path already exists";
export class DownloadFileError extends Error {}

export class DownloadFile {
  private written = 0;
  private constructor(
    private readonly target: string,
    private readonly temp: string,
    private readonly size: number,
    // Undefined once finish() or close() began: nothing more is written.
    private file: Awaited<ReturnType<typeof open>> | undefined,
  ) {}

  // `parent`: the real folder of `target`, which the caller checked.
  static async open(
    target: string,
    parent: string,
    size: number,
  ): Promise<DownloadFile> {
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_DOWNLOAD_FILE_BYTES
    )
      throw new DownloadFileError(
        `File exceeds the ${MAX_DOWNLOAD_FILE_BYTES / 1024 / 1024} MiB limit`,
      );
    if (
      !isAbsolute(target) ||
      !isAbsolute(parent) ||
      dirname(target) !== parent ||
      [".", ".."].includes(basename(target))
    )
      throw new DownloadFileError("The path is not in its folder");
    const temp = join(
      parent,
      `.isomux-download-${randomBytes(8).toString("hex")}`,
    );
    const file = await open(
      temp,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o644,
    );
    return new DownloadFile(target, temp, size, file);
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.file) throw new DownloadFileError("The download is closed");
    if (this.written + chunk.length > this.size)
      throw new DownloadFileError("The page sent more bytes than it reported");
    let at = 0;
    while (at < chunk.length) {
      const { bytesWritten } = await this.file.write(
        chunk,
        at,
        chunk.length - at,
      );
      at += bytesWritten;
    }
    this.written += chunk.length;
  }

  async finish(): Promise<void> {
    if (!this.file) throw new DownloadFileError("The download is closed");
    if (this.written !== this.size)
      throw new DownloadFileError("The page sent fewer bytes than it reported");
    const file = this.file;
    this.file = undefined;
    await file.close();
    try {
      await link(this.temp, this.target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new DownloadFileError(DOWNLOAD_EXISTS_ERROR);
      throw error;
    }
  }

  async close(): Promise<void> {
    const file = this.file;
    this.file = undefined;
    await file?.close().catch(() => {});
    await unlink(this.temp).catch(() => {});
  }
}
