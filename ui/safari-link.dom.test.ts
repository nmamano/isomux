// readSafariEnv (ui/safari-link.ts) against the user agents iOS sends.
//
// Pins: the iOS major version comes from "OS <N>_"; iPadOS, which reports a
// Mac, has no version (null) but still counts as iOS, so its Home Screen app
// gets the Safari rewrite; a Mac's "Mac OS X 10_15_7" is never read as iOS 10.
//
// browserHrefForClick (task d4ccffb7): which clicks on a link send it from the
// Home Screen app to the member's browser. It reads the link's element, so it
// is tested here, in the DOM file.

import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { browserHrefForClick, readSafariEnv } = await import("./safari-link.ts");
const { asDevice, IPHONE_17, IPHONE_HOME_SCREEN } =
  await import("./test-support/ios-home-screen.ts");

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const IPHONE_16 = IPHONE_17.replace("OS 17_4", "OS 16_7");
const IPAD_MOBILE_18 =
  "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

for (const [label, device, env] of [
  [
    "iPhone Home Screen app",
    IPHONE_HOME_SCREEN,
    { ios: true, standalone: true, iosMajor: 17 },
  ],
  [
    "iPhone in Safari",
    { ...IPHONE_HOME_SCREEN, standalone: false },
    { ios: true, standalone: false, iosMajor: 17 },
  ],
  [
    "iPhone on iOS 16",
    { ...IPHONE_HOME_SCREEN, userAgent: IPHONE_16 },
    { ios: true, standalone: true, iosMajor: 16 },
  ],
  [
    "iPad with a mobile user agent",
    { ...IPHONE_HOME_SCREEN, userAgent: IPAD_MOBILE_18, platform: "iPad" },
    { ios: true, standalone: true, iosMajor: 18 },
  ],
  [
    "iPad reporting a Mac",
    {
      userAgent: MAC,
      platform: "MacIntel",
      maxTouchPoints: 5,
      standalone: true,
    },
    { ios: true, standalone: true, iosMajor: null },
  ],
  [
    "Mac",
    { userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0 },
    { ios: false, standalone: false, iosMajor: null },
  ],
] as const) {
  it(`reads the ${label}`, () => {
    const undo = asDevice(device);
    try {
      expect(readSafariEnv()).toEqual(env);
    } finally {
      undo();
    }
  });
}

// The DOM origin is http://localhost/ (ui/test-support/dom.ts), so a relative
// link is on the office's host.
const OFFICE = "localhost";
const HOME_SCREEN = { ios: true, standalone: true, iosMajor: 17 } as const;
type Click = Parameters<typeof browserHrefForClick>[0];

function plainClick(target: EventTarget | null): Click {
  return {
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    target,
  };
}

// A detached fragment; returns the element marked data-t. inChat wraps it in
// chat text (.md-content).
function fragment(html: string, inChat = true): Element {
  const host = document.createElement("div");
  if (inChat) host.className = "md-content";
  host.innerHTML = html;
  const el = host.querySelector("[data-t]");
  if (!el) throw new Error("fixture has no data-t element");
  return el;
}

const chatLink = (href: string) => fragment(`<a data-t href="${href}">x</a>`);

const OUT = "https://parking.example/book?day=3&x=%20#spot";

