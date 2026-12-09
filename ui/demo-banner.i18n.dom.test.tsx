// The public demo's top banner sends a visitor to the public site, the Hosted
// page and the Enterprise page, in the language they read the demo in.
//
// The expected URLs remain literal because they are the navigation protocol;
// deriving them from site-url.ts would let the implementation approve itself.
// The labels come from the catalog, so a copy edit does not break this file;
// isomux.com is a domain literal, not copy.

import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { translatorFor } from "../shared/i18n/translate.ts";
import type { SupportedLanguageCode } from "../shared/languages.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { DemoBanner } = await import("./demo-banner.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");

/** The banner's links, in order, as [label, href] pairs. */
function bannerLinks(language: SupportedLanguageCode): string[][] {
  const view = render(onLanguage(language, <DemoBanner onHeight={() => {}} />));
  const links = Array.from(view.container.querySelectorAll("a")).map((a) => [
    a.textContent ?? "",
    a.getAttribute("href") ?? "",
  ]);
  view.unmount();
  return links;
}

const EXPECTED: Record<SupportedLanguageCode, [string, string, string]> = {
  en: [
    "https://isomux.com",
    "https://isomux.com/hosted",
    "https://isomux.com/enterprise",
  ],
  es: [
    "https://isomux.com/es",
    "https://isomux.com/es/hosted",
    "https://isomux.com/enterprise?lang=es",
  ],
  ca: [
    "https://isomux.com/ca",
    "https://isomux.com/ca/hosted",
    "https://isomux.com/enterprise?lang=ca",
  ],
  zh: [
    "https://isomux.com/zh",
    "https://isomux.com/zh/hosted",
    "https://isomux.com/enterprise",
  ],
};

describe("the demo banner's links", () => {
  for (const language of ["en", "es", "ca", "zh"] as const) {
    it(`sends a ${language} visitor to the site, Hosted and Enterprise in ${language}`, () => {
      const { t } = translatorFor(language);
      const [site, hosted, enterprise] = EXPECTED[language];
      expect(bannerLinks(language)).toEqual([
        ["isomux.com", site],
        [t("demo.banner.hosted"), hosted],
        [t("demo.banner.enterprise"), enterprise],
      ]);
    });
  }

  // The links open in the same tab, as the one link before them did.
  it("opens every link in the same tab", () => {
    const view = render(onLanguage("en", <DemoBanner onHeight={() => {}} />));
    const anchors = Array.from(view.container.querySelectorAll("a"));
    const targets = anchors.map((a) => a.getAttribute("target"));
    view.unmount();
    expect(targets.length).toBe(3);
    expect(targets).toEqual([null, null, null]);
  });
});
