// The bubblewrap arguments of one sandboxed app.

import type { FolderScan } from "./folder.ts";
import type { SandboxSpec } from "./spec.ts";

// The descriptors the runner opens for bwrap.
export interface BwrapFds {
  info: number;
  // The start gate: the app starts only after it reads "go" here.
  gate: number;
  seccomp: number;
  // Read-only files with made-up contents, by their path in the sandbox.
  data: Record<string, number>;
}

export interface BwrapInput {
  spec: SandboxSpec;
  scan: FolderScan;
  // The app's whole environment. It goes to bwrap on the --args descriptor,
  // never on its command line or in its own environment.
  env: Record<string, string>;
  fds: BwrapFds;
  // Paths of the server that this one has (certificate folders differ).
  exists: (path: string) => boolean;
}

// The name the app reads instead of the server's.
export const SANDBOX_HOSTNAME = "isomux-app";

// What the app gets of the server's /etc: certificates and what programs need
// to start. Never the whole folder.
const ETC = [
  "/etc/ssl",
  "/etc/ca-certificates",
  "/etc/pki/tls/certs",
  "/etc/pki/ca-trust/extracted",
  "/etc/ld.so.cache",
  "/etc/ld.so.conf",
  "/etc/ld.so.conf.d",
  "/etc/alternatives",
  "/etc/localtime",
  "/etc/timezone",
  "/etc/fonts",
  "/etc/mime.types",
];
// The private keys beside the certificates.
const HIDDEN_ETC = "/etc/ssl/private";

const MIB = 1024 * 1024;

export function bwrapArgs(input: BwrapInput): string[] {
  const { spec, scan, env, fds, exists } = input;
  const args = [
    ...["--unshare-all", "--unshare-user", "--disable-userns"],
    ...["--die-with-parent", "--new-session"],
    ...["--hostname", SANDBOX_HOSTNAME],
    ...["--info-fd", String(fds.info), "--seccomp", String(fds.seccomp)],
    "--clearenv",
    ...Object.entries(env).flatMap(([name, value]) => [
      "--setenv",
      name,
      value,
    ]),
    ...["--ro-bind", "/usr", "/usr"],
  ];
  for (const folder of ["bin", "sbin", "lib", "lib64"])
    if (exists(`/usr/${folder}`))
      args.push("--symlink", `usr/${folder}`, `/${folder}`);
  for (const path of ETC) if (exists(path)) args.push("--ro-bind", path, path);
  if (exists(HIDDEN_ETC)) args.push("--tmpfs", HIDDEN_ETC);
  for (const [path, fd] of Object.entries(fds.data))
    args.push("--ro-bind-data", String(fd), path);
  args.push(
    ...["--proc", "/proc", "--dev", "/dev"],
    // Half of the app's memory at most: what it writes there counts as memory.
    ...["--size", String(Math.ceil(spec.memoryMb / 2) * MIB)],
    ...["--tmpfs", "/tmp"],
    ...["--ro-bind", spec.bun, spec.bun],
    ...["--ro-bind", spec.cwd, spec.cwd],
  );
  // After the folder, or the folder would hide them.
  for (const path of scan.coverDirs)
    args.push("--tmpfs", path, "--remount-ro", path);
  for (const path of scan.coverFiles) args.push("--ro-bind", "/dev/null", path);
  args.push(
    ...["--bind", spec.dataDir, spec.dataDir],
    ...["--remount-ro", "/"],
    ...["--chdir", spec.cwd],
  );
  return args;
}
