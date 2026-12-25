// What a visitor brings to the signup from the Hosted page, and how it crosses
// the sign-in: the chosen plan, the language and the visit source.
//
// Never a return address. The plan is checked against the plans on sale, the
// language against the ones the app speaks, and the source by
// parseSignupSource, so nothing here can send a visitor to another place.

import type { SignupSource } from "../../signup";
import type { CustomerPrice } from "../../plans";
import type { SupportedLanguageCode } from "./i18n/languages";
import { startedSignInPlan } from "./signin-product";
import { signupSourceParams } from "./signup-source";

/** A plan as the sign-in pages show it. */
export interface SignInPlan {
  id: string;
  label: string;
  customerPrice: CustomerPrice | null;
}

/** `value` when it is the id of one of `plans`, else null. */
export function checkedPlan(
  plans: readonly { id: string }[],
  value: unknown,
): string | null {
  return plans.find((plan) => plan.id === value)?.id ?? null;
}

/** The signup form with this plan checked. */
export function signupPath(plan: string): string {
  return `/signup?${new URLSearchParams({ plan })}`;
}

/** "" or "?plan=..&lang=..&utm_source=..": the values that are there. The
 * /signup redirect to the sign-in page and the emailed link both use it; the
 * link leaves the source out (it goes encoded, lib/signup-source.ts). */
export function signupStartQuery({
  plan,
  language = null,
  source = null,
}: {
  plan: string | null;
  language?: SupportedLanguageCode | null;
  source?: SignupSource | null;
}): string {
  const query = new URLSearchParams();
  if (plan !== null) query.set("plan", plan);
  if (language !== null) query.set("lang", language);
  if (source)
    for (const [name, value] of signupSourceParams(source))
      query.set(name, value);
  return query.size > 0 ? `?${query}` : "";
}

/** The plan the current page is for, read from the browser's own state: a
 * checked ?plan=, or after a failed sign-in (an error in the query and no
 * plan) the plan of the sign-in this tab started. */
export function planOnPage(plans: readonly { id: string }[]): string | null {
  const query = new URLSearchParams(window.location.search);
  if (query.has("plan")) return checkedPlan(plans, query.get("plan"));
  return query.has("error") ? checkedPlan(plans, startedSignInPlan()) : null;
}
