// Which provider an issuer is (task ab6183d8), for the form of company sign-in
// and for the shape that this device keeps of its card.

import { GOOGLE_ISSUER } from "../shared/company-sign-in.ts";

export const COMPANY_PROVIDER_KINDS = [
  "okta",
  "entra",
  "google",
  "other",
] as const;
export type CompanyProviderKind = (typeof COMPANY_PROVIDER_KINDS)[number];

const ENTRA_ISSUER =
  /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0\/?$/i;
const OKTA_ISSUER = /^https:\/\/[^/]+\.(okta|oktapreview|okta-emea)\.com\/?$/i;

// Of an Entra issuer; undefined for another one.
export const entraTenantOf = (issuer: string): string | undefined =>
  ENTRA_ISSUER.exec(issuer)?.[1];

export function companyProviderKind(issuer: string): CompanyProviderKind {
  if (issuer === GOOGLE_ISSUER) return "google";
  if (entraTenantOf(issuer)) return "entra";
  return OKTA_ISSUER.test(issuer) ? "okta" : "other";
}
