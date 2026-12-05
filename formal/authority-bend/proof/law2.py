import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chains import *
from law3 import STEPS
out = []
FA = ["AOffice","ARooms","AFiles","AMemory","ASkills","ASchedules","AApps","AWebhooks","AEnvironment"]
AREAS = ["AOffice","ARooms","AAgents","AAgentManagement","ALogs","AFiles","ATasks","AAsks","AMembersChat","ADirectMessages","AMemory","ASkills","ASchedules","AApps","AWebhooks","APager","AEnvironment","AVoice"]
names = ["office","rooms","agents","agentManagement","logs","files","tasks","asks","membersChat","directMessages","memory","skills","schedules","apps","webhooks","pager","environment","voice"]
iw = lambda v: f"C.Level.is_write({v})"
fav = [names[AREAS.index(a)] for a in FA]
def or_prefix(k):
  t = iw(fav[0])
  for v in fav[1:k]:
    t = f"({t} || {iw(v)})"
  return t
out.append('''
# Projections and small steps
# ---------------------------

def P.proj_l(+a: Bool, +b: Bool) -> {C.Core.imp(a && b, a) == True{} : Bool}:
  match a b:
    case False{} b:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def P.proj_r(+a: Bool, +b: Bool) -> {C.Core.imp(a && b, b) == True{} : Bool}:
  match a:
    case False{}:
      {==}
    case True{}:
      P.imp_refl(b)

def P.from_false(+a: Bool, +c: Bool) -> {C.Core.imp(a, False{}) == True{} : Bool} ->
  {C.Core.imp(a, c) == True{} : Bool}:
  h => P.imp_trans(a, False{}, c, h, {==})

def P.wt_false(+x: Bool, +d: Bool, +c: Bool) -> {C.Core.imp((x && False{}) && d, c) == True{} : Bool}:
  match x:
    case False{}:
      {==}
    case True{}:
      {==}

def P.mp1(+k: Bool, +f: Bool) -> {C.Core.imp(k && C.Core.imp(k && True{}, f), f) == True{} : Bool}:
  match k:
    case False{}:
      {==}
    case True{}:
      P.imp_refl(f)

def P.mp2(+k: Bool, +f: Bool) -> {C.Core.imp(k && ((Bool.not(k && True{}) || False{}) || f), f) == True{} : Bool}:
  match k:
    case False{}:
      {==}
    case True{}:
      P.imp_refl(f)

# A fit is only ever to an agent below Standard.
def P.fits_below(+i: C.Ident, +stop: C.Stop, +room: Nat, +mgr: C.Member) ->
  {C.Core.imp(C.Core.fits(i, stop, room, mgr), C.Core.below(stop)) == True{} : Bool}:
  match stop:
    case C.SChat{}:
      P.imp_true(C.Core.fits(i, C.SChat{}, room, mgr))
    case C.SOffice{}:
      P.imp_true(C.Core.fits(i, C.SOffice{}, room, mgr))
    case C.SFolder{}:
      P.imp_true(C.Core.fits(i, C.SFolder{}, room, mgr))
    case C.SWeb{}:
      P.imp_true(C.Core.fits(i, C.SWeb{}, room, mgr))
    case C.SStandard{}:
      {==}
    case C.SPrivileged{}:
      {==}

def P.nor_l(+a: Bool, +b: Bool) -> {Bool.not(a || b) == True{} : Bool} -> {Bool.not(a) == True{} : Bool}:
  match a:
    case False{}:
      h => {==}
    case True{}:
      h => h

def P.nor_r(+a: Bool, +b: Bool) -> {Bool.not(a || b) == True{} : Bool} -> {Bool.not(b) == True{} : Bool}:
  match a:
    case False{}:
      h => h
    case True{}:
      h => P.ex_falso({Bool.not(b) == True{} : Bool}, P.absurd(h))

def P.nw_zero(+l: C.Level) -> {Bool.not(C.Level.is_write(l)) == True{} : Bool} ->
  {C.Core.imp(C.Level.ok(l, C.LWrite{}), False{}) == True{} : Bool}:
  match l:
    case C.LNone{}:
      h => {==}
    case C.LRead{}:
      h => {==}
    case C.LWrite{}:
      h => P.ex_falso({C.Core.imp(True{}, False{}) == True{} : Bool}, P.absurd(h))

# Areas that count for the rule have no write in a full-access area.
def P.counts_zero(+k: Bool, +w: Bool) -> ({k == True{} : Bool} -> {C.Core.imp(w, False{}) == True{} : Bool}) ->
  {C.Core.imp(k && w, False{}) == True{} : Bool}:
  match k:
    case False{}:
      h => {==}
    case True{}:
      h => h({==})
''')
LAW2_LEMMAS = r'''
# A replies-only token's areas count for the rule: auth-middleware.ts lowers
# its full-access writes to read (repliesOnlyLimits), and a pack only lowers
# them further.
def P.not_from(+c: Bool) -> {C.Core.imp(c, False{}) == True{} : Bool} ->
  {Bool.not(c) == True{} : Bool}:
  match c:
    case False{}:
      h => {==}
    case True{}:
      h => h

def P.or_false(+a: Bool, +b: Bool, +c: Bool) -> {C.Core.imp(a, c) == True{} : Bool} ->
  {C.Core.imp(b, c) == True{} : Bool} -> {C.Core.imp(a || b, c) == True{} : Bool}:
  match a:
    case False{}:
      h1 => h2 => h2
    case True{}:
      h1 => h2 => h1

def P.iw_cap(+l: C.Level) ->
  {C.Core.imp(C.Level.is_write(C.Level.cap_read(l)), False{}) == True{} : Bool}:
  match l:
    case C.LNone{}:
      {==}
    case C.LRead{}:
      {==}
    case C.LWrite{}:
      {==}

def P.iw_min_cap(+l: C.Level, +p: C.Level) ->
  {C.Core.imp(C.Level.is_write(C.Level.min(C.Level.cap_read(l), p)), False{}) == True{} : Bool}:
  match l p:
    case C.LNone{} p:
      {==}
    case C.LRead{} C.LNone{}:
      {==}
    case C.LRead{} C.LRead{}:
      {==}
    case C.LRead{} C.LWrite{}:
      {==}
    case C.LWrite{} C.LNone{}:
      {==}
    case C.LWrite{} C.LRead{}:
      {==}
    case C.LWrite{} C.LWrite{}:
      {==}

# With the counts of a replies-only token known, its text steps follow from
# the proof that assumed it.
def P.use_k(+k: Bool, +d: Bool, +c: Bool) -> {k == True{} : Bool} ->
  {C.Core.imp(k && d, c) == True{} : Bool} -> {C.Core.imp(d, c) == True{} : Bool}:
  match k:
    case True{}:
      hk => h => h
    case False{}:
      hk => h => P.ex_falso({C.Core.imp(d, c) == True{} : Bool}, P.absurd(hk))
'''

