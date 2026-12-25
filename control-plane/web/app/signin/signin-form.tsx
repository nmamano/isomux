"use client";

import { signIn } from "next-auth/react";
import { useEffect, useState } from "react";
import { DocumentLanguage } from "../../lib/i18n/document-language";
import { useLanguage } from "../../lib/i18n/use-language";
import type { Translator } from "../../lib/i18n/translate";
import { webTranslatorFor } from "../../lib/i18n/rich";
import type { SupportedLanguageCode } from "../../lib/i18n/languages";
import { planLine } from "../../components/plan-copy";
import { signupSourceFields } from "../../lib/signup-source";
import { SIGNIN_LINK_TTL_MS } from "../../lib/signin-link-payload";
import { RATE_LIMITED_MARKER } from "../../lib/rate-limit-marker";
import { GOOGLE_REMOVED_MARKER } from "../../lib/google-removed-marker";
import { PolicyLinks } from "../../components/policy-notice";
import {
  SIGNIN_PRODUCTS,
  recordSignInStart,
  startedSignInProduct,
  type SignInProduct,
} from "../../lib/signin-product";
import { trackSignupStep } from "../../lib/analytics";
import { signInReturn } from "../../lib/consent-return";
import {
  planOnPage,
  signupPath,
  type SignInPlan,
} from "../../lib/signup-start";

const NO_PLANS: readonly SignInPlan[] = [];

/** The Hosted page, which has the plans, in each storefront language. */
const HOSTED_PAGE_URL: Record<SupportedLanguageCode, string> = {
  en: "https://isomux.com/hosted",
  es: "https://isomux.com/es/hosted",
  ca: "https://isomux.com/ca/hosted",
  zh: "https://isomux.com/zh/hosted",
};

const EMAIL_LINK_PROVIDER = "email-link";
/** The error Auth.js puts on the sign-in page when a Credentials sign-in is
 * refused: here, a link already used or expired. */
const LINK_FAILED_ERROR = "CredentialsSignin";

/**
 * The sign-in controls. Split out of `page.tsx` so that the page itself can be
 * a server component and ask whether the visitor is already signed in - a
 * question a client component rendered from the prerender cache cannot answer.
 *
 * BOTH PROVIDERS NAME THEIR RETURN TARGET. `signIn(provider)` with no
 * `callbackUrl` defaults to the page the flow started on, which here is
 * `/signin` - so a completely successful sign-in returned the visitor to the
 * sign-in page, which offered to sign them in again. Measured 2026-08-11 on the
 * first real Google sign-in: the account bound, no error was raised, and the
 * loop looked exactly like a failure. The dev provider already passed `"/"`;
 * that asymmetry is why no earlier transcript caught it.
 *
 * The email-link form works only when GET /api/auth/providers lists
 * "email-link", which the server does only once its mail key is set. Until that
 * answer the form stands in its place, disabled, so that Google below it does
 * not move under a finger; an answer without the provider removes it. A link
 * that failed (used or expired) comes back here as Auth.js's CredentialsSignin
 * error.
 *
 * The dev provider's form is rendered only when the server put it in the
 * providers list; `NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH` mirrors that flag for the
 * browser half. Google gets a plain button, and pressing it when no client is
 * configured is a 404 from Auth.js rather than a half-working form. THE DEV FORM
 * IS NOT TRANSLATED: it is a developer tool behind a build flag, not something a
 * customer reads.
 *
 * `product` picks the page: Hosted's /signin or the enterprise one
 * (app/enterprise/signin). Each returns to its own home after sign-in, and
 * the enterprise one names its product and shows nothing of Hosted but the
 * privacy policy, which covers both products.
 *
 * A visitor who chose a plan on the Hosted page (?plan=) reads its name and
 * price, and every way in returns them to the signup form with it
 * (lib/signup-start.ts). Without one, Hosted's page links to the plans. It is
 * also what `/` shows a signed-out visitor (app/home-view.tsx).
 *
 * THE FORM STAYS IN ONE PLACE. The plan and the link to the plans share one
 * line above it, the slot, which the prerendered page has too, empty: the
 * browser fills it once it has read the address. `.auth-head` in globals.css
 * keeps the lines around it at one height in every language.
 *
 * This page is prerendered too, so its plan and its language are resolved in the
 * browser, and the first paint is English with the slot empty. See
 * `home-view.tsx` for why.
 */
