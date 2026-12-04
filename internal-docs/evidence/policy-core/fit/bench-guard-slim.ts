// The same guard with a slim slice: rooms as strings, no Room entities, and
// the one wroteTo fact the rule needs as a context boolean.
import * as cedar from "@cedar-policy/cedar-wasm/nodejs";
const schema = `
entity Member = { role: String, rooms: Set<String>, packAgents: Long };
entity Agent = { room: String, managerRooms: Set<String>, stopRank: Long };
action sendMessage appliesTo { principal: Member, resource: Agent, context: { steer: Bool, heardFrom: Bool } };
`;
const policies = `
permit (principal is Member, action == Action::"sendMessage", resource is Agent)
when { principal.role == "owner" || (principal.rooms.contains(resource.room) && principal.rooms.containsAll(resource.managerRooms)) };
forbid (principal is Member, action == Action::"sendMessage", resource is Agent)
when { principal.packAgents < 2 && resource.stopRank > 1 };
`;
cedar.preparsePolicySet("g", { staticPolicies: policies }); cedar.preparseSchema("g", schema);
const rooms = Array.from({ length: 20 }, (_, i) => `room-${i}-xxxxxxxx`);
const entities = [
  { uid: { type: "Member", id: "m" }, parents: [], attrs: { role: "member", rooms, packAgents: 2 } },
  { uid: { type: "Agent", id: "agent-1774747441394-bm2g" }, parents: [], attrs: { room: rooms[3], managerRooms: rooms.slice(0, 10), stopRank: 4 } },
];
for (const validateRequest of [true, false]) {
  const N = 10000; const t0 = performance.now(); let d = "";
  for (let i = 0; i < N; i++) {
    const r = cedar.statefulIsAuthorized({ principal: { type: "Member", id: "m" }, action: { type: "Action", id: "sendMessage" }, resource: { type: "Agent", id: "agent-1774747441394-bm2g" }, context: { steer: false, heardFrom: false }, preparsedPolicySetId: "g", ...(validateRequest ? { preparsedSchemaName: "g" } : {}), validateRequest, entities });
    if (r.type === "success") d = r.response.decision; else d = JSON.stringify(r.errors).slice(0, 300);
  }
  console.log(`validateRequest=${validateRequest} decision=${d} usPerCall=${((performance.now() - t0) * 1000 / N).toFixed(1)}`);
}
