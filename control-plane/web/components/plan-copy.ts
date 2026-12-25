import type { CustomerPrice, PriceCurrency } from "../../plans";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { keyFrom, translatorFor } from "../lib/i18n/translate";

/** The billing period as a word, keyed by the id the plan carries. */
const PERIOD_KEYS = { month: "plan.period.month" } as const;

/** The amount with its currency, in the form the Hosted page has in each
 * language (site/hosted.html and its translations). */
const AMOUNT_KEYS = {
  USD: "plan.amount.usd",
  EUR: "plan.amount.eur",
} as const satisfies Record<PriceCurrency, string>;

/**
 * One plan's price for a customer: the amount in the currency the
 * subscription pays in, or with no currency (signup, an office whose Checkout
 * is not done, an ended subscription) the dollar list price.
 */
export function customerPriceLine(
  language: SupportedLanguageCode,
  price: CustomerPrice | null,
  currency: PriceCurrency | null,
): string | null {
  if (!price) return null;
  const { t } = translatorFor(language);
  const charged = currency ?? "USD";
  const amount = price.amounts[charged];
  // A whole amount shows no cents.
  const digits = Number.isInteger(amount) ? 0 : 2;
  const number = new Intl.NumberFormat(language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
  const periodKey = keyFrom(PERIOD_KEYS, price.billingPeriod);
  // An unknown period is data we have no word for: show it as it arrived
  // rather than print a key at a customer.
  const period = periodKey ? t(periodKey) : price.billingPeriod;
  return t("plan.priceLine", {
    amount: t(AMOUNT_KEYS[charged], { amount: number }),
    period,
  });
}

/** A plan's name with its list price, or its name alone when it has none. */
export function planLine(
  language: SupportedLanguageCode,
  plan: { label: string; customerPrice: CustomerPrice | null },
): string {
  const price = customerPriceLine(language, plan.customerPrice, null);
  return price
    ? translatorFor(language).t("plan.nameAndPrice", {
        plan: plan.label,
        price,
      })
    : plan.label;
}
