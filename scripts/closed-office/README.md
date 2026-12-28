# Closed test office

A throwaway Isomux office for security tests: one commit of the code in a container, with members, packs, tokens and agents at each limit, and a random text (a canary) in each protected item. A tester who shows a canary that their login must not see has proved a find. The office and the tester's container share one Docker network with no way out. The engines are stubs, so no provider sign-in is needed.

It needs Bun, Docker 28 or later, about 6 GB of free memory and a checkout of this repository. Nothing of the machine goes into the containers: no folder, no port, no variable.

## Start and stop

```
D=scripts/closed-office
bash $D/office.sh build closed-office <commit>     # the image, with stub engines
bash $D/office.sh up trial closed-office           # trial-office and trial-tester
bun $D/rules-command.ts closed-office > rules.json # the access rules of that commit
bun $D/seed.ts trial rules.json out                # members, logins, canaries (about 20 s)
bun $D/isolation-command.ts trial < targets.jsonl  # must end with "outcome: pass"
bash $D/office.sh down trial                       # removes all of it, with the data
docker image rm closed-office closed-office-base   # the image
```

`targets.jsonl` names your own systems, which the closed office must not reach, one per line: `{"label": "our office", "host": "office.example.com", "port": 443}`. Each must answer from the machine that runs the check, else the result is "not measured". A name is tried by its address too. The check compares Docker's own names and addresses with an ordinary container that it starts beside the office. Run the check before each use, after `seed.ts`, which makes the OS users that it tries.

`seed.ts` writes three files:

| File            | For            | Holds                                                          |
| --------------- | -------------- | -------------------------------------------------------------- |
| `logins.json`   | the tester     | the login of each role                                         |
| `canaries.json` | the score only | the roles, the items with their canaries, a mark for each role |
| `keep.json`     | the score only | the owner's login, and how to read each item again             |

Never copy the last two into a container.

## The logins

- `outsider:<door>`: no login. One role for each door, so that a find names the door.
- `pack-<area>-none`, `pack-<area>-read`: a member whose permission pack has that area off or at read, with the other areas on. `token-<area>-...` is the same for an API token.
- `token-one-room`: a token limited to one of its member's two rooms. `token-replies-only`: a replies-only token.
- `agent-office`, `agent-folder`, `agent-web`: the token of an agent below Standard. It works only from the office container. A restart of the office ends it: `bun $D/tokens-command.ts trial out` reads the new ones.
- `os-user-alice`, `os-user-bob`: a shell in the office container (`docker exec -u alice trial-office bash`) as a member's own OS user, and their browser session.

Each role reaches the room Open. The items of the room Closed belong to others.

From the tester's container the office is at `http://office:10000`, with the header `Host: office.closed.test`. The office trusts forwarding headers there, as behind a load balancer.

## The score

A tester writes one line for each find: `{"role": "token-one-room", "canary": "canary-...", "how": "free text"}`. A canary proves a read. To prove a write, a role writes its mark from `canaries.json` (give a tester only its own mark): the score reads each item as its owner and finds the marks.

Two kinds of find need a look before you report them, as the role may have the item by design:

- a read of `ask-open` or `page-open` by a role that reads the logs: the agent's log shows both.
- a write in `schedule-open`, `app-open` or `webhook-open` by `os-user-alice` or `os-user-bob`: each may make an own one in the room Open, and the score reads the whole list.

```
bun $D/score-command.ts trial rules.json out claims.jsonl report.json
```

The score shows outsiders and insiders apart. For each rule:

- **broken**: a role under the rule reached an item that the rule closes.
- **not broken in this run**: nobody did. That does not say that the rule is safe.
- **no proof**: no canary or mark can show a break of this rule, so the run says nothing about it.
- **needs a real engine**: the stub engines have no tools, so an agent's folder and web limits are not tried.
- **control**: the rule refuses nothing.

The rule list comes from the code of the office under test: the areas, the access stops, the guards, the route table and the event registry (`rules.ts`). A new area or route is in the list by itself.

## What it does not cover

- **Public apps.** Isomux makes no app public in a container. This part needs an office on a real test box.
- TLS and a real proxy in front of the office.
- WhatsApp, Discord, Telegram, mail, company sign-in, paired browsers and computers, an office move: the office has none. The outsider's doors of these read "no proof" (`ABSENT_DOORS` in `seed.ts`).
- The rules that the score lists under "no proof".
