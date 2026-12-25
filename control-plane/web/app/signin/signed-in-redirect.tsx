"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useSessionProbe } from "../../lib/use-session";
import type { SessionProbe } from "../../lib/use-session";
import { SIGNIN_PRODUCTS, type SignInProduct } from "../../lib/signin-product";
import { trackSignupStep } from "../../lib/analytics";
import {
  planOnPage,
  signupPath,
  type SignInPlan,
} from "../../lib/signup-start";

const NO_PLANS: readonly SignInPlan[] = [];

/**
 * The guard that keeps a signed-in visitor off the sign-in page.
 *
 * It renders nothing. It exists so that `page.tsx` can be a prerendered shell
 * and still act on a session, and it is kept out of `signin-form.tsx` so that the
 * form stays a form and its unauthenticated render is unchanged.
 *
 * THE 2026-08-11 LOOP, and why this is not it. That defect was a prerendered
 * client page that COULD NOT KNOW a session existed, so it offered to sign in a
 * visitor who already had one and there was no way out but to navigate away by
 * hand. Both halves of the fix survive here: every `signIn` call still names `/`
 * as its return target (see `signin-form.tsx`), and a signed-in visitor is still
 * sent to `/` - now from the browser, once the probe answers, instead of from the
 * server before the page renders. The way out is automatic, which is the property
 * that was missing.
 *
 * A visitor who brought a plan from the Hosted page goes to the signup form with
 * it instead; /signup sends an account that has an office on to `/`.
 *
 * On the enterprise sign-in page the product's home is `/enterprise`
 * (lib/signin-product.ts).
 *
 * `replace`, not `push`: Back must not restore the page the visitor was just
 * moved off.
 *
 * The account-id test lives in `/api/session`, which answers `signedIn` only for
 * a session bound to an account.
 */
export function SignedInRedirect({
  product = "hosted",
  plans = NO_PLANS,
}: {
  product?: SignInProduct;
  /** The plans on sale: ?plan= is checked against them. */
  plans?: readonly SignInPlan[];
}): null {
  const router = useRouter();
  const probe = useSessionProbe();

  useEffect(() => {
    if (probe.state === "signed-in") {
      const plan = product === "hosted" ? planOnPage(plans) : null;
      router.replace(plan ? signupPath(plan) : SIGNIN_PRODUCTS[product].home);
    }
  }, [probe.state, router, product, plans]);
  useSignInView(probe);

  return null;
}

/** The sign-in view step, once per mount, on /signin and on / for a signed-out
 * visitor. It counts only a visitor who stays on the form: one who is signed
 * in is not counted. The enterprise page is outside the analytics path gate. */
export function useSignInView(probe: SessionProbe): void {
  const viewSent = useRef(false);
  useEffect(() => {
    if (probe.state !== "signed-out" || viewSent.current) return;
    viewSent.current = true;
    trackSignupStep("signin_view");
  }, [probe.state]);
}
