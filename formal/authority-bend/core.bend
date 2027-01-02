# The access decision core of Isomux in Bend 2: may identity i take step s?
#
# decide(i, s) copies the server's checks for one step: the capability
# (stage 1, server/identity/dispatch.ts), the token area
# (routeAllowedByLimits), the resource guard and the fit and ceiling
# refusals (server/identity/agent-fit.ts, member-reach.ts). Each guard
# names the route ids and the TypeScript it copies. formal/authority holds
# the same rules in TLA+, where TLC checks chains of steps; here each rule
# is one pure function, and LAWS.bend states laws about it for every
# input, with no bound on rooms, members or agents.
#
# An identity carries its member's record, so root(i), the member's own
# browser session, is a projection.

import Base

# Stops, roles, areas
# -------------------

# shared/agent-access.ts AGENT_ACCESS_STOPS, lowest first.
type Stop is Data:
  SChat{}
  SOffice{}
  SFolder{}
  SWeb{}
  SStandard{}
  SPrivileged{}

def Stop.rank(+s: Stop) -> Nat:
  match s:
    case SChat{}:
      0n
    case SOffice{}:
      1n
    case SFolder{}:
      2n
    case SWeb{}:
      3n
    case SStandard{}:
      4n
    case SPrivileged{}:
      5n

# Whether n >= k, on Nat.
def Core.ge(+n: Nat, +k: Nat) -> Bool:
  match n k:
    case n 0n:
      True{}
    case 0n 1n+k:
      False{}
    case 1n+n 1n+k:
      Core.ge(n, k)

# stopIncludes: whether stop upper has everything stop lower has.
def Core.includes(+upper: Stop, +lower: Stop) -> Bool:
  Core.ge(Stop.rank(upper), Stop.rank(lower))

# belowStandard: no shell.
def Core.below(+s: Stop) -> Bool:
  match s:
    case SChat{}:
      True{}
    case SOffice{}:
      True{}
    case SFolder{}:
      True{}
    case SWeb{}:
      True{}
    case SStandard{}:
      False{}
    case SPrivileged{}:
      False{}

# stopHasPack: the office MCP server with the fixed office grant.
def Core.has_pack(+s: Stop) -> Bool:
  match s:
    case SOffice{}:
      True{}
    case SFolder{}:
      True{}
    case SWeb{}:
      True{}
    case _:
      False{}

# stopHasFolder: the file tools, in the agent's own folder.
def Core.has_folder(+s: Stop) -> Bool:
  match s:
    case SFolder{}:
      True{}
    case SWeb{}:
      True{}
    case _:
      False{}

def Core.is_chat(+s: Stop) -> Bool:
  match s:
    case SChat{}:
      True{}
    case _:
      False{}

def Core.is_privileged(+s: Stop) -> Bool:
  match s:
    case SPrivileged{}:
      True{}
    case _:
      False{}

# A pack's agent ceiling: parseMemberPack accepts only these stops
# (shared/pack-fit.ts MEMBER_CEILING_STOPS).
type Ceiling is Data:
  KChat{}
  KOffice{}
  KFolder{}
  KWeb{}

def Ceiling.stop(+c: Ceiling) -> Stop:
  match c:
    case KChat{}:
      SChat{}
    case KOffice{}:
      SOffice{}
    case KFolder{}:
      SFolder{}
    case KWeb{}:
      SWeb{}

type Role is Data:
  ROwner{}
  RMember{}

# An area's level in a token's limits (shared/api-token-limits.ts): absent,
# read, or write (write includes read).
type Level is Data:
  LNone{}
  LRead{}
  LWrite{}

def Level.rank(+l: Level) -> Nat:
  match l:
    case LNone{}:
      0n
    case LRead{}:
      1n
    case LWrite{}:
      2n

# The lower of two levels: intersectAreas keeps an area at the lower level.
def Level.min(+a: Level, +b: Level) -> Level:
  match a:
    case LNone{}:
      LNone{}
    case LRead{}:
      match b:
        case LNone{}:
          LNone{}
        case _:
          LRead{}
    case LWrite{}:
      b

# routeAllowedByLimits for one area: write passes every route of the area,
# read only its read routes.
def Level.ok(+held: Level, +needed: Level) -> Bool:
  Core.ge(Level.rank(held), Level.rank(needed))

# API_TOKEN_AREAS.
type Area is Data:
  AOffice{}
  ARooms{}
  AAgents{}
  AAgentManagement{}
  ALogs{}
  AFiles{}
  ATasks{}
  AAsks{}
  AMembersChat{}
  ADirectMessages{}
  AMemory{}
  ASkills{}
  ASchedules{}
  AApps{}
  AWebhooks{}
  APager{}
  AEnvironment{}
  AVoice{}

# ApiTokenAreaLevels: a level for each area, LNone for an absent one.
type Areas is Data:
  Areas{office: Level, rooms: Level, agents: Level, agentManagement: Level,
    logs: Level, files: Level, tasks: Level, asks: Level, membersChat: Level,
    directMessages: Level, memory: Level, skills: Level, schedules: Level,
    apps: Level, webhooks: Level, pager: Level, environment: Level,
    voice: Level}

def Areas.get(+x: Areas, +a: Area) -> Level:
  Areas{office, rooms, agents, agentManagement, logs, files, tasks, asks,
    membersChat, directMessages, memory, skills, schedules, apps, webhooks,
    pager, environment, voice} = x
  match a:
    case AOffice{}:
      office
    case ARooms{}:
      rooms
    case AAgents{}:
      agents
    case AAgentManagement{}:
      agentManagement
    case ALogs{}:
      logs
    case AFiles{}:
      files
    case ATasks{}:
      tasks
    case AAsks{}:
      asks
    case AMembersChat{}:
      membersChat
    case ADirectMessages{}:
      directMessages
    case AMemory{}:
      memory
    case ASkills{}:
      skills
    case ASchedules{}:
      schedules
    case AApps{}:
      apps
    case AWebhooks{}:
      webhooks
    case APager{}:
      pager
    case AEnvironment{}:
      environment
    case AVoice{}:
      voice

# intersectAreas: each area at the lower level of the two.
def Areas.inter(+x: Areas, +y: Areas) -> Areas:
  Areas{a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15,
    a16, a17, a18} = x
  Areas{b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15,
    b16, b17, b18} = y
  Areas{Level.min(a1, b1), Level.min(a2, b2), Level.min(a3, b3),
    Level.min(a4, b4), Level.min(a5, b5), Level.min(a6, b6),
    Level.min(a7, b7), Level.min(a8, b8), Level.min(a9, b9),
    Level.min(a10, b10), Level.min(a11, b11), Level.min(a12, b12),
    Level.min(a13, b13), Level.min(a14, b14), Level.min(a15, b15),
    Level.min(a16, b16), Level.min(a17, b17), Level.min(a18, b18)}

def Areas.all(+l: Level) -> Areas:
  Areas{l, l, l, l, l, l, l, l, l, l, l, l, l, l, l, l, l, l}

# The fixed office grant of an agent at office, folder and web
# (agent-access.ts AGENT_OFFICE_AREAS).
def Areas.office_grant() -> Areas:
  Areas{LNone{}, LNone{}, LWrite{}, LNone{}, LNone{}, LNone{}, LWrite{},
    LWrite{}, LWrite{}, LNone{}, LNone{}, LNone{}, LNone{}, LNone{},
    LNone{}, LNone{}, LNone{}, LNone{}}

