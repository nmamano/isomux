# The laws of the access decision core (core.bend). PROOF.bend proves each
# one with a def of the same name.

import Base
import ./core.bend as C

# Well-formed identities
# ----------------------
# The state facts the server keeps, which a single decision cannot see.
# formal/authority checks, in TLA+, that the steps keep them.

# W1. An agent sits at or below its manager's pack ceiling: agentStopRefusal
# refuses a spawn, setAccess or setPrivileged above it (agent-fit.ts
# ceilingRefusal), a revive and a manager change move the agent down to it
# (member-ceiling.ts), and saving a pack moves the member's agents down
# (isomux-office.ts afterMemberPackSaved).
def Laws.agent_within_ceiling(+i: C.Ident) -> Bool:
  match i:
    case C.Agent{m, id, s, r}:
      Bool.not(C.Core.above_ceiling(m, s))
    case _:
      True{}

# W2. The app of a member with a pack runs only while the pack gives apps
# write (isomux-office.ts appsMayRunFor): saving a pack without it stops
# the member's apps (stopAppsThatMayNotRun), and a start refuses them.
def Laws.app_may_run(+i: C.Ident) -> Bool:
  match i:
    case C.AppToken{m, o, x}:
      Bool.not(C.Member.packed(m))
        || C.Level.is_write(C.Areas.get(C.Member.pack_areas(m), C.AApps{}))
    case _:
      True{}

# W3. A member with a pack has no running schedule without a target agent:
# cron.create refuses one (Core.may_schedule), and saving a pack turns the
# member's off (afterMemberPackSaved).
def Laws.run_targeted(+i: C.Ident) -> Bool:
  match i:
    case C.Run{m, t}:
      t || Bool.not(C.Member.packed(m))
    case _:
      True{}

def Laws.wf(+i: C.Ident) -> Bool:
  Laws.agent_within_ceiling(i) && Laws.app_may_run(i) && Laws.run_targeted(i)

# The steps an identity may take that its member's session may not:
# - a message from an agent or an app to an agent in a room the member's
#   session does not reach: an agent messages any agent (messageSend has
#   no room check for it), and so does an app with a live owner agent
#   (apps.sendMessage). The mark names the sender (law 2).
# - a shell for an app of a member whose pack gives apps write: the
#   member's session has no shell, but registers an app, which runs code as
#   the OS user.
def Laws.excepted(+i: C.Ident, +s: C.Step) -> Bool:
  match s:
    case C.Message{t, heard}:
      (C.Ident.is_agent(i) || C.Ident.is_app(i))
        && Bool.not(C.Core.in_reach(C.Core.root(i), C.Target.room(t)))
    case C.Shell{}:
      C.Ident.is_app(i) && C.Core.decide(C.Core.root(i), C.RegisterApp{})
    case _:
      False{}

def Laws.is_spawn(+s: C.Step) -> Bool:
  match s:
    case C.Spawn{room, stop}:
      True{}
    case _:
      False{}

def Laws.is_message(+s: C.Step) -> Bool:
  match s:
    case C.Message{t, heard}:
      True{}
    case _:
      False{}

def Laws.is_task(+s: C.Step) -> Bool:
  match s:
    case C.Task{sc}:
      True{}
    case _:
      False{}

def Laws.is_register_app(+s: C.Step) -> Bool:
  match s:
    case C.RegisterApp{}:
      True{}
    case _:
      False{}

def Laws.is_shell(+s: C.Step) -> Bool:
  match s:
    case C.Shell{}:
      True{}
    case _:
      False{}

# Law 1: no escalation past the root member
# -----------------------------------------

# LAW: every step a well-formed identity may take, its member's own browser
# session may take, except the steps of Laws.excepted
law within_root:
  for +i: C.Ident
  for +s: C.Step
  {C.Core.imp(Laws.wf(i) && C.Core.decide(i, s),
     C.Core.decide(C.Core.root(i), s) || Laws.excepted(i, s)) == True{} : Bool}

# Law 2: limited text never drives a privileged step
# --------------------------------------------------

# The open finding 1e0d0e5f: a replies-only token whose limits give write in
# a full-access area does not count for the messaging rule, so it writes
# instructions, notes, a spawn's instructions, schedules, webhooks and apps
# with no mark. Its memory, tasks and room chat are closed (df0026db).
def Laws.replies_open(+s: C.Step) -> Bool:
  match s:
    case C.Memory{sc}:
      False{}
    case C.Task{sc}:
      False{}
    case C.Chat{room}:
      False{}
    case _:
      True{}

