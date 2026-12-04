AREAS = ["AOffice","ARooms","AAgents","AAgentManagement","ALogs","AFiles","ATasks","AAsks","AMembersChat","ADirectMessages","AMemory","ASkills","ASchedules","AApps","AWebhooks","APager","AEnvironment","AVoice"]
names = ["office","rooms","agents","agentManagement","logs","files","tasks","asks","membersChat","directMessages","memory","skills","schedules","apps","webhooks","pager","environment","voice"]
FAI = [0,1,5,10,11,12,13,14,16]
out = []
out.append('''
# Law 1 lemmas
# ------------

def P.or_l_intro(+a: Bool, +b: Bool) -> {C.Core.imp(a, a || b) == True{} : Bool}:
  match a:
    case False{}:
      {==}
    case True{}:
      {==}

def P.or_r_intro(+a: Bool, +b: Bool) -> {C.Core.imp(b, a || b) == True{} : Bool}:
  match a:
    case False{}:
      P.imp_refl(b)
    case True{}:
      P.imp_true(b)

def P.or_elim(+a: Bool, +b: Bool, +c: Bool) -> {C.Core.imp(a, c) == True{} : Bool} ->
  {C.Core.imp(b, c) == True{} : Bool} -> {C.Core.imp(a || b, c) == True{} : Bool}:
  match a:
    case False{}:
      h1 => h2 => h2
    case True{}:
      h1 => h2 => h1

def P.imp_of(+a: Bool, +b: Bool) -> ({a == True{} : Bool} -> {b == True{} : Bool}) ->
  {C.Core.imp(a, b) == True{} : Bool}:
  match a:
    case False{}:
      f => {==}
    case True{}:
      f => f({==})

def P.af(+x: Bool, +c: Bool) -> {C.Core.imp(x && False{}, c) == True{} : Bool}:
  match x:
    case False{}:
      {==}
    case True{}:
      {==}

# The law's shape: an implication under wf, into a disjunction.
def P.law1(+w: Bool, +d: Bool, +r: Bool, +e: Bool) ->
  ({w == True{} : Bool} -> {C.Core.imp(d, r || e) == True{} : Bool}) ->
  {C.Core.imp(w && d, r || e) == True{} : Bool}:
  match w:
    case False{}:
      h => {==}
    case True{}:
      h => h({==})

def P.weak(+d: Bool, +r: Bool) -> {C.Core.imp(d, r) == True{} : Bool} ->
  {C.Core.imp(d, r || False{}) == True{} : Bool}:
  h => P.imp_trans(d, r, r || False{}, h, P.or_l_intro(r, False{}))

# Nat equality
def P.eq_of(+a: Nat, +b: Nat) -> {Nat.is_eq(a, b) == True{} : Bool} -> {a == b : Nat}:
  match a b:
    case 0n 0n:
      e => {==}
    case 0n 1n+bp:
      e => P.ex_falso({0n == 1n+bp : Nat}, P.absurd(e))
    case 1n+ap 0n:
      e => P.ex_falso({1n+ap == 0n : Nat}, P.absurd(e))
    case 1n+ap 1n+bp:
      e => Equal.cong(Nat, Nat, x => 1n+x, ap, bp, P.eq_of(ap, bp, e))

def P.eq_has(+xs: List<&2, Nat>, +h: Nat, +r: Nat) -> {C.Rooms.has(xs, h) == True{} : Bool} ->
  {C.Core.imp(Nat.is_eq(h, r), C.Rooms.has(xs, r)) == True{} : Bool}:
  hh => P.imp_of(Nat.is_eq(h, r), C.Rooms.has(xs, r), e =>
    %P.eq_of(h, r, e) : {C.Rooms.has(xs, _) == True{} : Bool}
    hh)

# Rooms: keep(xs, t) is a part of xs; keep(t, xs) holds only rooms of xs.
def P.keep_sub.fin(+h: Nat, +k: List<&2, Nat>, +tl: List<&2, Nat>, +r: Nat, +c: Bool) ->
  {C.Core.imp(C.Rooms.has(k, r), C.Rooms.has(tl, r)) == True{} : Bool} ->
  {C.Core.imp(C.Rooms.has(C.Rooms.keep.fin(h, k, c), r), Nat.is_eq(h, r) || C.Rooms.has(tl, r)) == True{} : Bool}:
  match c:
    case True{}:
      ih => P.or_mono(Nat.is_eq(h, r), C.Rooms.has(k, r), Nat.is_eq(h, r), C.Rooms.has(tl, r), P.imp_refl(Nat.is_eq(h, r)), ih)
    case False{}:
      ih => P.imp_trans(C.Rooms.has(k, r), C.Rooms.has(tl, r), Nat.is_eq(h, r) || C.Rooms.has(tl, r), ih, P.or_r_intro(Nat.is_eq(h, r), C.Rooms.has(tl, r)))

def P.keep_sub(+xs: List<&2, Nat>, +t: List<&2, Nat>, +r: Nat) ->
  {C.Core.imp(C.Rooms.has(C.Rooms.keep(xs, t), r), C.Rooms.has(xs, r)) == True{} : Bool}:
  match xs:
    case Nil{}:
      {==}
    case h <> tl:
      P.keep_sub.fin(h, C.Rooms.keep(tl, t), tl, r, C.Rooms.has(t, h), P.keep_sub(tl, t, r))

def P.keep_in.fin(+h: Nat, +k: List<&2, Nat>, +xs: List<&2, Nat>, +r: Nat, +c: Bool) ->
  {C.Core.imp(c, C.Rooms.has(xs, h)) == True{} : Bool} ->
  {C.Core.imp(C.Rooms.has(k, r), C.Rooms.has(xs, r)) == True{} : Bool} ->
  {C.Core.imp(C.Rooms.has(C.Rooms.keep.fin(h, k, c), r), C.Rooms.has(xs, r)) == True{} : Bool}:
  match c:
    case True{}:
      hc => ih => P.or_elim(Nat.is_eq(h, r), C.Rooms.has(k, r), C.Rooms.has(xs, r), P.eq_has(xs, h, r, hc), ih)
    case False{}:
      hc => ih => ih

def P.keep_in(+t: List<&2, Nat>, +xs: List<&2, Nat>, +r: Nat) ->
  {C.Core.imp(C.Rooms.has(C.Rooms.keep(t, xs), r), C.Rooms.has(xs, r)) == True{} : Bool}:
  match t:
    case Nil{}:
      {==}
    case h <> tl:
      P.keep_in.fin(h, C.Rooms.keep(tl, xs), xs, r, C.Rooms.has(xs, h), P.imp_refl(C.Rooms.has(xs, h)), P.keep_in(tl, xs, r))

def P.subset_keep(+ys: List<&2, Nat>, +t: List<&2, Nat>, +xs: List<&2, Nat>) ->
  {C.Core.imp(C.Rooms.subset(ys, C.Rooms.keep(t, xs)), C.Rooms.subset(ys, xs)) == True{} : Bool}:
  match ys:
    case Nil{}:
      {==}
    case h <> tl:
      P.and_mono(C.Rooms.has(C.Rooms.keep(t, xs), h), C.Rooms.subset(tl, C.Rooms.keep(t, xs)),
        C.Rooms.has(xs, h), C.Rooms.subset(tl, xs), P.keep_in(t, xs, h), P.subset_keep(tl, t, xs))

# Reach: a token's room limit only cuts its member's rooms.
def P.reach_le(+l: C.Rooms.Limit, +x: C.Reach, +r: Nat) ->
  {C.Core.imp(C.Reach.has(C.Core.reach.fin(l, x), r), C.Reach.has(x, r)) == True{} : Bool}:
  match l:
    case C.AnyRoom{}:
      P.imp_refl(C.Reach.has(x, r))
    case C.OnlyRooms{t}:
      match x:
        case C.RAll{}:
          P.imp_true(C.Rooms.has(t, r))
        case C.ROnly{xs}:
          P.keep_sub(xs, t, r)

def P.reach_r(+i: C.Ident, +r: Nat) ->
  {C.Core.imp(C.Core.in_reach(i, r), C.Core.in_reach(C.Core.root(i), r)) == True{} : Bool}:
  P.reach_le(C.Core.room_limit(i), C.Member.reach(C.Ident.member(i)), r)

def P.area_r(+i: C.Ident, +a: C.Area, +l: C.Level) ->
  {C.Core.imp(C.Core.area(i, a, l), C.Core.area(C.Core.root(i), a, l)) == True{} : Bool}:
  P.area_root(C.Core.base_areas(i), C.Ident.member(i), a, l)

def P.oreach_r(+i: C.Ident) ->
  {C.Core.imp(C.Core.owner_reach(i), C.Core.owner_reach(C.Core.root(i))) == True{} : Bool}:
  P.and_mono(C.Member.is_owner(C.Ident.member(i)), C.Rooms.Limit.none(C.Core.room_limit(i)),
    C.Member.is_owner(C.Ident.member(i)), True{}, P.imp_refl(C.Member.is_owner(C.Ident.member(i))),
    P.imp_true(C.Rooms.Limit.none(C.Core.room_limit(i))))

def P.iw_min(+x: C.Level, +p: C.Level) -> {C.Core.imp(C.Level.is_write(C.Level.min(x, p)), C.Level.is_write(p)) == True{} : Bool}:
  match x p:
    case C.LNone{} p:
      {==}
    case C.LRead{} C.LNone{}:
      {==}
    case C.LRead{} C.LRead{}:
      {==}
    case C.LRead{} C.LWrite{}:
      {==}
    case C.LWrite{} p:
      P.imp_refl(C.Level.is_write(p))
''')
X = ", ".join(f"x{k}" for k in range(18)); Pp = ", ".join(f"p{k}" for k in range(18))
iw = lambda v: f"C.Level.is_write({v})"
def orchain(f):
  t = iw(f(FAI[0]))
  ts = [t]
  for k in FAI[1:]:
    t = f"({t} || {iw(f(k))})"
    ts.append(t)
  return ts
