"use client";

import { useEffect, type ReactNode } from "react";
import { trackSignupStep } from "../lib/analytics";

/** The signup page's view step, once per mount. The page is a server
 * component, so the step needs this client part. */
export function SignupView(): null {
  useEffect(() => {
    trackSignupStep("signup_view");
  }, []);
  return null;
}

/** The form that continues a signup in progress: a native post to the signup
 * route, which answers with a redirect to Stripe Checkout. gtag sends the
 * step at pagehide, so the post does not wait for it. */
export function ContinueSignupForm({ children }: { children: ReactNode }) {
  return (
    <form
      className="form card"
      method="post"
      action="/api/signup"
      onSubmit={() => trackSignupStep("checkout_start")}
    >
      {children}
    </form>
  );
}
