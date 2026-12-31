// The public demo's top banner sends a visitor to the public site, through one
// link, in the language they read the demo in (task 8fdbc022).
//
// The expected URLs remain literal because they are the navigation protocol;
// deriving them from site-url.ts would let the implementation approve itself.
// isomux.com is a domain literal, not copy.

import { expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { DemoBanner } = await import("./demo-banner.tsx");
const { onLanguage } = await import("./test-support/language-fixture.tsx");

const EXPECTED = {
  en: "https://isomux.com",
  es: "https://isomux.com/es",
  ca: "https://isomux.com/ca",
  zh: "https://isomux.com/zh",
} as const;

it("has one link, to the site in the visitor's language, in the same tab", () => {
  for (const language of ["en", "es", "ca", "zh"] as const) {
    const view = render(
      onLanguage(language, <DemoBanner onHeight={() => {}} />),
    );
    const links = [...view.container.querySelectorAll("a")].map((a) => ({
      label: a.textContent,
      href: a.getAttribute("href"),
      target: a.getAttribute("target"),
    }));
    view.unmount();
    expect({ language, links }).toEqual({
      language,
      links: [{ label: "isomux.com", href: EXPECTED[language], target: null }],
    });
  }
});

// There the demo stands in a frame of the app: the site would open inside it, with
// no way back.
it("has words and no link in our phone app", () => {
  const agent = spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Linux; Android 16; wv) Chrome/140.0.0.0 Mobile IsomuxApp/1",
  );
  const view = render(onLanguage("en", <DemoBanner onHeight={() => {}} />));
  agent.mockRestore();
  expect(view.container.querySelector("a")).toBeNull();
  expect(view.container.textContent).not.toBe("");
});
