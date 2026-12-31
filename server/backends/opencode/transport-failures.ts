// How a turn fails: the lines a member reads, the error classes, and what of
// OpenCode's own error leaves this process.
import { msg, type LogText } from "../../../shared/i18n/log-message.ts";
import { asRecord, stringField } from "./records.ts";
import type {
  OpenCodeSafetyPluginDetail,
  SafeOpenCodeError,
} from "./transport-types.ts";

export const OPENCODE_PERMISSION_ID_WARNING =
  "Isomux stopped this turn: OpenCode asked to use a tool but sent no id " +
  "with the request, so Isomux had no way to answer it. Tell the office " +
  "owner and check the Isomux service logs.";

export const OPENCODE_AUTH_FAILURE =
  "OpenCode authentication is not configured.";

// The one OpenCode sign-in predicate: the turn's auth signal and the
// backend's detectAuthError both use it.
export function detectOpenCodeAuthError(text: string): boolean {
  return text.includes(OPENCODE_AUTH_FAILURE);
}

export const OPENCODE_SERVER_UNRESPONSIVE_FAILURE =
  "The OpenCode server stopped responding during this turn. Send your message again.";

export const OPENCODE_SAFETY_PLUGIN_MISSING_FAILURE =
  "OpenCode did not load the Isomux safety checks for this folder, so this turn did not run. Tell the office owner and check the Isomux service logs.";

export const OPENCODE_SETTINGS_MISSING_FAILURE =
  "OpenCode did not load the Isomux settings for this folder, so this turn did not run. Tell the office owner and check the Isomux service logs.";

export const OPENCODE_FOLDER_SETUP_NOTICE =
  "OpenCode is still setting up this folder. The first turn can take a few minutes.";

export const OPENCODE_FOLDER_SETUP_FAILURE =
  "OpenCode did not finish setting up this folder in 3 minutes. Send your message again to keep waiting.";

export const OPENCODE_INSTRUCTIONS_TOO_LARGE_FAILURE =
  "OpenCode refused this agent's system prompt because it is too large, so this turn did not run. Shorten the instructions or memory added to it.";

export const OPENCODE_TURN_STALLED_FAILURE =
  "OpenCode stopped this turn without finishing it. Send your message again.";

export const OPENCODE_COMPACTION_FAILED_NOTICE = "Context compaction failed.";

// A failure whose message is already member-facing copy. `detail` goes to
// the service log only.
export class OpenCodeTurnFailure extends Error {
  readonly detail?: OpenCodeSafetyPluginDetail;
  constructor(
    message: string,
    options?: ErrorOptions & { detail?: OpenCodeSafetyPluginDetail },
  ) {
    super(message, options);
    if (options?.detail) this.detail = options.detail;
  }
}

// The folder setup bound passed on a server that answers health. The server
// is not marked: other agents' turns on it are fine, and a replacement would
// start the setup again.
export class OpenCodeFolderSetupFailure extends OpenCodeTurnFailure {}

// The member stopped the turn before its prompt went out.
export class OpenCodeTurnStopped extends Error {}

// providerExplains: the provider's own line follows, so this one does not
// repeat that the provider refused.
export function openCodeModelUnavailableFailure(
  model: string,
  providerExplains = false,
): string {
  return providerExplains
    ? `OpenCode cannot use model \`${model}\`.`
    : `OpenCode cannot use model \`${model}\`: the provider refused this model.`;
}

export function openCodeModelGoneFailure(model: string): string {
  return `OpenCode no longer lists model \`${model}\`.`;
}

// For a model that openCodePaidModelsHidden holds for, by whether the server
// has a key.
export function openCodeModelUnlistedFailure(
  model: string,
  hasKey: boolean,
): LogText {
  return hasKey
    ? msg("systemEntries.openCodeModelUnlistedWithKey", { model })
    : msg("systemEntries.openCodeModelUnlisted", { model });
}

export const OPENCODE_EFFORT_CATALOG_UNAVAILABLE =
  "OpenCode did not return its model list, so this turn runs at the model's default effort.";

export function splitModel(model: string): [string, string] {
  const slash = model.indexOf("/");
  if (slash < 1 || slash === model.length - 1) {
    throw new Error("OpenCode model must use provider/model form.");
  }
  return [model.slice(0, slash), model.slice(slash + 1)];
}

