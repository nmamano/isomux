// Where isomux.com serves each language.
//
// The public site has a landing page and a hosted page in every supported
// language. English sits at the root; every other language sits under its own
// language directory. The enterprise page is one English page; the Spanish
// and Catalan pages link it with ?lang=es or ?lang=ca. This module keeps those
// paths in one place, so the office (ui/office/Floor.tsx and the demo banner,
// ui/demo-banner.tsx, which send a member to the site) and the page checker
// (scripts/site-i18n-check.test.ts) cannot drift apart.
//
// Like time.ts and number.ts it holds no catalog words: it turns a language
// into a value. Callers take the language from the translator they already
// have (ruling 8: no second resolver).

import type { SupportedLanguageCode } from "../languages.ts";

const SITE_ORIGIN = "https://isomux.com";

/**
 * The path prefix each language's copy of a page lives under. English is the
 * empty string: its pages keep the URLs they have always had, so no existing
 * link, canonical or sitemap entry moves, and landingUrl("en") is the exact
 * string the office already opened.
 */
export const SITE_LANGUAGE_PATH: Record<SupportedLanguageCode, string> = {
  en: "",
  es: "/es",
  ca: "/ca",
  zh: "/zh",
};

/** The landing page in `language`, absolute. */
export function landingUrl(language: SupportedLanguageCode): string {
  return SITE_ORIGIN + SITE_LANGUAGE_PATH[language];
}

/** The hosted page in `language`, absolute. */
export function hostedUrl(language: SupportedLanguageCode): string {
  return `${SITE_ORIGIN + SITE_LANGUAGE_PATH[language]}/hosted`;
}

/**
 * Languages whose readers get the Spanish cut of the enterprise page's video.
 * The site has one enterprise page; ?lang= picks the video (site/enterprise.html).
 */
const ENTERPRISE_LANG_PARAM: ReadonlySet<SupportedLanguageCode> = new Set([
  "es",
  "ca",
]);

/** The enterprise page for a reader of `language`, absolute. */
export function enterpriseUrl(language: SupportedLanguageCode): string {
  const url = `${SITE_ORIGIN}/enterprise`;
  return ENTERPRISE_LANG_PARAM.has(language) ? `${url}?lang=${language}` : url;
}
