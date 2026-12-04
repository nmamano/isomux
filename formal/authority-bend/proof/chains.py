# The conjuncts of each guard in core.bend, left to right, with I the
# identity. && is left-associative: a chain c1 && c2 && c3 is
# Bool.and(Bool.and(c1, c2), c3).
W = "C.LWrite{}"
def cap(I, c): return f"C.Core.cap({I}, C.{c}{{}})"
def area(I, a): return f"C.Core.area({I}, C.{a}{{}}, {W})"
def mem(I): return f"C.Ident.member({I})"

CHAINS = {
  "spawn": (["room", "stop"], lambda I: [
    f"({cap(I,'CAgentManage')} || {cap(I,'CAgentSpawn')})",
    area(I, "AAgentManagement"),
    f"C.Core.in_reach({I}, room)",
    "Bool.not(C.Core.is_privileged(stop))",
    f"Bool.not(C.Core.above_ceiling({mem(I)}, stop))",
    f"C.Core.imp(C.Core.sender_on({I}), C.Core.fits({I}, stop, room, {mem(I)}))"]),
  "revive": (["t", "room"], lambda I: [
    cap(I, "CAgentManage"),
    area(I, "AAgentManagement"),
    f"C.Core.in_reach({I}, room)",
    f"C.Core.in_reach({I}, C.Target.room(t))",
    f"C.Core.imp(C.Member.isolated({mem(I)}), Nat.is_eq(C.Member.id(C.Target.mgr(t)), C.Member.id({mem(I)})))",
    f"C.Core.imp(C.Core.sender_on({I}), C.Core.fits({I}, C.Core.clamp(C.Target.mgr(t), C.Target.stop(t)), room, C.Target.mgr(t)))"]),
  "kill": (["t"], lambda I: [
    f"({cap(I,'CAgentManage')} || ({cap(I,'CAgentSpawn')} && C.Core.spawned({I}, t)))",
    f"C.Core.in_reach({I}, C.Target.room(t))",
    area(I, "AAgentManagement"),
    f"C.Core.fits_agent({I}, t)"]),
  "set_access": (["t", "stop"], lambda I: [
    f"C.Ident.is_user({I})",
    cap(I, "CAgentPrivilege"),
    f"(C.Member.is_owner({mem(I)}) || Nat.is_eq(C.Member.id(C.Target.mgr(t)), C.Member.id({mem(I)})))",
    area(I, "AAgentManagement"),
    "Bool.not(C.Core.above_ceiling(C.Target.mgr(t), stop))",
    f"C.Core.reach_ok({I}, t)",
    f"C.Core.imp(C.Core.sender_on({I}), C.Core.fits({I}, stop, C.Target.room(t), C.Target.mgr(t)))"]),
  "set_manager": (["t"], lambda I: [
    cap(I, "CAgentManage"),
    f"C.Core.owner_reach({I})",
    area(I, "AAgentManagement"),
    f"C.Core.fits_agent({I}, t)"]),
  "message": (["t", "heard"], lambda I: [
    f"C.Core.msg_cap({I})",
    f"C.Core.msg_area({I})",
    f"C.Core.msg_room({I}, t)",
    f"C.Core.msg_target_ok({I}, t)",
    f"C.Core.replies_ok({I}, heard)",
    f"(C.Core.fits_agent({I}, t) || C.Core.heard_counts({I}, heard))",
    f"Bool.not(C.Core.is_self({I}, t))"]),
  "answer": (["asked"], lambda I: [
    f"(C.Ident.is_user({I}) || C.Ident.is_token({I}))",
    f"({cap(I,'CAgentConverse')} || {cap(I,'CSendMessage')})",
    area(I, "AAsks"),
    "asked"]),
  "instr_agent": (["t"], lambda I: [
    cap(I, "CAgentManage"),
    area(I, "AAgentManagement"),
    f"C.Core.in_reach({I}, C.Target.room(t))",
    f"C.Core.fits_agent({I}, t)",
    f"C.Core.reach_ok({I}, t)"]),
  "instr_member": (["who"], lambda I: [
    f"({cap(I,'CUserSelf')} || {cap(I,'CUserAdmin')} || {cap(I,'CUserPrompt')})",
    area(I, "AOffice"),
    f"(Nat.is_eq(who, C.Member.id({mem(I)})) || C.Core.owner_reach({I}))"]),
  "instr_office": ([], lambda I: [
    cap(I, "COfficeSettings"),
    area(I, "AOffice"),
    f"C.Core.owner_reach({I})"]),
  "instr_room": (["room"], lambda I: [
    cap(I, "CRoomManage"),
    area(I, "ARooms"),
    f"C.Core.in_reach({I}, room)",
    f"Bool.not(C.Member.isolated({mem(I)}))"]),
  "notes": (["sc"], lambda I: [
    cap(I, "CIntegrationManage"),
    area(I, "AEnvironment"),
    f"C.Core.notes_scope({I}, sc)"]),
  "memory": (["sc"], lambda I: [
    cap(I, "CMemoryWrite"),
    area(I, "AMemory"),
    f"C.Core.memory_scope({I}, sc)",
    f"Bool.not(C.Ident.replies({I}))"]),
  "task": (["sc"], lambda I: [
    cap(I, "CTaskWrite"),
    area(I, "ATasks"),
    f"C.Core.task_scope({I}, sc)"]),
  "chat": (["room"], lambda I: [
    cap(I, "CChatRoom"),
    area(I, "AMembersChat"),
    f"C.Core.in_reach({I}, room)",
    f"C.Core.own_room({I}, room)"]),
  "schedule": (["x"], lambda I: [
    f"({cap(I,'CCronManage')} || {cap(I,'CCronOwn')})",
    f"Bool.not(C.Ident.is_app({I}))",
    area(I, "ASchedules"),
    f"C.Core.not_below({I})",
    f"C.Core.schedule_target({I}, x)"]),
  "hook": (["h"], lambda I: [
    cap(I, "CWebhookWrite"),
    area(I, "AWebhooks"),
    f"C.Core.hook_target({I}, h)"]),
  "app": ([], lambda I: [
    cap(I, "CAppWrite"),
    area(I, "AApps")]),
  "create_member": (["role", "packed"], lambda I: [
    area(I, "AOffice"),
    "C.Core.imp(packed, C.Role.is_member(role))",
    f"((C.Ident.is_user({I}) && {cap(I,'CUserAdmin')} && C.Member.is_owner({mem(I)})) || (Bool.not(C.Ident.is_user({I})) && {cap(I,'CUserCreate')} && C.Core.owner_reach({I}) && C.Role.is_member(role)))"]),
}

def aidx(ch, a):
  # the index of the area conjunct of area a in guard ch
  return CHAINS[ch][1]("I").index(area("I", a))

def prefix(cs, k):
  # the term of the first k conjuncts, left-associated
  t = cs[0]
  for c in cs[1:k]:
    t = f"({t} && {c})"
  return t

def zero(cs, z, h):
  # a proof of imp(chain, False) from h : imp(cs[z], False)
  p = h if z == 0 else f"P.z_r({prefix(cs, z)}, {cs[z]}, {h})"
  for k in range(z + 1, len(cs)):
    p = f"P.z_l({prefix(cs, k)}, {cs[k]}, {p})"
  return p

def mono(cs, rs, ps):
  # a proof of imp(chain cs, chain rs) from ps[k] : imp(cs[k], rs[k])
  p = ps[0]
  for k in range(1, len(cs)):
    p = f"P.and_mono({prefix(cs, k)}, {cs[k]}, {prefix(rs, k)}, {rs[k]}, {p}, {ps[k]})"
  return p
