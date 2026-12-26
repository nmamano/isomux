// The checks of rules.ts that no model in formal/company-sign-in reaches. The
// others are there: bugs.ts takes each one out and sees its rule break.
import { describe, expect, it } from "bun:test";
import {
  afterRefusal,
  afterSignIn,
  decideConnect,
  decideNewcomer,
  mayCheck,
  settleCallback,
  settleCheck,
  standingOf,
  type CompanyRules,
  type Entry,
  type Who,
} from "./rules.ts";

const rules: CompanyRules = {
  on: true,
  onlyCompany: false,
  issuer: "idp",
  clientKey: "c1",
  groupsKey: "g1",
  allowedGroups: ["users"],
  ownersGroup: null,
  autoMembers: true,
};
const record = afterSignIn({
  record: undefined,
  account: "acc-anna",
  issuer: "idp",
  now: 0,
});
const stored = { token: "t1", account: "acc-anna", clientKey: "c1" };
const anna: Who = { kind: "member", id: "anna", by: "account" };
const allowed: Entry = { ok: true, inOwnersGroup: false };

describe("a sign-in with a connected account", () => {
  const signIn = (entry: Entry) =>
    settleCallback({
      purpose: { kind: "sign-in" },
      usedProviderHash: "h",
      providerHash: "h",
      entry,
      who: anna,
      sessionMember: "anna",
    });
  it("counts as a check: the groups can refuse the member", () => {
    expect(signIn(allowed)).toEqual({ do: "sign-in", member: "anna" });
    expect(signIn({ ok: false, reason: "not_in_group" })).toEqual({
      do: "refuse",
      member: "anna",
    });
  });
  it("refuses nobody for too many groups", () => {
    expect(signIn({ ok: false, reason: "too_many_groups" })).toEqual({
      do: "not_allowed",
    });
  });
});

describe("Connect", () => {
  const connect = (entry: Entry, who: Who) =>
    decideConnect({
      account: "acc-anna",
      issuer: "idp",
      entry,
      usedProviderHash: "h",
      providerHash: "h",
      who,
      sessionMember: "anna",
      record: undefined,
    });
  it("connects an account that may enter and that nobody has", () => {
    expect(connect(allowed, { kind: "new" })).toEqual({ ok: true });
  });
  it("connects no account that the groups keep out", () => {
    expect(
      connect({ ok: false, reason: "not_in_group" }, { kind: "new" }),
    ).toEqual({ ok: false, reason: "not_allowed" });
  });
  it("connects no account of a removed member", () => {
    expect(
      connect(allowed, { kind: "removed", id: null, alike: null }),
    ).toEqual({
      ok: false,
      reason: "account_removed",
    });
  });
});

it("makes no member when company sign-in went off meanwhile", () => {
  const newcomer = (on: boolean) =>
    decideNewcomer({ who: { kind: "new" }, rules: { ...rules, on } });
  expect(newcomer(true)).toBe("make");
  expect(newcomer(false)).toBe("ask-owners");
});

it("ends no refusal with a good answer that comes late", () => {
  const answer = (refused: boolean) =>
    settleCheck({
      answer: { kind: "groups", groups: ["users"], groupsKey: "g1" },
      sent: stored,
      stored,
      record: refused ? afterRefusal(record) : record,
      rules,
    }).do;
  expect(answer(false)).toBe("good");
  expect(answer(true)).toBe("nothing");
});

it("checks only a member whom an answer can change", () => {
  const check = (change: Partial<Parameters<typeof mayCheck>[0]>) =>
    mayCheck({ record, stored, rules, ...change });
  expect({
    connected: check({}),
    off: check({ rules: { ...rules, on: false } }),
    noAccount: check({ record: undefined }),
    refused: check({ record: afterRefusal(record) }),
    noToken: check({ stored: null }),
    earlierClient: check({ stored: { ...stored, clientKey: "c0" } }),
  }).toEqual({
    connected: true,
    off: false,
    noAccount: false,
    refused: false,
    noToken: false,
    earlierClient: false,
  });
});

// A sign-in saves the token first. When the record's write then fails, the
// member keeps the old account beside a token of, maybe, another person.
it("takes a token of another account as none", () => {
  const use = (account: string) => {
    const token = { ...stored, account };
    return {
      standing: standingOf({
        record,
        stored: token,
        rules,
        unreadable: false,
        now: 1,
      }),
      asks: mayCheck({ record, stored: token, rules }),
      answer: settleCheck({
        answer: { kind: "refused" },
        sent: token,
        stored: token,
        record,
        rules,
      }).do,
    };
  };
  expect(use("acc-anna")).toEqual({
    standing: "open",
    asks: true,
    answer: "refuse",
  });
  expect(use("acc-nora")).toEqual({
    standing: "hold",
    asks: false,
    answer: "nothing",
  });
});
