// node:os for the bundled safety plugin (safety-plugin-build.ts): the Isomux
// server's home and OS user in place of the OpenCode server's. The policy's
// sources import only homedir and userInfo from it; a build that needs
// another name fails.

declare const ISOMUX_SAFETY_HOME: string;
declare const ISOMUX_SAFETY_USER: { username: string; homedir: string } | null;

export function homedir(): string {
  return ISOMUX_SAFETY_HOME;
}

// Throws, as node:os does, when the server's OS user has no passwd entry.
export function userInfo(): { username: string; homedir: string } {
  if (!ISOMUX_SAFETY_USER) throw new Error("The OS user has no passwd entry.");
  return ISOMUX_SAFETY_USER;
}
