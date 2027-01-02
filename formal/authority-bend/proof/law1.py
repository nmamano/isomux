import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chains import *
from law3 import STEPS
from law2 import proj2
STOPS = ["SChat","SOffice","SFolder","SWeb","SStandard","SPrivileged"]
CEILS = ["KChat","KOffice","KFolder","KWeb"]
out = []
T = "True{}"
def EQ(t): return "{" + t + " == True{} : Bool}"
def IMP(a, b): return f"C.Core.imp({a}, {b})"

def fconj(I):
  return ["C.Core.has_pack(stop)", "C.Core.includes(C.Core.sender_ceiling(%s), stop)" % I,
          "Bool.not(C.Ident.is_agent(%s) && C.Core.has_folder(stop))" % I,
          "C.Areas.holds_grant(C.Core.areas(%s))" % I,
          "C.Core.rooms_fit(C.Core.sender_rooms(%s), room, mgr)" % I]
def fits_proof(I, R, ceil, rooms):
  ci, cr = fconj(I), fconj(R)
  ps = [f"P.imp_refl({ci[0]})", ceil, f"P.imp_true({ci[2]})",
        f"P.grant_r(C.Core.base_areas({I}), pa)", rooms]
  return f"P.or_mono(C.Core.is_chat(stop), {prefix(ci, 5)}, C.Core.is_chat(stop), {prefix(cr, 5)}, P.imp_refl(C.Core.is_chat(stop)), {mono(ci, cr, ps)})"

SO_R = "C.Core.sender_on(C.Core.root(i))"
M = "C.Member{mid, C.RMember{}, C.Pack{pa, c}, rooms, os}"
MO = "C.Member{mid, C.ROwner{}, pack, rooms, os}"
MN = "C.Member{mid, C.RMember{}, C.NoPack{}, rooms, os}"
def fgoal(I):
  return EQ(IMP(f"C.Core.fits({I}, stop, room, mgr)", f"C.Core.fits(C.Core.root({I}), stop, room, mgr)"))
def roles(ind, mk, packed_lines):
  # match role and pack; mk(member term) -> identity term; unpacked cases absurd
  return [" " * ind + "match role:",
          " " * (ind+2) + "case C.ROwner{}:",
          " " * (ind+4) + f"h => P.ex_falso({fgoal(mk(MO))}, P.absurd(h))",
          " " * (ind+2) + "case C.RMember{}:",
          " " * (ind+4) + "match pack:",
          " " * (ind+6) + "case C.NoPack{}:",
          " " * (ind+8) + f"h => P.ex_falso({fgoal(mk(MN))}, P.absurd(h))",
          " " * (ind+6) + "case C.Pack{pa, c}:"] + packed_lines(ind+8)
RF = "P.imp_refl(C.Core.rooms_fit(C.ROnly{rooms}, room, mgr))"
L = ["def P.fits_r(+i: C.Ident, +stop: C.Stop, +room: Nat, +mgr: C.Member) ->",
     f"  {EQ(SO_R)} -> {fgoal('i')}:",
     "  match i:",
     "    case C.User{m}:",
     "      h => P.imp_refl(C.Core.fits(C.User{m}, stop, room, mgr))"]
def kind(ctor, fields, mk, packed_lines):
  return [f"    case C.{ctor}{{{fields}}}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:"] + roles(10, mk, packed_lines)
def tok_packed(ind):
  out = [" " * ind + "match l:", " " * (ind+2) + "case C.Limits{la, lr, lp}:", " " * (ind+4) + "match lr:"]
  for lr, rp in [("C.AnyRoom{}", RF), ("C.OnlyRooms{t}", "P.rfit_keep(t, rooms, room, mgr)")]:
    I = f"C.Token{{{M}, C.Limits{{la, {lr}, lp}}}}"
    out += [" " * (ind+6) + f"case {lr}:", " " * (ind+8) + "h => " + fits_proof(I, f"C.User{{{M}}}", "P.ceil_token(C.Ceiling.stop(c), stop)", rp)]
  return out
L += kind("Token", "m, l", lambda mm: f"C.Token{{{mm}, l}}", tok_packed)
L += kind("Agent", "m, id, st, ar", lambda mm: f"C.Agent{{{mm}, id, st, ar}}",
  lambda ind: [" " * ind + "h => " + fits_proof(f"C.Agent{{{M}, id, st, ar}}", f"C.User{{{M}}}", "P.ceil_agent(C.Ceiling.stop(c), st, stop)", RF)])
L += kind("AppToken", "m, o, x", lambda mm: f"C.AppToken{{{mm}, o, x}}",
  lambda ind: [" " * ind + "h => " + fits_proof(f"C.AppToken{{{M}, o, x}}", f"C.User{{{M}}}", "P.imp_refl(C.Core.includes(C.Ceiling.stop(c), stop))", RF)])
L += kind("Run", "m, t", lambda mm: f"C.Run{{{mm}, t}}",
  lambda ind: [" " * ind + "h => " + fits_proof(f"C.Run{{{M}, t}}", f"C.User{{{M}}}", "P.imp_refl(C.Core.includes(C.Ceiling.stop(c), stop))", RF)])
