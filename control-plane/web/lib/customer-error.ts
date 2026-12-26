import type { SupportedLanguageCode } from "./i18n/languages";
import { translatorFor, type PlainMessageKey } from "./i18n/translate";
import { inspect } from "node:util";
import { redactLogText } from "../../report";
import { SUPPORT_EMAIL } from "./support-email";
import type { Refusal, RefusalKind } from "../../refusal";

export type CustomerFailureKind = Exclude<RefusalKind, "customer">;

/** Who the failure happened to, for the server log line. Never an email. */
export interface CustomerFailureContext {
  accountId: string;
  instanceId?: string | null;
  officeName?: string | null;
}

export type CustomerFailureSurface =
  | "checkout_reserved"
  | "held_coupon"
  | "checkout_ending"
  | "payments"
  | "reinstatement"
  | "billing_change"
  | "billing_change_ambiguous";

const REFERENCE_PREFIX = "PAY-";

export interface CustomerFailureDependencies {
  newReference?: () => string;
  log?: (message: string, detail: unknown) => void;
}

function referenceCode(): string {
  return `${REFERENCE_PREFIX}${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
}

/**
 * The sentence for a failure, by kind and surface.
 *
 * These are customer copy - what a paying customer reads when a payment fails -
 * so they are translated by the request's language (S11). THE REFERENCE CODE IS
 * NOT: it is the handle a customer pastes to support and support greps for, and
 * it stays byte-identical in every language.
 */
function friendlySentence(
  language: SupportedLanguageCode,
  kind: CustomerFailureKind,
  surface: CustomerFailureSurface,
): string {
  const { t } = translatorFor(language);
  // A configuration failure is ours, so it names where to write.
  if (kind === "configuration") {
    return t(configurationKey(surface), { support: SUPPORT_EMAIL });
  }
  return t(transientKey(surface));
}

function configurationKey(surface: CustomerFailureSurface) {
  switch (surface) {
    case "checkout_reserved":
      return "errors.checkoutReservedConfiguration";
    // The office keeps the code it was reserved with: only we can help.
    case "held_coupon":
      return "errors.couponRefusedHeld";
    default:
      return "errors.paymentsConfiguration";
  }
}

function transientKey(surface: CustomerFailureSurface): PlainMessageKey {
  switch (surface) {
    case "checkout_reserved":
      return "errors.checkoutReservedTransient";
    case "checkout_ending":
      return "errors.checkoutSessionUnavailable";
    case "reinstatement":
      return "errors.reinstatementTransient";
    case "billing_change_ambiguous":
      return "errors.billingChangeAmbiguous";
    case "billing_change":
      return "errors.providerTransient";
    case "held_coupon":
    case "payments":
      return "errors.providerTransient";
  }
}

/** The context as log fields. The office name is customer input, so it is
 * quoted: a typed name cannot pass for another field. */
function contextFields(context: CustomerFailureContext): string {
  let fields = ` account=${context.accountId}`;
  if (context.instanceId) fields += ` instance=${context.instanceId}`;
  if (context.officeName)
    fields += ` office=${JSON.stringify(context.officeName)}`;
  return fields;
}

/**
 * The default customer boundary is opaque. Callers may return a domain refusal
 * directly only at the explicit branches where our own code produced it.
 */
export function customerFailure(
  language: SupportedLanguageCode,
  kind: CustomerFailureKind,
  surface: CustomerFailureSurface,
  detail: unknown,
  context: CustomerFailureContext,
  deps: CustomerFailureDependencies = {},
): string {
  const reference = deps.newReference?.() ?? referenceCode();
  const log = deps.log ?? console.error;
  log(
    `[customer-error ${reference}${contextFields(context)}]`,
    redactLogText(
      typeof detail === "string" ? detail : inspect(detail, { depth: 4 }),
    ),
  );
  const { t } = translatorFor(language);
  return `${friendlySentence(language, kind, surface)} ${t("errors.reference", { reference })}`;
}

/**
 * Make an explicitly safe refusal a complete, capitalized sentence.
 *
 * THE REFUSAL ITSELF IS NOT TRANSLATED HERE. A refusal from the control plane's
 * tables (cancel.ts, reinstatement.ts, signup.ts) goes out with its code beside
 * it, and the page words the code in the reader's language (refusalText in
 * lib/i18n/refusal-text.ts), so this sentence is only its fallback. A refusal
 * with no code is English prose with no id to key on, and reads as this. The wrapper's own
 * punctuation is what this adds, and it is the same in every language.
 * `language` is here for the one branch that produces copy of our own: an empty
 * refusal, which becomes an opaque failure sentence.
 */
export function safeCustomerReason(
  language: SupportedLanguageCode,
  reason: string,
  context: CustomerFailureContext,
  deps: CustomerFailureDependencies = {},
): string {
  const trimmed = reason.trim();
  if (!trimmed)
    return customerFailure(
      language,
      "configuration",
      "payments",
      "An explicitly safe customer refusal was empty",
      context,
      deps,
    );
  // A sentence that starts with a quoted name stays as it is.
  const capitalized = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

/**
 * What the customer reads for a refusal. Its source's `kind` decides: a
 * "customer" refusal shows its own sentence and goes out with its code, so the
 * page can word it in the reader's language; any other is the opaque
 * failure sentence with a reference, and carries no code.
 */
export function refusedResult(
  language: SupportedLanguageCode,
  surface: CustomerFailureSurface,
  refusal: Refusal & { code?: string },
  context: CustomerFailureContext,
  deps: CustomerFailureDependencies = {},
): { ok: false; code?: string; reason: string } {
  if (refusal.kind !== "customer")
    return {
      ok: false,
      reason: customerFailure(
        language,
        refusal.kind,
        surface,
        refusal.reason,
        context,
        deps,
      ),
    };
  const reason = safeCustomerReason(language, refusal.reason, context, deps);
  return refusal.code === undefined
    ? { ok: false, reason }
    : { ok: false, code: refusal.code, reason };
}
