// What the sandbox runner (run.ts) is told, and where it reads the rest.
//
// The unit's ExecStart carries this as one JSON argument, so the unit and its
// settings are one file and cannot disagree. It holds paths and numbers, never
// a secret: systemctl shows it. This folder imports nothing from the rest of
// server/, so the runner can be bundled on its own later.

// The system programs the runner uses. The server looks each one up
// (IsolationHost.program) and the runner uses exactly that path, never PATH.
export const SANDBOX_PROGRAMS = [
  "bwrap",
  "slirp4netns",
  "nsenter",
  "unshare",
  "ip",
  "nft",
] as const;
export type SandboxProgram = (typeof SANDBOX_PROGRAMS)[number];

export interface SandboxSpec {
  name: string;
  port: number;
  // The app's folder, as its real path. The runner refuses to start when the
  // path resolves to anything else.
  cwd: string;
  dataDir: string;
  // The launcher script with the app's start command (app-supervisor.ts).
  launcher: string;
  // The app's secrets file (app-secrets.ts). The runner reads it itself: as an
  // EnvironmentFile, a secret named LD_PRELOAD would act on the runner.
  secretsFile: string;
  // Written when the walls are up (readyFilePath).
  readyFile: string;
  home: string;
  stateRoot: string;
  // The Bun binary the app gets, at this same path.
  bun: string;
  // Absolute paths.
  programs: Record<SandboxProgram, string>;
  memoryMb: number;
}

// The variables the runner passes on from its own unit, by name. Everything
// else the app gets comes from its secrets file.
export const SANDBOX_ENV_NAMES = [
  "PORT",
  "ISOMUX_APP_NAME",
  "ISOMUX_APP_DATA_DIR",
  "ISOMUX_APP_URL",
  "ISOMUX_APP_HOST",
  "PATH",
  "TZ",
  "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS",
] as const;

// The exit status of every refusal of the runner; systemd does not restart on
// it (RestartPreventExitStatus). A setup that took too long is no refusal. An app that itself exits with it exits as 1.
export const SANDBOX_REFUSED_EXIT = 78;

export function renderSpec(spec: SandboxSpec): string {
  return JSON.stringify(spec);
}

const STRING_FIELDS = [
  "name",
  "cwd",
  "dataDir",
  "launcher",
  "secretsFile",
  "readyFile",
  "home",
  "stateRoot",
  "bun",
] as const;
const NUMBER_FIELDS = ["port", "memoryMb"] as const;

// Throws on anything but a complete spec.
export function parseSpec(text: string): SandboxSpec {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null)
    throw new Error("the sandbox spec is not an object");
  const fields = value as Record<string, unknown>;
  const spec: Record<string, unknown> = {};
  for (const field of STRING_FIELDS) {
    const given = fields[field];
    if (
      typeof given !== "string" ||
      !given ||
      (field !== "name" && !given.startsWith("/"))
    )
      throw new Error(`the sandbox spec has no valid ${field}`);
    spec[field] = given;
  }
  for (const field of NUMBER_FIELDS) {
    const given = fields[field];
    if (!Number.isSafeInteger(given) || (given as number) < 1)
      throw new Error(`the sandbox spec has no valid ${field}`);
    spec[field] = given;
  }
  const given = (fields.programs ?? {}) as Record<string, unknown>;
  spec.programs = Object.fromEntries(
    SANDBOX_PROGRAMS.map((name) => {
      const path = given[name];
      if (typeof path !== "string" || !path.startsWith("/"))
        throw new Error(`the sandbox spec has no valid path of ${name}`);
      return [name, path];
    }),
  );
  return spec as unknown as SandboxSpec;
}

// The file that holds the INVOCATION_ID of the run whose walls are up, beside
// the launcher: 0600, not visible in the sandbox, removed when the run ends.
export function readyFilePath(launcherPath: string): string {
  return launcherPath.replace(/\.sh$/, "") + ".ready";
}
