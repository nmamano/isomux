// The capability set of an identity (task 00d83732 slice 23, row 1 of
// internal-docs/policy-core-design.md). Facts: server/policy/capabilities.ts.
// capability.hold: whether a holder class holds a capability. The classes:
// a member's session ("user"), an API token ("api"), an agent (privileged or
// not), a cron run, and an app alone or with a live owner agent (privileged
// or not).
// The sets below, one arm per class. Whenever a capability is added, decide
// explicitly for each arm whether its holder should have it.

// Facts no holder can have: a bug in the loader, never a refusal. The kind
// is one of 5; privileged only for an agent or an app with a live owner
// agent; ownerAgent only for an app; the name is one of the 53.
@id("capability-facts-invalid")
forbid (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
unless {
  ["user", "api", "agent", "cron-run", "app"].contains(principal.kind) &&
  (!principal.privileged ||
   principal.kind == "agent" ||
   (principal.kind == "app" && principal.ownerAgent)) &&
  (!principal.ownerAgent || principal.kind == "app") &&
  [
    "audit:read", "office:read", "agent:manage", "agent:converse",
    "agent:spawn", "agent:privilege", "room:manage", "view:manage",
    "user:self", "user:env", "integration:manage", "user:admin",
    "user:create", "user:prompt", "user:rename", "user:pins", "office:admin",
    "office:settings", "office:rescue", "device:manage", "invite:manage",
    "secret:show", "session:manage", "cron:read", "cron:manage", "cron:own",
    "editor:use", "file:upload", "terminal:use", "task:read", "task:write",
    "memory:read", "memory:write", "pager:raise", "pager:read", "pager:write",
    "app:read", "app:write", "app:message", "app:ask", "webhook:read",
    "webhook:write", "chat:members", "chat:room", "log:read", "voice:use",
    "agent:send-as-self", "agent:send-as-cron", "api:discover-agents",
    "api:send-message", "agent:send-to-api-token", "api:drain-inbox",
    "self:affordance"
  ].contains(resource.name)
};

// USER (browser) set: every capability except the two agent-identity ones,
// app:message (a person messages an agent by typing in its chat) and
// user:create (an owner creates members through user:admin). `log:read`
// also covers read-only context and subscription checks for reachable agents.
// Owner vs member is NOT expressed here - both humans hold this full set and
// owner-only routes are blocked for members by the officeOwner guard, not by a
// missing capability.
@id("capability-user")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  principal.kind == "user" &&
  [
    "audit:read", "office:read", "chat:members", "chat:room", "agent:manage",
    "agent:converse", "agent:privilege", "room:manage", "view:manage",
    "user:self", "user:env", "device:manage", "integration:manage",
    "user:admin", "user:pins", "office:admin", "office:settings",
    "office:rescue", "invite:manage", "secret:show", "session:manage",
    "cron:read", "cron:manage", "editor:use", "file:upload", "terminal:use",
    "task:read", "task:write", "memory:read", "memory:write", "log:read",
    "app:read", "app:write", "pager:read", "pager:write", "webhook:read",
    "webhook:write", "voice:use"
  ].contains(resource.name)
};

// AGENT set: the loopback surface plus the global task board, isomux-memory,
// and the app registry. An agent can message as itself, use the task board and
// shared memory, register and manage its user's apps, read conversation logs
// and usage checks it can reach, and use the self-affordances on its own chat.
// It reaches only the schedules it made itself (cron:own). It spawns agents
// and kills the ones it spawned (agent:spawn), within the limits in
// server/spawn-agent-limits.ts. It downloads the computer companion and the
// browser extension, and pairs, lists and unpairs its manager's computers and
// browsers (device:manage). It cannot kill other agents, touch settings or
// mint invites - those capabilities are simply absent.
// An app with a live owner agent holds this set too (capability-app-never
// takes out what it never inherits).
@id("capability-agent")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  (principal.kind == "agent" ||
   (principal.kind == "app" && principal.ownerAgent)) &&
  [
    "agent:spawn", "chat:room", "agent:send-as-self",
    "agent:send-to-api-token", "task:read", "task:write", "memory:read",
    "memory:write", "log:read", "app:read", "app:write", "webhook:read",
    "webhook:write", "cron:own", "self:affordance", "pager:raise",
    "pager:read", "pager:write", "voice:use", "office:rescue",
    "device:manage"
  ].contains(resource.name)
};