out.append("\n".join(L) + "\n")

def fitsimp(I, stop, room, mgr):
  return (f"P.imp_imp(C.Core.sender_on(C.Core.root({I})), C.Core.sender_on({I}), C.Core.fits({I}, {stop}, {room}, {mgr}), "
          f"C.Core.fits(C.Core.root({I}), {stop}, {room}, {mgr}), P.so_r({I}), P.fits_r({I}, {stop}, {room}, {mgr}))")
def fa_terms(I):
  so_r, so_i = f"C.Core.sender_on(C.Core.root({I}))", f"C.Core.sender_on({I})"
  fi = f"C.Core.fits({I}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t))"
  fr = f"C.Core.fits(C.Core.root({I}), C.Target.stop(t), C.Target.room(t), C.Target.mgr(t))"
  return so_r, so_i, fi, fr
so_r, so_i, fi, fr = fa_terms("i")
out.append(f'''
def P.fa_mono(+i: C.Ident, +t: C.Target) ->
  {EQ(IMP("C.Core.fits_agent(i, t) && Bool.not(C.Core.is_self(i, t))", "C.Core.fits_agent(C.Core.root(i), t)"))}:
  P.fa_shape({so_r}, {so_i}, C.Core.is_self(i, t), {fi}, {fr}, P.so_r(i), P.fits_r(i, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t)))
''')
# fa_r_cap
def capfa_goal(I): return EQ(IMP(f"C.Core.cap({I}, C.CAgentManage{{}}) && C.Core.fits_agent({I}, t)", f"C.Core.fits_agent(C.Core.root({I}), t)"))
L = ["def P.fa_r_cap(+i: C.Ident, +t: C.Target) ->",
     f"  {{Laws.Laws.wf(i) == True{{}} : Bool}} -> {capfa_goal('i')}:",
     "  match i:",
     "    case C.User{m}:",
     "      hw => P.proj_r(C.Core.cap(C.User{m}, C.CAgentManage{}), C.Core.fits_agent(C.User{m}, t))"]
for ctor, fields in [("Token", "m, l"), ("AppToken", "m, o, x"), ("Run", "m, t2")]:
  I = f"C.{ctor}{{{fields}}}"
  a, b, c_, d = fa_terms(I)
  L += [f"    case {I}:",
        f"      hw => P.fa_cap_noself({a}, {b}, C.Core.cap({I}, C.CAgentManage{{}}), {c_}, {d}, P.so_r({I}), P.fits_r({I}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t)))"]
def stsplit(ind, mk, priv):
  out = [" " * ind + "match st:"]
  for s_ in STOPS[:5]:
    out += [" " * (ind+2) + f"case C.{s_}{{}}:", " " * (ind+4) + "hw => {==}"]
  out += [" " * (ind+2) + "case C.SPrivileged{}:", " " * (ind+4) + priv(mk("C.SPrivileged{}"))]
  return out
AG = lambda mm: (lambda st: f"C.Agent{{{mm}, id, {st}, ar}}")
L += ["    case C.Agent{m, id, st, ar}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:", "          match role:", "            case C.ROwner{}:"]
L += stsplit(14, AG("C.Member{mid, C.ROwner{}, pack, rooms, os}"), lambda I: f"hw => P.imp_true(C.Core.fits_agent({I}, t))")
L += ["            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:"]
L += stsplit(18, AG("C.Member{mid, C.RMember{}, C.NoPack{}, rooms, os}"), lambda I: f"hw => P.imp_true(C.Core.fits_agent({I}, t))")
L += ["                case C.Pack{pa, c}:", "                  match c:"]
for c_ in CEILS:
  L += [f"                    case C.{c_}{{}}:"]
  L += stsplit(22, AG(f"C.Member{{mid, C.RMember{{}}, C.Pack{{pa, C.{c_}{{}}}}, rooms, os}}"), lambda I: f"hw => P.ex_falso({capfa_goal(I)}, P.absurd(hw))")
out.append("\n".join(L) + "\n")

out.append('''
def P.iw_ok(+l: C.Level) -> {C.Core.imp(C.Level.is_write(l), C.Level.ok(l, C.LWrite{})) == True{} : Bool}:
  match l:
    case C.LNone{}:
      {==}
    case C.LRead{}:
      {==}
    case C.LWrite{}:
      {==}

def P.app_shell(+x: Bool, +y: Bool) -> {C.Core.imp(x, y) == True{} : Bool} ->
  {(x && True{}) == True{} : Bool} -> {y == True{} : Bool}:
  match x:
    case True{}:
      h => w => h
    case False{}:
      h => w => P.ex_falso({y == True{} : Bool}, P.absurd(w))
''')

