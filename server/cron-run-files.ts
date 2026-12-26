// What a live cron run shows in its transcript through the office routes: a
// file (read-file) and a diff. Both read on the run's host, its job's
// owner's.

import { existsSync, readFileSync, statSync } from "fs";
import { basename } from "path";

import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type {
  Attachment,
  Cronjob,
  CronjobRun,
  LogEntry,
} from "../shared/types.ts";
import { readHostFile } from "./agent-file-read.ts";
import {
  CREDENTIAL_PATH_MESSAGE,
  isCredentialStorePath,
} from "./credential-store-paths.ts";
import type { SessionRun } from "./cronjob-run-slots.ts";
import { resolveEditorPath } from "./file-editor.ts";
import { hostFor } from "./member-hosts.ts";
import { mimeTypeForFilename } from "./mime-types.ts";
import { saveFile as savePersistedFile } from "./persistence.ts";

export interface RunFilesDeps {
  sessionOwner: (runId: string) => SessionRun | null;
  findRun: (jobId: string, runId: string) => CronjobRun | null;
  findJob: (jobId: string) => Cronjob | undefined;
  writeLog: (
    active: SessionRun,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    extra?: Pick<Partial<LogEntry>, "id" | "diff">,
  ) => unknown;
}

export function createRunFiles(deps: RunFilesDeps) {
  const { sessionOwner, findRun, findJob, writeLog } = deps;

  // Display cap mirrors agent-manager's MAX_READ_FILE_BYTES. Files larger than
  // this surface a system note instead of being copied - the inline-display path
  // is for plots / screenshots / logs, not arbitrary blobs.
  const MAX_RUN_READ_FILE_BYTES = 20 * 1024 * 1024;

  // Resolve a path against the run's cwdSnapshot, copy it into the run's files
  // dir (hash-deduped via saveFile, namespaced by the synthetic cronrun-<runId>
  // stream id), and emit a `file-view` log entry so the run transcript renders
  // the attachment inline. Cronjob counterpart of emitAgentReadFile - cronjobs
  // don't live in the agents Map, so they need their own lookup path. Only
  // active runs qualify: the entry has to land on a live stream so a reviewer
  // sees it in context.
  async function emitCronjobRunReadFile(
    jobId: string,
    runId: string,
    rawPath: string,
  ): Promise<
    { ok: true } | { ok: false; status: number; code?: string; error: string }
  > {
    const active = sessionOwner(runId);
    if (!active || active.jobId !== jobId) {
      return { ok: false, status: 404, error: "active run not found" };
    }
    const run = findRun(jobId, runId);
    if (!run) return { ok: false, status: 404, error: "run not found" };
    // The run's host is its job's owner's, as its env is (buildRunEnv). No
    // job: no host to read as.
    const job = findJob(jobId);
    if (!job) return { ok: false, status: 404, error: "run not found" };
    const host = hostFor(job.userId ?? null);
    const resolved = resolveEditorPath(rawPath, run.cwdSnapshot, host.home());
    if (resolved.kind === "bad_path") {
      return { ok: false, status: 400, error: "missing or empty path" };
    }
    const absPath = resolved.path;
    if (isCredentialStorePath(absPath)) {
      return {
        ok: false,
        status: 403,
        code: "credential_path",
        error: CREDENTIAL_PATH_MESSAGE,
      };
    }
    // An isolated member's run: read through their runner, at most
    // MAX_RUN_READ_FILE_BYTES (internal-docs/member-os-user-design.md, 1.4).
    // Only the office's own local host reads with the office's fs below.
    const onHost =
      host.member === undefined && host.kind === "local"
        ? null
        : await readHostFile(host, absPath, MAX_RUN_READ_FILE_BYTES);
    if (onHost && !onHost.ok) {
      writeLog(
        active,
        "system",
        onHost.kind === "not_found"
          ? msg("systemEntries.pathRefusal.notFound", { path: absPath })
          : onHost.kind === "not_file"
            ? msg("systemEntries.pathRefusal.notFile", { path: absPath })
            : onHost.kind === "too_large"
              ? msg("systemEntries.fileTooLargeToDisplay", {
                  path: absPath,
                  size: { bytes: onHost.size ?? 0 },
                  limit: {
                    number: MAX_RUN_READ_FILE_BYTES / (1024 * 1024),
                    digits: 0,
                  },
                })
              : msg("systemEntries.fileReadFailed", {
                  path: absPath,
                  message: onHost.message ?? "",
                }),
      );
      return { ok: true };
    }
    if (!onHost && !existsSync(absPath)) {
      writeLog(
        active,
        "system",
        msg("systemEntries.pathRefusal.notFound", { path: absPath }),
      );
      return { ok: true };
    }
    let data: Buffer;
    if (onHost) data = onHost.data;
    else {
      let st;
      try {
        st = statSync(absPath);
      } catch (err) {
        writeLog(
          active,
          "system",
          msg("systemEntries.fileReadFailed", {
            path: absPath,
            message: errMessage(err),
          }),
        );
        return { ok: true };
      }
      if (!st.isFile()) {
        writeLog(
          active,
          "system",
          msg("systemEntries.pathRefusal.notFile", { path: absPath }),
        );
        return { ok: true };
      }
      if (st.size > MAX_RUN_READ_FILE_BYTES) {
        writeLog(
          active,
          "system",
          msg("systemEntries.fileTooLargeToDisplay", {
            path: absPath,
            size: { bytes: st.size },
            limit: {
              number: MAX_RUN_READ_FILE_BYTES / (1024 * 1024),
              digits: 0,
            },
          }),
        );
        return { ok: true };
      }
      try {
        data = readFileSync(absPath);
      } catch (err) {
        writeLog(
          active,
          "system",
          msg("systemEntries.fileReadFailed", {
            path: absPath,
            message: errMessage(err),
          }),
        );
        return { ok: true };
      }
    }
    const originalName = basename(absPath);
    const mediaType = mimeTypeForFilename(originalName);
    const att = savePersistedFile(
      active.streamId,
      data,
      mediaType,
      originalName,
    );
    if (!att) {
      writeLog(
        active,
        "system",
        msg("systemEntries.fileSaveFailed", { path: absPath }),
      );
      return { ok: true };
    }
    writeLog(active, "file-view", originalName, undefined, [att]);
    return { ok: true };
  }

  // Emit a styled diff card into the run transcript. Same shape as
  // emitAgentDiff but writes through the cronjob log path. Optional `dir`
  // targets a different directory (defaults to the run's cwd snapshot);
  // optional `commit` shows a specific ref or range instead of uncommitted
  // changes. See computeIsomuxDiff for the supported commit syntax.
  async function emitCronjobRunDiff(
    jobId: string,
    runId: string,
    dir?: string,
    commit?: string,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const active = sessionOwner(runId);
    if (!active || active.jobId !== jobId) {
      return { ok: false, status: 404, error: "active run not found" };
    }
    const run = findRun(jobId, runId);
    if (!run) return { ok: false, status: 404, error: "run not found" };
    const job = findJob(jobId);
    const result = await hostFor(job?.userId ?? null).isomuxDiff({
      dir,
      agentCwd: run.cwdSnapshot,
      commit,
    });
    switch (result.kind) {
      case "bad_dir":
        return {
          ok: false,
          status: 400,
          error: `\`${result.attempted}\` is not a directory`,
        };
      case "not_repo":
        writeLog(
          active,
          "system",
          msg("systemEntries.diffNotRepo", { path: result.cwd }),
        );
        break;
      case "git_error":
        writeLog(active, "system", [
          msg("systemEntries.diffFailed", { path: result.cwd }),
          `\n\n\`\`\`\n${result.message}\n\`\`\``,
        ]);
        break;
      case "bad_commit":
        writeLog(
          active,
          "system",
          msg("systemEntries.diffBadDir", {
            path: result.attempted,
            message: result.message,
          }),
        );
        break;
      case "clean":
        writeLog(
          active,
          "system",
          commit
            ? msg("systemEntries.diffEmptyCommit", { commit })
            : msg("systemEntries.diffClean", { path: result.cwd }),
        );
        break;
      case "ok":
        writeLog(active, "diff", result.summary, undefined, undefined, {
          diff: result.payload,
        });
        break;
    }
    return { ok: true };
  }

  return { emitCronjobRunReadFile, emitCronjobRunDiff };
}
