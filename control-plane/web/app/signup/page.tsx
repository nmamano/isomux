import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "../../auth";
import { plans, signupPageState } from "../../lib/services.server";
import { OFFICE_DOMAIN } from "../../../signup";
import { SignupForm } from "../../components/signup-form";
import { PolicyNotice } from "../../components/policy-notice";
import { ContinueSignupForm, SignupView } from "../../components/signup-steps";
import { planLine } from "../../components/plan-copy";
import { DocumentLanguage } from "../../lib/i18n/document-language";
import { languageForRequest } from "../../lib/i18n/request.server";
import { isSupportedLanguage } from "../../lib/i18n/languages";
import { translatorFor } from "../../lib/i18n/translate";
import { parseSignupSource } from "../../lib/signup-source";
import { checkedPlan, signupStartQuery } from "../../lib/signup-start";

export const dynamic = "force-dynamic";

/**
 * This page renders on the server, so it resolves the language from the request
 * itself - a link's ?lang= (useLanguage in the top bar then saves it), the
 * switch's cookie, then Accept-Language - and the HTML the
 * customer receives is already translated. `lang` on the <main> marks the
 * translated region for a reader with no JavaScript, because the root layout's
 * attribute is a static "en" it cannot change per request; `DocumentLanguage`
 * moves the root attribute once the page is live.
 */
export default async function Signup({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  const params = await searchParams;
  const param = (key: string): string | null => {
    const value = params[key];
    return typeof value === "string" ? value : null;
  };
  const lang = param("lang");
  const linkedLanguage = isSupportedLanguage(lang) ? lang : null;
  if (!session?.accountId)
    redirect(
      `/signin${signupStartQuery({
        plan: checkedPlan(await plans(), params.plan),
        language: linkedLanguage,
        source: parseSignupSource(param),
      })}`,
    );

  const language = linkedLanguage ?? (await languageForRequest());
  const { t } = translatorFor(language);

  const error = param("error");
  const name = param("name") ?? "";
  const plan = param("plan") ?? undefined;
  const settingUpAnother = params.another === "1";
  const [options, state] = await Promise.all([
    plans(),
    signupPageState(session.accountId),
  ]);
  // An account holds one unpaid office at a time, so the page offers that one
  // whatever plan the link names. A plan no longer on sale has no line.
  const heldPlan =
    state.kind === "continue"
      ? options.find((option) => option.id === state.plan)
      : undefined;
  // A name means a signup in progress: the office page's link to set an
  // expired office up again, or a refused new-office form.
  if (state.kind === "paid" && !settingUpAnother && !name) redirect("/");
  return (
    <main lang={language}>
      <DocumentLanguage language={language} />
      <SignupView />
      <p className="back-link">
        <Link href="/">&larr; {t("common.backToOffices")}</Link>
      </p>
      <h1>{t("signup.heading")}</h1>
      {error && state.kind === "continue" && (
        <p
          className="callout callout-danger"
          data-testid="signup-error"
          role="alert"
        >
          {error}
        </p>
      )}
      {state.kind === "continue" && !settingUpAnother ? (
        <>
          <ContinueSignupForm>
            <input type="hidden" name="signupIntent" value="continue" />
            <input type="hidden" name="officeName" value={state.officeName} />
            <div className="held-plan" data-testid="held-plan">
              <p className="address">
                {state.officeName}.{OFFICE_DOMAIN}
              </p>
              {heldPlan && <p>{planLine(language, heldPlan)}</p>}
              {heldPlan?.customerPrice && (
                <p className="note" data-testid="tax-note">
                  {t("signup.taxNote")}
                </p>
              )}
            </div>
            <PolicyNotice language={language} />
            <button
              className="btn-primary"
              type="submit"
              data-testid="signup-submit"
            >
              {t("signup.continue")}
            </button>
          </ContinueSignupForm>
          <form method="post" action="/api/signup">
            <input type="hidden" name="signupIntent" value="change" />
            <input type="hidden" name="officeName" value={state.officeName} />
            <input
              type="hidden"
              name="plan"
              value={checkedPlan(options, plan) ?? state.plan}
            />
            <button type="submit" data-testid="change-office">
              {t("signup.changeNameOrPlan")}
            </button>
          </form>
        </>
      ) : (
        <SignupForm
          language={language}
          initialName={name}
          {...(plan === undefined ? {} : { initialPlan: plan })}
          initialError={error}
          domain={OFFICE_DOMAIN}
          plans={options}
        />
      )}
    </main>
  );
}