mins = orchain(lambda k: f"C.Level.min(x{k}, p{k})")
ps = orchain(lambda k: f"p{k}")
pr = f"P.iw_min(x{FAI[0]}, p{FAI[0]})"
for j in range(1, len(FAI)):
  k = FAI[j]
  pr = f"P.or_mono({mins[j-1]}, {iw(f'C.Level.min(x{k}, p{k})')}, {ps[j-1]}, {iw(f'p{k}')}, {pr}, P.iw_min(x{k}, p{k}))"
out.append(f'''
def P.counts_inter(+x: C.Areas, +p: C.Areas) ->
  {{C.Core.imp(C.Areas.counts(C.Areas.inter(C.Areas.all(C.LWrite{{}}), p)), C.Areas.counts(C.Areas.inter(x, p))) == True{{}} : Bool}}:
  match x p:
    case C.Areas{{{X}}} C.Areas{{{Pp}}}:
      P.not_anti({ps[-1]}, {mins[-1]}, {pr})

def P.counts_r(+x: C.Areas, +m: C.Member) ->
  {{C.Core.imp(C.Areas.counts(C.Core.cut(C.Areas.all(C.LWrite{{}}), m)), C.Areas.counts(C.Core.cut(x, m))) == True{{}} : Bool}}:
  match m:
    case C.Member{{id, role, pack, rooms, os}}:
      match role:
        case C.ROwner{{}}:
          {{==}}
        case C.RMember{{}}:
          match pack:
            case C.NoPack{{}}:
              {{==}}
            case C.Pack{{pa, c}}:
              P.counts_inter(x, pa)

# The root is a sender only when the identity is one.
def P.so_r(+i: C.Ident) ->
  {{C.Core.imp(C.Core.sender_on(C.Core.root(i)), C.Core.sender_on(i)) == True{{}} : Bool}}:
  P.and_mono(C.Areas.counts(C.Core.areas(C.Core.root(i))), (False{{}} || False{{}}) || C.Member.packed(C.Ident.member(i)),
    C.Areas.counts(C.Core.areas(i)), (C.Ident.is_agent(i) || C.Ident.is_token(i)) || C.Member.packed(C.Ident.member(i)),
    P.counts_r(C.Core.base_areas(i), C.Ident.member(i)),
    P.or_mono(False{{}} || False{{}}, C.Member.packed(C.Ident.member(i)), C.Ident.is_agent(i) || C.Ident.is_token(i),
      C.Member.packed(C.Ident.member(i)), {{==}}, P.imp_refl(C.Member.packed(C.Ident.member(i)))))
''')
# grant_r
ok = lambda v, l: f"C.Level.ok({v}, C.{l}{{}})"
G = [(2,"LWrite"),(6,"LWrite"),(7,"LWrite"),(8,"LRead")]
gi = [ok(f"C.Level.min(x{k}, p{k})", l) for k,l in G]
gp = [ok(f"p{k}", l) for k,l in G]
def pre(cs, n):
  t = cs[0]
  for c in cs[1:n]:
    t = f"({t} && {c})"
  return t