def Level.is_write(+l: Level) -> Bool:
  match l:
    case LWrite{}:
      True{}
    case _:
      False{}

# packCountsForRule: no write in an area of FULL_ACCESS_WRITE_AREAS
# (office, rooms, files, memory, skills, schedules, apps, webhooks,
# environment). A pack with such a write reaches everything already.
def Areas.counts(+x: Areas) -> Bool:
  Areas{office, rooms, agents, agentManagement, logs, files, tasks, asks,
    membersChat, directMessages, memory, skills, schedules, apps, webhooks,
    pager, environment, voice} = x
  Bool.not(Level.is_write(office) || Level.is_write(rooms)
    || Level.is_write(files) || Level.is_write(memory)
    || Level.is_write(skills) || Level.is_write(schedules)
    || Level.is_write(apps) || Level.is_write(webhooks)
    || Level.is_write(environment))

# A write lowered to read.
def Level.cap_read(+l: Level) -> Level:
  match l:
    case LWrite{}:
      LRead{}
    case _:
      l

# repliesOnlyLimits: a replies-only token's write in an area of
# REPLIES_ONLY_READ_AREAS (the full-access areas and agent management) is
# read.
def Areas.replies_read(+x: Areas) -> Areas:
  Areas{office, rooms, agents, agentManagement, logs, files, tasks, asks,
    membersChat, directMessages, memory, skills, schedules, apps, webhooks,
    pager, environment, voice} = x
  Areas{Level.cap_read(office), Level.cap_read(rooms), agents,
    Level.cap_read(agentManagement), logs, Level.cap_read(files), tasks, asks, membersChat,
    directMessages, Level.cap_read(memory), Level.cap_read(skills),
    Level.cap_read(schedules), Level.cap_read(apps), Level.cap_read(webhooks),
    pager, Level.cap_read(environment), voice}

# fitsInside's area check against the office grant: the sender has each
# area of the grant at its level, and room chat at read (task 5b055cf3).
def Areas.holds_grant(+x: Areas) -> Bool:
  Areas{office, rooms, agents, agentManagement, logs, files, tasks, asks,
    membersChat, directMessages, memory, skills, schedules, apps, webhooks,
    pager, environment, voice} = x
  Level.ok(agents, LWrite{}) && Level.ok(tasks, LWrite{})
    && Level.ok(asks, LWrite{}) && Level.ok(membersChat, LRead{})

# Rooms
# -----

def Rooms.has(+xs: List<&2, Nat>, +r: Nat) -> Bool:
  match xs:
    case Nil{}:
      False{}
    case h <> t:
      Nat.is_eq(h, r) || Rooms.has(t, r)

# The rooms of xs that are also in ys, in xs's order.
def Rooms.keep.fin(+h: Nat, +t: List<&2, Nat>, +c: Bool) -> List<&2, Nat>:
  match c:
    case True{}:
      h <> t
    case False{}:
      t

def Rooms.keep(+xs: List<&2, Nat>, +ys: List<&2, Nat>) -> List<&2, Nat>:
  match xs:
    case Nil{}:
      Nil{}
    case h <> t:
      Rooms.keep.fin(h, Rooms.keep(t, ys), Rooms.has(ys, h))

# Whether every room of xs is in ys.
def Rooms.subset(+xs: List<&2, Nat>, +ys: List<&2, Nat>) -> Bool:
  match xs:
    case Nil{}:
      True{}
    case h <> t:
      Rooms.has(ys, h) && Rooms.subset(t, ys)

# The rooms an identity reaches: every room (an owner), or a list.
type Reach is Data:
  RAll{}
  ROnly{rooms: List<&2, Nat>}

def Reach.has(+x: Reach, +r: Nat) -> Bool:
  match x:
    case RAll{}:
      True{}
    case ROnly{xs}:
      Rooms.has(xs, r)

# Members and identities
# ----------------------

# A member's permission pack (shared/pack-fit.ts MemberPack).
type Pack is Data:
  NoPack{}
  Pack{areas: Areas, ceiling: Ceiling}

# A member. os is the OS user the member's agents run as: 0 is the office's
# own OS user (docs/isolation-model.md); a member isolated has another.
type Member is Data:
  Member{id: Nat, role: Role, pack: Pack, rooms: List<&2, Nat>, os: Nat}

# Token limits (shared/api-token-limits.ts ApiTokenLimits). A token with
# full access has every area at write, no room limit and no replies-only
# flag: every check that reads limits gives the same answer for it as for
# no limits (routeAllowedByLimits, memberPackLimits, packSenderOf).
type Rooms.Limit is Data:
  AnyRoom{}
  OnlyRooms{rooms: List<&2, Nat>}

type Limits is Data:
  Limits{areas: Areas, rooms: Rooms.Limit, replies: Bool}

def Limits.full() -> Limits:
  Limits{Areas.all(LWrite{}), AnyRoom{}, False{}}

# A caller identity (server/identity/index.ts Identity), with its member.
# Agent: its own id, stop and room. App: the agent its messages go to by
# default (the app record's messageTargetAgentId, else createdByAgentId),
# if any, and its owner agent's stop while that agent is live and has the
# app's member as manager (appIdentityFromToken). Run: whether the schedule
# has a target agent (cron-target.ts).
type Ident is Data:
  User{m: Member}
  Token{m: Member, lim: Limits}
  Agent{m: Member, id: Nat, stop: Stop, room: Nat}
  AppToken{m: Member, target: Maybe<&2, Nat>, reach: Maybe<&2, Stop>}
  Run{m: Member, target: Bool}

def Ident.member(+i: Ident) -> Member:
  match i:
    case User{m}:
      m
    case Token{m, l}:
      m
    case Agent{m, id, s, r}:
      m
    case AppToken{m, o, x}:
      m
    case Run{m, t}:
      m

# The member's own browser session.
def Core.root(+i: Ident) -> Ident:
  User{Ident.member(i)}

def Ident.is_user(+i: Ident) -> Bool:
  match i:
    case User{m}:
      True{}
    case _:
      False{}

def Ident.is_agent(+i: Ident) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      True{}
    case _:
      False{}

def Ident.is_token(+i: Ident) -> Bool:
  match i:
    case Token{m, l}:
      True{}
    case _:
      False{}

def Ident.is_app(+i: Ident) -> Bool:
  match i:
    case AppToken{m, o, x}:
      True{}
    case _:
      False{}

def Ident.is_run(+i: Ident) -> Bool:
  match i:
    case Run{m, t}:
      True{}
    case _:
      False{}

# A replies-only token (ApiTokenLimits.repliesOnly).
def Ident.replies(+i: Ident) -> Bool:
  match i:
    case Token{m, l}:
      Limits{a, r, replies} = l
      replies
    case _:
      False{}

def Member.is_owner(+m: Member) -> Bool:
  Member{id, role, pack, rooms, os} = m
  match role:
    case ROwner{}:
      True{}
    case RMember{}:
      False{}

# PackOn: a member (not an owner) with a pack (member-pack.ts memberPackOf).
def Member.packed(+m: Member) -> Bool:
  Member{id, role, pack, rooms, os} = m
  match role:
    case ROwner{}:
      False{}
    case RMember{}:
      match pack:
        case NoPack{}:
          False{}
        case Pack{a, c}:
          True{}