// name: the 2.1.4 error type of an OpenCode failure ("provider.auth"), or a
// reviewed class name of a local one.
// OpenCode answers a route of a session it does not have with 404 and
// {"_tag":"SessionNotFoundError","sessionID":...} (2.2.5, measured
// 2026-11-15): that id, as sessionNotFound. 2.4.4 answers the prompt of a
// session whose folder is gone with 404 and
// {"_tag":"LocationNotFoundError","location":{"directory":...}} (measured
// 2026-12-09): that folder, as locationNotFound. Reads at most 4 KiB of the
// body.
const SESSION_NOT_FOUND_BODY_MAX = 4096;
export async function notFoundIn(
  response: Response,
): Promise<
  { sessionNotFound: string } | { locationNotFound: string } | undefined
> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size <= SESSION_NOT_FOUND_BODY_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (size > SESSION_NOT_FOUND_BODY_MAX) return undefined;
  try {
    const body = asRecord(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (body._tag === "SessionNotFoundError") {
      const sessionNotFound = stringField(body, "sessionID");
      return sessionNotFound ? { sessionNotFound } : undefined;
    }
    if (body._tag === "LocationNotFoundError") {
      const locationNotFound = stringField(
        asRecord(body.location),
        "directory",
      );
      return locationNotFound ? { locationNotFound } : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// Exception messages, paths, headers and arbitrary names can contain secrets.
// Project local failures onto reviewed class names and a valid HTTP status.
export function allowTransportError(error: unknown): SafeOpenCodeError {
  const value = asRecord(error);
  const names = [
    "Error",
    "TypeError",
    "SyntaxError",
    "RangeError",
    "ReferenceError",
    "URIError",
    "EvalError",
    "AggregateError",
    "AbortError",
    "TimeoutError",
  ];
  const name =
    typeof value.name === "string" && names.includes(value.name)
      ? value.name
      : "UnknownError";
  const status = value.statusCode;
  const codes = [
    "ConnectionRefused",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ERR_STREAM_PREMATURE_CLOSE",
  ];
  return {
    name,
    ...(typeof value.code === "string"
      ? { code: codes.includes(value.code) ? value.code : "UnknownCode" }
      : {}),
    ...(typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? { statusCode: status }
      : {}),
  };
}

// OpenCode names (event, tool and permission types) go to the journal only
// in this shape, so no free text from OpenCode or a provider reaches it.
export function safeJournalName(value: unknown): string {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,80}$/.test(value)
    ? value
    : "unknown";
}

// A structured error {type, message, status, response, retryAfterMs}. The
// response body is the provider's raw answer (T10). For a plan limit, one
// date match is read from it, the reset, and for a refused key, a flag
// (saysKeyCannotPay); nothing else of it is kept or logged.
export function allowError(value: unknown): SafeOpenCodeError {
  const error = asRecord(value);
  const status = error.status;
  const resetsAtMs = PLAN_LIMIT_TYPES.has(error.type as string)
    ? planLimitReset(error, Date.now())
    : undefined;
  return {
    ...(typeof error.type === "string" ? { name: error.type } : {}),
    ...(typeof error.message === "string" ? { message: error.message } : {}),
    ...(typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? { statusCode: status }
      : {}),
    ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
    ...(resetsAtMs === undefined && saysKeyCannotPay(error)
      ? { keyCannotPay: true as const }
      : {}),
  };
}

// The limits of the OpenCode Zen and Go plans behind OPENCODE_API_KEY, by the
// 2.4.4 error type: each stops until the reset.
const PLAN_LIMIT_TYPES = new Set([
  "provider.quota",
  "provider.free-limit",
  "provider.go-limit",
  "provider.budget-limit",
]);

// A reset further away than this is no reset, as in OpenCode's own TUI.
const PLAN_LIMIT_MAX_RESET_MS = 45 * 24 * 60 * 60 * 1000;

// When a plan limit resets, as OpenCode's TUI reads it: the body's
// "resetsAt", else retryAfterMs. Undefined when neither is in bounds.
function planLimitReset(
  error: Record<string, unknown>,
  now: number,
): number | undefined {
  const inBounds = (at: number) =>
    Number.isFinite(at) && at > now && at <= now + PLAN_LIMIT_MAX_RESET_MS;
  const body = asRecord(error.response).body;
  if (typeof body === "string") {
    const match = /"resetsAt"\s*:\s*"([^"]{1,64})"/.exec(body);
    const at = match ? Date.parse(match[1]) : NaN;
    if (inBounds(at)) return at;
  }
  const retryAfterMs = error.retryAfterMs;
  if (typeof retryAfterMs === "number" && inBounds(now + retryAfterMs))
    return now + retryAfterMs;
  return undefined;
}