export function SignInForm({
  product = "hosted",
  plans = NO_PLANS,
}: {
  product?: SignInProduct;
  /** The plans on sale: ?plan= is checked against them. */
  plans?: readonly SignInPlan[];
}) {
  const [email, setEmail] = useState("");
  const devAuth = process.env.NEXT_PUBLIC_CONTROL_PLANE_DEV_AUTH === "1";
  const language = useLanguage();
  const { t, rich } = webTranslatorFor(language);
  // A sign-in refused by the per-address quota lands here with a marker. The
  // query is the external system: the page is prerendered and cannot see it.
  const [rateLimited, setRateLimited] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [googleRefused, setGoogleRefused] = useState(false);
  const [planId, setPlanId] = useState<string | null>(null);
  // False on the first paint, when "no plan" is not known yet.
  const [addressRead, setAddressRead] = useState(false);
  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRateLimited(error === RATE_LIMITED_MARKER);
    setLinkFailed(error === LINK_FAILED_ERROR);
    setGoogleRefused(error === GOOGLE_REMOVED_MARKER);
    setPlanId(product === "hosted" ? planOnPage(plans) : null);
    setAddressRead(true);
    // Auth.js sends every failed sign-in here. One this tab started on the
    // enterprise page goes on to that page, with the same query.
    if (
      product === "hosted" &&
      error !== null &&
      startedSignInProduct() === "enterprise"
    ) {
      window.location.replace(
        `${SIGNIN_PRODUCTS.enterprise.signInPath}${window.location.search}`,
      );
    }
  }, [product, plans]);
  const plan = plans.find((offered) => offered.id === planId) ?? null;
  // The chosen plan is the newer intent, so it beats a kept consent page.
  const returnTo = () =>
    planId ? signupPath(planId) : signInReturn(SIGNIN_PRODUCTS[product].home);
  const [emailLink, setEmailLink] = useState<"asking" | "on" | "off">("asking");
  useEffect(() => {
    let live = true;
    void fetch("/api/auth/providers")
      .then((response) => (response.ok ? response.json() : {}))
      .then((listed: unknown) => {
        const on =
          typeof listed === "object" &&
          listed !== null &&
          EMAIL_LINK_PROVIDER in listed;
        if (live) setEmailLink(on ? "on" : "off");
      })
      .catch(() => {
        if (live) setEmailLink("off");
      });
    return () => {
      live = false;
    };
  }, []);

  const slot = (
    <p className="auth-slot" data-testid="signin-slot">
      {plan ? (
        <span className="auth-plan" data-testid="signin-plan">
          {planLine(language, plan)}
        </span>
      ) : (
        addressRead && (
          <span className="auth-new" data-testid="see-plans">
            {rich("signIn.newHere", {
              link: (chunk) => <a href={HOSTED_PAGE_URL[language]}>{chunk}</a>,
            })}
          </span>
        )
      )}
    </p>
  );

  return (
    <main className="auth-page">
      <DocumentLanguage language={language} />
      <div className="auth-card">
        <span className="brand-mark" />
        {product === "enterprise" ? (
          <>
            <h1>{t("signIn.heading")}</h1>
            <p className="auth-sub">{t("signIn.enterpriseSubheading")}</p>
            <ol className="auth-steps" data-testid="enterprise-steps">
              <li>{t("signIn.enterpriseStepSignIn")}</li>
              <li>{t("signIn.enterpriseStepAgreement")}</li>
              <li>{t("signIn.enterpriseStepOffices")}</li>
            </ol>
          </>
        ) : (
          <div className="auth-head">
            <h1>{t(plan ? "signup.heading" : "signIn.heading")}</h1>
            {plan && slot}
            <p className="auth-sub">
              {t(plan ? "signIn.planSubheading" : "signIn.subheading")}
            </p>
            {!plan && slot}
          </div>
        )}
        {rateLimited && (
          <p
            className="callout callout-danger"
            data-testid="signin-error"
            role="alert"
          >
            {t("errors.rateLimited")}
          </p>
        )}
        {linkFailed && (
          <p className="callout callout-danger" role="alert">
            {t("signIn.linkFailed")}
          </p>
        )}
        {googleRefused && (
          <p className="callout callout-danger" role="alert">
            {t("signIn.googleAccountRefused")}
          </p>
        )}
        {emailLink !== "off" && (
          <>
            <EmailLinkRequest
              t={t}
              product={product}
              plan={planId}
              ready={emailLink === "on"}
            />
            <p className="auth-or" data-testid="signin-or">
              {t("signIn.or")}
            </p>
          </>
        )}
        <button
          className="btn-block"
          type="button"
          data-testid="signin-google"
          onClick={() => {
            recordSignInStart(product, planId);
            trackSignupStep("signin_google");
            void signIn("google", { callbackUrl: returnTo() });
          }}
        >
          <GoogleLogo />
          {t("signIn.google")}
        </button>
      </div>
      {devAuth && (
        <form
          className="form auth-card"
          onSubmit={(event) => {
            event.preventDefault();
            recordSignInStart(product, planId);
            void signIn("dev", { email, callbackUrl: returnTo() });
          }}
        >
          <h2>Developer sign-in</h2>
          <p>
            <label>
              Email{" "}
              <input
                name="email"
                type="email"
                data-testid="dev-email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
          </p>
          <button
            className="btn-primary"
            type="submit"
            data-testid="dev-submit"
          >
            Sign in
          </button>
        </form>
      )}
      <PolicyLinks product={product} />
    </main>
  );
}

