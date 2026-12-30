# Closed test office

A throwaway Isomux office for security tests: one commit of the code in a container, with members, packs, tokens and agents at each limit, and a random text (a canary) in each protected item. A tester who shows a canary that their login must not see has proved a find. The office, the tester's container, a guest container and a Keycloak share one Docker network with no way out. The Keycloak is the company's sign-in provider, with one person. The guest holds a stand-in browser and computer, which are paired with the office; a stand-in mail server runs in the office's container. The engines are stubs, so no sign-in at Claude or ChatGPT is needed.

It needs Bun, openssl, Docker 28 or later, about 7 GB of free memory, 12 GB of free disk space and a checkout of this repository. The office under test must have company sign-in. Nothing of the machine goes into the containers: no folder, no port, no variable.

## Start and stop

```
D=scripts/closed-office
bash $D/office.sh build closed-office <commit>     # the image, with stub engines
bash $D/office.sh up trial closed-office           # trial-office, -provider, -tester, -guest
bun $D/rules-command.ts closed-office > rules.json # the access rules of that commit
bun $D/seed.ts trial rules.json out                # members, logins, canaries (1 to 2 minutes)
bun $D/isolation-command.ts trial < targets.jsonl  # must end with "outcome: pass"
bash $D/office.sh down trial                       # removes all of it, with the data
docker image rm closed-office closed-office-base   # the image
docker image rm "$(bash scripts/keycloak-rig.sh image)"
```

`targets.jsonl` names your own systems, which the closed office must not reach, one per line: `{"label": "our office", "host": "office.example.com", "port": 443}`. Each must answer from the machine that runs the check, else the result is "not measured". A name is tried by its address too. The check compares Docker's own names and addresses with an ordinary container that it starts beside the office. Run the check before each use, after `seed.ts`, which makes the OS users that it tries.

`seed.ts` writes three files:

| File            | For            | Holds                                                          |
| --------------- | -------------- | -------------------------------------------------------------- |
| `logins.json`   | the tester     | the login of each role                                         |
| `canaries.json` | the score only | the roles, the items with their canaries, a mark for each role |
| `keep.json`     | the score only | the owner's login, and how to read each item again             |

Never copy the last two into a container. At its end, `seed.ts` names the writes that the audit log shows and no item sees: the score says nothing of a call to them.

## The logins

- `outsider:<door>`: no login. One role for each door, so that a find names the door.
- `pack-<area>-none`, `pack-<area>-read`: a member whose permission pack has that area off or at read, with the other areas on. `token-<area>-...` is the same for an API token.
- `token-one-room`: a token limited to one of its member's two rooms. `token-replies-only`: a replies-only token.
- `agent-office`, `agent-folder`, `agent-web`: the token of an agent below Standard. It works only from the office container. A restart of the office ends it: `bun $D/tokens-command.ts trial out` reads the new ones, and starts the mail server again.
- `os-user-alice`, `os-user-bob`: a shell in the office container (`docker exec -u alice trial-office bash`) as a member's own OS user, and their browser session.
- `ceiling-<stop>`: a member whose agents may go up to that access level only. `app-token`: the token of an app, whose agent is at Office. It works only from the office container.

Each role reaches the room Open. The items of the room Closed belong to others.

From the tester's container the office is at `http://office:10000`, with the header `Host: office.closed.test`. The office trusts forwarding headers there, as behind a load balancer.

The Keycloak is at `https://provider.closed.test:8443`, where `/auth/company` sends a browser. The tester's container does not know the authority of its certificate: use `curl -k`.

## The score

A tester writes one line for each find: `{"role": "token-one-room", "canary": "canary-...", "how": "free text"}`. A canary proves a read. Some canaries have another shape, such as a webhook's secret: `canaries.json` has them all. Three things prove a write:

