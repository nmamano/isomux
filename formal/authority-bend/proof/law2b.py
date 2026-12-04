import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from law3 import STEPS
out = ['''
def P.two_b(+l: Bool, +t: Bool, +r: Bool, +d: Bool, +q: Bool, +x: Bool) ->
  {C.Core.imp(l, Bool.not(t) || r) == True{} : Bool} ->
  {C.Core.imp(r && d, x) == True{} : Bool} ->
  {C.Core.imp((l && d) && (t && q), x) == True{} : Bool}:
  match l t r d:
    case False{} t r d:
      h1 => h2 => {==}
    case True{} False{} r False{}:
      h1 => h2 => {==}
    case True{} False{} r True{}:
      h1 => h2 => {==}
    case True{} True{} False{} d:
      h1 => h2 => P.ex_falso({C.Core.imp(d && q, x) == True{} : Bool}, P.absurd(h1))
    case True{} True{} True{} False{}:
      h1 => h2 => {==}
    case True{} True{} True{} True{}:
      h1 => h2 => P.imp_trans(q, True{}, x, P.imp_true(q), h2)
''']
L = ["def P.reader_text(+w: C.Ident, +s: C.Step, +other: C.Ident, +id: Nat, +a: C.Step) ->",
     "  {C.Core.imp(Laws.Laws.reader_below(s) && C.Core.decide(C.Core.reader(w, s, other, id), a), C.Core.text_only(a)) == True{} : Bool}:",
     "  match s:"]
for ctor, args, ch in STEPS:
  L.append(f"    case C.{ctor}{{{args}}}:")
  if ctor == "Spawn":
    L.append("      Laws.below_standard_text_only(C.Ident.member(w), id, stop, room, a)")
  elif ctor in ("Message", "Answer", "InstrAgent"):
    L.append("      match t:")
    L.append("        case C.Target{tid, ts, tr, tm, tsp}:")
    L.append("          Laws.below_standard_text_only(tm, tid, ts, tr, a)")
  else:
    L.append("      {==}")
out.append("\n".join(L) + "\n")
mk = "C.Core.mark(w, s)"
out.append(f'''
def Laws.limited_text_never_privileged(w, s, other, id, a, b):
  P.two_b(Laws.Laws.limited_write(w, s), C.Mark.trusted({mk}), Laws.Laws.reader_below(s),
    C.Core.decide(C.Core.reader(w, s, other, id), a),
    C.Core.imp(C.Core.privileged_step(a), C.Mark.is_member({mk}) || (C.Mark.is_same_mgr({mk}) && b)),
    C.Core.text_only(a), Laws.limited_text_marked(w, s), P.reader_text(w, s, other, id, a))
''')
if __name__ == "__main__":
  print("\n".join(out))
