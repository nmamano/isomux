// node:os for the bundled safety plugin (safety-plugin-build.ts): the Isomux
// server's home and OS user in place of the OpenCode server's. The policy's
// sources import only homedir, userInfo, hostname and networkInterfaces from
// it; a build that needs another name fails. The host's name and addresses
// (is an ssh destination this host? task 00dfd2b1) are read at each check,
// where the plugin runs: the same box as the Isomux server's, also on a
// member's runner. In the plugin's text they would replace a server in use
// each time an address of the box changes (task f92287b8).

export { hostname, networkInterfaces } from "node:os";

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
