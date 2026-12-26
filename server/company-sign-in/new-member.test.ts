// The name of a member whom the first company sign-in makes (task ab6183d8,
// part 3). The person never typed it here, so the office makes a name that it
// allows out of what the provider sends, or none. Who gets one is in
// test-support/company-sign-in-new-member.test.ts.

import { expect, it } from "bun:test";
import { isValidMemberName } from "../users.ts";
import { memberNameOf } from "./new-member.ts";

const nameOf = (name: string | null, email: string | null = null) =>
  memberNameOf({
    issuer: "https://acme.okta.com",
    accountId: "anna",
    name,
    email,
    emailVerified: false,
    groups: [],
  });

it.each<[string, string, string]>([
  ["stays as it is", "Anna Kim", "Anna Kim"],
  ["of another script stays", "李雷", "李雷"],
  ["loses spaces that are too many", "  Anna \u00a0  Kim ", "Anna Kim"],
  ["keeps its apostrophe", "Séan O\u2019Brien", "Séan O'Brien"],
  ["has one form for one letter", "Se\u0301an", "S\u00e9an"],
  ["loses what a name does not allow", "Kim, Anna (HR)", "Kim Anna HR"],
  ["loses what is not seen", "Anna\u0000\n\u202eKim\u200b", "Anna Kim"],
  ["is cut", "a".repeat(70), "a".repeat(64)],
  ["ends with no space after the cut", `${"a".repeat(63)} b`, "a".repeat(63)],
  // Each of these letters is two units long.
  ["is cut between two letters", `${"a".repeat(63)}𠮷`, "a".repeat(63)],
])("a name that %s", (_what, name, want) => {
  expect(nameOf(name, "other@acme.example")).toBe(want);
  expect(isValidMemberName(want)).toBe(true);
});

it.each<[string, string | null, string | null, string | null]>([
  ["the provider sends none", null, "a.kim+hr@acme.example", "a.kim hr"],
  ["it has no letter", "🙂 - .", "anna.kim@acme.example", "anna.kim"],
  // Without its vowel signs it would be another name.
  ["its script needs marks", "अनिता", "anita@acme.example", "anita"],
  ["the address has no letter too", "🙂", "+--+@acme.example", null],
  ["there is no address", "अनिता", null, null],
  ["there is nothing", null, null, null],
])("without a name that works, the address gives it: %s", (...row) => {
  const [, name, email, want] = row;
  expect(nameOf(name, email)).toBe(want);
});
