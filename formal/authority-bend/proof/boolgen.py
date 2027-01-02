# Bool lemmas by case analysis that follows Bend's evaluation: and/or/imp
# reduce on their first argument only.
class F:
  pass
class V(F):
  def __init__(s, n): s.n = n
  def r(s, env): return {True: "True{}", False: "False{}"}.get(env.get(s.n), s.n)
  def e(s, env): return env.get(s.n)
class K(F):
  def __init__(s, b): s.b = b
  def r(s, env): return "True{}" if s.b else "False{}"
  def e(s, env): return s.b
class And(F):
  def __init__(s, a, b): s.a, s.b = a, b
  def r(s, env): return f"({s.a.r(env)} && {s.b.r(env)})"
  def e(s, env):
    x = s.a.e(env)
    if x is False: return False
    if x is True: return s.b.e(env)
    return None
class Or(F):
  def __init__(s, a, b): s.a, s.b = a, b
  def r(s, env): return f"({s.a.r(env)} || {s.b.r(env)})"
  def e(s, env):
    x = s.a.e(env)
    if x is True: return True
    if x is False: return s.b.e(env)
    return None
class Not(F):
  def __init__(s, a): s.a = a
  def r(s, env): return f"Bool.not({s.a.r(env)})"
  def e(s, env):
    x = s.a.e(env)
    return None if x is None else (not x)
class Imp(F):
  def __init__(s, a, b): s.a, s.b = a, b
  def r(s, env): return f"C.Core.imp({s.a.r(env)}, {s.b.r(env)})"
  def e(s, env):
    x = s.a.e(env)
    if x is False: return True
    if x is True: return s.b.e(env)
    return None

def eq(f, env): return "{" + f.r(env) + " == True{} : Bool}"

# hyps: list of (name, formula) or (name, (var, formula)) for a conditional
def lemma(name, vars, hyps, goal):
  sig = ", ".join(f"+{v}: Bool" for v in vars)
  htys = []
  for hn, h in hyps:
    if isinstance(h, tuple):
      htys.append(f"({{{h[0]} == True{{}} : Bool}} -> {eq(h[1], {})})")
    else:
      htys.append(eq(h, {}))
  lines = [f"def {name}({sig}) ->"]
  lines.append("  " + " -> ".join(htys + [eq(goal, {})]) + ":")
  hnames = " => ".join(hn for hn, _ in hyps)
  def leaf(env, ind):
    pre = " " * ind + (hnames + " => " if hyps else "")
    if goal.e(env) is True:
      return [pre + "{==}"]
    for hn, h in hyps:
      if isinstance(h, tuple):
        if env.get(h[0]) is True and h[1].e(env) is False:
          return [pre + f"P.ex_falso({eq(goal, env)}, P.absurd({hn}({{==}})))"]
      elif h.e(env) is False:
        return [pre + f"P.ex_falso({eq(goal, env)}, P.absurd({hn}))"]
    return None
  def go(k, env, ind):
    l = leaf(env, ind)
    if l is not None:
      return l
    if k == len(vars):
      raise Exception(f"{name}: not provable at {env}")
    v = vars[k]
    out = [" " * ind + f"match {v}:"]
    for b in (False, True):
      out.append(" " * (ind + 2) + f"case {'True' if b else 'False'}{{}}:")
      out += go(k + 1, {**env, v: b}, ind + 4)
    return out
  lines += go(0, {}, 2)
  return "\n".join(lines) + "\n"

v = V
out = []
# fa_shape: a write to agent t that is not t itself fits for the root too
sor, soi, sf, fi, fr = v("sor"), v("soi"), v("sf"), v("fi"), v("fr")
out.append(lemma("P.fa_shape", ["sor", "soi", "sf", "fi", "fr"],
  [("hs", Imp(sor, soi)), ("hf", ("sor", Imp(fi, fr)))],
  Imp(And(Or(Or(Not(soi), sf), fi), Not(sf)), Or(Or(Not(sor), K(False)), fr))))
c = v("c")
out.append(lemma("P.fa_cap_noself", ["sor", "soi", "c", "fi", "fr"],
  [("hs", Imp(sor, soi)), ("hf", ("sor", Imp(fi, fr)))],
  Imp(And(c, Or(Or(Not(soi), K(False)), fi)), Or(Or(Not(sor), K(False)), fr))))
x, xr, fa, hd = v("x"), v("xr"), v("fa"), v("hd")
out.append(lemma("P.msg_tail", ["x", "xr", "fa", "hd", "sf", "fr"],
  [("h1", Imp(x, xr)), ("h2", Imp(And(fa, Not(sf)), fr))],
  Imp(And(And(x, Or(fa, hd)), Not(sf)), And(And(xr, Or(fr, hd)), K(True)))))
p, pr = v("p"), v("pr")
out.append(lemma("P.capfa", ["p", "c", "pr", "f", "fr"],
  [("h0", Imp(p, c)), ("h1", Imp(p, pr)), ("h2", Imp(And(c, v("f")), fr))],
  Imp(And(p, v("f")), And(pr, fr))))
sp, cm, rch, rchr, cs, ar, arr, far = [v(n) for n in ["sp","cm","rch","rchr","cs","ar","arr","far"]]
out.append(lemma("P.kill_shape", ["sp", "cm", "rch", "rchr", "cs", "ar", "arr", "fa", "far"],
  [("h1", Imp(rch, rchr)), ("h2", Imp(ar, arr)), ("h3", Imp(And(cm, fa), far))],
  Imp(And(And(Or(And(cm, rch), And(cs, sp)), ar), fa),
      Or(And(And(Or(And(K(True), rchr), K(False)), arr), far), sp))))
g, r, a, mr = v("g"), v("r"), v("a"), v("mr")
out.append(lemma("P.msg_shape", ["g", "r", "a", "mr"],
  [("h1", Imp(g, Or(r, a))), ("h2", Imp(And(g, r), mr))],
  Imp(g, Or(mr, And(a, Not(r))))))
a0, a1, a2, a3, a4, hc, b1 = [v(n) for n in ["a0","a1","a2","a3","a4","hc","b1"]]
T_ = K(True)
mf = v("mf")
out.append(lemma("P.msg_root", ["a0", "a1", "a2", "a3", "a4", "fa", "hc", "mf", "sf", "b1", "r", "far", "hd"],
  [("hA", Imp(a1, b1)), ("hF", Imp(And(fa, Not(v("sf"))), far)), ("hH", Imp(hc, hd)), ("hM", Imp(mf, far))],
  Imp(And(And(And(And(And(And(And(a0, a1), a2), a3), a4), Or(Or(fa, hc), mf)), Not(v("sf"))), r),
      And(And(And(And(And(And(T_, b1), r), T_), T_), Or(Or(far, hd), K(False))), T_))))
# mf_shape: message-first asks that the root is no sender of the pack rule,
# and then every agent fits the root
hp, rc = v("hp"), v("rc")
out.append(lemma("P.mf_shape", ["hp", "sor", "rc", "fr"], [],
  Imp(And(And(hp, Not(sor)), rc), Or(Or(Not(sor), K(False)), fr))))
out.append(lemma("P.self_or", ["x", "e"], [], Imp(x, Or(x, v("e")))))
out.append(lemma("P.swap_t", ["c", "f"], [], Imp(And(c, v("f")), And(v("f"), K(True)))))
if __name__ == "__main__":
  print("\n".join(out))