// PRIVILEGED AGENT set: the baseline AGENT set PLUS a curated allowlist of the
// spawning user's operator capabilities. A privileged agent's token carries
// this so it can drive other agents' sessions the way its user can from the UI
// (resume / listSessions / sendNow / newConversation / cancelQueued / lifecycle
// / editor / uploads), fully manage cron over its OWN jobs (cron:read +
// cron:manage; the cronjobOwnerOrOfficeOwner guard additionally owner-matches a
// privileged agent - see its permit in server/policy/rules/guard.cedar), and manage rooms it can access (room:manage:
// create / rename / settings / close; create is office-wide, the rest are
// room-access-scoped on its spawning user's id).
//
// This is a CURATED allowlist, NOT union(AGENT, USER): the literal union exposes
// capability-only owner routes - invites.mintSelf (mints a durable owner LOGIN),
// sessions.revoke (kills the human's browser session). So invite:manage,
// secret:show (a saved secret's value), session:manage, user:self and
// user:admin (user records / access; a name goes through user:rename),
// office:admin (office access, update and storage), view:manage, terminal:use, and
// agent:privilege (the toggle itself) are DELIBERATELY excluded. Scope stays
// "agent" regardless, so every scope==="user" guard (officeOwner/selfUser/the
// messageSend user-path) still blocks a privileged agent - those exclusions are
// defense-in-depth on top of that. Whenever a new capability is added, decide
// explicitly whether a privileged agent should hold it; do NOT let it ride in by
// default. The exclusions bind the agent token only: in a Chrome tab that a
// member offered to it on the office, an agent acts with that member's browser
// session (docs/security-audit.md section 6.5).
// user:prompt grants only member-instructions reads and writes through its
// guards.
// user:rename grants only a member's name, through users.update.
// user:pins reaches any member's Pinned list (users.readPinned and
// users.setPinned), and only while the manager is an office owner.
// integration:manage changes its manager's variables, secrets and MCP servers
// (and the office's and other members' while the manager is an owner), and its
// manager's own Discord bots and routes (never by a raw token); user:env
// and secret:show stay out, so no value comes back.
// office:settings reaches only the office settings and instructions routes, and
// only while the manager is an office owner; office:admin stays out.
// user:create reaches member creation: it reaches only users.create,
// whose guard allows a member (room grants allowed), and only while the
// spawning user is an office owner. It mints no sign-in link.
// agent:send-as-cron is deliberately absent too: cron attribution belongs only
// to a live CRON-RUN identity, never to an agent with operator privileges.
// device:manage comes with the AGENT baseline, so it is not repeated here.
// The capability set an AGENT-scope token resolves to, by its privileged flag.
// The ONE place that maps the persisted/minted flag to a capability set, so the
// token store (resolveToken) and any future caller agree.
// The privileged set is the agent set above plus these. An app whose live
// owner agent is privileged holds them too, less what it never inherits.
@id("capability-privileged-agent")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  (principal.kind == "agent" ||
   (principal.kind == "app" && principal.ownerAgent)) &&
  principal.privileged &&
  [
    "audit:read", "agent:converse", "office:read", "chat:members",
    "agent:manage", "room:manage", "editor:use", "file:upload", "cron:read",
    "cron:manage", "user:create", "user:prompt", "user:rename", "user:pins",
    "integration:manage", "office:settings"
  ].contains(resource.name)
};