# fa_r_area: as fa_r_cap, with agent management write for the capability:
# an agent below Standard has none, and one above has no pack (wf).
AREA_AM = lambda I: f"C.Core.area({I}, C.AAgentManagement{{}}, C.LWrite{{}})"
def areafa_goal(I): return EQ(IMP(f"{AREA_AM(I)} && C.Core.fits_agent({I}, t)", f"C.Core.fits_agent(C.Core.root({I}), t)"))
L = ["def P.fa_r_area(+i: C.Ident, +t: C.Target) ->",
     f"  {{Laws.Laws.wf(i) == True{{}} : Bool}} -> {areafa_goal('i')}:",
     "  match i:",
     "    case C.User{m}:",
     f"      hw => P.proj_r({AREA_AM('C.User{m}')}, C.Core.fits_agent(C.User{{m}}, t))"]
for ctor, fields in [("Token", "m, l"), ("AppToken", "m, o, x"), ("Run", "m, t2")]:
  I = f"C.{ctor}{{{fields}}}"
  a, b, c_, d = fa_terms(I)
  L += [f"    case {I}:",
        f"      hw => P.fa_cap_noself({a}, {b}, {AREA_AM(I)}, {c_}, {d}, P.so_r({I}), P.fits_r({I}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t)))"]
def lhs_af(I): return f"{AREA_AM(I)} && C.Core.fits_agent({I}, t)"
L += ["    case C.Agent{m, id, st, ar}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:", "          match role:", "            case C.ROwner{}:",
      f"              hw => P.imp_true({lhs_af('C.Agent{C.Member{mid, C.ROwner{}, pack, rooms, os}, id, st, ar}')})",
      "            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:",
      f"                  hw => P.imp_true({lhs_af('C.Agent{C.Member{mid, C.RMember{}, C.NoPack{}, rooms, os}, id, st, ar}')})",
      "                case C.Pack{pa, c}:", "                  match c:"]
for c_ in CEILS:
  MM = f"C.Member{{mid, C.RMember{{}}, C.Pack{{pa, C.{c_}{{}}}}, rooms, os}}"
  L += [f"                    case C.{c_}{{}}:", "                      match st:"]
  for s_ in STOPS:
    I = f"C.Agent{{{MM}, id, C.{s_}{{}}, ar}}"
    L.append(f"                        case C.{s_}{{}}:")
    if s_ in ("SStandard", "SPrivileged"):
      L.append(f"                          hw => P.ex_falso({areafa_goal(I)}, P.absurd(hw))")
    else:
      L.append(f"                          hw => P.from_false({lhs_af(I)}, C.Core.fits_agent(C.Core.root({I}), t), P.z_l({AREA_AM(I)}, C.Core.fits_agent({I}, t), P.below_area({MM}, id, C.{s_}{{}}, ar, C.AAgentManagement{{}}, {{==}})))")
out.append("\n".join(L) + "\n")

# shell_r: a shell of the root, or of an app whose member's session
# registers an app (the exception of law 1)
def shell_rhs(I): return f"C.Core.has_shell(C.Core.root({I})) || (C.Ident.is_app({I}) && C.Core.decide(C.Core.root({I}), C.RegisterApp{{}}))"
def shell_goal(I): return EQ(IMP(f"C.Core.has_shell({I})", shell_rhs(I)))
def shst(ind, mk, absurd):
  out = [" " * ind + "match st:"]
  for s_ in STOPS[:4]:
    out += [" " * (ind+2) + f"case C.{s_}{{}}:", " " * (ind+4) + "hw => {==}"]
  for s_ in STOPS[4:]:
    I = mk(f"C.{s_}{{}}")
    out += [" " * (ind+2) + f"case C.{s_}{{}}:", " " * (ind+4) + (f"hw => P.ex_falso({shell_goal(I)}, P.absurd(hw))" if absurd else "hw => {==}")]
  return out
UM = "C.User{m}"
L = ["def P.shell_r(+i: C.Ident) ->",
     f"  {{Laws.Laws.wf(i) == True{{}} : Bool}} -> {shell_goal('i')}:",
     "  match i:",
     "    case C.User{m}:", f"      hw => P.or_l_intro(C.Core.has_shell({UM}), C.Ident.is_app({UM}) && C.Core.decide(C.Core.root({UM}), C.RegisterApp{{}}))",
     "    case C.Token{m, l}:", "      hw => {==}",
     "    case C.Agent{m, id, st, ar}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:"]
L += ["          match role:", "            case C.ROwner{}:"]
L += shst(14, AG("C.Member{mid, C.ROwner{}, pack, rooms, os}"), False)
L += ["            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:"]
L += shst(18, AG("C.Member{mid, C.RMember{}, C.NoPack{}, rooms, os}"), False)
L += ["                case C.Pack{pa, c}:", "                  match c:"]
for c_ in CEILS:
  L += [f"                    case C.{c_}{{}}:"]
  L += shst(22, AG(f"C.Member{{mid, C.RMember{{}}, C.Pack{{pa, C.{c_}{{}}}}, rooms, os}}"), True)
