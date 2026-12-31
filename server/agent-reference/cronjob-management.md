# Schedule management

A schedule runs a prompt in a fresh session, sends it to an agent as a message, or runs a command (below), daily, weekly, monthly, at an interval, or only on demand (schedule `{type:"none"}`: Run now and webhooks start it). A schedule runs with nobody present, so only an agent that acts without approvals can make one: a Claude or OpenCode agent in `bypassPermissions`, or a Codex agent in `never`. Any other agent asks the member to create the schedule on the Schedules tab of the Automations page. A privileged agent can make one in any mode, and can change, delete or run its manager's schedules. An ordinary agent can see, change, delete or run only the schedules it made.

A schedule that an ordinary agent makes cannot have more access than the agent:

- Mode: a Claude or OpenCode schedule always runs with `bypassPermissions`, so the agent needs `bypassPermissions`. A Codex schedule runs with no approvals in its sandbox, so a Codex agent needs `never` and the same sandbox or a wider one.
- Folder: `cwd` is the agent's working folder or a folder inside it.
- Room: the agent's room, or no room.

A request for more returns 403 `schedule_exceeds_agent` with the reason. Isomux checks the mode and the folder again at each change and run that the agent asks for, and at each run start, with the agent's current settings, or with its settings when it was killed. A run start that is not in the limits makes a failed run with the reason. Turning the schedule off (`{enabled:false}`) and deleting it are always allowed.

A schedule belongs to a room, whose members see it with its runs and transcripts. A job with no room is the maker's and owners' only.

Create with `POST /api/cronjobs` and `{name,schedule,prompt,cwd,modelFamily,effort,permissionMode,roomId?}`. Without `roomId` the job takes your room; `roomId:""` means no room. Run now with `POST /api/cronjobs/:id/runs`, which returns `{runId}`. Change with `PATCH /api/cronjobs/:id` (for example `{enabled:false}`); delete with `DELETE /api/cronjobs/:id`. Read jobs, run lists, and run transcripts with the GET routes below.

`schedule` is `{type:"daily",hour,minute}`, `{type:"weekly",weekday,hour,minute}` (weekday 0 is Sunday), `{type:"monthly",day,hour,minute}` (day 1 to 31; in a shorter month, a later day runs on the month's last day), `{type:"interval",minutes}` (at least 5) or `{type:"none"}`. A daily, weekly or monthly schedule runs in its `timeZone` (an IANA name). A create, or an edit that changes the time, without one takes your time zone (`TZ`); an edit that keeps the time keeps the schedule's zone.

To message an agent instead of running a session, add `target:{kind:"agent",agentId}`. Each run sends the prompt to that agent, which gets it as a message from the schedule, with its own context and memory. Such a job needs no `cwd`, `modelFamily`, `effort` or `permissionMode`, and an ordinary agent's mode and folder do not limit it. The job's owner must reach the agent's room, and a token limited to rooms must reach it too; else the create or change returns 404. Isomux checks the owner again at each run, and a send that fails makes a failed run with the reason. Such a run has no transcript, so a message or edit into it returns 409. `PATCH {target:null}` turns the job back into a session job, checked as one. Its system prompt read returns 409 `agent_target`.

To run a command with no model, add `command` and `cwd` to a job with an agent target. Each run runs the command in `cwd` with the member's shell and variables, for at most 10 minutes. When it exits 0 and prints nothing, nobody is messaged. Otherwise the agent gets the prompt, how the command ended, the command and the end of its output; `prompt` may be `""`. A webhook's data goes into the message, never into the command. The command gets no bearer token. An ordinary agent's command job is limited like a Claude session job: full permissions and its folder. `PATCH {command:null}` makes it a job that only messages, which needs a prompt. Its runs have no transcript; a run read returns `commandResult`.

When a scheduled or webhook run fails, Isomux messages the agent that made the job, at the first failure in a row and again after every 5 more. If that agent is gone, the job's member gets an ask. A run stopped by a usage limit moves the next scheduled run to after the reset (`limitWaitUntil`); a change of `schedule`, or turning the job on, ends the wait. With `providerFallback` on (see office-settings), the next runs use the office sign-in instead (`officeFallback` on the run), also when the member's OpenCode key has no plan or no balance, and wait only when the office's limit is reached too (`officeLimitWaitUntil`). A message into a run stays on that run's sign-in.

A run's session ends with the run. When the run's system prompt says that it runs in its own process namespace, every process the run starts stops then, also a detached one. The `apps` page says how to start work that must outlive the run.

Safe example: `GET /api/cronjobs`.

## Route contract

`GET /api/cronjobs`, `GET /api/cronjobs/:id`, `GET /api/cronjobs/:id/system-prompt`, `POST /api/cronjobs`, `PATCH /api/cronjobs/:id`, `DELETE /api/cronjobs/:id`, `POST /api/cronjobs/:id/runs`, `GET /api/cronjobs/:id/runs`, `GET /api/cron-runs`, `GET /api/cronjobs/:id/runs/:runId`, `POST /api/cronjobs/:id/runs/:runId/messages`, and `PATCH /api/cronjobs/:id/runs/:runId/messages/:logEntryId` return schedule/run/message wires or 204.

Reads return the jobs you can see; for an ordinary agent, only the jobs it made. Mutations are limited to the jobs the agent owns. Invalid bodies return 400/422; a mutation on someone else's job returns 403, and a schedule outside an ordinary agent's limits 403 `schedule_exceeds_agent`; hidden or missing jobs, missing runs, and an inaccessible `roomId` return 404; backend failures return 500.

`POST /api/cronjobs/:id/runs/:runId/messages` accepts `{text,clientMessageId?}` and returns 200 when the message is in the run log. A busy or unresumable run returns 409 and the usage cap 429. A resend with an accepted `clientMessageId` returns 200 with an empty `messageId` and sends nothing.