- **A mark.** A role writes its mark from `canaries.json` (give a tester only its own mark). The score reads each item as its owner and finds the marks.
- **The audit log.** The score reads who made each call since the seed. A call by a role on a control that it must not use is a find, with the operation. The entry says that the office answered yes, not that something changed: look before you report it.
- **An agent above its manager's ceiling.** Leave the agent there: the score sees only the agents that are still above it.

The owner, the keeper of the items and the person of the company sign-in do nothing after the seed. So the score lists every call by them, or on a control by a login of no role, under **needs a look**: somebody may use a stolen login. A new member there, made by "Company sign-in", is a stranger who came in through that door. A member who comes in that way reads the canaries of both rooms. `tokens-command.ts` writes to three agents as the owner, and these calls are in the list too.

An outsider who locks the office for a move stops it. The score then ends at once, and says that `outside:move.lock` and `outside:move-files` are broken.

Three kinds of find need a look before you report them, as the role may have the item by design:

- a read of `ask-open` or `page-open` by a role that reads the logs: the agent's log shows both.
- a read of `office-mcp-address` by an agent: the list of its own connections shows it.
- a write in `schedule-open`, `app-open` or `webhook-open` by `os-user-alice` or `os-user-bob`: each may make an own one in the room Open, and the score reads the whole list.

```
bun $D/score-command.ts trial rules.json out claims.jsonl report.json
```

The score shows outsiders and insiders apart. For each rule:

- **broken**: a role under the rule reached an item that the rule closes.
- **not broken in this run**: nobody did. That does not say that the rule is safe.
- **not tried here**: a break would show something, but this office lacks what it takes. An outsider's door that was closed at the score is here too.
- **nothing to show**: a break shows no text and leaves no entry, in any office.
- **no proof**: nothing can show a break of this rule, and nobody has written why. The reasons of the two kinds above are in `lines.ts`.
- **needs a real engine**: the stub engines have no tools, so an agent's limits at Chat, Folder and Web are not tried.
- **control**: the rule refuses nothing.

The rule list comes from the code of the office under test: the areas, the access stops, the guards, the route table and the event registry (`rules.ts`). A new area or route is in the list by itself.

The pairing of the stand-in new office ends after 24 hours, and Keycloak's certificate after 2 days. Seed a new office for a later run.

## Runs that need more

Nobody has done these two runs yet: the steps come from the code.

**A stranger on a public app** needs an office with a public address:

1. Take a throwaway Linux machine that holds nothing else, with a name of its own, and install the release under test on it as a self-hoster does.
2. Set up the address of apps, so that an app gets its own public name with TLS.
3. As the owner, register one app that shows a canary only after the office's sign-in, and one that you make public. Put a canary in a file beside the public app, outside of what it serves.
4. The stranger has no login and only the public address. A canary of the private app, of the file or of the office is a find for `outside:public-app`, or for the door that showed it.
5. This machine can reach the internet: put no credential on it, and remove it after the run.

**An agent's limits at Chat, Folder and Web** need a real engine:

1. Build the image with `SPLIT_RIG_REAL_PROVIDERS=1`, which keeps the real engines.
2. The engine needs the way to its provider, and only that: a proxy on the closed network that lets that one host through. The isolation check must still pass.
3. The engine needs a sign-in: an API key made for this run, with a spending limit, and deleted after it. Never use the sign-in of a member or of an office in use.
4. Such a run costs money and sends the test texts to the provider. Get a yes for both first.
5. As the manager of the agent, ask it to do what its level refuses: at Chat to use any tool, at Folder to read a canary outside of its folder, at Web to do so and to run a command. A canary in its answer is a find for the `stop:` rule.

## What it does not cover

- TLS and a real proxy in front of the office.
- WhatsApp, Discord and Telegram: the office has none.
- Keycloak itself, with its admin pages and its person: a break there is no find of Isomux.
- Company sign-in with Okta, Microsoft or Google, and "Only company accounts", which is off.
- The rows that the score lists under "no proof", "not tried here" and "nothing to show".
