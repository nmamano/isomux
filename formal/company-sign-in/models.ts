// The tests of one model of this folder (its .test.ts calls testModel). Each
// configuration is searched to its end with every rule, each planted bug of
// bugs.ts must break its rule, and each state of REACHED must be possible.
import { describe, expect, it } from "bun:test";
import { BUGS } from "./bugs.ts";
import { CONFIGS } from "./configs.ts";
import { runSearch } from "./search.ts";

// On a free machine a search takes 1 to 4 s; the limit is for a busy one.
const LIMIT = 60_000;

// A rule says little when the state it speaks about never comes. An expression
// over the model's state, and the configuration where it must come true.
export const REACHED: Record<string, [config: string, when: string]> = {
  "Anna connects their account": [
    "connect",
    `last?.what === "connect" && last.member === "anna"`,
  ],
  "a new person becomes a member": ["newcomer", `last?.what === "make"`],
  "an address links a member": [
    "address",
    `last?.what === "email" && last.member === "m1"`,
  ],
  "an address links a member of the earlier provider": [
    "issuer",
    `last?.what === "email" && last.held !== null`,
  ],
  "a sign-in ends a refusal": ["address", `last?.out === true`],
  "an owner connects a refused member to a new person": [
    "address",
    `last?.what === "card" && last.out`,
  ],
  "an owner brings a removed member back from the card": [
    "removals",
    `last?.what === "restore" && last.held !== null`,
  ],
  "and connects the account that they lost before": [
    "removals",
    `last?.what === "restore" && last.held === null`,
  ],
  "a stop leaves a member whom the card connects": [
    "seats",
    `last?.what === "card" && last.member === "m2"`,
  ],
  "an owner connects a purged account to the member they added again": [
    "addedAgain",
    `last?.what === "card" && had.some(([id, account]) =>
      account === accountOf(last.person) && id !== last.member &&
      ![...members, ...removed].some((m) => m.id === id))`,
  ],
  "a purged person is an owner now, whom the card does not connect": [
    "addedAgain",
    `card !== null && purged.includes(accountOf(card.person)) &&
      memberOf(alikeOf(who(card)) ?? "")?.role === "owner"`,
  ],
  "two first sign-ins of one person wait": [
    "address",
    `seats.length === 2 && seats[0].person === seats[1].person`,
  ],
  "a good answer keeps Anna in on the second day": [
    "check",
    `ticks === 3 && !closed() && opens("session")`,
  ],
  "Anna signs in again after a saved refusal": [
    "writes",
    `ended.length > 0 && !fact.refused && opens("session")`,
  ],
  "a list chosen during a check pauses Anna at the next one": [
    "groupRules",
    `count.groupRules > 0 && count.checks === 2 && fact.refused`,
  ],
  // The limit that README.md names.
  "a restart before a refusal is saved lets Anna in": [
    "writes",
    `count.lostRefusals > 0 && !person.active && opens("session")`,
  ],
  "a refusal without its record is a hold after a restart": [
    "writes",
    `mustStayOut && !fact.refused && !mem.record!.refused && standing() === "hold"`,
  ],
  "a guest who was refused before keeps their links": [
    "onlyCompany",
    `fact.covered && rules.onlyCompany && opens("sign-in-link")`,
  ],
  "the second switch waits for a member": [
    "onlyCompany",
    `shutsOut() && !rules.onlyCompany`,
  ],
  "the admin socket gets in while the records are damaged": [
    "damage",
    `unreadable && adminIn`,
  ],
  "a group takes the owner role away": [
    "groups",
    `last?.before === "owner" && roles[last.id] === "member"`,
  ],
  "the last owner stays an owner": ["lastOwner", "told"],
  "an owner stays because the other one has no way in": [
    "lastOwner",
    `told && last !== null && roles[others[last.id]] === "owner" && standing(others[last.id]) === "open"`,
  ],
};

export function testModel(model: string) {
  const isOurs = (config: string) => CONFIGS[config].model === model;
  describe(model, () => {
    // And reaches each state of REACHED that names this configuration.
    for (const config of Object.keys(CONFIGS).filter(isOurs))
      it(
        `keeps every rule: ${config}`,
        async () => {
          const { off, atLeast, ...search } = CONFIGS[config];
          // "Never X", for each state X that must be possible here.
          const reached = Object.entries(REACHED).filter(
            ([, [where]]) => where === config,
          );
          const never = (i: number) => `never${i}`;
          const { states, complete, broken, taken } = await runSearch({
            ...search,
            extra: Object.fromEntries(
              reached.map(([, [, when]], i) => [never(i), `!(${when})`]),
            ),
          });
          const missed = reached.filter((_, i) => !broken[never(i)]);
          expect(missed.map(([name]) => name)).toEqual([]);
          reached.forEach((_, i) => delete broken[never(i)]);
          expect(broken).toEqual({});
          expect(complete).toBe(true);
          // Fewer states: a step lost its effect, and the rules say less.
          expect(states).toBeGreaterThanOrEqual(atLeast);
          const idle = Object.keys(taken).filter((step) => taken[step] === 0);
          expect(idle.sort()).toEqual([...off].sort());
        },
        LIMIT,
      );
    for (const [name, bug] of Object.entries(BUGS))
      if (isOurs(bug.config))
        it(
          `finds the planted bug ${name}`,
          async () => {
            const {
              off: _off,
              atLeast: _atLeast,
              ...search
            } = CONFIGS[bug.config];
            const { broken } = await runSearch({
              ...search,
              edits: { rules: bug.rules, model: bug.model },
              rules: [bug.breaks],
              first: true,
            });
            expect(Object.keys(broken)).toEqual([bug.breaks]);
          },
          LIMIT,
        );
  });
}
