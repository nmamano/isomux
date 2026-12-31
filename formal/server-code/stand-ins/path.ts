// Model only: paths as plain strings.
export const sep = "/";
const clean = (path: string) => {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
};
export const join = (...parts: string[]) => clean(parts.join("/"));
export const resolve = (...parts: string[]) => clean(parts.join("/"));
export const normalize = clean;
export const isAbsolute = (path: string) => path.startsWith("/");
export const dirname = (path: string) =>
  path.slice(0, path.lastIndexOf("/")) || "/";
export const basename = (path: string, end = "") => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return end && name.endsWith(end)
    ? name.slice(0, name.length - end.length)
    : name;
};
export const extname = (path: string) =>
  path.includes(".") ? path.slice(path.lastIndexOf(".")) : "";
export const relative = (from: string, to: string) =>
  to.startsWith(from + "/") ? to.slice(from.length + 1) : to;
export const posix = {
  join,
  resolve,
  normalize,
  isAbsolute,
  dirname,
  basename,
  extname,
  relative,
  sep,
};
export default posix;
export const win32 = { join: (...parts: string[]) => parts.join("/") };
