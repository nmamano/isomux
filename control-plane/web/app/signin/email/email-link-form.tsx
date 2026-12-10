"use client";

import Link from "next/link";
import { signIn } from "next-auth/react";
import { useEffect, useState } from "react";
import { DocumentLanguage } from "../../../lib/i18n/document-language";
import { webTranslatorFor } from "../../../lib/i18n/rich";
import { useLanguage } from "../../../lib/i18n/use-language";
import { addressInSignInToken } from "../../../lib/signin-link-payload";
import { PolicyLinks } from "../../../components/policy-notice";
import { signInReturn } from "../../../lib/consent-return";
import {
  SIGNIN_PRODUCTS,
  recordSignInStart,
  signInProductOf,
  type SignInProduct,
} from "../../../lib/signin-product";

type LinkState =
  | { state: "reading" }
  | { state: "none"; product: SignInProduct }
  | { state: "found"; token: string; email: string; product: SignInProduct };

/**
 * The page an emailed sign-in link opens: one button, never an auto-submit.
 *
 * Mail scanners open links before the person does, and a page that signed in
 * by itself would spend the single-use token on the scanner's visit. The token
 * is in the fragment, which only this script reads; the address shown is read
 * out of it for display, and the server checks the signature when the button
 * posts it.
 */
export function EmailLinkForm() {
  const language = useLanguage();
  const i18n = webTranslatorFor(language);
  const [link, setLink] = useState<LinkState>({ state: "reading" });
  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = fragment.get("token") ?? "";
    // A link the enterprise sign-in page asked for returns to /enterprise.
    const product = signInProductOf(fragment.get("product"));
    const email = token ? addressInSignInToken(token) : null;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLink(
      email
        ? { state: "found", token, email, product }
        : { state: "none", product },
    );
  }, []);

  return (
    <main className="auth-page">
      <DocumentLanguage language={language} />
      <div className="auth-card">
        <span className="brand-mark" />
        <h1>{i18n.t("signIn.linkHeading")}</h1>
        {link.state === "none" && (
          <p className="callout callout-danger" role="alert">
            {i18n.rich("signIn.linkInvalid", {
              signin: (chunk) => (
                <Link href={SIGNIN_PRODUCTS[link.product].signInPath}>
                  {chunk}
                </Link>
              ),
            })}
          </p>
        )}
        {link.state === "found" && (
          <button
            className="btn-primary btn-block"
            type="button"
            data-testid="email-link-signin"
            onClick={() => {
              recordSignInStart(link.product);
              void signIn("email-link", {
                token: link.token,
                callbackUrl: signInReturn(SIGNIN_PRODUCTS[link.product].home),
              });
            }}
          >
            {i18n.t("signIn.linkSignInAs", { email: link.email })}
          </button>
        )}
      </div>
      {/* Not before the fragment is read: an enterprise link's first paint
          would show Hosted's documents. */}
      {link.state !== "reading" && <PolicyLinks product={link.product} />}
    </main>
  );
}