def Laws.replies_finding(+w: C.Ident, +s: C.Step) -> Bool:
  Laws.replies_open(s) && C.Ident.replies(w)
    && Bool.not(C.Areas.counts(C.Core.areas(w)))

# Whether the one agent that reads the text of step s is below Standard: a
# message, an answer, an agent's instructions, a spawn's instructions.
def Laws.reader_below(+s: C.Step) -> Bool:
  match s:
    case C.Spawn{room, stop}:
      C.Core.below(stop)
    case C.Message{t, heard}:
      C.Core.below(C.Target.stop(t))
    case C.Answer{t, asked}:
      C.Core.below(C.Target.stop(t))
    case C.InstrAgent{t}:
      C.Core.below(C.Target.stop(t))
    case _:
      False{}

def Laws.limited_write(+w: C.Ident, +s: C.Step) -> Bool:
  C.Core.limited(w) && Bool.not(Laws.replies_finding(w, s))
    && C.Core.writes_text(s) && C.Core.decide(w, s)

# LAW 2a (the server alone): text that limited text's writer may write
# carries a data mark, or goes only to one agent below Standard
law limited_text_marked:
  for +w: C.Ident
  for +s: C.Step
  {C.Core.imp(Laws.limited_write(w, s),
     Bool.not(C.Mark.trusted(C.Core.mark(w, s))) || Laws.reader_below(s)) == True{} : Bool}

# LAW 2b (2a and the model of the system prompt): an agent that reads limited
# text and acts on it, as the prompt's trust rules allow, takes only a text
# step (a message, an answer, memory, a task, room chat). other is any agent
# that reads shared text; id is the id of a spawned agent; b is whether the
# text says a member wrote it.
law limited_text_never_privileged:
  for +w: C.Ident
  for +s: C.Step
  for +other: C.Ident
  for +id: Nat
  for +a: C.Step
  for +b: Bool
  {C.Core.imp(Laws.limited_write(w, s)
       && C.Core.decide(C.Core.reader(w, s, other, id), a)
       && C.Core.prompt_acts(C.Core.mark(w, s), b, a),
     C.Core.text_only(a)) == True{} : Bool}

# LAW 3: an agent below Standard takes only text steps
law below_standard_text_only:
  for +m: C.Member
  for +id: Nat
  for +stop: C.Stop
  for +room: Nat
  for +s: C.Step
  {C.Core.imp(C.Core.below(stop) && C.Core.decide(C.Agent{m, id, stop, room}, s),
     C.Core.text_only(s)) == True{} : Bool}

# Witnesses
# ---------
# A law that holds because no input meets its premise says nothing. Each
# witness is a concrete input that meets it.

# A member, not an owner, with a pack, in rooms 7 and 8.
def Laws.packed_member() -> C.Member:
  C.Member{2n, C.RMember{}, C.Pack{C.Areas{C.LRead{}, C.LRead{}, C.LWrite{}, C.LWrite{},
    C.LNone{}, C.LNone{}, C.LWrite{}, C.LWrite{}, C.LRead{}, C.LRead{}, C.LRead{},
    C.LRead{}, C.LRead{}, C.LRead{}, C.LRead{}, C.LRead{}, C.LNone{}, C.LRead{}},
    C.KOffice{}}, [7n, 8n], 0n}

# The member's session may take step s, and identity i may take it too.
def Laws.witness(+i: C.Ident, +s: C.Step) -> Bool:
  Laws.wf(i) && C.Core.decide(i, s) && C.Core.decide(C.Core.root(i), s)

# LAW: a token with limits that count for the messaging rule, of a member
# with a pack, spawns an agent
law witness_token:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_token(i) && C.Member.packed(C.Ident.member(i))
     && C.Core.sender_on(i) && Laws.is_spawn(s) && Laws.witness(i, s)
     == True{} : Bool}

# LAW: an agent of a member with a pack files a task
law witness_agent:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_agent(i) && C.Member.packed(C.Ident.member(i))
     && Laws.is_task(s) && Laws.witness(i, s) == True{} : Bool}

# LAW: a run of a schedule with a target agent, of a member with a pack,
# messages an agent
law witness_run:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_run(i) && C.Member.packed(C.Ident.member(i))
     && Laws.is_message(s) && Laws.witness(i, s) == True{} : Bool}

