// What Capacitor's native HTTP gives for the office card, as each phone gives
// it (9.2.1, task 49e075ad): a JSON body arrives parsed, header names are
// lowercase on iOS and as the server sent them on Android. Both must lead to
// the judgement that an office's own server makes (shared/office-answer.ts).

import { expect, it } from "bun:test";
import type { OfficeCard } from "../../shared/floors.ts";
import { readOfficeAnswer } from "../../shared/office-answer.ts";
import { toOfficeAnswer, type HttpResult } from "./native.ts";

const lowercase = (headers: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
const JSON_TYPE = { "Content-Type": "application/json; charset=utf-8" };
const HTML_TYPE = { "Content-Type": "text/html; charset=utf-8" };

for (const [label, result, answer] of [
  [
    "an office's card",
    { status: 200, headers: JSON_TYPE, data: { isomux: 1, name: "Ana's" } },
    { isomux: 1, name: "Ana's" },
  ],
  [
    "a card without a name",
    { status: 200, headers: JSON_TYPE, data: { isomux: 1, name: null } },
    { isomux: 1, name: null },
  ],
  [
    "an office from before the card",
    { status: 401, headers: JSON_TYPE, data: { error: "unauthenticated" } },
    "outdated",
  ],
  // Only the header's name tells a locked office apart.
  [
    "a locked office",
    {
      status: 503,
      headers: { ...HTML_TYPE, "X-Isomux-Locked": "1" },
      data: "<!doctype html><p>Locked</p>",
    },
    "locked",
  ],
  [
    "a proxy whose office is down",
    { status: 503, headers: HTML_TYPE, data: "<!doctype html><p>Down</p>" },
    null,
  ],
  [
    "a website",
    { status: 200, headers: HTML_TYPE, data: "<!doctype html><p>Hello</p>" },
    null,
  ],
  [
    "another service's JSON",
    { status: 200, headers: JSON_TYPE, data: { name: "Ana's" } },
    null,
  ],
  ["JSON's null", { status: 200, headers: JSON_TYPE, data: null }, null],
  ["a redirect with no body", { status: 302, headers: {}, data: "" }, null],
] satisfies [string, HttpResult, OfficeCard | "outdated" | "locked" | null][]) {
  it(`reads ${label} on both phones`, () => {
    const android = readOfficeAnswer(toOfficeAnswer(result));
    const ios = readOfficeAnswer(
      toOfficeAnswer({ ...result, headers: lowercase(result.headers) }),
    );
    expect({ android, ios }).toEqual({ android: answer, ios: answer });
  });
}
