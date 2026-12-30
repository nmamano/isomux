// Why the OpenCode server did not start, from the start helper
// (start-server.ts) to the supervisor: one line that a member reads, and the
// code that the supervisor acts on. The helper writes it to stdout, where a
// start that succeeds writes its record. Its stderr is for the service log.
import { errMessage } from "../../../shared/errors.ts";
import { ISOLATION_SETUP_FAILED } from "../../process-isolation.ts";
import { OpenCodeTurnFailure } from "./transport-failures.ts";

export interface OpenCodeStartFailureReport {
  failure: string;
  code?: string;
}

// A start that failed for a reason the member can read.
export class OpenCodeStartFailure extends OpenCodeTurnFailure {
  readonly code?: string;
  constructor(message: string, options?: ErrorOptions & { code?: string }) {
    super(message, options);
    if (options?.code) this.code = options.code;
  }
}

// Longer than each line of the helper, with a path in it.
const FAILURE_MAX = 500;

// The code of a system or SQLite error (ENOSPC, SQLITE_FULL).
function plainCode(code: unknown): string | undefined {
  return typeof code === "string" &&
    code.length <= 40 &&
    /^(?:E|SQLITE_)[A-Z0-9_]+$/.test(code)
    ? code
    : undefined;
}

// " (ENOSPC)", or nothing for an error without such a code.
export function startErrorCode(error: unknown): string {
  const code = plainCode((error as { code?: unknown } | null)?.code);
  return code ? ` (${code})` : "";
}

// `detail`: what startErrorCode gives, or how the helper ended.
export function unexpectedStartFailure(detail: string): string {
  return `OpenCode did not start${detail}. Tell the office owner and check the Isomux service logs.`;
}

// The report of an error that ended the start. The message of an error that
// is no OpenCodeStartFailure stays out: it can hold a path.
export function startFailureReport(error: unknown): OpenCodeStartFailureReport {
  if (error instanceof OpenCodeStartFailure)
    return {
      failure: error.message,
      ...(error.code ? { code: error.code } : {}),
    };
  return { failure: unexpectedStartFailure(startErrorCode(error)) };
}

// null: the helper ended without a report. A member's helper runs as their OS
// user, so its text is checked.
export function readStartFailure(
  stdout: string,
): OpenCodeStartFailureReport | null {
  let report: Partial<Record<"failure" | "code", unknown>> | null;
  try {
    report = JSON.parse(stdout) as typeof report;
  } catch {
    return null;
  }
  const failure = report?.failure;
  const code = report?.code;
  if (
    typeof failure !== "string" ||
    failure.length > FAILURE_MAX ||
    !/^.+$/.test(failure)
  )
    return null;
  if (code === undefined) return { failure };
  if (code !== ISOLATION_SETUP_FAILED && !plainCode(code)) return null;
  return { failure, code: code as string };
}

// An error and its causes for the service log. An error of node:fs/promises
// has no stack on Bun 1.5.0. Bun's own print of an error adds source lines.
export function startErrorText(error: unknown): string {
  const parts: string[] = [];
  for (let at = error; at !== undefined && parts.length < 5;) {
    if (!(at instanceof Error)) {
      parts.push(errMessage(at));
      break;
    }
    parts.push(
      `${at.stack ?? `${at.name}: ${at.message}`}${startErrorCode(at)}`,
    );
    at = at.cause;
  }
  return parts.join("\nCaused by: ");
}
