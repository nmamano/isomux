// The address a person types or pastes on the phone app's first screen
// (mobile/web/address.ts, task 49e075ad). `url` opens in the app, so a sign-in
// link must arrive whole; `origin` is what the app shows, asks and stores.

import { expect, it } from "bun:test";
import { readOfficeAddress } from "./address.ts";

const OFFICE = "https://office.example.com";
// What "Open in the Isomux app" opens, with a link after it.
const CARRIES = "https://isomux.com/open#";
const FULL = `${OFFICE}/setup?from=mail&to=a%20b#key=AbC-1`;

for (const [label, input, origin, url] of [
  ["a bare host", "office.example.com", OFFICE, `${OFFICE}/`],
  [
    "a bare host and port",
    "office.example.com:8443",
    `${OFFICE}:8443`,
    `${OFFICE}:8443/`,
  ],
  [
    "an address with spaces around it",
    "  office.example.com ",
    OFFICE,
    `${OFFICE}/`,
  ],
  ["a sign-in link", `${OFFICE}/i/AbC-1`, OFFICE, `${OFFICE}/i/AbC-1`],
  // The same scheme rule for the origin and the link: a path must not get lost
  // with the scheme.
  [
    "a sign-in link without https",
    "office.example.com/i/AbC-1",
    OFFICE,
    `${OFFICE}/i/AbC-1`,
  ],
  [
    "a link with a query and a fragment",
    `${OFFICE}/setup?from=mail#key=AbC-1`,
    OFFICE,
    `${OFFICE}/setup?from=mail#key=AbC-1`,
  ],
  // A phone's keyboard writes the first letter large.
  [
    "large letters in the host",
    "Https://Office.Example.com/i/AbC-1",
    OFFICE,
    `${OFFICE}/i/AbC-1`,
  ],
  [
    "the link that isomux.com/open carries",
    CARRIES + encodeURIComponent(FULL),
    OFFICE,
    FULL,
  ],
  [
    "a carried link that a mail program decoded",
    `${CARRIES}${OFFICE}/i/AbC-1`,
    OFFICE,
    `${OFFICE}/i/AbC-1`,
  ],
  // Only our own address carries one.
  [
    "the same path of another host",
    `${OFFICE}/open#https://other.example.com/`,
    OFFICE,
    `${OFFICE}/open#https://other.example.com/`,
  ],
  [
    "another path of isomux.com",
    `https://isomux.com/opens#${OFFICE}/`,
    "https://isomux.com",
    `https://isomux.com/opens#${OFFICE}/`,
  ],
] as const) {
  it(`reads ${label}`, () => {
    const read = readOfficeAddress(input, { allowHttp: false });
    if (!read.ok) throw new Error(`refused: ${read.why}`);
    expect(read.origin).toBe(origin);
    expect(new URL(read.url).href).toBe(url);
  });
}

// An address without a scheme gets https in the test build too.
for (const allowHttp of [false, true]) {
  it(`gives a bare localhost https, allowHttp ${allowHttp}`, () => {
    const read = readOfficeAddress("localhost:4000", { allowHttp });
    expect(read).toMatchObject({ ok: true, origin: "https://localhost:4000" });
  });
}

it("takes http only in the test build", () => {
  const link = "http://localhost:4000/i/AbC-1";
  for (const input of [link, CARRIES + encodeURIComponent(link)])
    expect(readOfficeAddress(input, { allowHttp: false })).toEqual({
      ok: false,
      why: "needsHttps",
    });
  const read = readOfficeAddress(link, { allowHttp: true });
  if (!read.ok) throw new Error(`refused: ${read.why}`);
  expect(read.origin).toBe("http://localhost:4000");
  expect(new URL(read.url).href).toBe(link);
});

for (const [label, input] of [
  ["nothing", ""],
  ["only spaces", "   "],
  ["words", "my office"],
  ["an email address", "ana@example.com"],
  ["a script", "javascript:alert(1)"],
  ["another scheme", "ftp://office.example.com"],
  // A name before the host makes a stranger's host look like the office's.
  ["a name before the host", "https://office.example.com@example.net/"],
  // "invalid" comes before "needsHttps".
  ["a name before the host, on http", "http://ana@office.example.com"],
  ["a carried name before the host", `${CARRIES}${OFFICE}@example.net/`],
  ["isomux.com/open without a link", CARRIES],
  ["a carried text that nothing can decode", `${CARRIES}%zz`],
] as const) {
  it(`refuses ${label}`, () => {
    for (const allowHttp of [false, true])
      expect(readOfficeAddress(input, { allowHttp })).toEqual({
        ok: false,
        why: "invalid",
      });
  });
}
