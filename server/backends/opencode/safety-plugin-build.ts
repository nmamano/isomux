import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { OpenCodeShellVariable } from "./safety-plugin-tool.ts";

const entry = join(import.meta.dir, "safety-plugin.ts");
const osShim = join(import.meta.dir, "safety-plugin-os.ts");

// The roots the policy derives from the environment, as the Isomux server
// process sees them: Claude's hook evaluates there. env holds every variable
// the policy's sources read. user is the server's OS user and its passwd
// home (os.userInfo), for ~<user>; null or absent, every ~<user> fails closed.
export interface OpenCodeSafetyRoots {
  home: string;
  env: { ISOMUX_HOME: string; ISOMUX_ADMIN_SOCKET: string };
  user?: { username: string; homedir: string } | null;
}

// The shell variables (OPENCODE_SHELL_VARIABLES) as the server sets them
// from the profile, and as the agents' OS user has them (null: unset). The
// shell hook gives a shell the user's value in place of the profile's, and
// the policy resolves ~, $HOME and $TMPDIR from the user's.
export interface OpenCodeSafetyShell {
  user: Record<OpenCodeShellVariable, string | null>;
  profile: Record<OpenCodeShellVariable, string>;
}

// bundleOpenCodeSafetyPlugin()'s text in a member's runner bundle, where
// member-runtime.ts defines it: the member's runtime has no sources to build
// from.
declare const ISOMUX_OPENCODE_SAFETY_PLUGIN: string;

// safety-plugin.ts and its imports as one self-contained module that imports
// only Bun built-ins. It reads no home or environment of the OpenCode server,
// so no config layer can change what it resolves: the ISOMUX_SAFETY_* names
// stand in for them, left free for openCodeSafetyPluginText to declare. Its
// one use of the server's environment is a write: at setup it deletes the
// server-only variables (OPENCODE_SERVER_ONLY_VARIABLES) from it.
export async function bundleOpenCodeSafetyPlugin(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    plugins: [
      {
        // Bun resolves built-ins before onResolve, so the shim goes in by
        // rewriting the import in each source file.
        name: "isomux-safety-roots",
        setup(build) {
          build.onLoad({ filter: /\.ts$/ }, async (args) => {
            const text = await Bun.file(args.path).text();
            return {
              contents:
                args.path === osShim
                  ? text
                  : text
                      .replace(
                        /from "(node:)?os"/g,
                        `from ${JSON.stringify(osShim)}`,
                      )
                      .replaceAll("process.env", "ISOMUX_SAFETY_ENV"),
              loader: "ts",
            };
          });
        },
      },
    ],
  });
  if (!result.success || !result.outputs[0])
    throw new Error(
      `The OpenCode safety plugin did not build: ${result.logs.map(String).join("; ")}`,
    );
  return result.outputs[0].text();
}

// That bundle with the values of one server start declared before it.
export function openCodeSafetyPluginText(
  bundle: string,
  roots: OpenCodeSafetyRoots,
  shell: OpenCodeSafetyShell,
): string {
  const values = {
    ISOMUX_SAFETY_HOME: roots.home,
    ISOMUX_SAFETY_USER: roots.user ?? null,
    ISOMUX_SAFETY_ENV: roots.env,
    ISOMUX_SAFETY_SHELL: shell,
    // The box's name and addresses: an ssh line to this host is read.
    ISOMUX_SAFETY_HOST: {
      name: hostname(),
      addresses: Object.values(networkInterfaces()).flatMap((list) =>
        (list ?? []).map(({ family, address }) => ({ family, address })),
      ),
    },
  };
  const declared = Object.entries(values)
    .map(([name, value]) => `const ${name} = ${JSON.stringify(value)};\n`)
    .join("");
  // Bun's own mark for a built file, which must be the first line.
  return `// @bun\n${declared}${bundle}`;
}

// The safety plugin of one server start.
export async function buildOpenCodeSafetyPlugin(
  roots: OpenCodeSafetyRoots,
  shell: OpenCodeSafetyShell,
): Promise<string> {
  const bundle =
    typeof ISOMUX_OPENCODE_SAFETY_PLUGIN === "string"
      ? ISOMUX_OPENCODE_SAFETY_PLUGIN
      : await bundleOpenCodeSafetyPlugin();
  return openCodeSafetyPluginText(bundle, roots, shell);
}