pr = f"P.min_le_r(x{G[0][0]}, p{G[0][0]}, C.{G[0][1]}{{}})"
for j in range(1, 4):
  k, l = G[j]
  pr = f"P.and_mono({pre(gi, j)}, {gi[j]}, {pre(gp, j)}, {gp[j]}, {pr}, P.min_le_r(x{k}, p{k}, C.{l}{{}}))"
out.append(f'''
def P.grant_r(+x: C.Areas, +p: C.Areas) ->
  {{C.Core.imp(C.Areas.holds_grant(C.Areas.inter(x, p)), C.Areas.holds_grant(C.Areas.inter(C.Areas.all(C.LWrite{{}}), p))) == True{{}} : Bool}}:
  match x p:
    case C.Areas{{{X}}} C.Areas{{{Pp}}}:
      {pr}
''')
# ceilings
STOPS = ["SChat","SOffice","SFolder","SWeb","SStandard","SPrivileged"]
L = ["def P.ceil_agent(+c: C.Stop, +st: C.Stop, +stop: C.Stop) ->",
     "  {C.Core.imp(C.Core.includes(Bool.pick(C.Stop, Bool.not(C.Core.includes(c, st)), c, st), stop), C.Core.includes(c, stop)) == True{} : Bool}:",
     "  match c st stop:"]
