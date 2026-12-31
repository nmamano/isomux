import { modelClock } from "./clock.ts";
// Model only: a disk in memory. A key of `files` is a path; `left` counts the writes before the server dies (-1: no crash).
export const disk = {
  files: {} as Record<string, string>,
  left: -1,
  failWrite: false,
  failRead: false,
  folders: null as null | string[],
};
const missing = (path: string) =>
  Object.assign(new Error("ENOENT " + path), { code: "ENOENT" });
const write = () => {
  if (disk.failWrite) throw Object.assign(new Error("EIO"), { code: "EIO" });
  if (disk.left === 0) throw new Error("dead");
  if (disk.left > 0) disk.left = disk.left - 1;
};
export const existsSync = (path: string) =>
  path in disk.files ||
  Object.keys(disk.files).some((name) => name.startsWith(path + "/"));
export const readFileSync = (path: string, _encoding?: unknown) => {
  if (disk.failRead) throw Object.assign(new Error("EIO"), { code: "EIO" });
  if (!(path in disk.files)) throw missing(path);
  return disk.files[path];
};
// The end of the name of a file that cannot be written now.
export const broken = { file: "", remove: "" };
export const writeFileSync = (
  path: string,
  data: string,
  _options?: unknown,
) => {
  if (broken.file && path.endsWith(broken.file))
    throw Object.assign(new Error("EIO"), { code: "EIO" });
  if (
    disk.folders &&
    !disk.folders.includes(path.slice(0, path.lastIndexOf("/"))) &&
    path.lastIndexOf("/") > 0
  )
    throw missing(path);
  write();
  disk.files = { ...disk.files, [path]: data };
  if (stamps.on) stamps.at = { ...stamps.at, [path]: modelClock.now };
};
export const renameSync = (from: string, to: string) => {
  if (!existsSync(from)) throw missing(from);
  write();
  const next: Record<string, string> = {};
  for (const [name, data] of Object.entries(disk.files)) {
    if (name === to || name.startsWith(to + "/")) continue;
    if (name === from) next[to] = data;
    else if (name.startsWith(from + "/"))
      next[to + name.slice(from.length)] = data;
    else next[name] = data;
  }
  disk.files = next;
};
export const rmSync = (
  path: string,
  options?: { force?: boolean; recursive?: boolean },
) => {
  if (broken.remove && path.endsWith(broken.remove) && existsSync(path))
    throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  if (disk.folders)
    disk.folders = disk.folders.filter(
      (name) => name !== path && !name.startsWith(path + "/"),
    );
  if (!existsSync(path)) {
    if (options?.force) return;
    throw missing(path);
  }
  write();
  disk.files = Object.fromEntries(
    Object.entries(disk.files).filter(
      ([name]) => name !== path && !name.startsWith(path + "/"),
    ),
  );
};
export const truncateSync = (path: string) => {
  if (!existsSync(path)) throw missing(path);
  writeFileSync(path, "");
};
export const unlinkSync = (path: string) => rmSync(path);
export const mkdirSync = (path: string, _options?: unknown) => {
  if (disk.folders && !disk.folders.includes(path))
    disk.folders = [...disk.folders, path].sort();
};
export const chmodSync = (_path: string, _mode?: unknown) => {};
export const copyFileSync = (from: string, to: string) =>
  writeFileSync(to, readFileSync(from));
export const readdirSync = (path: string, _options?: unknown): any => {
  const names: string[] = [];
  for (const name of Object.keys(disk.files))
    if (name.startsWith(path + "/")) {
      const first = name.slice(path.length + 1).split("/")[0];
      if (!names.includes(first)) names.push(first);
    }
  if (names.length === 0) throw missing(path);
  names.sort();
  return (_options as { withFileTypes?: boolean } | undefined)?.withFileTypes
    ? names.map((name) => ({
        name,
        isDirectory: () => !(path + "/" + name in disk.files),
      }))
    : names;
};
export const lstatSync = (path: string, _options?: unknown): any =>
  existsSync(path) ? { path } : undefined;
export const rmdirSync = (_path: string) => {};
export const stamps = { on: false, at: {} as Record<string, number> }; // only a model that needs the times switches them on
export const statSync = (
  path: string,
  options?: { throwIfNoEntry?: boolean; bigint?: boolean },
): any => {
  if (!existsSync(path)) {
    if (options?.throwIfNoEntry === false) return undefined;
    throw missing(path);
  }
  return {
    isDirectory: () => !(path in disk.files),
    isFile: () => path in disk.files,
    mtimeMs: stamps.at[path] ?? 0,
  };
};
export const realpathSync = (path: string): any => path;
export const openSync = (
  path: string,
  _flags?: string,
  _mode?: number,
): any => {
  writeFileSync(path, "");
  return path;
};
export const writeSync = (path: any, bytes: any) =>
  writeFileSync(path, disk.files[path] + String(bytes));
export const closeSync = (_path: any) => {};
export const fsyncSync = (_path: any) => {};