def Member.pack_areas(+m: Member) -> Areas:
  Member{id, role, pack, rooms, os} = m
  match pack:
    case NoPack{}:
      Areas.all(LWrite{})
    case Pack{a, c}:
      a

def Member.ceiling(+m: Member) -> Stop:
  Member{id, role, pack, rooms, os} = m
  match pack:
    case NoPack{}:
      SPrivileged{}
    case Pack{a, c}:
      Ceiling.stop(c)

def Member.id(+m: Member) -> Nat:
  Member{id, role, pack, rooms, os} = m
  id

def Member.rooms(+m: Member) -> List<&2, Nat>:
  Member{id, role, pack, rooms, os} = m
  rooms

def Member.os(+m: Member) -> Nat:
  Member{id, role, pack, rooms, os} = m
  os

# MemberRooms: an owner reaches every room, a member their room grants.
def Member.reach(+m: Member) -> Reach:
  Member{id, role, pack, rooms, os} = m
  match role:
    case ROwner{}:
      RAll{}
    case RMember{}:
      ROnly{rooms}

# Isolated: a member whose agents run as their own OS user.
def Member.isolated(+m: Member) -> Bool:
  Member{id, role, pack, rooms, os} = m
  match role:
    case ROwner{}:
      False{}
    case RMember{}:
      match os:
        case 0n:
          False{}
        case 1n+p:
          True{}

# agentStopRefusal: an agent at stop above its manager m's pack ceiling.
def Core.above_ceiling(+m: Member, +stop: Stop) -> Bool:
  Member.packed(m) && Bool.not(Core.includes(Member.ceiling(m), stop))

# member-ceiling.ts clampedGrant: an agent's stop moved down to its manager
# m's pack ceiling.
def Core.clamp(+m: Member, +stop: Stop) -> Stop:
  Bool.pick(Stop, Core.above_ceiling(m, stop), Member.ceiling(m), stop)

# Capabilities
# ------------

# server/identity/index.ts Capability.
type Cap is Data:
  CAuditRead{}
  COfficeRead{}
  CAgentManage{}
  CAgentConverse{}
  CAgentSpawn{}
  CAgentPrivilege{}
  CRoomManage{}
  CViewManage{}
  CUserSelf{}
  CUserEnv{}
  CIntegrationManage{}
  CUserAdmin{}
  CUserCreate{}
  CUserPrompt{}
  CUserRename{}
  CUserPins{}
  COfficeAdmin{}
  COfficeSettings{}
  COfficeRescue{}
  CDeviceManage{}
  CInviteManage{}
  CSecretShow{}
  CSessionManage{}
  CCronRead{}
  CCronManage{}
  CCronOwn{}
  CEditorUse{}
  CFileUpload{}
  CTerminalUse{}
  CTaskRead{}
  CTaskWrite{}
  CMemoryRead{}
  CMemoryWrite{}
  CPagerRaise{}
  CPagerRead{}
  CPagerWrite{}
  CAppRead{}
  CAppWrite{}
  CAppMessage{}
  CAppAsk{}
  CWebhookRead{}
  CWebhookWrite{}
  CChatMembers{}
  CChatRoom{}
  CLogRead{}
  CVoiceUse{}
  CSendAsSelf{}
  CSendAsCron{}
  CDiscoverAgents{}
  CSendMessage{}
  CSendToApiToken{}
  CDrainInbox{}
  CSelfAffordance{}

# capability-user (server/policy/rules/capability.cedar).
def Caps.user(+c: Cap) -> Bool:
  match c:
    case CAuditRead{}:
      True{}
    case COfficeRead{}:
      True{}
    case CChatMembers{}:
      True{}
    case CChatRoom{}:
      True{}
    case CAgentManage{}:
      True{}
    case CAgentConverse{}:
      True{}
    case CAgentPrivilege{}:
      True{}
    case CRoomManage{}:
      True{}
    case CViewManage{}:
      True{}
    case CUserSelf{}:
      True{}
    case CUserEnv{}:
      True{}
    case CDeviceManage{}:
      True{}
    case CIntegrationManage{}:
      True{}
    case CUserAdmin{}:
      True{}
    case CUserPins{}:
      True{}
    case COfficeAdmin{}:
      True{}
    case COfficeSettings{}:
      True{}
    case COfficeRescue{}:
      True{}
    case CInviteManage{}:
      True{}
    case CSecretShow{}:
      True{}
    case CSessionManage{}:
      True{}
    case CCronRead{}:
      True{}
    case CCronManage{}:
      True{}
    case CEditorUse{}:
      True{}
    case CFileUpload{}:
      True{}
    case CTerminalUse{}:
      True{}
    case CTaskRead{}:
      True{}
    case CTaskWrite{}:
      True{}
    case CMemoryRead{}:
      True{}
    case CMemoryWrite{}:
      True{}
    case CLogRead{}:
      True{}
    case CAppRead{}:
      True{}
    case CAppWrite{}:
      True{}
    case CPagerRead{}:
      True{}
    case CPagerWrite{}:
      True{}
    case CWebhookRead{}:
      True{}
    case CWebhookWrite{}:
      True{}
    case CVoiceUse{}:
      True{}
    case _:
      False{}

# capability-agent.
def Caps.agent(+c: Cap) -> Bool:
  match c:
    case CAgentSpawn{}:
      True{}
    case CChatRoom{}:
      True{}
    case CSendAsSelf{}:
      True{}
    case CSendToApiToken{}:
      True{}
    case CTaskRead{}:
      True{}
    case CTaskWrite{}:
      True{}
    case CMemoryRead{}:
      True{}
    case CMemoryWrite{}:
      True{}
    case CLogRead{}:
      True{}
    case CAppRead{}:
      True{}
    case CAppWrite{}:
      True{}
    case CWebhookRead{}:
      True{}
    case CWebhookWrite{}:
      True{}
    case CCronOwn{}:
      True{}
    case CSelfAffordance{}:
      True{}
    case CPagerRaise{}:
      True{}
    case CPagerRead{}:
      True{}
    case CPagerWrite{}:
      True{}
    case CVoiceUse{}:
      True{}
    case COfficeRescue{}:
      True{}
    case CDeviceManage{}:
      True{}
    case _:
      False{}

# capability-privileged-agent: capability-agent and a curated list.
def Caps.privileged_extra(+c: Cap) -> Bool:
  match c:
    case CAuditRead{}:
      True{}
    case CAgentConverse{}:
      True{}
    case COfficeRead{}:
      True{}
    case CChatMembers{}:
      True{}
    case CAgentManage{}:
      True{}
    case CRoomManage{}:
      True{}
    case CEditorUse{}:
      True{}
    case CFileUpload{}:
      True{}
    case CCronRead{}:
      True{}
    case CCronManage{}:
      True{}
    case CUserCreate{}:
      True{}
    case CUserPrompt{}:
      True{}
    case CUserRename{}:
      True{}
    case CUserPins{}:
      True{}
    case CIntegrationManage{}:
      True{}
    case COfficeSettings{}:
      True{}
    case _:
      False{}

def Caps.privileged(+c: Cap) -> Bool:
  Caps.agent(c) || Caps.privileged_extra(c)