MP = "C.Member{mid, C.RMember{}, C.Pack{pa, c}, rooms, os}"
IW = "C.Level.is_write(C.Areas.get(pa, C.AApps{}))"
AU = f"C.Core.area(C.User{{{MP}}}, C.AApps{{}}, C.LWrite{{}})"
L += ["    case C.AppToken{m, o, x}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:",
      "          match role:", "            case C.ROwner{}:", "              hw => {==}",
      "            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:", "                  hw => {==}",
      "                case C.Pack{pa, c}:",
      f"                  hw => P.app_shell({IW}, {AU}, P.imp_trans({IW}, C.Level.ok(C.Areas.get(pa, C.AApps{{}}), C.LWrite{{}}), {AU}, P.iw_ok(C.Areas.get(pa, C.AApps{{}})), P.inter_all(pa, C.AApps{{}}, C.LWrite{{}})), hw)"]
L += ["    case C.Run{m, t}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:",
      "          match role:", "            case C.ROwner{}:", "              hw => P.imp_true(Bool.not(t))",
      "            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:", "                  hw => P.imp_true(Bool.not(t))",
      "                case C.Pack{pa, c}:", "                  match t:", "                    case True{}:", "                      hw => {==}",
      "                    case False{}:",
      f"                      hw => P.ex_falso({shell_goal('C.Run{C.Member{mid, C.RMember{}, C.Pack{pa, c}, rooms, os}, False{}}')}, P.absurd(hw))"]
out.append("\n".join(L) + "\n")
# Message lemmas
def mroom_goal(I): return EQ(IMP(f"C.Core.msg_room({I}, t)", f"C.Core.in_reach(C.Core.root({I}), C.Target.room(t)) || (C.Ident.is_agent({I}) || C.Ident.is_app({I}))"))
def reach_or(I):
  rr = f"C.Core.in_reach(C.Core.root({I}), C.Target.room(t))"
  return f"P.imp_trans(C.Core.in_reach({I}, C.Target.room(t)), {rr}, {rr} || False{{}}, P.reach_r({I}, C.Target.room(t)), P.or_l_intro({rr}, False{{}}))"
L = ["def P.msg_room_r(+i: C.Ident, +t: C.Target) ->", f"  {mroom_goal('i')}:", "  match i:",
     "    case C.User{m}:", f"      {reach_or('C.User{m}')}",
     "    case C.Token{m, l}:", f"      {reach_or('C.Token{m, l}')}",
     "    case C.Agent{m, id, st, ar}:", "      P.or_true(C.Core.in_reach(C.Core.root(C.Agent{m, id, st, ar}), C.Target.room(t)))",
     "    case C.AppToken{m, o, x}:", "      P.or_true(C.Core.in_reach(C.Core.root(C.AppToken{m, o, x}), C.Target.room(t)))",
     "    case C.Run{m, t2}:", f"      {reach_or('C.Run{m, t2}')}"]
out.append("\n".join(L) + "\n")
AAG = lambda I: f"C.Core.area({I}, C.AAgents{{}}, C.LWrite{{}})"
L = ["def P.msg_area_r(+i: C.Ident) ->", f"  {EQ(IMP('C.Core.msg_area(i)', AAG('C.Core.root(i)')))}:", "  match i:",
     "    case C.User{m}:", f"      P.imp_refl({AAG('C.User{m}')})",
     "    case C.Token{m, l}:", "      P.area_r(C.Token{m, l}, C.AAgents{}, C.LWrite{})",
     "    case C.Agent{m, id, st, ar}:", "      P.area_r(C.Agent{m, id, st, ar}, C.AAgents{}, C.LWrite{})",
     "    case C.AppToken{m, o, x}:", "      match m:", "        case C.Member{mid, role, pack, rooms, os}:",
     "          match role:", "            case C.ROwner{}:", "              {==}",
     "            case C.RMember{}:", "              match pack:", "                case C.NoPack{}:", "                  {==}",
     "                case C.Pack{pa, c}:", "                  {==}",
     "    case C.Run{m, t2}:", "      P.area_r(C.Run{m, t2}, C.AAgents{}, C.LWrite{})"]
out.append("\n".join(L) + "\n")
out.append('''
def P.heard_r(+i: C.Ident, +heard: Bool) ->
  {C.Core.imp(C.Core.heard_counts(i, heard), heard) == True{} : Bool}:
  match i:
    case C.User{m}:
      P.imp_refl(heard)
    case C.Token{m, l}:
      P.imp_refl(heard)
    case C.Agent{m, id, st, ar}:
      P.imp_refl(heard)
    case C.AppToken{m, o, x}:
      {==}
    case C.Run{m, t}:
      {==}
''')

