// The shape of an id that may become a file or folder name: a session id or
// an agent id under logs/, a session id in an engine's own folders. Every
// path built from an id that came from outside goes through one of these two,
// and only they make a SafeId: a function that joins an id to a path takes
// one. The type does not cross a process: a reader of JSON checks again.
//
// Leaf module: the runner and member runtime bundles carry it.

declare const safeId: unique symbol;
export type SafeId = string & { readonly [safeId]: true };

export function isSafeId(id: string): id is SafeId {
  if (id.length === 0 || id.length > 128) return false;
  // Both pass the character class below but name directories.
  if (id === "." || id === "..") return false;
  return /^[A-Za-z0-9._-]+$/.test(id);
}

// The id, or a throw. The error can reach a chat, so it does not repeat the id.
export function requireSafeId(id: string): SafeId {
  if (!isSafeId(id)) throw new Error("The id is not valid");
  return id;
}
