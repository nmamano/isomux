// Isomux's OpenCode plugin: the office safety policy on every tool call, the
// equivalent of the PreToolUse deny Claude and Codex agents get. Config
// permissions and other plugins decide whether OpenCode asks the member; this
// hook runs after them, on the arguments the tool receives, and a deny throws,
// which fails that tool call alone with the reason (OpenCode makes every throw
// of execute.before a Tool.Error).
//
// start-server.ts writes this file's bundle (safety-plugin-build.ts) with the
// Isomux server's home and state root (OpenCode runs with the profile's), into
// a folder the top config layer lists after every user and project plugin.
// OpenCode loads plugins fail-open, so the transport runs no prompt in a
// folder whose plugin list does not show this plugin active (S2).
import { isAbsolute, resolve } from "node:path";
// The OpenCode server's own environment. Not process.env: the build
// (safety-plugin-build.ts) rewrites every literal process.env to the baked
// roots, so a delete there would not reach the server.
import { env as serverEnv } from "node:process";
import { stopHasFolder } from "../../../shared/agent-access.ts";
import {
  evaluateProposedAction,
  type FolderConfinement,
  type ProposedAction,
} from "../../safety-policy.ts";
import {
  createRepeatRefusalGuard,
  REPEAT_REFUSAL_STOP,
  repeatRefusalKey,
} from "../../repeat-refusal.ts";
import { openCodeAgentStop, openCodeAllowedTools } from "./stop-rules.ts";
import {
  OPENCODE_DENIAL_EVENT,
  OPENCODE_SAFETY_PLUGIN_ID,
  OPENCODE_SERVER_ONLY_VARIABLES,
  OPENCODE_SHELL_VARIABLES,
  type OpenCodeDenialReport,
} from "./safety-plugin-tool.ts";
import type { OpenCodeSafetyShell } from "./safety-plugin-build.ts";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// The policy action for one OpenCode tool call and the directory it runs in,
// or null for a tool the policy has no check for. The names are the built-in
// tools' (core/src/tool/plugin/*.ts). A member's MCP tool keeps its own name,
// and Code Mode's "execute" runs each tool it calls through this hook by that
// tool's name, so neither has a check here.
export function openCodeToolAction(
  tool: string,
  args: unknown,
  directory: string,
): { action: ProposedAction; cwd: string } | null {
  const input = record(args);
  switch (tool) {
    // 2.2.5 runs a call to "bash" as shell, in another plugin's
    // execute.before hook (plugin/tool-input-repair.ts). Hook order can
    // change, so "bash" is checked here too.
    case "bash":
    case "shell": {
      const workdir = input.workdir;
      return {
        action: { kind: "shell", command: input.command },
        cwd:
          typeof workdir === "string" && workdir
            ? isAbsolute(workdir)
              ? workdir
              : resolve(directory, workdir)
            : directory,
      };
    }
    case "read":
      return {
        action: { kind: "read-files", toolName: "read", input },
        cwd: directory,
      };
    // The policy's Grep entry: the path and the file pattern are optional.
    case "grep":
      return {
        action: {
          kind: "read-files",
          toolName: "Grep",
          input: { path: input.path, glob: input.include },
        },
        cwd: directory,
      };
    // As the ask path maps OpenCode's edit permission (safety-adapter.ts).
    case "edit":
    case "write":
      return {
        action: { kind: "write-files", toolName: "write", input },
        cwd: directory,
      };
    case "patch":
      return {
        action: {
          kind: "patch-files",
          toolName: tool,
          patch: input.patchText,
        },
        cwd: directory,
      };
    default:
      return null;
  }
}

type ToolCall = { action: ProposedAction; cwd: string };

// The fields of a media tool that name files it reads, by tool. 2.4.4's
// generate_image reads each of images (experimental_image_generate before
// 2.3); generate_video reads start, end and each of references
// (tool/plugin/image-generate.ts readImage, video-generate.ts readMedia).
// Both read a value that is not an http(s) URL as a path, with no other
// scheme, and write to path.
const MEDIA_TOOL_SOURCES: Readonly<Record<string, readonly string[]>> = {
  generate_image: ["images"],
  generate_video: ["start", "end", "references"],
};

// Every policy action of one tool call, or null for a tool the policy has no
// check for. A media tool saves to path with the extension of the file's
// real format, in the same folder: the check sees that folder, not the
// final file name.
export function openCodeToolActions(
  tool: string,
  args: unknown,
  directory: string,
): ToolCall[] | null {
  // Own keys only: a member plugin's tool may be named "constructor".
  const sources = Object.hasOwn(MEDIA_TOOL_SOURCES, tool)
    ? MEDIA_TOOL_SOURCES[tool]
    : undefined;
  if (!sources) {
    const call = openCodeToolAction(tool, args, directory);
    return call ? [call] : null;
  }
  const input = record(args);
  const calls: ToolCall[] = sources
    .flatMap((field): unknown[] => {
      const value: unknown = input[field];
      return Array.isArray(value) ? (value as unknown[]) : [value];
    })
    .filter(
      (source): source is string =>
        typeof source === "string" && !/^https?:\/\//i.test(source),
    )
    .map((path) => ({
      action: { kind: "read-files", toolName: tool, input: { path } },
      cwd: directory,
    }));
  if (typeof input.path === "string" && input.path)
    calls.push({
      action: {
        kind: "write-files",
        toolName: tool,
        input: { path: input.path },
      },
      cwd: directory,
    });
  return calls;
}