describe("browserHrefForClick", () => {
  it("sends an outside chat link to the chosen browser, path, query and fragment kept", () => {
    const link = chatLink(OUT);
    expect(
      browserHrefForClick(plainClick(link), HOME_SCREEN, "safari", OFFICE),
    ).toBe("x-safari-" + OUT);
    expect(
      browserHrefForClick(plainClick(link), HOME_SCREEN, "chrome", OFFICE),
    ).toBe("googlechromes://parking.example/book?day=3&x=%20#spot");
    const http = chatLink("http://parking.example:8080/a");
    expect(
      browserHrefForClick(plainClick(http), HOME_SCREEN, "safari", OFFICE),
    ).toBe("x-safari-http://parking.example:8080/a");
    expect(
      browserHrefForClick(plainClick(http), HOME_SCREEN, "chrome", OFFICE),
    ).toBe("googlechrome://parking.example:8080/a");
  });

  it("decides from the link around the click target", () => {
    const inner = fragment(`<a href="${OUT}"><b><i data-t>book</i></b></a>`);
    expect(
      browserHrefForClick(plainClick(inner), HOME_SCREEN, "safari", OFFICE),
    ).toBe("x-safari-" + OUT);
  });

  it("takes the links of chat text, the members chat and an ask's site button, and no other", () => {
    for (const marker of ["data-chat-link", "data-ask-outside-link"]) {
      const link = fragment(`<a data-t ${marker} href="${OUT}">x</a>`, false);
      expect([
        marker,
        browserHrefForClick(plainClick(link), HOME_SCREEN, "safari", OFFICE),
      ]).toEqual([marker, "x-safari-" + OUT]);
    }
    // A link in the rest of the office (Settings, a sign-in, a checkout):
    // its return needs the window's session.
    const elsewhere = fragment(`<a data-t href="${OUT}">x</a>`, false);
    expect(
      browserHrefForClick(plainClick(elsewhere), HOME_SCREEN, "safari", OFFICE),
    ).toBeNull();
  });

  it("keeps the office's own links and its apps' links in the window", () => {
    for (const href of [
      "/tasks/abc",
      "http://localhost/api/files/a/report.pdf",
      // A port-style app shares the office's hostname.
      "http://localhost:21000/",
      // An app host is a child of the office's host.
      "https://hello.localhost/",
      "https://HELLO.LOCALHOST/x",
    ])
      expect([
        href,
        browserHrefForClick(
          plainClick(chatLink(href)),
          HOME_SCREEN,
          "chrome",
          OFFICE,
        ),
      ]).toEqual([href, null]);
  });

  it("sends a host that only ends with the office's name to the browser", () => {
    // Not a child of the office: no dot before the office's name.
    const href = "https://notlocalhost/x";
    expect(
      browserHrefForClick(
        plainClick(chatLink(href)),
        HOME_SCREEN,
        "safari",
        OFFICE,
      ),
    ).toBe("x-safari-" + href);
  });

  it("leaves a link that is not a web address alone", () => {
    for (const href of ["mailto:someone@example.com", "tel:+15550100"])
      expect([
        href,
        browserHrefForClick(
          plainClick(chatLink(href)),
          HOME_SCREEN,
          "safari",
          OFFICE,
        ),
      ]).toEqual([href, null]);
    const noHref = fragment("<a data-t>anchor</a>");
    expect(
      browserHrefForClick(plainClick(noHref), HOME_SCREEN, "safari", OFFICE),
    ).toBeNull();
  });

  it("acts only in the Home Screen app on iOS 17 or later", () => {
    const link = chatLink(OUT);
    for (const env of [
      { ...HOME_SCREEN, standalone: false },
      { ...HOME_SCREEN, ios: false },
      { ...HOME_SCREEN, iosMajor: 16 },
    ])
      expect([
        env,
        browserHrefForClick(plainClick(link), env, "chrome", OFFICE),
      ]).toEqual([env, null]);
    // iPadOS reports a Mac and no version: it counts.
    expect(
      browserHrefForClick(
        plainClick(link),
        { ...HOME_SCREEN, iosMajor: null },
        "safari",
        OFFICE,
      ),
    ).toBe("x-safari-" + OUT);
  });

  it("keeps the default for a click with a modifier, another button, or one already taken", () => {
    const link = chatLink(OUT);
    expect(
      browserHrefForClick(plainClick(link), HOME_SCREEN, "safari", OFFICE),
    ).not.toBeNull();
    for (const key of ["ctrlKey", "metaKey", "shiftKey", "altKey"] as const)
      expect([
        key,
        browserHrefForClick(
          { ...plainClick(link), [key]: true },
          HOME_SCREEN,
          "safari",
          OFFICE,
        ),
      ]).toEqual([key, null]);
    for (const button of [1, 2])
      expect([
        button,
        browserHrefForClick(
          { ...plainClick(link), button },
          HOME_SCREEN,
          "safari",
          OFFICE,
        ),
      ]).toEqual([button, null]);
    expect(
      browserHrefForClick(
        { ...plainClick(link), defaultPrevented: true },
        HOME_SCREEN,
        "safari",
        OFFICE,
      ),
    ).toBeNull();
    expect(
      browserHrefForClick(plainClick(null), HOME_SCREEN, "safari", OFFICE),
    ).toBeNull();
  });
});