// OpenCode's words for a workspace with no Go plan (GitHub #133, and the test
// of its own classifier), for a 403 whose body has no standing to read.
const NO_GO_PLAN =
  /(doesn.t|does not) have OpenCode Go|An active OpenCode Go subscription is required/i;

// Whether a refusal says that its key has no plan or no balance (OpenCode
// 2.6.6): a 402 for the balance, or a 403 of OpenCode Go. A 402 for the
// balance beside a Go plan ("go_balance") ends when the Go limit resets.
function saysKeyCannotPay(error: Record<string, unknown>): boolean {
  const body = responseBody(error);
  if (error.type === "provider.quota")
    return (
      error.status === 402 && asRecord(body.metadata).source !== "go_balance"
    );
  if (error.status !== 403) return false;
  if (error.type === "provider.go-access") return true;
  return (
    error.type === "provider.auth" &&
    (asRecord(body.error).type === "EntitlementError" ||
      (typeof error.message === "string" && NO_GO_PLAN.test(error.message)))
  );
}

function responseBody(error: Record<string, unknown>): Record<string, unknown> {
  const { body } = asRecord(error.response);
  if (typeof body !== "string") return {};
  try {
    return asRecord(JSON.parse(body));
  } catch {
    return {};
  }
}

// A refusal which says that the key behind OPENCODE_API_KEY has no plan or no
// balance. It lasts until the member acts, so it has no reset. Go's refusals
// count for a Go model only: for another they could be about that one model.
export function openCodeKeyCannotPay(
  error: Readonly<SafeOpenCodeError>,
  model: string,
): boolean {
  if (!error.keyCannotPay) return false;
  const provider = splitModel(model)[0];
  return error.name === "provider.quota"
    ? OPENCODE_KEY_PROVIDERS.has(provider)
    : provider === "opencode-go";
}

// The providers OPENCODE_API_KEY signs in to: OpenCode Zen and OpenCode Go.
export const OPENCODE_KEY_PROVIDERS = new Set(["opencode", "opencode-go"]);

// The models of a list that need no OPENCODE_API_KEY. Not those of OpenCode
// Go: it refuses its free models without a subscription (measured 2026-09-26).
export function openCodeFreeModels(
  listed: readonly { id: string; isFree?: boolean }[],
): string[] {
  return listed.flatMap(({ id, isFree }) =>
    isFree && id.startsWith("opencode/") ? [id] : [],
  );
}

// Whether `listed`, a list without `model`, has no paid model of its provider,
// for a provider that the key serves. OpenCode hides them all from a server
// without the key (2.6.6), and with a key that cannot pay (reported in GitHub
// PR #136, not measured), so the list cannot say that `model` is gone. The
// list also shows a key that is not in the env (opencode.json).
export function openCodePaidModelsHidden(
  model: string,
  listed: readonly { id: string; isFree?: boolean }[],
): boolean {
  const slash = model.indexOf("/");
  if (!OPENCODE_KEY_PROVIDERS.has(model.slice(0, slash))) return false;
  const prefix = model.slice(0, slash + 1);
  return !listed.some((row) => row.id.startsWith(prefix) && !row.isFree);
}

// A refusal of the OpenCode Zen or Go plan behind OPENCODE_API_KEY: a usage
// limit stop, which the office fallback acts on (server/provider-fallback.ts),
// with the reset when the refusal names one.
export function openCodePlanLimit(
  error: Readonly<SafeOpenCodeError>,
  model: string,
): boolean {
  return (
    PLAN_LIMIT_TYPES.has(error.name ?? "") &&
    OPENCODE_KEY_PROVIDERS.has(splitModel(model)[0])
  );
}
