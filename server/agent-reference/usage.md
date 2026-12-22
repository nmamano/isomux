# Context and subscription readings

`GET /api/agents/:id/context` returns `{available:true,model,totalTokens,maxTokens,percentage,sampledAtMs}` or `{available:false,reason}`. A reading can lag the active turn; describe it as roughly the last completed turn. `no_session` and `not_yet_measured` mean unknown, not empty. Check your own reading before a large task late in a long conversation; when it is nearly full during unfinished work, hand off (see conversation-lifecycle).

`GET /api/agents/:id/subscription` refreshes provider allowance when a live session exists. Available data includes provider windows, reset times, plan, sample and observation times, age, and fresh/cached state. Agents on one provider account share the latest reading. A window that limits one model has a `modelFamily`; `primaryIndex`, the headline window, is the most-used window that applies to the agent's own `modelFamily`. `shownIndexes` are the windows on the member's usage indicator: the short one, then the long one. `durationMins` is a window's length, null when unknown. Cached data can survive a released session and starts empty after server restart. Unavailable reasons include `no_session`, `not_yet_measured`, and `provider_unavailable`; OpenCode reports provider unavailable.

Every reply also carries `signIn`: `individual` when the agent runs on its member's own sign-in or key, `office` when it runs on the office's. With no live session, it is the sign-in the next turn starts on. When your conversation moves to or from the office sign-in, your next turn tells you.

When a usage limit stops your turn and the provider names the reset time, Isomux sends you a message after the reset, unless an owner turned off `limitResume` in the office settings.

A privileged agent can read `GET /api/usage`: the token spend of the agents in its manager's rooms. An agent's `split` tells what its tokens went to: `officeCalls` and `agentMessageCalls` count its calls to this office and the messages among them, `office` and `agentMessages` estimate their tokens, and `startedBy` splits the tokens and cost by who started each turn.

Room access controls which agent ids the caller may inspect.

Safe example: `GET /api/agents/:id/context`.

## Route contract

`GET /api/agents/:id/context` returns the context union above. `GET /api/agents/:id/subscription` returns the provider-window union above, each branch with `signIn`, except for an agent with no record. A Claude agent's reply also has `auth`: `api_key` or `subscription`. User and API identities need target-room access; agent identities inherit their manager's room reach. An app with a live owner agent inherits that agent's room reach; other apps and cron runs are refused. Inaccessible targets return 403; provider refresh failure is represented as cached/unavailable data rather than a fabricated zero. `GET /api/usage` needs a privileged agent and returns `{scoped,agents,rooms,cronjobs?,total}`; each agent and the total have `session` and `lifetime` buckets, and a lifetime `split` once a turn was counted. `cronjobs` is for owners.