# scope and target lemmas
out.append('''
def P.memscope_r(+i: C.Ident, +sc: C.Scope) ->
  {C.Core.imp(C.Core.memory_scope(i, sc), C.Core.memory_scope(C.Core.root(i), sc)) == True{} : Bool}:
  match sc:
    case C.SAll{}:
      {==}
    case C.SRoom{r}:
      P.reach_r(i, r)
    case C.SMember{id}:
      P.or_mono(Nat.is_eq(id, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(i),
        Nat.is_eq(id, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(C.Core.root(i)),
        P.imp_refl(Nat.is_eq(id, C.Member.id(C.Ident.member(i)))), P.oreach_r(i))

def P.taskscope_r(+i: C.Ident, +sc: C.Scope) ->
  {C.Core.imp(C.Core.task_scope(i, sc), C.Core.task_scope(C.Core.root(i), sc)) == True{} : Bool}:
  match sc:
    case C.SAll{}:
      {==}
    case C.SRoom{r}:
      P.reach_r(i, r)
    case C.SMember{id}:
      {==}

def P.notes_r(+i: C.Ident, +sc: C.Scope) ->
  {C.Core.imp(C.Core.notes_scope(i, sc), C.Core.notes_scope(C.Core.root(i), sc)) == True{} : Bool}:
  match sc:
    case C.SAll{}:
      P.oreach_r(i)
    case C.SRoom{r}:
      {==}
    case C.SMember{id}:
      P.or_mono(Nat.is_eq(id, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(i),
        Nat.is_eq(id, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(C.Core.root(i)),
        P.imp_refl(Nat.is_eq(id, C.Member.id(C.Ident.member(i)))), P.oreach_r(i))

def P.target_r(+i: C.Ident, +t: C.Target) ->
  {C.Core.imp(C.Core.in_reach(i, C.Target.room(t)) && C.Core.owner_reaches(C.Ident.member(i), t),
     C.Core.in_reach(C.Core.root(i), C.Target.room(t)) && C.Core.owner_reaches(C.Ident.member(i), t)) == True{} : Bool}:
  P.and_mono(C.Core.in_reach(i, C.Target.room(t)), C.Core.owner_reaches(C.Ident.member(i), t),
    C.Core.in_reach(C.Core.root(i), C.Target.room(t)), C.Core.owner_reaches(C.Ident.member(i), t),
    P.reach_r(i, C.Target.room(t)), P.imp_refl(C.Core.owner_reaches(C.Ident.member(i), t)))

def P.schedtarget_r(+i: C.Ident, +x: Maybe<&2, C.Target>) ->
  {C.Core.imp(C.Core.schedule_target(i, x), C.Core.schedule_target(C.Core.root(i), x)) == True{} : Bool}:
  match x:
    case None{}:
      P.imp_refl(Bool.not(C.Member.packed(C.Ident.member(i))))
    case Some{t}:
      P.target_r(i, t)

def P.schedman_r(+i: C.Ident, +o: Nat) ->
  {C.Core.imp(C.Core.sched_manages(i, o), C.Core.sched_manages(C.Core.root(i), o)) == True{} : Bool}:
  match i:
    case C.User{m}:
      P.imp_refl(Nat.is_eq(o, C.Member.id(m)) || C.Member.is_owner(m))
    case C.Token{m, l}:
      P.and_or(Nat.is_eq(o, C.Member.id(m)),
        (C.Core.cap(C.Token{m, l}, C.CCronManage{}) || (C.Core.cap(C.Token{m, l}, C.CCronOwn{}) && C.Core.reach_not_below(C.Token{m, l}))) && (C.Rooms.Limit.none(C.Core.room_limit(C.Token{m, l})) || C.Reach.some(C.Core.reach(C.Token{m, l}))),
        C.Member.is_owner(m))
    case C.Agent{m, id, st, ar}:
      P.and_or(Nat.is_eq(o, C.Member.id(m)),
        (C.Core.cap(C.Agent{m, id, st, ar}, C.CCronManage{}) || (C.Core.cap(C.Agent{m, id, st, ar}, C.CCronOwn{}) && C.Core.reach_not_below(C.Agent{m, id, st, ar}))) && (C.Rooms.Limit.none(C.Core.room_limit(C.Agent{m, id, st, ar})) || C.Reach.some(C.Core.reach(C.Agent{m, id, st, ar}))),
        C.Member.is_owner(m))
    case C.AppToken{m, t, x}:
      P.and_or(Nat.is_eq(o, C.Member.id(m)),
        (C.Core.cap(C.AppToken{m, t, x}, C.CCronManage{}) || (C.Core.cap(C.AppToken{m, t, x}, C.CCronOwn{}) && C.Core.reach_not_below(C.AppToken{m, t, x}))) && (C.Rooms.Limit.none(C.Core.room_limit(C.AppToken{m, t, x})) || C.Reach.some(C.Core.reach(C.AppToken{m, t, x}))),
        C.Member.is_owner(m))
    case C.Run{m, t}:
      P.and_or(Nat.is_eq(o, C.Member.id(m)),
        (C.Core.cap(C.Run{m, t}, C.CCronManage{}) || (C.Core.cap(C.Run{m, t}, C.CCronOwn{}) && C.Core.reach_not_below(C.Run{m, t}))) && (C.Rooms.Limit.none(C.Core.room_limit(C.Run{m, t})) || C.Reach.some(C.Core.reach(C.Run{m, t}))),
        C.Member.is_owner(m))

def P.hooktarget_r(+i: C.Ident, +h: C.HookTarget) ->
  {C.Core.imp(C.Core.hook_target(i, h), C.Core.hook_target(C.Core.root(i), h)) == True{} : Bool}:
  match h:
    case C.HAgent{t}:
      P.target_r(i, t)
    case C.HSched{o}:
      P.schedman_r(i, o)

def P.ob_r(+i: C.Ident, +c: C.Cap) ->
  {C.Core.imp(C.Core.may_owner_browser(i, c), C.Core.may_owner_browser(C.Core.root(i), c)) == True{} : Bool}:
  match i:
    case C.User{m}:
      P.imp_refl(C.Core.may_owner_browser(C.User{m}, c))
    case C.Token{m, l}:
      {==}
    case C.Agent{m, id, st, ar}:
      {==}
    case C.AppToken{m, o, x}:
      {==}
    case C.Run{m, t}:
      {==}
''')
# create_r
I, R = "i", "C.Core.root(i)"
cm = CHAINS["create_member"][1]
A_i = f"((C.Ident.is_user(i) && {cap('i','CUserAdmin')}) && C.Member.is_owner(C.Ident.member(i)))"
Bc = [f"Bool.not(C.Ident.is_user(i))", cap('i','CUserCreate'), "C.Core.owner_reach(i)", "C.Role.is_member(role)"]
B_i = prefix(Bc, 4)
A_r = f"((C.Ident.is_user({R}) && {cap(R,'CUserAdmin')}) && C.Member.is_owner(C.Ident.member({R})))"
Bcr = [f"Bool.not(C.Ident.is_user({R}))", cap(R,'CUserCreate'), f"C.Core.owner_reach({R})", "C.Role.is_member(role)"]
B_r = prefix(Bcr, 4)
OW = "C.Member.is_owner(C.Ident.member(i))"
RHS = f"({A_r} || {B_r})"
hA = f"P.imp_trans({A_i}, {OW}, {RHS}, P.proj_r((C.Ident.is_user(i) && {cap('i','CUserAdmin')}), {OW}), P.or_l_intro({OW}, {B_r}))"
hB = (f"P.imp_trans({B_i}, C.Core.owner_reach(i), {RHS}, {proj2(Bc, 2)}, "
      f"P.imp_trans(C.Core.owner_reach(i), {OW}, {RHS}, P.proj_l({OW}, C.Rooms.Limit.none(C.Core.room_limit(i))), P.or_l_intro({OW}, {B_r})))")