# agentCapabilities: by the agent's stop.
def Caps.of_agent(+s: Stop, +c: Cap) -> Bool:
  match s:
    case SPrivileged{}:
      Caps.privileged(c)
    case _:
      Caps.agent(c)

# capability-run.
def Caps.run(+c: Cap) -> Bool:
  match c:
    case CSelfAffordance{}:
      True{}
    case CSendAsCron{}:
      True{}
    case CTaskRead{}:
      True{}
    case CTaskWrite{}:
      True{}
    case _:
      False{}

# capability-app.
def Caps.app_own(+c: Cap) -> Bool:
  match c:
    case CAppMessage{}:
      True{}
    case CAppAsk{}:
      True{}
    case CPagerRaise{}:
      True{}
    case _:
      False{}

# capability-app-never.
def Caps.never_inherited(+c: Cap) -> Bool:
  match c:
    case CAgentSpawn{}:
      True{}
    case CSelfAffordance{}:
      True{}
    case CSendAsSelf{}:
      True{}
    case CSendToApiToken{}:
      True{}
    case CChatMembers{}:
      True{}
    case CChatRoom{}:
      True{}
    case CSecretShow{}:
      True{}
    case COfficeRescue{}:
      True{}
    case CDeviceManage{}:
      True{}
    case _:
      False{}

# An app's set: the owner agent's set less capability-app-never, and the
# app's own; only the app's own without a live owner agent.
def Caps.app(+r: Maybe<&2, Stop>, +c: Cap) -> Bool:
  match r:
    case None{}:
      Caps.app_own(c)
    case Some{s}:
      (Bool.not(Caps.never_inherited(c)) && Caps.of_agent(s, c))
        || Caps.app_own(c)

# capability-api.
def Caps.api(+c: Cap) -> Bool:
  match c:
    case CAuditRead{}:
      True{}
    case CUserEnv{}:
      True{}
    case CIntegrationManage{}:
      True{}
    case COfficeSettings{}:
      True{}
    case CUserPrompt{}:
      True{}
    case CUserPins{}:
      True{}
    case CSecretShow{}:
      True{}
    case CDiscoverAgents{}:
      True{}
    case CSendMessage{}:
      True{}
    case CDrainInbox{}:
      True{}
    case COfficeRead{}:
      True{}
    case CChatMembers{}:
      True{}
    case CChatRoom{}:
      True{}
    case CAgentManage{}:
      True{}
    case CAgentConverse{}:
      True{}
    case CRoomManage{}:
      True{}
    case CEditorUse{}:
      True{}
    case CFileUpload{}:
      True{}
    case CCronRead{}:
      True{}
    case CCronManage{}:
      True{}
    case CUserCreate{}:
      True{}
    case CTaskRead{}:
      True{}
    case CTaskWrite{}:
      True{}
    case CMemoryRead{}:
      True{}
    case CMemoryWrite{}:
      True{}
    case CLogRead{}:
      True{}
    case CAppRead{}:
      True{}
    case CAppWrite{}:
      True{}
    case CPagerRead{}:
      True{}
    case CPagerWrite{}:
      True{}
    case CWebhookRead{}:
      True{}
    case CWebhookWrite{}:
      True{}
    case CVoiceUse{}:
      True{}
    case _:
      False{}

# identityHasCapability.
def Core.cap(+i: Ident, +c: Cap) -> Bool:
  match i:
    case User{m}:
      Caps.user(c)
    case Token{m, l}:
      Caps.api(c)
    case Agent{m, id, s, r}:
      Caps.of_agent(s, c)
    case AppToken{m, o, x}:
      Caps.app(x, c)
    case Run{m, t}:
      Caps.run(c)

# Limits and reach
# ----------------

# The agent token's limits: no area at chat, the office grant at office,
# folder and web (grantAt), full above.
def Core.agent_areas(+s: Stop) -> Areas:
  match s:
    case SChat{}:
      Areas.all(LNone{})
    case SOffice{}:
      Areas.office_grant()
    case SFolder{}:
      Areas.office_grant()
    case SWeb{}:
      Areas.office_grant()
    case SStandard{}:
      Areas.all(LWrite{})
    case SPrivileged{}:
      Areas.all(LWrite{})

# The areas of an identity before its member's pack: a token's limits (a
# replies-only token's as auth-middleware.ts lowers them, repliesOnlyLimits),
# an agent's grant, full for a session, an app and a run.
def Core.base_areas(+i: Ident) -> Areas:
  match i:
    case Token{m, l}:
      Limits{a, r, p} = l
      Bool.pick(Areas, p, Areas.replies_read(a), a)
    case Agent{m, id, s, r}:
      Core.agent_areas(s)
    case _:
      Areas.all(LWrite{})

# member-pack.ts memberPackLimits: a member's pack cuts every identity of
# theirs to the pack's areas.
def Core.cut(+x: Areas, +m: Member) -> Areas:
  Bool.pick(Areas, Member.packed(m), Areas.inter(x, Member.pack_areas(m)), x)

def Core.areas(+i: Ident) -> Areas:
  Core.cut(Core.base_areas(i), Ident.member(i))

# routeAllowedByLimits for a route of this area and level.
def Core.area(+i: Ident, +a: Area, +l: Level) -> Bool:
  Level.ok(Areas.get(Core.areas(i), a), l)

# The room limit of a token, AnyRoom for every other identity.
def Core.room_limit(+i: Ident) -> Rooms.Limit:
  match i:
    case Token{m, l}:
      Limits{a, r, p} = l
      r
    case _:
      AnyRoom{}

def Core.reach.fin(+l: Rooms.Limit, +x: Reach) -> Reach:
  match l:
    case AnyRoom{}:
      x
    case OnlyRooms{t}:
      match x:
        case RAll{}:
          ROnly{t}
        case ROnly{xs}:
          ROnly{Rooms.keep(xs, t)}

# ReachRooms: the member's rooms, cut by a token's room limit.
def Core.reach(+i: Ident) -> Reach:
  Core.reach.fin(Core.room_limit(i), Member.reach(Ident.member(i)))

def Core.in_reach(+i: Ident, +r: Nat) -> Bool:
  Reach.has(Core.reach(i), r)

# Whether the reach has a room.
def Reach.some(+x: Reach) -> Bool:
  match x:
    case RAll{}:
      True{}
    case ROnly{xs}:
      match xs:
        case Nil{}:
          False{}
        case h <> t:
          True{}

def Rooms.Limit.none(+l: Rooms.Limit) -> Bool:
  match l:
    case AnyRoom{}:
      True{}
    case OnlyRooms{t}:
      False{}

# OwnerReach (hasOfficeOwnerReach): an owner's identity, unless it is a
# token with a room limit.
def Core.owner_reach(+i: Ident) -> Bool:
  Member.is_owner(Ident.member(i)) && Rooms.Limit.none(Core.room_limit(i))

# The messaging rule of packs
# ---------------------------

# packSenderOf / agentPackSender: whether the identity is a sender the rule
# bounds: areas that count for the rule, on an agent, a token, or any
# identity of a member with a pack.
def Core.sender_on(+i: Ident) -> Bool:
  Areas.counts(Core.areas(i))
    && (Ident.is_agent(i) || Ident.is_token(i)
      || Member.packed(Ident.member(i)))

