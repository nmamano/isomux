import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from chains import *
STEPS = [("Spawn","room, stop","spawn"),("Revive","t, room","revive"),("Kill","t","kill"),("SetAccess","t, stop","set_access"),("SetManager","t","set_manager"),("Message","t, heard","message"),("Answer","t, asked","answer"),("InstrAgent","t","instr_agent"),("InstrMember","who","instr_member"),("InstrOffice","","instr_office"),("InstrRoom","room","instr_room"),("Notes","sc","notes"),("Memory","sc","memory"),("Task","sc","task"),("Chat","room","chat"),("Schedule","x","schedule"),("Hook","h","hook"),("RegisterApp","","app"),("Shell","",None),("CreateMember","role, packed","create_member"),("OwnerBrowser","c",None)]
TEXT = {"Message","Answer","Memory","Task","Chat"}
# for a below-standard agent: the conjunct that is false only by its area
ZERO = {c: (aidx(ch, a), a) for c, ch, a in [("Spawn","spawn","AAgentManagement"),("Kill","kill","AAgentManagement"),("Schedule","schedule","ASchedules"),("Hook","hook","AWebhooks"),("RegisterApp","app","AApps"),("CreateMember","create_member","AOffice")]}
out = []
out.append('''
def P.z_l(+a: Bool, +b: Bool) -> {C.Core.imp(a, False{}) == True{} : Bool} ->
  {C.Core.imp(a && b, False{}) == True{} : Bool}:
  match a:
    case False{}:
      h => {==}
    case True{}:
      h => P.ex_falso({C.Core.imp(b, False{}) == True{} : Bool}, P.absurd(h))

def P.z_r(+a: Bool, +b: Bool) -> {C.Core.imp(b, False{}) == True{} : Bool} ->
  {C.Core.imp(a && b, False{}) == True{} : Bool}:
  match a b:
    case False{} b:
      h => {==}
    case True{} False{}:
      h => {==}
    case True{} True{}:
      h => P.ex_falso({False{} == True{} : Bool}, P.absurd(h))

# An agent below Standard: its area a is not at write when its stop's grant
# has no write there (a pack only cuts).
def P.below_area(+m: C.Member, +id: Nat, +s: C.Stop, +room: Nat, +a: C.Area) ->
  {C.Core.imp(C.Level.ok(C.Areas.get(C.Core.agent_areas(s), a), C.LWrite{}), False{}) == True{} : Bool} ->
  {C.Core.imp(C.Core.area(C.Agent{m, id, s, room}, a, C.LWrite{}), False{}) == True{} : Bool}:
  h => P.imp_trans(C.Core.area(C.Agent{m, id, s, room}, a, C.LWrite{}),
    C.Level.ok(C.Areas.get(C.Core.agent_areas(s), a), C.LWrite{}), False{},
    P.area_cut(C.Core.agent_areas(s), m, a, C.LWrite{}), h)
''')
def law3_at(stop):
  I = f"C.Agent{{m, id, C.{stop}{{}}, ar}}"
  lines = [f"def P.below_text_at.{stop}(+m: C.Member, +id: Nat, +ar: Nat, +s: C.Step) ->",
           f"  {{C.Core.imp(C.Core.decide({I}, s), C.Core.text_only(s)) == True{{}} : Bool}}:",
           "  match s:"]
  for ctor, args, ch in STEPS:
    pat = f"C.{ctor}{{{args}}}"
    lines.append(f"    case {pat}:")
    if ctor in TEXT:
      lines.append(f"      P.imp_true(C.Core.decide({I}, {pat}))")
    elif ctor in ZERO:
      z, a = ZERO[ctor]
      cs = CHAINS[ch][1](I)
      h = f"P.below_area(m, id, C.{stop}{{}}, ar, C.{a}{{}}, {{==}})"
      lines.append(f"      {zero(cs, z, h)}")
    else:
      lines.append("      {==}")
  return "\n".join(lines) + "\n"
for st in ["SChat","SOffice","SFolder","SWeb"]:
  out.append(law3_at(st))
out.append('''
def Laws.below_standard_text_only(m, id, stop, room, s):
  match stop:
    case C.SChat{}:
      P.below_text_at.SChat(m, id, room, s)
    case C.SOffice{}:
      P.below_text_at.SOffice(m, id, room, s)
    case C.SFolder{}:
      P.below_text_at.SFolder(m, id, room, s)
    case C.SWeb{}:
      P.below_text_at.SWeb(m, id, room, s)
    case C.SStandard{}:
      {==}
    case C.SPrivileged{}:
      {==}
''')
if __name__ == "__main__":
  print("\n".join(out))
