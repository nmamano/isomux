// Model only: fs.ts with what a log needs: append, a read by chunks and a read stream. A log file is one text.
export * from "./fs.ts";
import { disk, readFileSync, statSync as plainStat } from "./fs.ts";
// The next append fails.
export const logDisk = { fail: false };
let lastRead = "";
export const readText = () => lastRead;
export const appendFileSync = (
  path: string,
  data: string,
  _options?: unknown,
) => {
  if (logDisk.fail) throw Object.assign(new Error("EIO"), { code: "EIO" });
  disk.files = { ...disk.files, [path]: (disk.files[path] ?? "") + data };
};
export const statSync = (
  path: string,
  options?: { throwIfNoEntry?: boolean; bigint?: boolean },
): any => {
  const stat = plainStat(path, options);
  return (
    stat && {
      ...stat,
      ino: 1,
      size: disk.files[path].length,
      mtimeMs: 1,
      ctimeMs: 1,
    }
  );
};
const opened: { path: string; read: boolean }[] = [];
export const openSync = (path: string, _flags?: string) =>
  opened.push({ path, read: false }) - 1;
export const readSync = (fd: number, ..._rest: any[]) => {
  if (opened[fd].read) return 0;
  opened[fd].read = true;
  lastRead = readFileSync(opened[fd].path) as string;
  return lastRead.length;
};
export const closeSync = (_fd: number) => {
  opened.length = 0;
};
export const truncateSync = (path: string, size: number) => {
  disk.files = { ...disk.files, [path]: disk.files[path].slice(0, size) };
};
export const createReadStream = (
  path: string,
  range: { start: number; end: number },
): any => ({
  async *[Symbol.asyncIterator]() {
    lastRead = (readFileSync(path) as string).slice(range.start, range.end + 1);
    yield lastRead;
  },
  destroy: () => {},
});