iwv = lambda v: f"C.Level.is_write({v})"
def nfw_chain(f):
  # The or-chain of Areas.counts over FAI, and the proof that it is false.
  t = iwv(f(FAI[0])); pr = None
  terms = [t]
  for k in FAI[1:]:
    t = f"({t} || {iwv(f(k))})"; terms.append(t)
  return terms
FAI = [0,1,5,10,11,12,13,14,16]
X18 = ", ".join(f"x{k}" for k in range(18)); P18 = ", ".join(f"p{k}" for k in range(18))
def chain_false(terms, f, lem):
  pr = lem(FAI[0])
  for j in range(1, len(FAI)):
    pr = f"P.or_false({terms[j-1]}, {iwv(f(FAI[j]))}, False{{}}, {pr}, {lem(FAI[j])})"
  return pr
def capx(k): return f"C.Level.cap_read(x{k})" if k in FAI or k == 3 else f"x{k}"
t1 = nfw_chain(capx)
pr1 = chain_false(t1, capx, lambda k: f"P.iw_cap(x{k})")
minx = lambda k: f"C.Level.min({capx(k)}, p{k})"
t2 = nfw_chain(minx)
pr2 = chain_false(t2, minx, lambda k: f"P.iw_min_cap(x{k}, p{k})")
out.append(LAW2_LEMMAS)
out.append(f"""def P.counts_nfw(+x: C.Areas) ->
  {{C.Areas.counts(C.Areas.replies_read(x)) == True{{}} : Bool}}:
  match x:
    case C.Areas{{{X18}}}:
      P.not_from({t1[-1]}, {pr1})

def P.counts_nfw_inter(+x: C.Areas, +p: C.Areas) ->
  {{C.Areas.counts(C.Areas.inter(C.Areas.replies_read(x), p)) == True{{}} : Bool}}:
  match x p:
    case C.Areas{{{X18}}} C.Areas{{{P18}}}:
      P.not_from({t2[-1]}, {pr2})

def P.counts_replies(+x: C.Areas, +m: C.Member) ->
  {{C.Areas.counts(C.Core.cut(C.Areas.replies_read(x), m)) == True{{}} : Bool}}:
  match m:
    case C.Member{{id, role, pack, rooms, os}}:
      match role:
        case C.ROwner{{}}:
          P.counts_nfw(x)
        case C.RMember{{}}:
          match pack:
            case C.NoPack{{}}:
              P.counts_nfw(x)
            case C.Pack{{pa, c}}:
              P.counts_nfw_inter(x, pa)
""")
xs = ", ".join(names)
for j, a in enumerate(FA):
  k = j + 1
  # from not(chain of 9) derive not(iw(target))
  full = or_prefix(9)
  h = "e"
  for n in range(9, k, -1):
    h = f"P.nor_l({or_prefix(n-1)}, {iw(fav[n-1])}, {h})"
  if k == 1:
    pass
  else:
    h = f"P.nor_r({or_prefix(k-1)}, {iw(fav[k-1])}, {h})"
  out.append(f'''def P.fa_zero.{a}(+x: C.Areas) ->
  {{C.Core.imp(C.Areas.counts(x) && C.Level.ok(C.Areas.get(x, C.{a}{{}}), C.LWrite{{}}), False{{}}) == True{{}} : Bool}}:
  match x:
    case C.Areas{{{xs}}}:
      P.counts_zero(C.Areas.counts(C.Areas{{{xs}}}), C.Level.ok({fav[j]}, C.LWrite{{}}),
        e => P.nw_zero({fav[j]}, {h}))
''')