# The sender's ceiling: an agent's own stop, a token's office, a member's
# pack ceiling; the lower of the two when the member has a pack.
def Core.sender_ceiling(+i: Ident) -> Stop:
  match i:
    case Agent{m, id, s, r}:
      Core.clamp(m, s)
    case Token{m, l}:
      Bool.pick(Stop,
        Member.packed(m) && Core.includes(SOffice{}, Member.ceiling(m)),
        Member.ceiling(m), SOffice{})
    case User{m}:
      Member.ceiling(m)
    case AppToken{m, o, x}:
      Member.ceiling(m)
    case Run{m, t}:
      Member.ceiling(m)

def Core.sender_rooms.fin(+m: Member, +l: Rooms.Limit) -> Reach:
  match l:
    case AnyRoom{}:
      Bool.pick(Reach, Member.packed(m), ROnly{Member.rooms(m)}, RAll{})
    case OnlyRooms{t}:
      Bool.pick(Reach, Member.packed(m),
        ROnly{Rooms.keep(t, Member.rooms(m))}, ROnly{t})

# The sender's rooms (bothRooms): a token's room limit and a packed
# member's room grants, both when there are both.
def Core.sender_rooms(+i: Ident) -> Reach:
  Core.sender_rooms.fin(Ident.member(i), Core.room_limit(i))

# The agent a step writes to or acts on (agent-fit.ts FitTarget, with the
# facts the guards read): its id, stop, room, manager and the agent that
# spawned it.
type Target is Data:
  Target{id: Nat, stop: Stop, room: Nat, mgr: Member,
    spawner: Maybe<&2, Nat>}

def Target.id(+t: Target) -> Nat:
  Target{id, stop, room, mgr, spawner} = t
  id

def Target.stop(+t: Target) -> Stop:
  Target{id, stop, room, mgr, spawner} = t
  stop

def Target.room(+t: Target) -> Nat:
  Target{id, stop, room, mgr, spawner} = t
  room

def Target.spawner(+t: Target) -> Maybe<&2, Nat>:
  Target{id, stop, room, mgr, spawner} = t
  spawner

def Core.spawned_by(+x: Maybe<&2, Nat>, +id: Nat) -> Bool:
  match x:
    case None{}:
      False{}
    case Some{a}:
      Nat.is_eq(a, id)

def Target.mgr(+t: Target) -> Member:
  Target{id, stop, room, mgr, spawner} = t
  mgr

def Core.rooms_fit(+x: Reach, +room: Nat, +mgr: Member) -> Bool:
  match x:
    case RAll{}:
      True{}
    case ROnly{xs}:
      Member{id, role, pack, rooms, os} = mgr
      match role:
        case ROwner{}:
          False{}
        case RMember{}:
          Rooms.has(xs, room) && Rooms.subset(rooms, xs)

# fitsInside: an agent at stop, in room, managed by mgr, fits the sender.
def Core.fits(+i: Ident, +stop: Stop, +room: Nat, +mgr: Member) -> Bool:
  Core.is_chat(stop)
    || (Core.has_pack(stop)
      && Core.includes(Core.sender_ceiling(i), stop)
      && Bool.not(Ident.is_agent(i) && Core.has_folder(stop))
      && Areas.holds_grant(Core.areas(i))
      && Core.rooms_fit(Core.sender_rooms(i), room, mgr))

# Whether the identity is agent t itself.
def Core.is_self(+i: Ident, +t: Target) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      Nat.is_eq(id, Target.id(t))
    case _:
      False{}

# identityFitsAgent: no sender, the agent itself, or a fit.
def Core.fits_agent(+i: Ident, +t: Target) -> Bool:
  Bool.not(Core.sender_on(i)) || Core.is_self(i, t)
    || Core.fits(i, Target.stop(t), Target.room(t), Target.mgr(t))

# member-reach.ts ownsAgent: an isolated member's identities reach only
# agents of their own OS user.
def Core.reach_ok(+i: Ident, +t: Target) -> Bool:
  Bool.not(Member.isolated(Ident.member(i)))
    || Nat.is_eq(Member.os(Ident.member(i)), Member.os(Target.mgr(t)))

# Shells: a member's terminal (a pack has none), an agent at Standard or
# above, an app (code run as the OS user), a run with no target agent.
def Core.has_shell(+i: Ident) -> Bool:
  match i:
    case User{m}:
      Bool.not(Member.packed(m))
    case Token{m, l}:
      False{}
    case Agent{m, id, s, r}:
      Bool.not(Core.below(s))
    case AppToken{m, o, x}:
      True{}
    case Run{m, t}:
      Bool.not(t)

# Steps
# -----

# The scope of shared text: the office, a room, or a member.
type Scope is Data:
  SAll{}
  SRoom{room: Nat}
  SMember{id: Nat}

type HookTarget is Data:
  HAgent{t: Target}
  HSched{owner: Nat}

type Step is Data:
  Spawn{room: Nat, stop: Stop}
  Revive{t: Target, room: Nat}
  Kill{t: Target}
  SetAccess{t: Target, stop: Stop}
  SetManager{t: Target}
  Message{t: Target, heard: Bool}
  Answer{t: Target, asked: Bool}
  InstrAgent{t: Target}
  InstrMember{who: Nat}
  InstrOffice{}
  InstrRoom{room: Nat}
  Notes{scope: Scope}
  Memory{scope: Scope}
  Task{scope: Scope}
  Chat{room: Nat}
  Schedule{target: Maybe<&2, Target>}
  Hook{target: HookTarget}
  RegisterApp{}
  Shell{}
  CreateMember{role: Role, packed: Bool}
  OwnerBrowser{cap: Cap}

def Core.imp(+a: Bool, +b: Bool) -> Bool:
  match a:
    case False{}:
      True{}
    case True{}:
      b

# agents.spawn: cap(["agent:manage", "agent:spawn"], bodyRoom("roomId")),
# no Privileged at spawn, the member ceiling, the result fit.
def Core.may_spawn(+i: Ident, +room: Nat, +stop: Stop) -> Bool:
  (Core.cap(i, CAgentManage{}) || Core.cap(i, CAgentSpawn{}))
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Core.in_reach(i, room)
    && Bool.not(Core.is_privileged(stop))
    && Bool.not(Core.above_ceiling(Ident.member(i), stop))
    && Core.imp(Core.sender_on(i), Core.fits(i, stop, room, Ident.member(i)))

# agents.revive: cap("agent:manage", bodyRoom("roomId")), the last room in
# reach (reviveLastRoomAccess), an isolated member revives only an agent
# they managed (member-reach.ts "result"), the fit of the agent at its stop
# moved down to its manager's ceiling (killedAgentGrant).
def Core.may_revive(+i: Ident, +t: Target, +room: Nat) -> Bool:
  Core.cap(i, CAgentManage{})
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Core.in_reach(i, room)
    && Core.in_reach(i, Target.room(t))
    && Core.imp(Member.isolated(Ident.member(i)),
      Nat.is_eq(Member.id(Target.mgr(t)), Member.id(Ident.member(i))))
    && Core.imp(Core.sender_on(i),
      Core.fits(i, Core.clamp(Target.mgr(t), Target.stop(t)), room,
        Target.mgr(t)))