for a in STOPS:
  for b in STOPS:
    for d in STOPS:
      L.append(f"    case C.{a}{{}} C.{b}{{}} C.{d}{{}}:\n      {{==}}")
out.append("\n".join(L) + "\n")
L = ["def P.ceil_token(+c: C.Stop, +stop: C.Stop) ->",
     "  {C.Core.imp(C.Core.includes(Bool.pick(C.Stop, C.Core.includes(C.SOffice{}, c), c, C.SOffice{}), stop), C.Core.includes(c, stop)) == True{} : Bool}:",
     "  match c stop:"]
for a in STOPS:
  for d in STOPS:
    L.append(f"    case C.{a}{{}} C.{d}{{}}:\n      {{==}}")
out.append("\n".join(L) + "\n")
out.append('''
def P.rfit_keep(+t: List<&2, Nat>, +xs: List<&2, Nat>, +room: Nat, +mgr: C.Member) ->
  {C.Core.imp(C.Core.rooms_fit(C.ROnly{C.Rooms.keep(t, xs)}, room, mgr), C.Core.rooms_fit(C.ROnly{xs}, room, mgr)) == True{} : Bool}:
  match mgr:
    case C.Member{id, role, pack, mr, os}:
      match role:
        case C.ROwner{}:
          {==}
        case C.RMember{}:
          P.and_mono(C.Rooms.has(C.Rooms.keep(t, xs), room), C.Rooms.subset(mr, C.Rooms.keep(t, xs)),
            C.Rooms.has(xs, room), C.Rooms.subset(mr, xs), P.keep_in(t, xs, room), P.subset_keep(mr, t, xs))
''')
if __name__ == "__main__":
  print("\n".join(out))