def proj2(cs, k):
  n = len(cs)
  target = cs[k]
  # step: imp(prefix(cs, n), target)
  if k == 0 and n == 1:
    return f"P.imp_refl({cs[0]})"
  def go(m):
    # proof of imp(prefix(cs, m), target), m > k
    if m == k + 1:
      if k == 0:
        return f"P.imp_refl({cs[0]})" if m == 1 else None
      return f"P.proj_r({prefix(cs, k)}, {cs[k]})"
    return f"P.imp_trans({prefix(cs, m)}, {prefix(cs, m-1)}, {target}, P.proj_l({prefix(cs, m-1)}, {cs[m-1]}), {go(m-1)})"
  return go(n)

AREA_IDX = {ch: (aidx(ch, a), a) for ch, a in [("memory","AMemory"),("instr_member","AOffice"),("instr_office","AOffice"),("instr_room","ARooms"),("notes","AEnvironment"),("schedule","ASchedules"),("hook","AWebhooks"),("app","AApps")]}
TEXTSTEPS = {"Message","Answer","Task","Chat","Memory","InstrAgent","InstrMember","InstrOffice","InstrRoom","Notes","Schedule","Hook","RegisterApp","Spawn"}

def agent_case(stop):
  I = f"C.Agent{{m, id, C.{stop}{{}}, ar}}"
  L = [f"def P.lim2a.agent.{stop}(+m: C.Member, +id: Nat, +ar: Nat, +s: C.Step) ->",
       f"  {{C.Core.imp(Laws.Laws.limited_write({I}, s), Bool.not(C.Mark.trusted(C.Core.mark({I}, s))) || Laws.Laws.reader_below(s)) == True{{}} : Bool}}:",
       "  match s:"]
  for ctor, args, ch in STEPS:
    pat = f"C.{ctor}{{{args}}}"
    L.append(f"    case {pat}:")
    if ctor not in TEXTSTEPS or ctor in ("Answer","InstrAgent","InstrMember","InstrOffice","InstrRoom","Notes"):
      L.append("      {==}")
    elif ctor in ("Message","Task","Chat"):
      L.append(f"      P.imp_true(C.Core.decide({I}, {pat}))")
    else:
      zi = {"Memory":"AMemory","Spawn":"AAgentManagement","Schedule":"ASchedules","Hook":"AWebhooks","RegisterApp":"AApps"}[ctor]
      zi = (aidx(ch, zi), zi)
      cs = CHAINS[ch][1](I)
      z = zero(cs, zi[0], f"P.below_area(m, id, C.{stop}{{}}, ar, C.{zi[1]}{{}}, {{==}})")
      rb = "C.Core.below(stop)" if ctor == "Spawn" else "False{}"
      L.append(f"      P.from_false(C.Core.decide({I}, {pat}), {rb}, {z})")
  return "\n".join(L) + "\n"