/** Google's own mark, as its sign-in guidelines draw it beside the label. */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

/** The address field, and then the sentence that says where the link went, with
 * the way back for a wrong address. */
function EmailLinkRequest({
  t,
  product,
  plan,
  ready,
}: {
  t: Translator["t"];
  product: SignInProduct;
  plan: string | null;
  /** False until the server says it can send the link. */
  ready: boolean;
}) {
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // True once the person came back to correct the address.
  const [correcting, setCorrecting] = useState(false);

  async function request() {
    setBusy(true);
    setRefusal(null);
    try {
      const response = await fetch("/api/signin/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Hosted's link can open in another browser, so it carries the plan and
        // the visit source.
        body: JSON.stringify(
          product === "hosted"
            ? {
                email,
                ...(plan === null ? {} : { plan }),
                ...Object.fromEntries(signupSourceFields()),
              }
            : { email, product },
        ),
      });
      if (response.ok) {
        trackSignupStep("signin_email_sent");
        setSentTo(email.trim());
      }
      // The server words its refusals in the visitor's language.
      else setRefusal((await response.text()) || t("signIn.emailFailed"));
    } catch {
      setRefusal(t("signIn.emailFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo !== null) {
    return (
      <div className="auth-sent">
        <p data-testid="email-link-status" role="status">
          {t("signIn.emailSent", {
            email: sentTo,
            minutes: SIGNIN_LINK_TTL_MS / 60_000,
          })}
        </p>
        {/* The first link stays valid: only its reader can use it. */}
        <button
          className="btn-block"
          type="button"
          data-testid="email-link-change"
          onClick={() => {
            setCorrecting(true);
            setSentTo(null);
          }}
        >
          {t("signIn.emailAnother")}
        </button>
      </div>
    );
  }
  return (
    <form
      className="form"
      data-testid="email-link-form"
      onSubmit={(event) => {
        event.preventDefault();
        void request();
      }}
    >
      <p>
        <label>
          {t("signIn.emailLabel")}{" "}
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            autoFocus={correcting}
            disabled={!ready}
            data-testid="email-link-address"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
      </p>
      <button
        className="btn-primary btn-block"
        type="submit"
        disabled={busy || !ready}
      >
        {t("signIn.emailSubmit")}
      </button>
      {refusal && (
        <p
          className="callout callout-danger"
          data-testid="email-link-status"
          role="alert"
        >
          {refusal}
        </p>
      )}
    </form>
  );
}