// CRON-RUN set: the self-affordances, bound to its {cronjobId, runId}, plus the
// task board. The cron-run analogue of an agent token; closes the loopback hole
// for a firing run's in-flight read-file/diff without relying on a bypass.
//
// `log:read` is DELIBERATELY absent. A run has no chat and no history of its
// own to reconnect to, so it does not read agent logs.
//
// A run acts for its job's creator the way an agent acts for its manager: its
// userId is the creator's, so a route that only a room-access guard gates
// (hasRoomAccess) gives the run its creator's rooms, on purpose.
//
// task:read + task:write are here because the cron system prompt gives a run the
// board, and it reached it over the (now retired) loopback /tasks route. The
// board a run sees is office-global plus its job's room, while the job's creator
// can access that room (boardRoomIdsForIdentity); a create with no roomId files
// in that room, else global.
//
// `app:read` / `app:write` are DELIBERATELY absent for the same reason as
// log:read. A run is a fresh session with no chat and nobody to hand a URL to;
// registering a long-lived service from an unattended job is not something
// anyone has asked for, and granting it later is one line.
//
// `device:manage` is DELIBERATELY absent too: a run acts for its creator, but
// nobody asked for a schedule that pairs or unpairs the creator's devices.
@id("capability-run")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  principal.kind == "cron-run" &&
  [
    "self:affordance", "agent:send-as-cron", "task:read", "task:write"
  ].contains(resource.name)
};

// APP set: what an app has on its own - message its target (app:message), open
// asks in its target's name (app:ask), and raise and resolve its own pages
// (pager:raise). With a live owner agent the app also has that agent's set
// (appCapabilities), so an app token is as sensitive as its owner agent's
// token. Without one, these three are all: a 403 for anything
// else (I know who you are, you may not do that), not a 401. The whole-table
// parity test in routes-table-apps.test.ts pins both cases.
@id("capability-app")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  principal.kind == "app" &&
  [
    "app:message", "app:ask", "pager:raise"
  ].contains(resource.name)
};

// Never passed from an owner agent to its app. The self ones act as the agent
// in its own chat, outbox or token, which an app does not have; chat:members
// would post with no app author shape; secret:show is in no agent set, and is
// named so that a later set that gains it does not hand it to apps.
// agent:spawn stays with the agent: an app serves strangers, and the spawn
// limits are measured on the spawning agent. device:manage stays with the
// agent too: an app serves strangers, and a pairing code pairs a device to the
// owner.
// An app's set when its owner agent holds ownerSet: the owner's set minus
// the list above (APP_NEVER_INHERITED before slice 23), plus the app's own
// set.
@id("capability-app-never")
forbid (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  principal.kind == "app" &&
  [
    "agent:spawn", "self:affordance", "agent:send-as-self",
    "agent:send-to-api-token", "chat:members", "chat:room", "secret:show",
    "office:rescue", "device:manage"
  ].contains(resource.name)
};

// API set: a remote member gets the same curated operational reach as a
// privileged agent, expressed explicitly so every capability is an audit
// decision. Identity and durable-access surfaces stay excluded: invite:manage,
// session:manage, user:self, user:admin, office:admin, view:manage and
// agent:privilege. user:env is the explicit exception for the issuing user's
// managed environment routes: their own values, and - when that user is an
// office owner - every member's variables, secrets and MCP servers, with
// integration:manage for the writes. secret:show goes with it: a token shows its user's own secret values, and an
// owner's token the office ones. office:settings gives an owner's token the
// office prompt, name and member usage cap, as a privileged agent. user:prompt
// gives a token its user's special instructions, and an owner's token every
// member's, as a privileged agent. user:pins gives an owner's token every
// member's Pinned list, as a privileged agent. device:manage is absent: the
// order that gave it to agents (task 1901f7af) was about agents. user:create
// is the other exception, with the privileged agent's member-only limits. The
// agent/cron/app sender and self-affordance capabilities are also absent: an API
// token is its issuing user, not an office participant. Its `log:read` covers
// conversation logs plus context and subscription checks. These exclusions are
// defense in depth, not a shell boundary - agent:manage can spawn an agent that
// runs commands. Decide every future capability here; never spread another set.
@id("capability-api")
permit (principal is CapHolder, action == Action::"capability.hold", resource is CapName)
when {
  principal.kind == "api" &&
  [
    "audit:read", "user:env", "integration:manage", "office:settings",
    "user:prompt", "user:pins", "secret:show", "api:discover-agents",
    "api:send-message", "api:drain-inbox", "office:read", "chat:members",
    "chat:room", "agent:manage", "agent:converse", "room:manage",
    "editor:use", "file:upload", "cron:read", "cron:manage", "user:create",
    "task:read", "task:write", "memory:read", "memory:write", "log:read",
    "app:read", "app:write", "pager:read", "pager:write", "webhook:read",
    "webhook:write", "voice:use"
  ].contains(resource.name)
};