for st in ["SChat","SOffice","SFolder","SWeb"]:
  out.append(agent_case(st))

def token_case():
  I = "C.Token{m, C.Limits{la, lr, True{}}}"
  K = f"C.Areas.counts(C.Core.areas({I}))"
  L = [f"def P.lim2a.token(+m: C.Member, +la: C.Areas, +lr: C.Rooms.Limit, +s: C.Step) ->",
       f"  {{C.Core.imp(Laws.Laws.limited_write({I}, s), Bool.not(C.Mark.trusted(C.Core.mark({I}, s))) || Laws.Laws.reader_below(s)) == True{{}} : Bool}}:",
       "  match s:"]
  for ctor, args, ch in STEPS:
    pat = f"C.{ctor}{{{args}}}"
    D = f"C.Core.decide({I}, {pat})"
    L.append(f"    case {pat}:")
    if ctor not in TEXTSTEPS:
      L.append(f"      P.wt_false(True{{}}, {D}, Bool.not(C.Mark.trusted(C.Core.mark({I}, {pat}))) || Laws.Laws.reader_below({pat}))")
    elif ctor in ("Message","Answer"):
      L.append(f"      P.imp_true(Laws.Laws.limited_write({I}, {pat}))")
    elif ctor in ("Task","Chat"):
      # writesAsData marks every text of a replies-only token.
      L.append(f"      P.imp_true({D})")
    elif ch in AREA_IDX:
      k, a = AREA_IDX[ch]
      cs = CHAINS[ch][1](I)
      ar = cs[k]
      ext = proj2(cs, k)
      h = f"P.imp_trans({K} && {D}, {K} && {ar}, False{{}}, P.and_mono({K}, {D}, {K}, {ar}, P.imp_refl({K}), {ext}), P.fa_zero.{a}(C.Core.areas({I})))"
      L.append(f"      P.use_k({K}, {D}, False{{}}, P.counts_replies(la, m), {h})")
    elif ctor == "Spawn":
      cs = CHAINS["spawn"][1](I)
      last = cs[-1]
      F = f"C.Core.fits({I}, stop, room, C.Ident.member({I}))"
      h = f"P.imp_trans({K} && {D}, {K} && {last}, C.Core.below(stop), P.and_mono({K}, {D}, {K}, {last}, P.imp_refl({K}), {proj2(cs, len(cs)-1)}), P.imp_trans({K} && {last}, {F}, C.Core.below(stop), P.mp1({K}, {F}), P.fits_below({I}, stop, room, C.Ident.member({I}))))"
      L.append(f"      P.use_k({K}, {D}, C.Core.below(stop), P.counts_replies(la, m), {h})")
    elif ctor == "InstrAgent":
      cs = CHAINS["instr_agent"][1](I)
      fa = cs[3]
      F = f"C.Core.fits({I}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t))"
      h = f"P.imp_trans({K} && {D}, {K} && {fa}, C.Core.below(C.Target.stop(t)), P.and_mono({K}, {D}, {K}, {fa}, P.imp_refl({K}), {proj2(cs, 3)}), P.imp_trans({K} && {fa}, {F}, C.Core.below(C.Target.stop(t)), P.mp2({K}, {F}), P.fits_below({I}, C.Target.stop(t), C.Target.room(t), C.Target.mgr(t))))"
      L.append(f"      P.use_k({K}, {D}, C.Core.below(C.Target.stop(t)), P.counts_replies(la, m), {h})")
  return "\n".join(L) + "\n"
out.append(token_case())
out.append('''
def Laws.limited_text_marked(w, s):
  match w:
    case C.User{m}:
      {==}
    case C.Token{m, l}:
      match l:
        case C.Limits{la, lr, lp}:
          match lp:
            case False{}:
              {==}
            case True{}:
              P.lim2a.token(m, la, lr, s)
    case C.Agent{m, id, st, ar}:
      match st:
        case C.SChat{}:
          P.lim2a.agent.SChat(m, id, ar, s)
        case C.SOffice{}:
          P.lim2a.agent.SOffice(m, id, ar, s)
        case C.SFolder{}:
          P.lim2a.agent.SFolder(m, id, ar, s)
        case C.SWeb{}:
          P.lim2a.agent.SWeb(m, id, ar, s)
        case C.SStandard{}:
          {==}
        case C.SPrivileged{}:
          {==}
    case C.AppToken{m, o, x}:
      {==}
    case C.Run{m, t}:
      {==}
''')
if __name__ == "__main__":
  print("\n".join(out))