out.append(f'''
def P.create_r(+i: C.Ident, +role: C.Role, +packed: Bool) ->
  {EQ(IMP(f"({A_i} || {B_i})", RHS))}:
  P.or_elim({A_i}, {B_i}, {RHS}, {hA}, {hB})
''')

# per-step lemmas
W = "C.LWrite{}"
def area_p(a): return f"P.area_r(i, C.{a}{{}}, {W})"
def it(c): return f"P.imp_true({c})"
def rf(c): return f"P.imp_refl({c})"
STEPDEF = {
 "spawn": lambda ci: [it(ci[0]), area_p("AAgentManagement"), "P.reach_r(i, room)", rf(ci[3]), rf(ci[4]), fitsimp("i", "stop", "room", "C.Ident.member(i)")],
 "revive": lambda ci: [it(ci[0]), area_p("AAgentManagement"), "P.reach_r(i, room)", "P.reach_r(i, C.Target.room(t))", rf(ci[4]), fitsimp("i", "C.Core.clamp(C.Target.mgr(t), C.Target.stop(t))", "room", "C.Target.mgr(t)")],
 "set_access": lambda ci: [it(ci[0]), it(ci[1]), rf(ci[2]), area_p("AAgentManagement"), rf(ci[4]), rf(ci[5]), fitsimp("i", "stop", "C.Target.room(t)", "C.Target.mgr(t)")],
 "answer": lambda ci: [it(ci[0]), it(ci[1]), area_p("AAsks"), rf(ci[3])],
 "instr_member": lambda ci: [it(ci[0]), area_p("AOffice"), f"P.or_mono(Nat.is_eq(who, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(i), Nat.is_eq(who, C.Member.id(C.Ident.member(i))), C.Core.owner_reach(C.Core.root(i)), P.imp_refl(Nat.is_eq(who, C.Member.id(C.Ident.member(i)))), P.oreach_r(i))"],
 "instr_office": lambda ci: [it(ci[0]), area_p("AOffice"), "P.oreach_r(i)"],
 "instr_room": lambda ci: [it(ci[0]), area_p("ARooms"), "P.reach_r(i, room)", rf(ci[3])],
 "notes": lambda ci: [it(ci[0]), area_p("AEnvironment"), "P.notes_r(i, sc)"],
 "memory": lambda ci: [it(ci[0]), area_p("AMemory"), "P.memscope_r(i, sc)"],
 "task": lambda ci: [it(ci[0]), area_p("ATasks"), "P.taskscope_r(i, sc)"],
 "chat": lambda ci: [it(ci[0]), area_p("AMembersChat"), "P.reach_r(i, room)", it(ci[3])],
 "schedule": lambda ci: [it(ci[0]), it(ci[1]), area_p("ASchedules"), it(ci[3]), "P.schedtarget_r(i, x)"],
 "hook": lambda ci: [it(ci[0]), area_p("AWebhooks"), "P.hooktarget_r(i, h)"],
 "app": lambda ci: [it(ci[0]), area_p("AApps")],
 "create_member": lambda ci: [area_p("AOffice"), rf(ci[1]), "P.create_r(i, role, packed)"],
}
MAY = {"spawn":"may_spawn(%s, room, stop)","revive":"may_revive(%s, t, room)","kill":"may_kill(%s, t)","set_access":"may_set_access(%s, t, stop)",
       "set_manager":"may_set_manager(%s, t)","message":"may_message(%s, t, heard)","answer":"may_answer(%s, asked)","instr_agent":"may_instr_agent(%s, t)",
       "instr_member":"may_instr_member(%s, who)","instr_office":"may_instr_office(%s)","instr_room":"may_instr_room(%s, room)","notes":"may_notes(%s, sc)",
       "memory":"may_memory(%s, sc)","task":"may_task(%s, sc)","chat":"may_chat(%s, room)","schedule":"may_schedule(%s, x)","hook":"may_hook(%s, h)",
       "app":"may_app(%s)","create_member":"may_create_member(%s, role, packed)"}
