// The files of an agent's reply on a messaging route (Discord task cf48e9d0,
// WhatsApp and Telegram task 7ba3ea5d). Every app takes them the same way:
//   - `files` is a list of at most the app's count of non-empty paths (400
//     invalid_files), sent only by an agent at Standard or privileged (403
//     files_not_allowed: below it the office would read past the agent's
//     folder);
//   - each path is checked as an ask's read file (readFileRefusal: a
//     credential store is 403 forbidden_path, a missing path 422
//     invalid_files), the sizes together are at most the app's cap (400
//     invalid_files that names it), and each file is then copied into the
//     agent's files dir, and the sizes are checked again on the copies;
//   - a draft carries the copies as its read files, so the card shows them,
//     and the member's Send posts the copies, never the files as they are
//     then.

import { agentAccessOf, type AgentAccess } from "../../shared/agent-access.ts";
import type { Attachment } from "../../shared/types.ts";
import {
  readFileRefusal,
  type PathRefusal,
  type ReadFileCheck,
} from "../affordance-checks.ts";
import type { AskReadFileCopy } from "../agent-affordances.ts";
import type { MessagingReplyFailure } from "./replies.ts";

export interface ReplyFilesDeps {
  // A path of the agent's, checked as an ask's read file (credential stores
  // refused), with no size cap; null when the agent is gone.
  probeFile(agentId: string, rawPath: string): Promise<ReadFileCheck | null>;
  // A copy of a path that passed probeFile into the agent's files dir, read
  // up to maxBytes (the app's cap); null when the agent is gone.
  copyFile(
    agentId: string,
    absPath: string,
    maxBytes: number,
  ): Promise<AskReadFileCopy | null>;
}

// The bytes of a copy in the agent's files dir, or null when it is gone
// (Discord and Telegram post the bytes).
export type ReplyFileBytes = (
  agentId: string,
  filename: string,
) => Promise<Uint8Array | null>;

// The path of a copy in the agent's files dir, or null when it is gone
// (the WhatsApp bridge streams the file from disk).
export type ReplyFilePath = (
  agentId: string,
  filename: string,
) => string | null;

// One file as an app posts it.
export interface ReplyPostFile {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

// What one app takes: at most `maxFiles` files of at most `maxBytes`
// together. `app` and `limit` name the app and the cap in an error.
export interface ReplyFilesLimits {
  app: string;
  maxFiles: number;
  maxBytes: number;
  // The cap as a person reads it, for example "10 MiB".
  limit: string;
}

const fail = (
  status: MessagingReplyFailure["status"],
  code: string,
  error: string,
): MessagingReplyFailure => ({ ok: false, status, code, error });

// A path refused as an ask's read file is, with the reply's code. A copy
// over the app's cap names that cap.
const fileRefused = (
  refusal: Pick<PathRefusal, "kind" | "path" | "size" | "message">,
  limits: ReplyFilesLimits,
): MessagingReplyFailure => {
  const r = readFileRefusal(refusal, "invalid_files", "reply", limits.maxBytes);
  return fail(r.status, r.code, r.error);
};

const filesTooLarge = (
  total: number,
  limits: ReplyFilesLimits,
): MessagingReplyFailure =>
  fail(
    400,
    "invalid_files",
    `the files are ${total} bytes together; ${limits.app} takes at most ${limits.maxBytes} (${limits.limit})`,
  );

const sizeOf = (files: { size: number }[]) =>
  files.reduce((sum, f) => sum + f.size, 0);

// The `files` field of a reply: the paths, or the 400 invalid_files. An
// absent field is an empty list.
export function replyFilesField(
  files: unknown,
  limits: ReplyFilesLimits,
): { ok: true; paths: string[] } | MessagingReplyFailure {
  const list = files ?? [];
  if (
    !Array.isArray(list) ||
    list.length > limits.maxFiles ||
    list.some((f) => typeof f !== "string" || f === "")
  )
    return fail(
      400,
      "invalid_files",
      `files must be a list of at most ${limits.maxFiles} paths`,
    );
  return { ok: true, paths: list as string[] };
}

// 403 files_not_allowed for an agent below Standard with files; null when it
// may send them or sends none. Only the access stops with a shell may.
export function filesNotAllowed(
  agent: { access?: AgentAccess; privileged?: boolean },
  paths: string[],
): MessagingReplyFailure | null {
  if (paths.length === 0) return null;
  const access = agentAccessOf(agent);
  if (access === "standard" || access === "privileged") return null;
  return fail(
    403,
    "files_not_allowed",
    "an agent below Standard access cannot send files",
  );
}

// The reply's files, checked, then copied into the agent's files dir. The
// sizes are checked before any copy, and again on the copies (a file can
// grow in between). The 404 `notFound` when the agent is gone.
export async function takeReplyFiles(
  deps: ReplyFilesDeps,
  agentId: string,
  paths: string[],
  limits: ReplyFilesLimits,
  notFound: MessagingReplyFailure,
): Promise<{ ok: true; files: Attachment[] } | MessagingReplyFailure> {
  const probes: { path: string; size: number }[] = [];
  for (const raw of paths) {
    const probe = await deps.probeFile(agentId, raw);
    if (!probe) return notFound;
    if (!probe.ok) return fileRefused(probe, limits);
    probes.push(probe);
  }
  if (sizeOf(probes) > limits.maxBytes)
    return filesTooLarge(sizeOf(probes), limits);
  const files: Attachment[] = [];
  for (const { path } of probes) {
    const copied = await deps.copyFile(agentId, path, limits.maxBytes);
    if (!copied) return notFound;
    if (!copied.ok)
      return copied.kind === "save_failed"
        ? fail(422, "invalid_files", `could not save a copy of ${path}`)
        : fileRefused(copied, limits);
    files.push(copied.attachment);
  }
  if (sizeOf(files) > limits.maxBytes)
    return filesTooLarge(sizeOf(files), limits);
  return { ok: true, files };
}

// The bytes of the copies, as a post carries them; null when one is gone.
export async function readReplyCopies(
  fileBytes: ReplyFileBytes,
  agentId: string,
  files: Attachment[],
): Promise<ReplyPostFile[] | null> {
  const out: ReplyPostFile[] = [];
  for (const f of files) {
    const data = await fileBytes(agentId, f.filename);
    if (!data) return null;
    out.push({ name: f.originalName, mediaType: f.mediaType, data });
  }
  return out;
}