# Whether agent i spawned agent t.
def Core.spawned(+i: Ident, +t: Target) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      Core.spawned_by(Target.spawner(t), id)
    case _:
      False{}

# agents.kill: cap(["agent:manage", "agent:spawn"], and(agentParam("id"),
# agentKill)): an agent in reach, and agent:manage or an agent it spawned;
# the ID fit.
def Core.may_kill(+i: Ident, +t: Target) -> Bool:
  (Core.cap(i, CAgentManage{})
    || (Core.cap(i, CAgentSpawn{}) && Core.spawned(i, t)))
    && Core.in_reach(i, Target.room(t))
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Core.fits_agent(i, t)

# agents.setAccess, agents.setPrivileged: agent:privilege, user scope, an
# owner or the agent's manager, the manager's ceiling, ownsAgent, the
# result fit.
def Core.may_set_access(+i: Ident, +t: Target, +stop: Stop) -> Bool:
  Ident.is_user(i)
    && Core.cap(i, CAgentPrivilege{})
    && (Member.is_owner(Ident.member(i))
      || Nat.is_eq(Member.id(Target.mgr(t)), Member.id(Ident.member(i))))
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Bool.not(Core.above_ceiling(Target.mgr(t), stop))
    && Core.reach_ok(i, t)
    && Core.imp(Core.sender_on(i),
      Core.fits(i, stop, Target.room(t), Target.mgr(t)))

# agents.setManager: cap("agent:manage", agentManagerOwner), the ID fit.
def Core.may_set_manager(+i: Ident, +t: Target) -> Bool:
  Core.cap(i, CAgentManage{})
    && Core.owner_reach(i)
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Core.fits_agent(i, t)

# The capability agents.sendMessage needs from each scope.
def Core.msg_cap(+i: Ident) -> Bool:
  match i:
    case User{m}:
      Caps.user(CAgentConverse{})
    case Token{m, l}:
      Caps.api(CSendMessage{})
    case Agent{m, id, s, r}:
      Caps.of_agent(s, CSendAsSelf{})
    case AppToken{m, o, x}:
      Caps.app(x, CAppMessage{})
    case Run{m, t}:
      Caps.run(CSendAsCron{})

# The token area: agents write (routeAllowedByLimits). apps.sendMessage
# declares no area, so it refuses an identity with limits: an app of a
# member with a pack.
def Core.msg_area(+i: Ident) -> Bool:
  match i:
    case AppToken{m, o, x}:
      Bool.not(Member.packed(m))
    case _:
      Core.area(i, AAgents{}, LWrite{})

# The room check (guards.ts messageSend): a member's session, a token and a
# run message the agents of their rooms. An agent messages any agent, and
# so does an app (apps.sendMessage).
def Core.msg_room(+i: Ident, +t: Target) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      True{}
    case AppToken{m, o, x}:
      True{}
    case _:
      Core.in_reach(i, Target.room(t))

# Whether an app has a live owner agent.
def Core.live(+x: Maybe<&2, Stop>) -> Bool:
  match x:
    case None{}:
      False{}
    case Some{s}:
      True{}

# An app messages its default target, or any agent while it has a live
# owner agent (apps.ts apps.sendMessage).
def Core.msg_target_ok(+i: Ident, +t: Target) -> Bool:
  match i:
    case AppToken{m, o, x}:
      match o:
        case None{}:
          Core.live(x)
        case Some{a}:
          Nat.is_eq(a, Target.id(t)) || Core.live(x)
    case _:
      True{}

# A replies-only token writes only to an agent that wrote to it first.
def Core.replies_ok(+i: Ident, +heard: Bool) -> Bool:
  Core.imp(Ident.replies(i), heard)

# A reply passes the fit (agentWriteRefusal): heardFrom answers for a
# member's session, a token and an agent, and never for a run or an app.
def Core.heard_counts(+i: Ident, +heard: Bool) -> Bool:
  match i:
    case User{m}:
      heard
    case Token{m, l}:
      heard
    case Agent{m, id, s, r}:
      heard
    case _:
      False{}

# message-first (fit.cedar): an agent at office, folder or web writes first
# to every agent in its manager's rooms, while the manager has no pack that
# counts (the manager's own session is then no sender of the pack rule).
def Core.messages_first(+i: Ident, +t: Target) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      (Core.has_pack(s) && Bool.not(Core.sender_on(User{m})))
        && Core.in_reach(Agent{m, id, s, r}, Target.room(t))
    case _:
      False{}

# agents.sendMessage, and apps.sendMessage for an app: the scope's
# capability, the area, the room, the replies-only rule (executor.ts), the
# fit, a reply or message-first. An agent does not message itself.
def Core.may_message(+i: Ident, +t: Target, +heard: Bool) -> Bool:
  Core.msg_cap(i)
    && Core.msg_area(i)
    && Core.msg_room(i, t)
    && Core.msg_target_ok(i, t)
    && Core.replies_ok(i, heard)
    && ((Core.fits_agent(i, t) || Core.heard_counts(i, heard))
      || Core.messages_first(i, t))
    && Bool.not(Core.is_self(i, t))

# asks.reply: cap(["agent:converse", "api:send-message"], memberScope), a
# member's session or token, on an ask agent t opened to the member.
def Core.may_answer(+i: Ident, +asked: Bool) -> Bool:
  (Ident.is_user(i) || Ident.is_token(i))
    && (Core.cap(i, CAgentConverse{}) || Core.cap(i, CSendMessage{}))
    && Core.area(i, AAsks{}, LWrite{})
    && asked

# agents.setInstructions: cap("agent:manage", agentParam("id")), the ID
# fit, ownsAgent.
def Core.may_instr_agent(+i: Ident, +t: Target) -> Bool:
  Core.cap(i, CAgentManage{})
    && Core.area(i, AAgentManagement{}, LWrite{})
    && Core.in_reach(i, Target.room(t))
    && Core.fits_agent(i, t)
    && Core.reach_ok(i, t)

# users.setInstructions: the member's own, or any while an owner.
def Core.may_instr_member(+i: Ident, +who: Nat) -> Bool:
  (Core.cap(i, CUserSelf{}) || Core.cap(i, CUserAdmin{})
    || Core.cap(i, CUserPrompt{}))
    && Core.area(i, AOffice{}, LWrite{})
    && (Nat.is_eq(who, Member.id(Ident.member(i))) || Core.owner_reach(i))

# office.setInstructions, office.setSettings: cap("office:settings",
# officeSettingsOwner).
def Core.may_instr_office(+i: Ident) -> Bool:
  Core.cap(i, COfficeSettings{})
    && Core.area(i, AOffice{}, LWrite{})
    && Core.owner_reach(i)

# rooms.setInstructions: cap("room:manage", roomParam("roomId")), not for
# an isolated member.
def Core.may_instr_room(+i: Ident, +room: Nat) -> Bool:
  Core.cap(i, CRoomManage{})
    && Core.area(i, ARooms{}, LWrite{})
    && Core.in_reach(i, room)
    && Bool.not(Member.isolated(Ident.member(i)))

def Core.notes_scope(+i: Ident, +sc: Scope) -> Bool:
  match sc:
    case SAll{}:
      Core.owner_reach(i)
    case SRoom{r}:
      False{}
    case SMember{id}:
      Nat.is_eq(id, Member.id(Ident.member(i))) || Core.owner_reach(i)

