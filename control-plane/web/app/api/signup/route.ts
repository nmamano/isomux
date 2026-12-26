import { auth } from "../../../auth";
import {
  checkTrustedOrigin,
  continueSignup,
  dropUnpaidOffice,
  plans,
  signUpOffice,
  signupPageState,
} from "../../../lib/services.server";

import { languageForRequest } from "../../../lib/i18n/request.server";
import { parseSignupSource } from "../../../lib/signup-source";
import { checkedPlan } from "../../../lib/signup-start";
import { limitRequest, signupLimiter } from "../../../lib/rate-limit.server";

export const dynamic = "force-dynamic";

/**
 * The signup POST.
 *
 * The session's ACCOUNT ID is the only account selector: nothing the form says
 * is trusted as identity. Its signupIntent selects the path, "new",
 * "continue" or "change"; any other value is refused.
 * A refusal comes back to the form with its reason; a success is a redirect to
 * Stripe's own hosted page, which is the only place a card is ever entered.
 */
export async function POST(request: Request): Promise<Response> {
  // BEFORE THE FORM IS READ AND BEFORE ANYTHING IS CREATED. This route writes
  // durable rows and spends at Stripe on the strength of a cookie, so a post
  // from anywhere but this deployment's own page is refused outright - and a
  // refusal here has read nothing, written nothing and called nobody.
  const trusted = await checkTrustedOrigin(request.headers.get("origin"));
  if (!trusted.ok) return new Response(trusted.reason, { status: 403 });
  // Before the session, the form and anything that writes or calls Stripe:
  // a caller past its checkout-start quota costs nothing further.
  const limited = limitRequest(signupLimiter, request);
  if (limited) return limited;

  const session = await auth();
  const accountId = session?.accountId;
  const here = trusted.origin;
  if (!accountId) return Response.redirect(`${here}/signin`, 303);

  // The customer's language, by the same resolver the pages use, so a refusal
  // is worded the way the page that shows it reads. It also decides the language
  // Stripe renders its own hosted Checkout page in.
  const language = await languageForRequest();
  const form = await request.formData();
  // A form field can be a File, and stringifying one yields "[object Object]".
  // Anything that is not text is not an office name.
  const field = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const officeName = field("officeName");
  const signupIntent = field("signupIntent");
  if (
    signupIntent !== "new" &&
    signupIntent !== "continue" &&
    signupIntent !== "change"
  )
    return new Response(null, { status: 400 });
  if (signupIntent === "change") {
    const [result, onSale] = await Promise.all([
      dropUnpaidOffice(language, accountId, officeName),
      plans(),
    ]);
    if (result.kind === "paid")
      return Response.redirect(`${here}/office/${officeName}`, 303);
    const back = new URL("/signup", here);
    // The name comes back filled in, for a visitor who changes only the plan.
    // It also keeps an account with a paid office on the form.
    if (result.kind === "form") back.searchParams.set("name", officeName);
    else back.searchParams.set("error", result.reason);
    const chosen = checkedPlan(onSale, field("plan"));
    if (chosen !== null) back.searchParams.set("plan", chosen);
    return Response.redirect(back.toString(), 303);
  }
  if (signupIntent === "continue") {
    // With no unpaid office the page is old: another tab paid for the office
    // or dropped it. continueSignup answers for both.
    const state = await signupPageState(accountId);
    if (state.kind === "continue" && officeName !== state.officeName) {
      return new Response(null, { status: 409 });
    }
    const result = await continueSignup(language, accountId, officeName);
    if (!result.ok) {
      if ("officeName" in result)
        return Response.redirect(`${here}/office/${result.officeName}`, 303);
      const back = new URL("/signup", here);
      back.searchParams.set("error", result.reason);
      back.searchParams.set("name", officeName);
      return Response.redirect(back.toString(), 303);
    }
    return Response.redirect(result.checkoutUrl, 303);
  }
  const plan = field("plan");
  const couponRaw = field("couponId");

  const result = await signUpOffice({
    language,
    accountId,
    officeName,
    plan,
    couponId: couponRaw || null,
    source: parseSignupSource((name) => field(name) || null),
  });

  if (!result.ok) {
    if (request.headers.get("accept")?.includes("application/json")) {
      return Response.json(result, { status: 400 });
    }
    const back = new URL("/signup", here);
    back.searchParams.set("error", result.reason);
    back.searchParams.set("name", officeName);
    return Response.redirect(back.toString(), 303);
  }
  if (request.headers.get("accept")?.includes("application/json")) {
    return Response.json(result);
  }
  return Response.redirect(result.checkoutUrl, 303);
}