PARAMS = {"spawn":"+room: Nat, +stop: C.Stop","revive":"+t: C.Target, +room: Nat","kill":"+t: C.Target","set_access":"+t: C.Target, +stop: C.Stop",
          "set_manager":"+t: C.Target","message":"+t: C.Target, +heard: Bool","answer":"+asked: Bool","instr_agent":"+t: C.Target",
          "instr_member":"+who: Nat","instr_office":"","instr_room":"+room: Nat","notes":"+sc: C.Scope","memory":"+sc: C.Scope","task":"+sc: C.Scope",
          "chat":"+room: Nat","schedule":"+x: Maybe<&2, C.Target>","hook":"+h: C.HookTarget","app":"","create_member":"+role: C.Role, +packed: Bool"}
for ch, pf in STEPDEF.items():
  ci, cr = CHAINS[ch][1]("i"), CHAINS[ch][1]("C.Core.root(i)")
  ps = ", " + PARAMS[ch] if PARAMS[ch] else ""
  out.append(f'''def P.r1.{ch}(+i: C.Ident{ps}) ->
  {EQ(IMP("C.Core." + MAY[ch] % "i", "C.Core." + MAY[ch] % "C.Core.root(i)"))}:
  {mono(ci, cr, pf(ci))}
''')
# set_manager: capfa
ci, cr = CHAINS["set_manager"][1]("i"), CHAINS["set_manager"][1]("C.Core.root(i)")
p3i, p3r = prefix(ci, 3), prefix(cr, 3)
m3 = mono(ci[:3], cr[:3], [it(ci[0]), "P.oreach_r(i)", area_p("AAgentManagement")])
out.append(f'''def P.r1.set_manager(+i: C.Ident, +t: C.Target) -> {{Laws.Laws.wf(i) == True{{}} : Bool}} ->
  {EQ(IMP("C.Core.may_set_manager(i, t)", "C.Core.may_set_manager(C.Core.root(i), t)"))}:
  hw => P.capfa({p3i}, {ci[0]}, {p3r}, {ci[3]}, {cr[3]}, {proj2(ci[:3], 0)}, {m3}, P.fa_r_cap(i, t, hw))
''')
ci, cr = CHAINS["instr_agent"][1]("i"), CHAINS["instr_agent"][1]("C.Core.root(i)")
p3i, p3r = prefix(ci, 3), prefix(cr, 3)
m3 = mono(ci[:3], cr[:3], [it(ci[0]), area_p("AAgentManagement"), "P.reach_r(i, C.Target.room(t))"])
cf = f"P.capfa({p3i}, {ci[0]}, {p3r}, {ci[3]}, {cr[3]}, {proj2(ci[:3], 0)}, {m3}, P.fa_r_cap(i, t, hw))"
out.append(f'''def P.r1.instr_agent(+i: C.Ident, +t: C.Target) -> {{Laws.Laws.wf(i) == True{{}} : Bool}} ->
  {EQ(IMP("C.Core.may_instr_agent(i, t)", "C.Core.may_instr_agent(C.Core.root(i), t)"))}:
  hw => P.and_mono({prefix(ci, 4)}, {ci[4]}, {prefix(cr, 4)}, {cr[4]}, {cf}, P.imp_refl({ci[4]}))
''')
def mf_goal(I): return EQ(IMP(f"C.Core.messages_first({I}, t)", f"C.Core.fits_agent(C.Core.root({I}), t)"))
AGI = "C.Agent{m, id, st, ar}"
out.append(f'''def P.mf_r(+i: C.Ident, +t: C.Target) ->
  {mf_goal("i")}:
  match i:
    case C.User{{m}}:
      {{==}}
    case C.Token{{m, l}}:
      {{==}}
    case {AGI}:
      P.mf_shape(C.Core.has_pack(st), C.Core.sender_on(C.User{{m}}), C.Core.in_reach({AGI}, C.Target.room(t)), C.Core.fits(C.User{{m}}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t)))
    case C.AppToken{{m, o, x}}:
      {{==}}
    case C.Run{{m, t2}}:
      {{==}}
''')
ci = CHAINS["message"][1]("i")
G = "C.Core.may_message(i, t, heard)"
RR = "C.Core.in_reach(C.Core.root(i), C.Target.room(t))"
AA = "(C.Ident.is_agent(i) || C.Ident.is_app(i))"
MR = "C.Core.may_message(C.Core.root(i), t, heard)"
h1 = f"P.imp_trans({G}, {ci[2]}, {RR} || {AA}, {proj2(ci, 2)}, P.msg_room_r(i, t))"
h2 = (f"P.msg_root({ci[0]}, {ci[1]}, {ci[2]}, {ci[3]}, {ci[4]}, C.Core.fits_agent(i, t), C.Core.heard_counts(i, heard), C.Core.messages_first(i, t), C.Core.is_self(i, t), "
      f"C.Core.area(C.Core.root(i), C.AAgents{{}}, C.LWrite{{}}), {RR}, C.Core.fits_agent(C.Core.root(i), t), heard, P.msg_area_r(i), P.fa_mono(i, t), P.heard_r(i, heard), P.mf_r(i, t))")
