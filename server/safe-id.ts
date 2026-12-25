// The shape of an id that may become a file or folder name: a session id or
// an agent id under logs/, a session id in an engine's own folders. Every
// path built from an id that came from outside goes through one of these two.
//
// Leaf module: the runner and member runtime bundles carry it.

export function isSafeId(id: string): boolean {
  if (id.length === 0 || id.length > 128) return false;
  // Both pass the character class below but name directories.
  if (id === "." || id === "..") return false;
  return /^[A-Za-z0-9._-]+$/.test(id);
}

// The id, or a throw. The error can reach a chat, so it does not repeat the id.
export function requireSafeId(id: string): string {
  if (!isSafeId(id)) throw new Error("The session id is not valid");
  return id;
}
