// The text a page shows for a caught error, in the reader's language. Never the
// browser's own words ("Load failed") or an error's raw message: those go to
// the console.
import type { Translator } from "../shared/i18n/translate.ts";
import { ApiError, NoConnectionError } from "./api.ts";
import { sendFailureText } from "./send-failure.ts";

// Why a request failed, for state that outlives the language it was caught in.
export type ErrorReason =
  // The office gave no answer (NoConnectionError).
  | { kind: "network" }
  // The office answered with an error: its words and its code.
  | { kind: "server"; message: string; code?: string }
  // Anything else, a bug among them. The error itself is in the console.
  | { kind: "unexpected" };

// An answer with no error envelope has the HTTP status line for a message.
const hasOwnWords = ({ code, message }: { code?: string; message: string }) =>
  message !== "" && !code?.startsWith("http_");

export function errorReason(err: unknown): ErrorReason {
  if (err instanceof NoConnectionError) return { kind: "network" };
  if (err instanceof ApiError && hasOwnWords(err))
    return { kind: "server", message: err.message, code: err.code };
  console.error("[ui] shown as an unexpected error:", err);
  return { kind: "unexpected" };
}

// `fallback`: the page's own words for an error that has none to show.
export function reasonText(
  t: Translator["t"],
  reason: ErrorReason,
  fallback?: string,
): string {
  if (reason.kind === "network") return t("common.noConnection");
  if (reason.kind === "server" && hasOwnWords(reason))
    return sendFailureText(t, reason);
  return fallback ?? t("common.unexpectedError");
}

export function errorText(
  t: Translator["t"],
  err: unknown,
  fallback?: string,
): string {
  return reasonText(t, errorReason(err), fallback);
}
