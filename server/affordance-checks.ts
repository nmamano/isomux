// The checks a chat affordance runs on what an agent sends: a terminal
// command, a path for the editor card, a path for a file chip. The chat ops
// (agent-affordances.ts emitAgentTerminalCommand / emitAgentEditRequest /
// emitAgentReadFile) and an ask's affordances (routes/handlers/asks-write.ts)
// run the same checks. A refusal carries a kind, not words: the chat turns it into
// a catalog system line, the ask route into an HTTP error.
//
// LEAF over file-editor.ts and credential-store-paths.ts.

import { statSync } from "fs";
import type { FilePayload } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import { openFile, resolveEditorPath } from "./file-editor.ts";
import { isCredentialStorePath } from "./credential-store-paths.ts";
import type { AgentHost } from "./agent-host.ts";

// Single-line only; an agent joins steps with && or ;.
export const TERMINAL_COMMAND_MAX_LEN = 4096;
// The file chip's cap. Independent from the editor panel's 1 MB text cap
// (file-editor.ts): this one bounds binary and image payloads served
// through /api/files.
export const MAX_READ_FILE_BYTES = 20 * 1024 * 1024;

export type CommandCheck =
  | { ok: true; command: string }
  | { ok: false; kind: "empty" | "too_long" | "multi_line" | "control_byte" };

export type PathRefusal = {
  ok: false;
  kind:
    | "bad_path"
    | "credential"
    | "not_found"
    | "not_file"
    | "binary"
    | "too_large"
    | "io_error";
  path: string;
  size?: number;
  message?: string;
};

export type EditFileCheck = { ok: true; file: FilePayload } | PathRefusal;

// A read-file passes the checks without being read: the copy (the manager's
// copyReadFile) reads it.
export type ReadFileCheck =
  { ok: true; path: string; size: number } | PathRefusal;

// The panel types the command with no Enter, so the member's Enter runs it.
// A control byte is a key the shell binds (Ctrl+O accepts the line in bash
// and zsh), so every C0 byte but Tab, and DEL, is refused. CR and LF are in
// the set but refused first as multi_line.
// eslint-disable-next-line no-control-regex
const TERMINAL_CONTROL_BYTES = /[\x00-\x08\x0a-\x1f\x7f]/u;

export function checkTerminalCommand(raw: string): CommandCheck {
  const command = raw.replace(/\s+$/u, "");
  if (!command) return { ok: false, kind: "empty" };
  if (command.length > TERMINAL_COMMAND_MAX_LEN)
    return { ok: false, kind: "too_long" };
  if (/[\r\n]/u.test(command)) return { ok: false, kind: "multi_line" };
  if (TERMINAL_CONTROL_BYTES.test(command))
    return { ok: false, kind: "control_byte" };
  return { ok: true, command };
}

// The editor panel's own open, so every refusal the panel would give comes
// here first. `host`: the host of the agent's manager (hostFor), so an
// isolated member's paths are checked as that member.
export async function probeEditFile(
  rawPath: string,
  cwd: string,
  host: AgentHost,
): Promise<EditFileCheck> {
  const resolved = resolveEditorPath(rawPath, cwd, host.home());
  if (resolved.kind === "bad_path")
    return { ok: false, kind: "bad_path", path: resolved.attempted };
  const probe = await openFile(resolved.path, host);
  switch (probe.kind) {
    case "ok":
      return { ok: true, file: { cwd, path: resolved.path } };
    case "too_large":
      return {
        ok: false,
        kind: probe.kind,
        path: probe.path,
        size: probe.size,
      };
    case "io_error":
      return {
        ok: false,
        kind: probe.kind,
        path: probe.path,
        message: probe.message,
      };
    default:
      return { ok: false, kind: probe.kind, path: probe.path };
  }
}

// `capped: false` drops the MAX_READ_FILE_BYTES cap, for a file an ask
// references in place instead of copying.
export async function probeReadFile(
  rawPath: string,
  cwd: string,
  host: AgentHost,
  { capped = true }: { capped?: boolean } = {},
): Promise<ReadFileCheck> {
  const resolved = resolveEditorPath(rawPath, cwd, host.home());
  if (resolved.kind === "bad_path")
    return { ok: false, kind: "bad_path", path: resolved.attempted };
  const path = resolved.path;
  if (isCredentialStorePath(path))
    return { ok: false, kind: "credential", path };
  let st: { isFile: boolean; size: number };
  try {
    if (host.kind === "local") {
      const local = statSync(path);
      st = { isFile: local.isFile(), size: local.size };
    } else {
      const remote = await host.fs.stat(path);
      st = { isFile: remote.type === "file", size: remote.size };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT")
      return { ok: false, kind: "not_found", path };
    return { ok: false, kind: "io_error", path, message: errMessage(err) };
  }
  if (!st.isFile) return { ok: false, kind: "not_file", path };
  if (capped && st.size > MAX_READ_FILE_BYTES)
    return { ok: false, kind: "too_large", path, size: st.size };
  return { ok: true, path, size: st.size };
}

// A refused path as an HTTP refusal, for an ask's files (noun "ask") and a
// messaging reply's files (noun "reply"): a credential store is 403
// forbidden_path, anything else is `code` with 422. `maxBytes`: the cap a
// too_large read file is over.
export function readFileRefusal(
  refusal: Pick<PathRefusal, "kind" | "path" | "size" | "message">,
  code: string,
  noun: "ask" | "reply",
  maxBytes: number = MAX_READ_FILE_BYTES,
): { status: 403 | 422; code: string; error: string } {
  const { path } = refusal;
  const refused = (error: string) => ({ status: 422 as const, code, error });
  switch (refusal.kind) {
    case "credential":
      return {
        status: 403,
        code: "forbidden_path",
        error:
          noun === "ask"
            ? `${path} is a credential store. An ask cannot show it.`
            : `${path} is a credential store. A reply cannot send it.`,
      };
    case "bad_path":
      return refused("a path must not be empty");
    case "not_found":
      return refused(`${path} does not exist`);
    case "not_file":
      return refused(`${path} is not a file`);
    case "binary":
      return refused(`${path} is binary; the editor opens text only`);
    case "too_large":
      return refused(
        code === "invalid_edit_file"
          ? `${path} is ${refusal.size} bytes, too large for the editor`
          : `${path} is ${refusal.size} bytes, over ${maxBytes}`,
      );
    case "io_error":
      return refused(`cannot read ${path}: ${refusal.message ?? ""}`);
  }
}