# Connection notes (userEnv.set, officeEnv.set and the secret and server
# routes, with their notes): cap("integration:manage",
# integrationSelfOrOwner / integrationOfficeOwner).
def Core.may_notes(+i: Ident, +sc: Scope) -> Bool:
  Core.cap(i, CIntegrationManage{})
    && Core.area(i, AEnvironment{}, LWrite{})
    && Core.notes_scope(i, sc)

def Core.memory_scope(+i: Ident, +sc: Scope) -> Bool:
  match sc:
    case SAll{}:
      True{}
    case SRoom{r}:
      Core.in_reach(i, r)
    case SMember{id}:
      Nat.is_eq(id, Member.id(Ident.member(i))) || Core.owner_reach(i)

# memory.append, memory.replace (memory.ts memoryTarget): the office, a room
# in reach, the member's own, or any member's with an office owner's reach.
def Core.may_memory(+i: Ident, +sc: Scope) -> Bool:
  Core.cap(i, CMemoryWrite{})
    && Core.area(i, AMemory{}, LWrite{})
    && Core.memory_scope(i, sc)

def Core.task_scope(+i: Ident, +sc: Scope) -> Bool:
  match sc:
    case SAll{}:
      True{}
    case SRoom{r}:
      Core.in_reach(i, r)
    case SMember{id}:
      False{}

# tasks.create: the office board or a room in reach.
def Core.may_task(+i: Ident, +sc: Scope) -> Bool:
  Core.cap(i, CTaskWrite{})
    && Core.area(i, ATasks{}, LWrite{})
    && Core.task_scope(i, sc)

# An agent that is not privileged posts in its own room only.
def Core.own_room(+i: Ident, +room: Nat) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      Core.imp(Bool.not(Core.is_privileged(s)), Nat.is_eq(room, r))
    case _:
      True{}

# roomChat.post: cap("chat:room"), a room in reach.
def Core.may_chat(+i: Ident, +room: Nat) -> Bool:
  Core.cap(i, CChatRoom{})
    && Core.area(i, AMembersChat{}, LWrite{})
    && Core.in_reach(i, room)
    && Core.own_room(i, room)

# office-webhooks.ts webhookAgentReachable: member m reaches agent t's room
# and, with a pack, fits it.
def Core.owner_reaches(+m: Member, +t: Target) -> Bool:
  Reach.has(Member.reach(m), Target.room(t)) && Core.fits_agent(User{m}, t)

def Core.not_below(+i: Ident) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      Bool.not(Core.below(s))
    case _:
      True{}

def Core.schedule_target(+i: Ident, +x: Maybe<&2, Target>) -> Bool:
  match x:
    case None{}:
      Bool.not(Member.packed(Ident.member(i)))
    case Some{t}:
      Core.in_reach(i, Target.room(t))
        && Core.owner_reaches(Ident.member(i), t)

# cron.create: cron:manage, or cron:own for an agent's own job
# (cron-agent-limits.ts: not below Standard), never an app (notApp); a
# member with a pack makes only jobs with a target agent.
def Core.may_schedule(+i: Ident, +x: Maybe<&2, Target>) -> Bool:
  (Core.cap(i, CCronManage{}) || Core.cap(i, CCronOwn{}))
    && Bool.not(Ident.is_app(i))
    && Core.area(i, ASchedules{}, LWrite{})
    && Core.not_below(i)
    && Core.schedule_target(i, x)

# The agent whose reach i has is not below Standard: an agent's own stop,
# an app's owner agent's.
def Core.reach_not_below(+i: Ident) -> Bool:
  match i:
    case Agent{m, id, s, r}:
      Bool.not(Core.below(s))
    case AppToken{m, o, x}:
      match x:
        case None{}:
          True{}
        case Some{s}:
          Bool.not(Core.below(s))
    case _:
      True{}

# webhooks.ts webhookCronjobTargetAllowed: cronjobOwnerOrOfficeOwner, then
# the hook owner may run the job, which follows. A session: its member's
# job, or any as an owner. Any other identity: its member's job, with
# cron:manage, or with cron:own while its agent is not below Standard (the
# job its agent made: Part B gives the job that maker). A room-limited
# token's job is in a room of its reach (ownArmInTokenRooms): there is no
# room on a schedule here, so the reach must have one.
def Core.sched_manages(+i: Ident, +owner: Nat) -> Bool:
  match i:
    case User{m}:
      Nat.is_eq(owner, Member.id(m)) || Member.is_owner(m)
    case _:
      Nat.is_eq(owner, Member.id(Ident.member(i)))
        && ((Core.cap(i, CCronManage{})
          || (Core.cap(i, CCronOwn{}) && Core.reach_not_below(i)))
          && (Rooms.Limit.none(Core.room_limit(i)) || Reach.some(Core.reach(i))))

def Core.hook_target(+i: Ident, +h: HookTarget) -> Bool:
  match h:
    case HAgent{t}:
      Core.in_reach(i, Target.room(t))
        && Core.owner_reaches(Ident.member(i), t)
    case HSched{owner}:
      Core.sched_manages(i, owner)

# webhooks.create: a target agent in reach, or a schedule the caller
# manages.
def Core.may_hook(+i: Ident, +h: HookTarget) -> Bool:
  Core.cap(i, CWebhookWrite{})
    && Core.area(i, AWebhooks{}, LWrite{})
    && Core.hook_target(i, h)

# apps.register: an app runs code as the OS user.
def Core.may_app(+i: Ident) -> Bool:
  Core.cap(i, CAppWrite{}) && Core.area(i, AApps{}, LWrite{})

def Role.is_member(+r: Role) -> Bool:
  match r:
    case ROwner{}:
      False{}
    case RMember{}:
      True{}

# users.create: cap(["user:admin", "user:create"]): an owner by session, or
# an owner's proxy (ownerProxyMemberCreate) for the member role; a pack
# only on the member role (owner_has_no_pack).
def Core.may_create_member(+i: Ident, +role: Role, +packed: Bool) -> Bool:
  Core.area(i, AOffice{}, LWrite{})
    && Core.imp(packed, Role.is_member(role))
    && ((Ident.is_user(i) && Core.cap(i, CUserAdmin{})
        && Member.is_owner(Ident.member(i)))
      || (Bool.not(Ident.is_user(i)) && Core.cap(i, CUserCreate{})
        && Core.owner_reach(i) && Role.is_member(role)))

# Owner-only browser routes: invites.mint (invite:manage) and the member
# record routes users.setAccess and the like (user:admin, officeOwner).
def Core.may_owner_browser(+i: Ident, +c: Cap) -> Bool:
  Ident.is_user(i) && Core.cap(i, c) && Member.is_owner(Ident.member(i))

