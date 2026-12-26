"use client";

import { useEffect, useRef, useState } from "react";
import { CouponField, useCoupon } from "./coupon-field";
import { OfficeAddressPreview, useOfficeName } from "./office-address-preview";
import { isOfficeNameCode } from "../../office-name";
import type { CustomerPrice } from "../../plans";
import { customerPriceLine } from "./plan-copy";
import { PolicyNotice } from "./policy-notice";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { refusalText } from "../lib/i18n/refusal-text";
import { signupSourceFields } from "../lib/signup-source";
import { trackSignupStep } from "../lib/analytics";
import { webTranslatorFor } from "../lib/i18n/rich";
import { checkedPlan, signupStartQuery } from "../lib/signup-start";

type SignupResponse = {
  ok: boolean;
  checkoutUrl?: string;
  code?: string;
  reason?: string;
};

/**
 * What is on screen when something failed, and WHY IT IS NOT A STRING.
 *
 * Two kinds of failure reach this box. One is ours, and it belongs to a catalog
 * key: state that outlives a render must hold the key rather than finished text,
 * or a language change would leave the sentence behind. The other arrived from
 * the server: its code picks our words, and the server's sentence is what shows
 * when there is no code or no words for it.
 *
 * A problem with the office name or the promotional code is not here: it shows
 * at its field.
 */
type FormErrorKey = "signup.checkoutError" | "signup.refusedError";

type FormError =
  | { kind: "key"; key: FormErrorKey }
  | { kind: "text"; text: string; code?: string };

const asError = (key: FormErrorKey): FormError => ({ kind: "key", key });

export function SignupForm({
  language,
  domain,
  initialName,
  initialError = null,
  initialPlan,
  plans,
}: {
  language: SupportedLanguageCode;
  domain: string;
  initialName: string;
  initialError?: string | null;
  /** The plan checked first, when a link named one. */
  initialPlan?: string;
  plans: Array<{
    id: string;
    label: string;
    specification: string;
    customerPrice: CustomerPrice | null;
  }>;
}) {
  // A link from an app can name the plan; a plan this site does not sell
  // leaves the first one checked.
  const firstPlan = plans.some((plan) => plan.id === initialPlan)
    ? initialPlan
    : plans[0]?.id;
  const [error, setError] = useState<FormError | null>(
    initialError ? { kind: "text", text: initialError } : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  const nameCardRef = useRef<HTMLElement | null>(null);
  const couponRef = useRef<HTMLDivElement | null>(null);
  const officeName = useOfficeName(initialName);
  const coupon = useCoupon();
  const i18n = webTranslatorFor(language);
  const { t } = i18n;

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  /** The form is long, and the button is at its end. */
  function goTo(
    input: HTMLInputElement | null,
    section: HTMLElement | null,
  ): void {
    input?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "nearest" });
  }
  const goToName = () => goTo(officeName.inputRef.current, nameCardRef.current);

  async function submit(
    event: React.FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    setError(null);
    coupon.clear();
    // Before the form is read: this puts the finished name in the field.
    const name = officeName.finish("submit");
    if (name === null) {
      goToName();
      return;
    }
    const sentCoupon = coupon.held();
    setSubmitting(true);
    const form = new FormData(event.currentTarget);
    for (const [name, value] of signupSourceFields()) form.set(name, value);
    try {
      const response = await fetch("/api/signup", {
        method: "POST",
        body: form,
        headers: { Accept: "application/json" },
      });
      if (response.redirected && new URL(response.url).pathname === "/signin") {
        const plan = checkedPlan(plans, form.get("plan"));
        window.location.assign(`/signin${signupStartQuery({ plan })}`);
        return;
      }
      const responseText = await response.text();
      const responseType = response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        .trim()
        .toLowerCase();
      let result: SignupResponse | null = null;
      try {
        result = JSON.parse(responseText) as SignupResponse;
      } catch {
        // A refusal can be plain text or empty, including at the trust boundary.
      }
      if (!response.ok || !result?.ok || !result.checkoutUrl) {
        if (isOfficeNameCode(result?.code)) {
          if (officeName.refuse(name, result.code)) goToName();
          return;
        }
        if (result?.code === "coupon_refused") {
          if (coupon.refuse(sentCoupon))
            goTo(coupon.inputRef.current, couponRef.current);
          return;
        }
        const relayed =
          result?.reason ??
          (response.status >= 400 && response.status < 500
            ? (responseType === "text/plain" && responseText.trim()) || null
            : null);
        setError(
          relayed
            ? { kind: "text", text: relayed, code: result?.code }
            : asError(
                response.status >= 400 && response.status < 500
                  ? "signup.refusedError"
                  : "signup.checkoutError",
              ),
        );
        return;
      }
      // gtag sends the step at pagehide, so the move does not wait for it.
      trackSignupStep("checkout_start");
      window.location.assign(result.checkoutUrl);
    } catch {
      setError(asError("signup.checkoutError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      className="form signup-steps"
      onSubmit={(event) => void submit(event)}
    >
      <input type="hidden" name="signupIntent" value="new" />
      {/* Two numbered cards. Each card's own label or legend is its title,
          and the number is drawn by a CSS counter, so no digit enters the
          page's text. */}
      <section ref={nameCardRef} className="card signup-step">
        <OfficeAddressPreview
          language={language}
          domain={domain}
          field={officeName}
        />
      </section>
      <section className="card signup-step">
        <fieldset>
          <legend>{t("signup.choosePlan")}</legend>
          <div className="plan-grid">
            {plans.map((plan) => (
              <label key={plan.id} className="plan-option">
                <input
                  type="radio"
                  name="plan"
                  value={plan.id}
                  defaultChecked={plan.id === firstPlan}
                />
                <strong>{plan.label}</strong>
                <span className="note">{plan.specification}</span>
                {customerPriceLine(language, plan.customerPrice, null) && (
                  <span className="note">
                    {customerPriceLine(language, plan.customerPrice, null)}
                  </span>
                )}
              </label>
            ))}
          </div>
          {plans.some((plan) => plan.customerPrice) && (
            <p className="note" data-testid="tax-note">
              {t("signup.taxNote")}
            </p>
          )}
          <span className="note">{t("signup.planChangeNote")}</span>
        </fieldset>
        <div ref={couponRef} className="signup-coupon">
          <CouponField language={language} field={coupon} />
        </div>
      </section>
      <div className="signup-pay">
        <PolicyNotice language={language} />
        {error && (
          <p
            ref={errorRef}
            className="callout callout-danger"
            data-testid="signup-error"
            role="alert"
          >
            {error.kind === "key"
              ? t(error.key)
              : refusalText(i18n, "signup", error.code, error.text)}
          </p>
        )}
        <div className="action">
          <button
            className="btn-primary"
            type="submit"
            data-testid="signup-submit"
            disabled={submitting}
          >
            {t("common.continueToPayment")}
          </button>
        </div>
      </div>
    </form>
  );
}
