# The company sign-in models

Company sign-in lets members sign in with their company account (OpenID Connect; `internal-docs/company-sign-in-design.md`). Its decisions are pure functions in `server/company-sign-in/rules.ts`, and the server and these models call the same ones. So the models hold no copy of a decision: what they add is the order of the steps, the provider, the disk, and an attacker.

Each model is a TypeScript file with a state, steps and rules. `search.ts` runs every order of the steps, breadth first, from the first state to the last, and calls each rule on each state. No step limit cuts a search short: the constants of a configuration bound it, and the search visits all that is left.

| Model             | What moves                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callback.tla.ts` | Two browsers and the way back from the provider. The attacker has an account at the same provider, opens any address in both browsers, and knows what their own browser saw. Restarts, sign-outs, changed settings, and an exchange that waits.            |
| `people.tla.ts`   | Who a person is: sign-ins, sign-ins that wait for a seat, the owners' card, connect, disconnect, revoke, the mark, delete, restore, the end of the 30 days, an address that IT gives to another person, a new issuer.                                      |
| `check.tla.ts`    | One member, the 15-minute check and the pause. Each write, each answer and each restart is a step of its own, and a write can fail. Time, the switch, a new client, owners' actions, the admin socket, requests that wait, damaged records, an old backup. |
| `groups.tla.ts`   | Two members, the allowed groups and the owners group, changes of both, the "too many groups" marker, and roles changed by hand.                                                                                                                            |

## Run it

```
formal/company-sign-in/check.sh              # everything, with TLC: about 8 minutes, needs java 11
bun test ./formal/company-sign-in/people.test.ts   # one model
```

CI runs the TypeScript models on each merge, in one file for each model. They need only bun. The nightly runs everything.

- **Rules.** Each configuration of `configs.ts` is searched to its end, and every rule holds in every state. A configuration also names the steps that never run in it, and a floor for its number of states, so a step that stops working is seen.
- **Planted bugs.** `bugs.ts` takes one check out of `rules.ts`, or changes one step, and names the rule that must break.
- **Reached states.** `models.ts` lists states that must be possible, so a rule does not hold only because its case never comes.
- `server/company-sign-in/rules.test.ts` tests the few checks that no model reaches.

## The same models in TLA+

`tla/` holds the four models again in TLA+, with the same names of steps and rules, and TLC checks them. TLC is not our program, so this also tests `search.ts`: both must find the same number of states in each configuration (`tla/check.sh` holds the numbers; in `people`, two states that differ only in the order of a list or of keys count as one). The planted bugs and the reached states run there too.

`tla/Rules.tla` is a copy of `rules.ts` by hand, so a change of `rules.ts`, of a model, of `configs.ts` or of `bugs.ts` needs the same change there. `tla/conformance.test.ts` runs in CI and compares the names, the constants and the tables, not the logic. The nightly compares the logic, by the numbers of states.

```
formal/company-sign-in/tla/check.sh           # all of it, needs java 11
formal/company-sign-in/tla/check.sh address   # one configuration, with its bugs
```

The TypeScript files are written so that [tla-ts](https://github.com/aidenybai/tla-ts) can read them too.

## What it checks

`search.ts` and TLC try every order of the steps within the bounds below, and find no state that breaks one of these rules. They check the rules of `rules.ts`, not the code around them.

- **The callback.** An account comes into a browser only where its own person was at the provider. A sign-in opens only the member who holds the account. No session gives way to another member's without a question. Connect and Test end in the session that started them, and Connect never replaces an account. Nothing counts from a provider that the office no longer uses, nor after the 10 minutes.
- **The person.** An address links a member only when it is theirs, and never an owner, a refused member, or a member with an account or the mark. An account has one holder, and an address one member. The owners' card connects an account to no owner, no connected member and no removed one. The office makes no second person with a name that is taken. Whom an owner removed comes back only by an owner.
- **The pause.** A refused member has no way in, until they sign in at the provider or get the mark: a disconnect, a revoke, a new issuer, the switch, a delete and a restore end no refusal. A person who left has no way in after a day, whatever fails: while company sign-in is on, for a member without the mark, and not for a session that began at the admin socket. Nobody is kept out for nothing, unless an answer or a write was lost. A session that a refusal or a revoke ended never works again. A request that was allowed before the pause makes nothing after it.
- **The way back.** A link of the admin socket always gets a person in, also while the records are damaged; then nobody else gets in.
- **Groups.** The allowed groups alone decide who is in. With an owners group, it alone decides who is an owner, but the last owner who may come in stays one, and the owners hear of it.

## Assumptions

- The provider's session in a person's browser is that person's. An attacker who signs a browser in at the provider as themselves gets the office of that browser signed in as them.
- The library checks the signature, the nonce, PKCE and the issuer. The cookie's seal holds.
- A person reads the page before they click Connect: it names the account and the member of the session.
- Every route and timer asks `mayUse` at each use, and again in the step that writes a new way in. The models check what the answer is; the tests of the server check that it is asked.
- The writes come in the order that the first comment of `rules.ts` gives, with no `await` between them. A call to the provider ends within seconds, by a timeout, and a member has one refresh at a time.

## Known limits

- The write of a refusal by the groups fails, and the office restarts before it tries again: the person is in until the first check. When the provider refused the token itself, the token goes first, so it takes two failed writes. An answer to a sign-in that the provider gave just before a refusal, and that arrives after it, also lets the person in until the first check.
- The write of the ended sessions fails, the person signs in again, and the office restarts before the next try: the old sessions work too.
- After a new issuer the office knows no removed person, and an address that moved before the change links the new holder. The page that changes the issuer says to remove first the people who left.
- A removed member who never had a company account can come back as a new, empty member, under another name.

## Bounds

One pending call to the provider at a time in `callback` and `check`. `check` has one member. Up to 3 flows and 3 codes in `callback`; 4 members and 5 steps in `people`; 3 ticks of 12 hours, 2 checks, 1 failed write and 1 restart in `check`. The provider answers a check with what it knows when the check is sent.

## Findings

The models came before the code. They found seven faults in the first version of the rules, all fixed there:

- A session of a member without an account gave way to a new member's, at a link that a foreign page can open.
- An owner who connected an account to a refused member and took it back ended the refusal.
- Two members could get one address.
- A disconnect or the mark before a removal let the person come back by themselves.
- A first sign-in did not see the names of removed members.
- An admin socket link was refused for a refused member.
- A restart between the write of a refusal and of the ended sessions, then a new sign-in, opened the old sessions.