// The shell variables, baked in by safety-plugin-build.ts. Unset when this
// file runs unbundled, as in tests.
declare const ISOMUX_SAFETY_SHELL: OpenCodeSafetyShell | undefined;
const SHELL =
  typeof ISOMUX_SAFETY_SHELL === "object" ? ISOMUX_SAFETY_SHELL : undefined;

// Gives a shell the agents' OS user's value of each shell variable that
// still holds the server's profile value (a shell that started from the
// server's environment), and deletes it where the user has none.
export function restoreOpenCodeShellVariables(
  env: Record<string, string | undefined>,
  shell: OpenCodeSafetyShell,
): void {
  for (const name of OPENCODE_SHELL_VARIABLES) {
    if (env[name] !== shell.profile[name]) continue;
    const value = shell.user[name];
    if (value === null) delete env[name];
    else env[name] = value;
  }
}

interface ToolEvent {
  tool: string;
  input: unknown;
  sessionID?: string;
  agent?: string;
  // The call's assistant message and id: the transport's key of the call.
  messageID?: string;
  id?: string;
}

interface ShellEvent {
  env: Record<string, string | undefined>;
}

interface Registration {
  dispose(): Promise<void>;
}

// What the RPC registration gives: its events' emitter.
interface RpcRegistration {
  events: { emit(name: string, data: unknown): Promise<void> | void };
}

// The RPC that carries the refusal reports (task fcfffe51). It has no
// methods; its one event takes any object (a Standard Schema that passes the
// value through).
const DENIAL_RPC = {
  id: OPENCODE_SAFETY_PLUGIN_ID,
  methods: {},
  events: {
    [OPENCODE_DENIAL_EVENT]: {
      schema: {
        "~standard": {
          version: 1,
          vendor: "isomux",
          validate: (value: unknown) => ({ value }),
        },
      },
    },
  },
};

// The parts of the @opencode/plugin promise context this plugin uses.
interface PluginContext {
  location: { directory: string };
  // The session, with the rule list Isomux sent (probe, 2026-11-01), and
  // its stop (2.4.4; the transport's POST /api/session/:id/interrupt).
  session?: {
    get(input: { sessionID: string }): Promise<unknown>;
    interrupt?(input: { sessionID: string }): unknown;
  };
  tool: {
    hook(
      name: "execute.before",
      callback: (event: ToolEvent) => void | Promise<void>,
    ): Promise<Registration>;
  };
  shell: {
    hook(
      name: "create.before",
      callback: (event: ShellEvent) => void,
    ): Promise<Registration>;
  };
  // Absent before OpenCode 2.2.
  rpc?: {
    register(
      definition: typeof DENIAL_RPC,
      handlers: Record<string, never>,
    ): Promise<RpcRegistration>;
  };
}

// The RPC's emitter, or null when it cannot be registered (an OpenCode
// without the API, or a rejection): the refusals then have no card, and the
// safety hooks still install. A plugin of the same OpenCode instance that
// registers this id first fails the instance's plugin load instead, which
// the transport's plugin check refuses (internal-docs/safety-hooks.md).
async function registerDenialRpc(
  ctx: PluginContext,
): Promise<RpcRegistration | null> {
  try {
    return (await ctx.rpc?.register(DENIAL_RPC, {})) ?? null;
  } catch {
    return null;
  }
}

// Reports a refused call to the transport, which shows its refused card,
// and settles once the report is out or failed. A call with no key is not
// reported.
async function reportDenial(
  rpc: RpcRegistration | null,
  event: ToolEvent,
  reason: string,
): Promise<void> {
  const { sessionID, messageID, id } = event;
  if (!rpc || !sessionID || !messageID || !id) return;
  const report: OpenCodeDenialReport = { sessionID, messageID, id, reason };
  try {
    await rpc.events.emit(OPENCODE_DENIAL_EVENT, report);
  } catch {
    // The card is lost; the refusal stands.
  }
}

// Stops a session that repeats a refused call (task bf05ce14), after the
// refusal is out: the hook does not wait on it, since the stop may wait on
// the step this hook runs in. A failed stop leaves the refusal as it was.
function stopSession(ctx: PluginContext, sessionID: string): void {
  setTimeout(() => {
    try {
      const session = ctx.session;
      if (typeof session?.interrupt !== "function") return;
      Promise.resolve(session.interrupt({ sessionID })).catch(() => undefined);
    } catch {
      // The refusal stands.
    }
  }, 0);
}