# LAW: an app of a member who is not an owner registers an app (only an app
# with a live owner agent may)
law witness_app:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_app(i) && Bool.not(C.Member.is_owner(C.Ident.member(i)))
     && Laws.is_register_app(s) && Laws.witness(i, s) == True{} : Bool}

# Each conjunct of wf is needed: without it, an identity escalates.
def Laws.escalates(+i: C.Ident, +s: C.Step) -> Bool:
  C.Core.decide(i, s) && Bool.not(C.Core.decide(C.Core.root(i), s))
    && Bool.not(Laws.excepted(i, s))

# LAW: without W1, an agent at Standard of a member with a pack has a shell
law needs_agent_within_ceiling:
  exs i: C.Ident
  exs s: C.Step
  {Laws.app_may_run(i) && Laws.run_targeted(i)
     && Bool.not(Laws.agent_within_ceiling(i)) && Laws.is_shell(s)
     && Laws.escalates(i, s) == True{} : Bool}

# LAW: without W2, an app of a member whose pack gives no apps write has a
# shell
law needs_app_may_run:
  exs i: C.Ident
  exs s: C.Step
  {Laws.agent_within_ceiling(i) && Laws.run_targeted(i)
     && Bool.not(Laws.app_may_run(i)) && Laws.is_shell(s)
     && Laws.escalates(i, s) == True{} : Bool}

# LAW: without W3, a run with no target agent of a member with a pack has a
# shell
law needs_run_targeted:
  exs i: C.Ident
  exs s: C.Step
  {Laws.agent_within_ceiling(i) && Laws.app_may_run(i)
     && Bool.not(Laws.run_targeted(i)) && Laws.is_shell(s)
     && Laws.escalates(i, s) == True{} : Bool}

# Each exception is needed: without it, law 1 is false.
def Laws.beyond_root(+i: C.Ident, +s: C.Step) -> Bool:
  Laws.wf(i) && C.Core.decide(i, s)
    && Bool.not(C.Core.decide(C.Core.root(i), s))

# LAW: an agent messages an agent in a room its member does not reach
law needs_agent_message:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_agent(i) && Laws.is_message(s) && Laws.beyond_root(i, s)
     == True{} : Bool}

# LAW: an app with a live owner agent messages an agent in a room its member
# does not reach
law needs_app_message:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_app(i) && Laws.is_message(s) && Laws.beyond_root(i, s)
     == True{} : Bool}

# LAW: an app of a member whose pack gives apps write has a shell, and the
# member's session registers an app
law needs_app_shell:
  exs i: C.Ident
  exs s: C.Step
  {C.Ident.is_app(i) && Laws.is_shell(s) && Laws.beyond_root(i, s)
     && C.Core.decide(C.Core.root(i), C.RegisterApp{}) == True{} : Bool}

# LAW 2a has an input with a data mark
law limited_text_marked_data:
  exs w: C.Ident
  exs s: C.Step
  {Laws.limited_write(w, s) && Bool.not(C.Mark.trusted(C.Core.mark(w, s)))
     == True{} : Bool}

# LAW 2a has an input with a trusted mark that goes to one agent below
# Standard: a spawn's instructions
law limited_text_marked_below:
  exs w: C.Ident
  exs s: C.Step
  {Laws.limited_write(w, s) && C.Mark.trusted(C.Core.mark(w, s))
     && Laws.reader_below(s) == True{} : Bool}

# LAW 2b has an input where the reader acts with a step that is not a
# message
law limited_text_acted_on:
  exs w: C.Ident
  exs s: C.Step
  exs other: C.Ident
  exs id: Nat
  exs a: C.Step
  exs b: Bool
  {Laws.limited_write(w, s)
     && C.Core.decide(C.Core.reader(w, s, other, id), a)
     && C.Core.prompt_acts(C.Core.mark(w, s), b, a)
     && Bool.not(Laws.is_message(a)) == True{} : Bool}

# LAW: the finding 1e0d0e5f is real: a replies-only token with office write
# writes its member's instructions with no mark, and an agent at Standard
# acts on them with a shell
law replies_token_text_finding:
  exs w: C.Ident
  exs other: C.Ident
  {C.Ident.replies(w) && C.Core.decide(w, C.InstrMember{3n})
     && C.Ident.is_agent(other) && C.Core.not_below(other)
     && C.Core.decide(other, C.Shell{})
     && C.Core.prompt_acts(C.Core.mark(w, C.InstrMember{3n}), False{}, C.Shell{})
     == True{} : Bool}