out.append(f'''def P.r1.message(+i: C.Ident, +t: C.Target, +heard: Bool) ->
  {EQ(IMP(G, f"{MR} || ({AA} && Bool.not({RR}))"))}:
  P.msg_shape({G}, {RR}, {AA}, {MR}, {h1}, {h2})
''')
ci, cr = CHAINS["kill"][1]("i"), CHAINS["kill"][1]("C.Core.root(i)")
m3 = mono(ci[:3], cr[:3], [it(ci[0]), "P.reach_r(i, C.Target.room(t))", area_p("AAgentManagement")])
out.append(f'''def P.r1.kill(+i: C.Ident, +t: C.Target) -> {{Laws.Laws.wf(i) == True{{}} : Bool}} ->
  {EQ(IMP("C.Core.may_kill(i, t)", "C.Core.may_kill(C.Core.root(i), t)"))}:
  hw => P.capfa({prefix(ci, 3)}, {ci[2]}, {prefix(cr, 3)}, {ci[3]}, {cr[3]}, {proj2(ci[:3], 2)}, {m3}, P.fa_r_area(i, t, hw))
''')
# r1 and the law
NAME = {"Spawn":"spawn","Revive":"revive","Kill":"kill","SetAccess":"set_access","SetManager":"set_manager","Message":"message","Answer":"answer",
        "InstrAgent":"instr_agent","InstrMember":"instr_member","InstrOffice":"instr_office","InstrRoom":"instr_room","Notes":"notes","Memory":"memory",
        "Task":"task","Chat":"chat","Schedule":"schedule","Hook":"hook","RegisterApp":"app","CreateMember":"create_member"}
CALLARGS = {"Answer":"asked"}
L = ["def P.r1(+i: C.Ident, +s: C.Step) -> {Laws.Laws.wf(i) == True{} : Bool} ->",
     "  {C.Core.imp(C.Core.decide(i, s), C.Core.decide(C.Core.root(i), s) || Laws.Laws.excepted(i, s)) == True{} : Bool}:",
     "  match s:"]
for ctor, args, ch in STEPS:
  pat = f"C.{ctor}{{{args}}}"
  D, R = f"C.Core.decide(i, {pat})", f"C.Core.decide(C.Core.root(i), {pat})"
  L.append(f"    case {pat}:")
  a = CALLARGS.get(ctor, args)
  a = ", " + a if a else ""
  if ctor == "Kill":
    L.append(f"      hw => P.weak({D}, {R}, P.r1.kill(i, t, hw))")
  elif ctor == "Message":
    L.append("      hw => P.r1.message(i, t, heard)")
  elif ctor == "Shell":
    L.append("      hw => P.shell_r(i, hw)")
  elif ctor == "OwnerBrowser":
    L.append(f"      hw => P.weak({D}, {R}, P.ob_r(i, c))")
  elif NAME[ctor] in ("set_manager", "instr_agent"):
    L.append(f"      hw => P.weak({D}, {R}, P.r1.{NAME[ctor]}(i{a}, hw))")
  else:
    L.append(f"      hw => P.weak({D}, {R}, P.r1.{NAME[ctor]}(i{a}))")
out.append("\n".join(L) + "\n")
out.append('''
def Laws.within_root(i, s):
  P.law1(Laws.Laws.wf(i), C.Core.decide(i, s), C.Core.decide(C.Core.root(i), s), Laws.Laws.excepted(i, s), P.r1(i, s))
''')
if __name__ == "__main__":
  print("\n".join(out))