// A tool call of a stop agent below standard: the policy with the folder
// confinement, whose tool list is the session's exact allows (P5: a member
// plugin's tool can name any permission, so a wildcard allow lets it in). A
// session it cannot read refuses the call. A tool with no policy entry (an
// office tool, webfetch) is checked against the list only; glob is checked
// as a read of its root and pattern.
async function confinedCall(
  ctx: PluginContext,
  directory: string,
  stop: NonNullable<ReturnType<typeof openCodeAgentStop>>,
  event: ToolEvent,
): Promise<void> {
  const session = event.sessionID
    ? await ctx.session?.get({ sessionID: event.sessionID })
    : undefined;
  const rules = (session as { permissions?: unknown } | null | undefined)
    ?.permissions;
  if (!Array.isArray(rules))
    throw new Error(
      "Isomux could not read this session's tools, so the call did not run.",
    );
  const confine: FolderConfinement = {
    access: stop,
    folder: stopHasFolder(stop) ? directory : null,
    tools: openCodeAllowedTools(rules),
  };
  const calls =
    event.tool === "glob"
      ? [
          {
            action: {
              kind: "read-files" as const,
              toolName: "Glob",
              input: record(event.input),
            },
            cwd: directory,
          },
        ]
      : openCodeToolActions(event.tool, event.input, directory);
  // A call with no action still needs its tool on the session's list.
  check(
    calls?.length
      ? calls
      : [
          {
            action: {
              kind: "uncovered-tool",
              toolName: event.tool,
              input: event.input,
            },
            cwd: directory,
          },
        ],
    confine,
  );
}

// Throws the reason of the first call the policy denies.
function check(calls: readonly ToolCall[], confine?: FolderConfinement): void {
  for (const call of calls) {
    const decision = evaluateProposedAction(call.action, {
      cwd: call.cwd,
      codexHome: process.env.CODEX_HOME,
      shellHome: SHELL?.user.HOME,
      shellTmpDir: SHELL?.user.TMPDIR,
      confine,
    });
    if (decision.decision === "deny") throw new Error(decision.reason);
  }
}

export default {
  id: OPENCODE_SAFETY_PLUGIN_ID,
  // OpenCode reports the plugin active once setup resolves, and the
  // transport sends prompts from then on: setup waits for both hooks.
  async setup(ctx: PluginContext): Promise<void> {
    // OpenCode reads these once, at start. A process it starts later gets
    // its environment: a schedule's shell check (spawned with no hook, task
    // 25ac1be4), a terminal, a formatter. First, before any await, so the
    // delete holds even when a hook fails to register.
    for (const name of OPENCODE_SERVER_ONLY_VARIABLES) delete serverEnv[name];
    const directory = ctx.location.directory;
    const rpc = await registerDenialRpc(ctx);
    // OpenCode stops no model that repeats a refused call (2.4.5 neither):
    // the third refusal of the same call in a session, with no call of it
    // passing in between, stops that session. A subagent has its own.
    const repeats = createRepeatRefusalGuard();
    const passed = (event: ToolEvent): void => {
      if (event.sessionID) repeats.passed(event.sessionID);
    };
    // True when this refusal is the one that stops its session. A call the
    // guard cannot key keeps its refusal as it was.
    const stopsSession = (event: ToolEvent): boolean => {
      if (!event.sessionID) return false;
      try {
        return repeats.refused(
          event.sessionID,
          repeatRefusalKey(event.tool, event.input),
        );
      } catch {
        return false;
      }
    };
    // Every throw is rethrown after its report: a mapping or policy error
    // throws too, and OpenCode fails the call. A hook that caught and
    // allowed would fail open.
    const refuse = async (event: ToolEvent, error: unknown): Promise<never> => {
      let thrown = error;
      if (stopsSession(event)) {
        const reason = error instanceof Error ? error.message : String(error);
        thrown = new Error(`${reason} ${REPEAT_REFUSAL_STOP}`);
        stopSession(ctx, event.sessionID!);
      }
      await reportDenial(
        rpc,
        event,
        thrown instanceof Error ? thrown.message : String(thrown),
      );
      throw thrown;
    };
    await Promise.all([
      ctx.tool.hook("execute.before", (event): void | Promise<void> => {
        // A stop agent below standard (task e77304b1): the session's own
        // rules name its tools; anything else is refused.
        const stop = event.agent ? openCodeAgentStop(event.agent) : null;
        if (stop)
          return confinedCall(ctx, directory, stop, event).then(
            () => passed(event),
            (error: unknown) => refuse(event, error),
          );
        try {
          check(openCodeToolActions(event.tool, event.input, directory) ?? []);
        } catch (error) {
          return refuse(event, error);
        }
        passed(event);
      }),
      // E2: a shell of a session whose environment Isomux did not set (a
      // subagent's, before its PUT lands) starts from the server's, which
      // holds the profile's HOME and XDG folders (setup already removed the
      // server-only variables; the delete here stays as a second guard).
      // OpenCode spawns with this object's env.
      ctx.shell.hook("create.before", (event) => {
        for (const name of OPENCODE_SERVER_ONLY_VARIABLES)
          delete event.env[name];
        if (SHELL) restoreOpenCodeShellVariables(event.env, SHELL);
      }),
    ]);
  },
};
