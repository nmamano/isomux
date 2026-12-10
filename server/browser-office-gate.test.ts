import { expect, test } from "bun:test";
import {
  OfficeOrigins,
  chromeStorePage,
  officeAppSignIn,
  officePageRefused,
} from "./browser-office-gate";

// The refusal rule (task 2a3b5645): an agent may not reach an office page that
// the member did not offer. The bridge tests drive it through CDP events; this
// file owns the rule's edges and the origin set's bounds.

test("a page is refused only on a known office other than the offer's", () => {
  const offices = new Set(["https://office.test", "http://office.lan:4000"]);
  const cases: [url: string, offer: string | undefined, refused: boolean][] = [
    ["https://office.test/settings?tab=tokens#x", "https://site.test", true],
    ["http://office.lan:4000/", "https://site.test", true],
    // No offer origin is no consent for any office.
    ["https://office.test/", undefined, true],
    // The member offered a tab on this office.
    ["https://office.test/tasks", "https://office.test", false],
    // Another office than the offered one.
    ["http://office.lan:4000/", "https://office.test", true],
    // Origin, not host: another port or scheme is another origin.
    ["https://office.test:8443/", "https://site.test", false],
    ["http://office.test/", "https://site.test", false],
    ["https://office.lan:4000/", "https://site.test", false],
    ["https://site.test/", "https://site.test", false],
    // A sub-domain of an office is not the office.
    ["https://apps.office.test/", "https://site.test", false],
    ["about:blank", "https://site.test", false],
    ["not a url", "https://site.test", false],
  ];
  for (const [url, offer, refused] of cases)
    expect({
      url,
      offer,
      refused: officePageRefused(url, offer, offices),
    }).toEqual({
      url,
      offer,
      refused,
    });
});

test("the origin set normalizes, reads its seed at each check, and drops the oldest learned origin past the cap", () => {
  const seed = ["HTTPS://Office.Test:443/some/path", "not a url"];
  const offices = new OfficeOrigins(() => seed, 3);
  // A seed value that is not a URL is skipped, never thrown.
  expect(offices.has("https://office.test")).toBe(true);
  expect([...offices.all()]).toEqual(["https://office.test"]);

  expect(offices.learn("https://A.test/x?y")).toBe(true);
  expect(offices.learn("https://a.test/other")).toBe(false);
  expect(offices.has("https://a.test")).toBe(true);
  expect(offices.learn("https://b.test/")).toBe(true);
  expect(offices.learn("https://c.test/")).toBe(true);
  expect(offices.learn("https://d.test/")).toBe(true);
  // The cap counts learned origins only; the oldest one went.
  expect(offices.has("https://a.test")).toBe(false);
  expect(["b", "c", "d"].map((h) => offices.has(`https://${h}.test`))).toEqual([
    true,
    true,
    true,
  ]);
  expect(offices.learn("garbage")).toBe(false);

  // The seed is read again: a changed public origin applies without a restart,
  // and a seed is never dropped by the cap.
  seed.push("https://moved.test");
  for (const h of ["e", "f", "g", "h"]) offices.learn(`https://${h}.test/`);
  expect(offices.has("https://moved.test")).toBe(true);
  expect(offices.has("https://office.test")).toBe(true);
});

// Task f13e0bfb: an Isomux app's sign-in hops through its office's /auth/app.
// Only that exact path of a known office is the hop; the bridge tests own
// what the gate does with it.
test("the app sign-in hop is exactly /auth/app on a known office", () => {
  const offices = new Set(["https://office.test", "http://office.lan:4000"]);
  const cases: [url: string, hop: boolean][] = [
    ["https://office.test/auth/app", true],
    ["https://office.test/auth/app?app=verisys&r=%2F", true],
    ["HTTPS://Office.Test:443/auth/app#x", true],
    ["http://office.lan:4000/auth/app?app=a", true],
    // Near misses of the path.
    ["https://office.test/auth/app/", false],
    ["https://office.test/auth/apps", false],
    ["https://office.test/AUTH/app", false],
    ["https://office.test/auth/app%2f", false],
    ["https://office.test/auth/ap%70", false],
    ["https://office.test/auth/app;x", false],
    ["https://office.test/x/auth/app", false],
    ["https://office.test/auth", false],
    // The path on an origin that is not a known office.
    ["https://office.test:8443/auth/app", false],
    ["http://office.test/auth/app", false],
    ["https://verisys.office.test/auth/app", false],
    ["not a url", false],
    ["about:blank", false],
  ];
  for (const [url, hop] of cases)
    expect({ url, hop: officeAppSignIn(url, offices) }).toEqual({ url, hop });
});

// Task 13dd1400: Chrome keeps extensions off every page of its store hosts
// and their sub-domains (extension_urls::IsWebstoreDomain, a host match);
// the session tests own what browser control does with such a page.
test("a Chrome Web Store page is any http(s) page on a store host or its sub-domain", () => {
  const cases: [url: string, store: boolean][] = [
    ["https://chromewebstore.google.com/", true],
    [
      "https://chromewebstore.google.com/detail/x/abcdefghijklmnop?hl=en#y",
      true,
    ],
    ["https://chrome.google.com/webstore/devconsole", true],
    // Chrome matches the host, not the /webstore path.
    ["https://chrome.google.com/", true],
    ["https://chrome.google.com/intl/en/", true],
    ["https://sub.chromewebstore.google.com/", true],
    ["https://a.b.chrome.google.com/x", true],
    // The host after URL normalisation.
    ["HTTPS://ChromeWebStore.Google.COM/x", true],
    ["https://chromewebstore%2Egoogle.com/", true],
    ["https://chromewebstore.google.com./", true],
    ["http://chromewebstore.google.com/", true],
    ["https://chromewebstore.google.com:8443/", true],
    ["https://user:pw@chrome.google.com/webstore", true],
    // Lookalikes.
    ["https://chromewebstore.google.com../", false],
    ["https://chromewebstore.google.com.evil.example/", false],
    ["https://evilchromewebstore.google.com/", false],
    ["https://xchrome.google.com/webstore", false],
    ["https://google.com/", false],
    ["https://www.google.com/chrome/", false],
    ["https://chromewebstore.google.com@evil.example/", false],
    ["https://evil.example/?u=https://chromewebstore.google.com/", false],
    ["https://evil.example/chromewebstore.google.com/", false],
    // Not an http(s) page.
    ["ws://chromewebstore.google.com/", false],
    ["ftp://chrome.google.com/webstore", false],
    ["chrome://extensions", false],
    ["about:blank", false],
    ["not a url", false],
    ["", false],
  ];
  for (const [url, store] of cases)
    expect({ url, store: chromeStorePage(url) }).toEqual({ url, store });
});
