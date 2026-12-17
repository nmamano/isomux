// node:os for the bundled safety plugin (safety-plugin-build.ts): the Isomux
// server's home and OS user in place of the OpenCode server's. The policy's
// sources import only homedir, userInfo, hostname and networkInterfaces from
// it; a build that needs another name fails. The host's name and addresses
// (is an ssh destination this host? task 00dfd2b1) are the ones the Isomux
// server's box had when the plugin was built, also in a plugin that runs on
// a member's runner; /etc/hosts is read where the plugin runs.

declare const ISOMUX_SAFETY_HOME: string;
declare const ISOMUX_SAFETY_USER: { username: string; homedir: string } | null;
declare const ISOMUX_SAFETY_HOST: {
  name: string;
  addresses: { family: string; address: string }[];
};

export function homedir(): string {
  return ISOMUX_SAFETY_HOME;
}

// Throws, as node:os does, when the server's OS user has no passwd entry.
export function userInfo(): { username: string; homedir: string } {
  if (!ISOMUX_SAFETY_USER) throw new Error("The OS user has no passwd entry.");
  return ISOMUX_SAFETY_USER;
}

export function hostname(): string {
  return ISOMUX_SAFETY_HOST.name;
}

export function networkInterfaces(): Record<
  string,
  { family: string; address: string }[]
> {
  return { all: ISOMUX_SAFETY_HOST.addresses };
}
