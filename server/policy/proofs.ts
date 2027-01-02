// The properties the Cedar checker proves about the rules of rules/*.cedar
// (scripts/policy-proofs.ts runs them with `cedar symcc`). Every check runs
// with the family's facts-invalid policy in the rules, as the hypothesis.
//
// A check's name starts with its action. Besides this list the runner checks, for every action: never-errors
// (must hold), and always-denies (must NOT hold: rules that deny every
// request would make every property hold with no meaning).

import type { PolicyAction } from "./core.ts";

export interface PropertyCheck {
  name: string;
  action: PolicyAction;
  // The file under properties/ that the rules must imply.
  property: string;
  // fails: a known finding; the check is red when it starts to hold, so the
  // fix updates this entry. Needs `task`.
  expect: "holds" | "fails";
  task?: string;
}

const REPLY_ESCAPE: Partial<Record<PolicyAction, string>> = {
  "agent.write": " (except as a reply)",
  "agent.message": " (except as a reply, or by message-first)",
};

export const PROPERTY_CHECKS: readonly PropertyCheck[] = [
  {
    name: "route.call: replies-only reaches an agent only as a reply",
    action: "route.call",
    property: "replies-agents-write.cedar",
    expect: "holds",
  },
  {
    name: "route.call: replies-only writes in no full-access area and manages no agent",
    action: "route.call",
    property: "replies-no-trusted-write.cedar",
    expect: "holds",
  },
  // The pack rule's arms, for each action that shares its permits: a write
  // may still pass as a reply, and a message also as the first one of an
  // agent below Standard in its manager's rooms; the text label has no such
  // escape.
  ...(
    [
      ["fit-ceiling.cedar", "no agent above the sender's ceiling"],
      [
        "fit-agent-folder.cedar",
        "an agent sender reaches no folder or web agent",
      ],
      [
        "fit-rooms.cedar",
        "a room-limited sender reaches no agent outside its rooms",
      ],
    ] as const
  ).flatMap(([property, what]) =>
    (
      ["agent.fit", "agent.write", "agent.message", "label.text.plain"] as const
    ).map((action): PropertyCheck => ({
      name: `${action}: ${what}${REPLY_ESCAPE[action] ?? ""}`,
      action,
      property,
      expect: "holds",
    })),
  ),
  {
    name: "agent.place: at or below the manager's ceiling",
    action: "agent.place",
    property: "place-ceiling.cedar",
    expect: "holds",
  },
  ...(
    [
      "label.agent.sameManagerPrivileged",
      "label.agent.sameManager",
      "label.agent.plain",
    ] as const
  ).map((action): PropertyCheck => ({
    name: `${action}: never for an agent below Standard`,
    action,
    property: "label-limited.cedar",
    expect: "holds",
  })),
  ...(
    ["label.agent.sameManagerPrivileged", "label.agent.sameManager"] as const
  ).map((action): PropertyCheck => ({
    name: `${action}: one manager on both sides`,
    action,
    property: "label-same-manager.cedar",
    expect: "holds",
  })),
  {
    name: "label.text.plain: never for a replies-only token",
    action: "label.text.plain",
    property: "label-replies-only.cedar",
    expect: "holds",
  },
  ...(["label.shared.plain", "label.run.plain"] as const).map(
    (action): PropertyCheck => ({
      name: `${action}: never for a replies-only token`,
      action,
      property: "text-replies-only.cedar",
      expect: "holds",
    }),
  ),
  {
    name: "label.shared.plain: never for an agent below Standard or a writer with a pack that counts",
    action: "label.shared.plain",
    property: "shared-limited.cedar",
    expect: "holds",
  },
  {
    name: "label.run.plain: never for an agent, a schedule run or an app",
    action: "label.run.plain",
    property: "run-member-or-token.cedar",
    expect: "holds",
  },
  // Row 2, the route guards (rules/guard.cedar).
  {
    name: "route.guard: no capability route without one of its capabilities",
    action: "route.guard",
    property: "guard-stage-1.cedar",
    expect: "holds",
  },
  {
    name: "route.guard: an app with no owner agent passes only appScope",
    action: "route.guard",
    property: "guard-app.cedar",
    expect: "holds",
  },
  {
    name: "route.guard: no owner reach for a room-limited token or a cron run",
    action: "route.guard",
    property: "guard-owner-reach.cedar",
    expect: "holds",
  },
  {
    name: "route.guard: a member guard, or user:self alone at stage 1, admits only an identity with a userId",
    action: "route.guard",
    property: "guard-member.cedar",
    expect: "holds",
  },
  {
    name: "route.guard: an agent guard admits only an agent with an agent id",
    action: "route.guard",
    property: "guard-agent.cedar",
    expect: "holds",
  },
  {
    name: "route.guard: officeOwner only for an owner's session",
    action: "route.guard",
    property: "guard-office-owner.cedar",
    expect: "holds",
  },
  // The kind B guards (slice 5).
  ...(
    [
      [
        "guard-room.cedar",
        "a member or a token passes a room-gated guard only with the room",
      ],
      [
        "guard-agent-self.cedar",
        "an ordinary agent resets only itself and kills only what it spawned",
      ],
      ["guard-agent-abort.cedar", "an agent stops an agent only with the room"],
      [
        "guard-run.cedar",
        "a cron run reaches no agent's controls and messages only for its job's creator",
      ],
      [
        "guard-own-arm.cedar",
        "a room-limited token or a cron run passes an owner guard only through its own arm",
      ],
      [
        "guard-killed-log.cedar",
        "a killed agent's conversation only for an owner or its own member",
      ],
      ["guard-proxy-member.cedar", "an owner's proxy creates only a member"],
    ] as const
  ).map(([property, what]): PropertyCheck => ({
    name: `route.guard: ${what}`,
    action: "route.guard",
    property,
    expect: "holds",
  })),
  // Member reach (row 6, slice 7). That an actor without its own OS user
  // passes every row is a lower bound: the reach grid checks it
  // (reach.test.ts), not a property.
  ...(
    [
      [
        "reach-own-agent.cedar",
        "an isolated actor passes an agent row only on its own or a same-OS-user agent",
      ],
      [
        "reach-owners.cedar",
        "an isolated actor passes no owners, refuse or none row",
      ],
      [
        "reach-unresolved.cedar",
        "an isolated actor whose agent is gone passes only open rows",
      ],
      [
        "reach-fields.cedar",
        "agents.update on another's agent passes only the open keys",
      ],
      [
        "reach-result.cedar",
        "an isolated actor spawns or revives only an agent it manages",
      ],
      ["reach-room-cwd.cedar", "an isolated actor sets no room folder"],
    ] as const
  ).map(([property, what]): PropertyCheck => ({
    name: `reach.call: ${what}`,
    action: "reach.call",
    property,
    expect: "holds",
  })),
  {
    name: "prompt.answer: never through MCP or for text marked as data; an isolated actor only on its own or a same-OS-user agent",
    action: "prompt.answer",
    property: "prompt-answer.cedar",
    expect: "holds",
  },
  // The record checks inside handlers (row 8, slice 9).
  {
    name: "record.task.change: an agent below Standard, or an app of one, changes only the tasks that agent created",
    action: "record.task.change",
    property: "record-task-own.cedar",
    expect: "holds",
  },
  ...(
    ["record.chat.edit", "record.chat.delete", "record.chat.markRead"] as const
  ).map((action): PropertyCheck => ({
    name: `${action}: a room-bound agent ${action === "record.chat.markRead" ? "moves no read pointer" : "changes only its own posts"}`,
    action,
    property: "record-chat-room-bound.cedar",
    expect: "holds",
  })),
  ...(["record.chat.edit", "record.chat.delete"] as const).map(
    (action): PropertyCheck => ({
      name: `${action}: another's post ${action === "record.chat.edit" ? "by nobody" : "only by an office owner that is not room-bound"}`,
      action,
      property: "record-chat-others-post.cedar",
      expect: "holds",
    }),
  ),
  {
    name: "record.dm.change: only the member who wrote the message",
    action: "record.dm.change",
    property: "record-dm-own.cedar",
    expect: "holds",
  },
  {
    name: "record.messages.read: only an agent at Standard or above of the log's member",
    action: "record.messages.read",
    property: "record-messages-own.cedar",
    expect: "holds",
  },
  // The request decisions inside handlers (row 8, slice 12).
  ...(
    [
      [
        "call.accountScope",
        "call-account.cedar",
        "only an owner's session signs the office account in or out",
      ],
      [
        "call.appContext",
        "call-app-context.cedar",
        "an app context only from a session or an API token",
      ],
      [
        "call.userFields",
        "call-user-fields.cedar",
        "a caller that is not a session changes only a name",
      ],
      [
        "call.killedRoster",
        "call-killed-roster.cedar",
        "a cron run never lists the killed roster",
      ],
      [
        "call.thumbnailPath",
        "call-thumbnail-path.cedar",
        "only an agent with an id gives a thumbnail path",
      ],
    ] as const
  ).map(([action, property, what]): PropertyCheck => ({
    name: `${action}: ${what}`,
    action,
    property,
    expect: "holds",
  })),
  // The secrets (row 13, slice 13).
  {
    name: "secret.swap: a member connection never swaps another member's secret",
    action: "secret.swap",
    property: "secret-swap-own.cedar",
    expect: "holds",
  },
  {
    name: "secret.appRead: an app reads only a secret that grants it, and a member secret only of its owner",
    action: "secret.appRead",
    property: "secret-app-read.cedar",
    expect: "holds",
  },
  // The folder rules (row 14, slice 14).
  {
    name: "folder.keep: no home, state, provider home, schedule, app or other agent but a sharer; under a pack only the room folder",
    action: "folder.keep",
    property: "folder-keep.cedar",
    expect: "holds",
  },
  {
    name: "folder.overlap: a schedule or an app never overlaps a folder-stop agent; only an agent below Standard shares, with a sharer",
    action: "folder.overlap",
    property: "folder-overlap.cedar",
    expect: "holds",
  },
  {
    name: "folder.state: nothing works inside the office state",
    action: "folder.state",
    property: "folder-state.cedar",
    expect: "holds",
  },
  // The room-folder sharers, the pack folder and the schedule limits (row
  // 14, slice 14b).
  {
    name: "folder.moveShare: a sharer never leaves while it or another sharer of its room is at a folder stop",
    action: "folder.moveShare",
    property: "folder-move-share.cedar",
    expect: "holds",
  },
  {
    name: "folder.roomChange: a shared room folder never changes while a sharer at a folder stop has no pack",
    action: "folder.roomChange",
    property: "folder-room-change.cedar",
    expect: "holds",
  },
  {
    name: "folder.packSet: a member with a pack sets only the folder the agent has",
    action: "folder.packSet",
    property: "folder-pack-set.cedar",
    expect: "holds",
  },
  {
    name: "schedule.limit: a below-Standard maker runs none; a job in a folder reaches no more than its maker, on its host, inside its folder",
    action: "schedule.limit",
    property: "schedule-limit.cedar",
    expect: "holds",
  },
  {
    name: "schedule.maker: a below-Standard agent makes none; an agent makes one only in its own room",
    action: "schedule.maker",
    property: "schedule-maker.cedar",
    expect: "holds",
  },
  // The app host rules (row 15, slice 15).
  {
    name: "app.open: a member whose pack has no apps area opens no app, nor does any viewer acting for one",
    action: "app.open",
    property: "app-open-pack.cedar",
    expect: "holds",
  },
  {
    name: "app.open: an agent of a member whose pack has no apps area never opens an app",
    action: "app.open",
    property: "app-open-agent-pack.cedar",
    expect: "holds",
  },
  {
    name: "app.open: a viewer with no user, an unknown member or a dead agent opens none",
    action: "app.open",
    property: "app-open-known.cedar",
    expect: "holds",
  },
  {
    name: "app.open: a room-limited token opens an app only with the room answer",
    action: "app.open",
    property: "app-open-token-room.cedar",
    expect: "holds",
  },
  {
    name: "app.open: only an office owner opens an app whose maker is gone, except its owner when not a token",
    action: "app.open",
    property: "app-open-gone-creator.cedar",
    expect: "holds",
  },
  {
    name: "app.request: a state-changing request from another site never reaches an app",
    action: "app.request",
    property: "app-request-cross-site.cedar",
    expect: "holds",
  },
  {
    name: "app.request: an upgrade with an Origin other than the app's never passes",
    action: "app.request",
    property: "app-request-upgrade-origin.cedar",
    expect: "holds",
  },
  {
    name: "app.request: a handshake starts only on a GET",
    action: "app.request",
    property: "app-request-handshake-get.cedar",
    expect: "holds",
  },
  // The outside senders and the targets (row 16, slice 16).
  {
    name: "sender.route: no route feeds an agent at Chat",
    action: "sender.route",
    property: "sender-route-chat.cedar",
    expect: "holds",
  },
  {
    name: "sender.route: a member who is not an office owner feeds only its own agent, in a room it reaches",
    action: "sender.route",
    property: "sender-route-member.cedar",
    expect: "holds",
  },
  {
    name: "sender.author: a bot or webhook message gets through only with includeBots",
    action: "sender.author",
    property: "sender-author-bots.cedar",
    expect: "holds",
  },
  {
    name: "sender.match: a route of another bot or another guild never covers a place",
    action: "sender.match",
    property: "sender-match-bot-guild.cedar",
    expect: "holds",
  },
  {
    name: "sender.match: a route covers only its own scope's target (a channel route its channel, a category route a place in its category, a server route its guild)",
    action: "sender.match",
    property: "sender-match-scope.cedar",
    expect: "holds",
  },
  {
    name: "sender.echo: the integration's own message never reaches an agent",
    action: "sender.echo",
    property: "sender-echo-own.cedar",
    expect: "holds",
  },
  {
    name: "target.reach: an owner reaches only an agent in a room it has access to and that it fits; an unsafe id or an unknown owner reaches none",
    action: "target.reach",
    property: "target-reach-owner.cedar",
    expect: "holds",
  },
  {
    name: "target.reach: at a write, a room-limited caller sets only an agent in its rooms",
    action: "target.reach",
    property: "target-reach-write-caller.cedar",
    expect: "holds",
  },
  {
    name: "target.job: only the schedule's owner or an office owner runs it from a webhook",
    action: "target.job",
    property: "target-job-owner.cedar",
    expect: "holds",
  },
  // An agent and the inbox of an API token (task 4e85b97d).
  {
    name: "token.write: an agent below Standard writes only to a token that wrote to it or that is limited to rooms",
    action: "token.write",
    property: "token-write-limited.cedar",
    expect: "holds",
  },
  {
    name: "token.write: only to a live token of the agent's manager",
    action: "token.write",
    property: "token-write-manager.cedar",
    expect: "holds",
  },
  {
    name: "token.write: from a room of the token and of its member",
    action: "token.write",
    property: "token-write-room.cedar",
    expect: "holds",
  },
  // Who answers an ask (row 18, slice 18).
  {
    name: "ask.see: nobody outside the agent's room sees an ask with an agent",
    action: "ask.see",
    property: "ask-see-room.cedar",
    expect: "holds",
  },
  {
    name: "ask.see: an ask with no agent shows only to its member",
    action: "ask.see",
    property: "ask-see-no-agent.cedar",
    expect: "holds",
  },
  {
    name: "ask.see: an office request shows only to an office owner, and only to the named one when one is named",
    action: "ask.see",
    property: "ask-see-office.cedar",
    expect: "holds",
  },
  {
    name: "ask.see: a room ask that is no office request never shows to a member who hides the room",
    action: "ask.see",
    property: "ask-see-room-hidden.cedar",
    expect: "holds",
  },
  {
    name: "ask.see: a sudo request is answered only with the owner role, never by a room-limited token",
    action: "ask.see",
    property: "ask-see-sudo.cedar",
    expect: "holds",
  },
  {
    name: "ask.see: a personal request with an owner shows to another member only as a secret or variable named to them while its owner manages the agent",
    action: "ask.see",
    property: "ask-see-owner.cedar",
    expect: "holds",
  },
  {
    name: "ask.ownerView: only an office owner, never a value, sudo or room ask, an agent's ask only in a room the owner sees",
    action: "ask.ownerView",
    property: "ask-owner-view.cedar",
    expect: "holds",
  },
  {
    name: "ask.name: an agent below Standard never opens a sudo request",
    action: "ask.name",
    property: "ask-name-sudo-opener.cedar",
    expect: "holds",
  },
  {
    name: "ask.name: a sudo request names only an office owner",
    action: "ask.name",
    property: "ask-name-sudo.cedar",
    expect: "holds",
  },
  {
    name: "ask.name: a secret request names nobody, the owner, an office owner, or any member for the manager's personal secret or variable",
    action: "ask.name",
    property: "ask-name-secret.cedar",
    expect: "holds",
  },
  {
    name: "ask.answer: only a person with a user; a pass-on only by its owner, a copy never into the member's own scope",
    action: "ask.answer",
    property: "ask-answer.cedar",
    expect: "holds",
  },
  {
    name: "step.name: browser-pairing and a personal provider sign-in name only the agent's manager",
    action: "step.name",
    property: "step-name-manager.cedar",
    expect: "holds",
  },
  {
    name: "step.name: a link extension, a member email, an office sign-in, a GitHub link and a role change name only an office owner",
    action: "step.name",
    property: "step-name-owner.cedar",
    expect: "holds",
  },
  {
    name: "step.name: a personal MCP sign-in names the manager or an office owner",
    action: "step.name",
    property: "step-name-mcp-personal.cedar",
    expect: "holds",
  },
  {
    name: "step.name: a sign-out and a links, session or token revoke name the member they change or an office owner",
    action: "step.name",
    property: "step-name-self.cedar",
    expect: "holds",
  },
  {
    name: "step.name: a member who is not an office owner, the manager or the target is refused for every kind",
    action: "step.name",
    property: "step-name-stranger.cedar",
    expect: "holds",
  },
  {
    name: "room.access: no user, no room",
    action: "room.access",
    property: "room-access-user.cedar",
    expect: "holds",
  },
  {
    name: "room.access: a room-limited token never reaches a room outside its rooms, an office owner's too",
    action: "room.access",
    property: "room-access-token.cedar",
    expect: "holds",
  },
  {
    name: "room.access: a member reaches only the lobby and their granted rooms",
    action: "room.access",
    property: "room-access-member.cedar",
    expect: "holds",
  },
  {
    name: "room.access: full access only for an office owner or a member granted every live room",
    action: "room.access",
    property: "room-access-all.cedar",
    expect: "holds",
  },
  {
    name: "room.access: full access never for a room-limited token",
    action: "room.access",
    property: "room-access-all-token.cedar",
    expect: "holds",
  },
  {
    name: "schedule.see: a viewer that is not own-only sees no job without read; an own-only viewer sees only its own agent's jobs",
    action: "schedule.see",
    property: "schedule-see-read.cedar",
    expect: "holds",
  },
  {
    name: "schedule.see: only the maker or an office owner manages, never through the room",
    action: "schedule.see",
    property: "schedule-see-manage.cedar",
    expect: "holds",
  },
  {
    name: "schedule.see: a room-limited viewer that is not an office owner sees a job only through a live room it reaches",
    action: "schedule.see",
    property: "schedule-see-token-room.cedar",
    expect: "holds",
  },
  {
    name: "webhook.see: only a participant; office-wide reach never for a room-limited viewer; else the owner or a live room it reaches",
    action: "webhook.see",
    property: "webhook-see.cedar",
    expect: "holds",
  },
  {
    name: "webhook.see: a room-limited viewer sees a hook only through a live room it reaches",
    action: "webhook.see",
    property: "webhook-see-token-room.cedar",
    expect: "holds",
  },
  {
    name: "task.see: a closed room's task only for a viewer who sees closed rooms or whose set names the room; a live room's task only in the set",
    action: "task.see",
    property: "task-see-room.cedar",
    expect: "holds",
  },
  {
    name: "app.see: no user, no app",
    action: "app.see",
    property: "app-see-user.cedar",
    expect: "holds",
  },
  {
    name: "app.see: past an office owner and the owner, only a live creator in a room the viewer reaches; a room-limited viewer who owns the app sees it only with the creator's room",
    action: "app.see",
    property: "app-see-room.cedar",
    expect: "holds",
  },
  {
    name: "app.see: the owner's form only for an office owner or the app's owner",
    action: "app.see",
    property: "app-see-owner.cedar",
    expect: "holds",
  },
  {
    name: "spawn.limit: full reach only with bypassPermissions, or Codex never with danger-full-access",
    action: "spawn.limit",
    property: "spawn-reach.cedar",
    expect: "holds",
  },
  {
    name: "spawn.limit: a child of another engine only in its strictest mode, never with an unknown value",
    action: "spawn.limit",
    property: "spawn-mode-other-engine.cedar",
    expect: "holds",
  },
  {
    name: "spawn.limit: a child of the same engine never looser than the spawner, never with an unknown value",
    action: "spawn.limit",
    property: "spawn-mode-same-engine.cedar",
    expect: "holds",
  },
  {
    name: "spawn.limit: only a child folder inside the spawner's",
    action: "spawn.limit",
    property: "spawn-folder.cedar",
    expect: "holds",
  },
  {
    name: "member.change: a link or a session is revoked only by an office owner or its own member",
    action: "member.change",
    property: "member-revoke.cedar",
    expect: "holds",
  },
  {
    name: "member.change: a role or access changes only for an office owner in their browser session",
    action: "member.change",
    property: "member-role-access.cedar",
    expect: "holds",
  },
  {
    name: "capability.hold: the owner-level capabilities only for a member's session",
    action: "capability.hold",
    property: "capability-user-only.cedar",
    expect: "holds",
  },
  {
    name: "capability.hold: secret:show and user:env only for a member's session or an API token",
    action: "capability.hold",
    property: "capability-secret-values.cedar",
    expect: "holds",
  },
  {
    name: "capability.hold: an app never holds what it never inherits; app:message and app:ask only for an app",
    action: "capability.hold",
    property: "capability-app.cedar",
    expect: "holds",
  },
  {
    name: "capability.hold: agent:send-as-cron only for a cron run",
    action: "capability.hold",
    property: "capability-send-as-cron.cedar",
    expect: "holds",
  },
];
