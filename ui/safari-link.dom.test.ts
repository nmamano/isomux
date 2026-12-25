// readSafariEnv (ui/safari-link.ts) against the user agents iOS sends.
//
// Pins: the iOS major version comes from "OS <N>_"; iPadOS, which reports a
// Mac, has no version (null) but still counts as iOS, so its Home Screen app
// gets the Safari rewrite; a Mac's "Mac OS X 10_15_7" is never read as iOS 10.
//
// outsideUrlForClick (tasks d4ccffb7 and 7800e38b): which clicks on a link
// leave the Home Screen app for the member's browser, and the address they
// take there. It reads the link's element, so it is tested here, in the DOM
// file.

import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { outsideUrlForClick, readSafariEnv } = await import("./safari-link.ts");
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
type Click = Parameters<typeof outsideUrlForClick>[0];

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

const outside = (el: EventTarget | null, over: Partial<Click> = {}) =>
  outsideUrlForClick({ ...plainClick(el), ...over }, HOME_SCREEN, OFFICE);

describe("outsideUrlForClick", () => {
  it("gives an outside chat link's address, path, query and fragment kept", () => {
    for (const href of [OUT, "http://parking.example:8080/a"])
      expect(outside(chatLink(href))).toBe(href);
  });

  it("decides from the link around the click target", () => {
    const inner = fragment(`<a href="${OUT}"><b><i data-t>book</i></b></a>`);
    expect(outside(inner)).toBe(OUT);
  });

  it("takes marked links and links to a new tab, and no other link outside chat text", () => {
    for (const attribute of [
      "data-chat-link",
      "data-ask-outside-link",
      'target="_blank"',
    ]) {
      const link = fragment(
        `<a data-t ${attribute} href="${OUT}">x</a>`,
        false,
      );
      expect([attribute, outside(link)]).toEqual([attribute, OUT]);
    }
    // A link that leaves in this window (a sign-in, a checkout): its return
    // needs the window's session.
    const sameWindow = fragment(`<a data-t href="${OUT}">x</a>`, false);
    expect(outside(sameWindow)).toBeNull();
  });

  // The lobby's star jar is a link inside the SVG scene. In a browser its
  // `href` property is an object, not the address.
  it("takes a link drawn in SVG", () => {
    const shape = fragment(
      `<svg><a href="${OUT}" target="_blank"><rect data-t /></a></svg>`,
      false,
    );
    expect(outside(shape)).toBe(OUT);
  });

  // An app's address can be on a host the office does not know as its own: the
  // short node name of a tailnet office, or the public address while the
  // member uses another one.
  it("leaves a link to an app in the window, on any host", () => {
    for (const href of ["http://box:21000/", "https://office.example/hello"]) {
      const link = fragment(
        `<a data-t data-app-link target="_blank" href="${href}">x</a>`,
        false,
      );
      expect([href, outside(link)]).toEqual([href, null]);
    }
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
      expect([href, outside(chatLink(href))]).toEqual([href, null]);
  });

  it("sends a host that only ends with the office's name to the browser", () => {
    // Not a child of the office: no dot before the office's name.
    const href = "https://notlocalhost/x";
    expect(outside(chatLink(href))).toBe(href);
  });

  it("leaves a link that is not a web address alone", () => {
    for (const href of ["mailto:someone@example.com", "tel:+15550100"])
      expect([href, outside(chatLink(href))]).toEqual([href, null]);
    expect(outside(fragment("<a data-t>anchor</a>"))).toBeNull();
  });

  it("acts only in the Home Screen app on iOS 17 or later", () => {
    const click = plainClick(chatLink(OUT));
    for (const env of [
      { ...HOME_SCREEN, standalone: false },
      { ...HOME_SCREEN, ios: false },
      { ...HOME_SCREEN, iosMajor: 16 },
    ])
      expect([env, outsideUrlForClick(click, env, OFFICE)]).toEqual([
        env,
        null,
      ]);
    // iPadOS reports a Mac and no version: it counts.
    expect(
      outsideUrlForClick(click, { ...HOME_SCREEN, iosMajor: null }, OFFICE),
    ).toBe(OUT);
  });

  it("keeps the default for a click with a modifier, another button, or one already taken", () => {
    const link = chatLink(OUT);
    expect(outside(link)).toBe(OUT);
    for (const over of [
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
      { button: 2 },
      { defaultPrevented: true },
    ])
      expect([over, outside(link, over)]).toEqual([over, null]);
    expect(outside(null)).toBeNull();
  });
});