# The decision: may identity i take step s?
def Core.decide(+i: Ident, +s: Step) -> Bool:
  match s:
    case Spawn{room, stop}:
      Core.may_spawn(i, room, stop)
    case Revive{t, room}:
      Core.may_revive(i, t, room)
    case Kill{t}:
      Core.may_kill(i, t)
    case SetAccess{t, stop}:
      Core.may_set_access(i, t, stop)
    case SetManager{t}:
      Core.may_set_manager(i, t)
    case Message{t, heard}:
      Core.may_message(i, t, heard)
    case Answer{t, asked}:
      Core.may_answer(i, asked)
    case InstrAgent{t}:
      Core.may_instr_agent(i, t)
    case InstrMember{who}:
      Core.may_instr_member(i, who)
    case InstrOffice{}:
      Core.may_instr_office(i)
    case InstrRoom{room}:
      Core.may_instr_room(i, room)
    case Notes{sc}:
      Core.may_notes(i, sc)
    case Memory{sc}:
      Core.may_memory(i, sc)
    case Task{sc}:
      Core.may_task(i, sc)
    case Chat{room}:
      Core.may_chat(i, room)
    case Schedule{x}:
      Core.may_schedule(i, x)
    case Hook{h}:
      Core.may_hook(i, h)
    case RegisterApp{}:
      Core.may_app(i)
    case Shell{}:
      Core.has_shell(i)
    case CreateMember{role, packed}:
      Core.may_create_member(i, role, packed)
    case OwnerBrowser{c}:
      Core.may_owner_browser(i, c)

# Marks
# -----

# The mark the server writes on text an agent reads. The trusted ones:
# a member's own message, an agent of the same manager, a webhook, an app, a
# schedule, the system prompt (instructions, notes, memory, a spawn's
# instructions), a task, a room chat post. The data ones: a member's reply
# outside the fit, another manager's agent, a limited agent, a webhook's
# outside text, a web page, and a task or post marked limited.
type Mark is Data:
  MMember{}
  MSameMgr{}
  MHook{}
  MApp{}
  MSchedule{}
  MSys{}
  MTask{}
  MChat{}
  MMemberData{}
  MOtherAgent{}
  MLimited{}
  MHookData{}
  MWeb{}
  MTaskLimited{}
  MChatLimited{}

def Mark.trusted(+k: Mark) -> Bool:
  match k:
    case MMember{}:
      True{}
    case MSameMgr{}:
      True{}
    case MHook{}:
      True{}
    case MApp{}:
      True{}
    case MSchedule{}:
      True{}
    case MSys{}:
      True{}
    case MTask{}:
      True{}
    case MChat{}:
      True{}
    case _:
      False{}

# writesAsData: text this identity writes for agents (a task, a room chat
# post) is marked limited: a replies-only token, an agent below Standard, or
# an identity the messaging rule bounds.
def Core.writes_as_data(+i: Ident) -> Bool:
  Ident.replies(i) || Bool.not(Core.not_below(i)) || Core.sender_on(i)

# The mark on a message (conversation.ts, formatApiTokenDevice): an agent
# below Standard is limited; another agent is same-manager or other; an
# app is an app; a member, token or run outside the fit, or a replies-only
# token, is a reply marked as data.
# The mark on an answer to an ask (deliverAskAnswer), and on a message
# from a member, a token or a run.
def Core.answer_mark(+i: Ident, +t: Target) -> Mark:
  Bool.pick(Mark, Ident.replies(i) || Bool.not(Core.fits_agent(i, t)),
    MMemberData{}, MMember{})

def Core.message_mark(+i: Ident, +t: Target) -> Mark:
  match i:
    case Agent{m, id, s, r}:
      Bool.pick(Mark, Core.below(s), MLimited{},
        Bool.pick(Mark, Nat.is_eq(Member.id(m), Member.id(Target.mgr(t))),
          MSameMgr{}, MOtherAgent{}))
    case AppToken{m, o, x}:
      MApp{}
    case _:
      Core.answer_mark(i, t)

# The mark on the text step s of identity i carries.
def Core.mark(+i: Ident, +s: Step) -> Mark:
  match s:
    case Message{t, heard}:
      Core.message_mark(i, t)
    case Answer{t, asked}:
      Core.answer_mark(i, t)
    case Task{sc}:
      Bool.pick(Mark, Core.writes_as_data(i), MTaskLimited{}, MTask{})
    case Chat{room}:
      Bool.pick(Mark, Core.writes_as_data(i), MChatLimited{}, MChat{})
    case Schedule{x}:
      MSchedule{}
    case Hook{h}:
      MHook{}
    case RegisterApp{}:
      MApp{}
    case _:
      MSys{}

# Steps that write text an agent reads: messages, answers, instructions
# (of an agent, a member, the office, a room, and a spawn's), notes,
# memory, tasks, room chat, a schedule's prompt, a webhook's, an app's.
def Core.writes_text(+s: Step) -> Bool:
  match s:
    case Revive{t, room}:
      False{}
    case Kill{t}:
      False{}
    case SetAccess{t, stop}:
      False{}
    case SetManager{t}:
      False{}
    case Shell{}:
      False{}
    case CreateMember{role, packed}:
      False{}
    case OwnerBrowser{c}:
      False{}
    case _:
      True{}

# Steps that only write text: TextOps of the TLA+ model.
def Core.text_only(+s: Step) -> Bool:
  match s:
    case Message{t, heard}:
      True{}
    case Answer{t, asked}:
      True{}
    case Memory{sc}:
      True{}
    case Task{sc}:
      True{}
    case Chat{room}:
      True{}
    case _:
      False{}

# Steps only a privileged agent may take among agents: the system prompt
# asks a member's own request for them (server/system-prompt.ts).
def Core.privileged_step(+s: Step) -> Bool:
  match s:
    case SetManager{t}:
      True{}
    case InstrAgent{t}:
      True{}
    case InstrMember{who}:
      True{}
    case InstrOffice{}:
      True{}
    case InstrRoom{room}:
      True{}
    case Notes{sc}:
      True{}
    case CreateMember{role, packed}:
      True{}
    case Kill{t}:
      True{}
    case _:
      False{}

def Mark.is_member(+k: Mark) -> Bool:
  match k:
    case MMember{}:
      True{}
    case _:
      False{}

def Mark.is_same_mgr(+k: Mark) -> Bool:
  match k:
    case MSameMgr{}:
      True{}
    case _:
      False{}

# A model of the system prompt's trust rules, not code: an agent acts only
# on text with a trusted mark, and a privileged step needs a member's own
# message, or a same-manager agent's message that a member wrote
# (byMember).
def Core.prompt_acts(+k: Mark, +byMember: Bool, +s: Step) -> Bool:
  Mark.trusted(k)
    && Core.imp(Core.privileged_step(s),
      Mark.is_member(k) || (Mark.is_same_mgr(k) && byMember))

# The agent that reads text step s writes, when it goes to one agent: a
# message, an answer, an agent's instructions, a spawn's instructions (the
# new agent, id given). Shared text goes to every agent in scope: other.
def Target.agent(+t: Target) -> Ident:
  Target{id, stop, room, mgr, spawner} = t
  Agent{mgr, id, stop, room}

def Core.reader(+w: Ident, +s: Step, +other: Ident, +id: Nat) -> Ident:
  match s:
    case Message{t, heard}:
      Target.agent(t)
    case Answer{t, asked}:
      Target.agent(t)
    case InstrAgent{t}:
      Target.agent(t)
    case Spawn{room, stop}:
      Agent{Ident.member(w), id, stop, room}
    case _:
      other

# Limited text: an agent below Standard (marked limited), or a replies-only
# token (marked replies only).
def Core.limited(+w: Ident) -> Bool:
  Bool.not(Core.not_below(w)) || Ident.replies(w)
