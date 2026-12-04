// A route guard with realistic entity sizes: a member with 20 room grants and
// a pack, a target agent with its manager's 20 rooms and 50 tokens it wrote to.
import * as cedar from "@cedar-policy/cedar-wasm/nodejs";
const schema = `
entity Room;
entity ApiToken;
entity Member = { role: String, rooms: Set<Room>, packAgents: Long };
entity Agent = { room: Room, managerRooms: Set<Room>, wroteTo: Set<ApiToken>, stopRank: Long };
action sendMessage appliesTo { principal: Member, resource: Agent, context: { steer: Bool } };
`;
const policies = `
permit (principal is Member, action == Action::"sendMessage", resource is Agent)
when { principal.role == "owner" || (principal.rooms.contains(resource.room) && principal.rooms.containsAll(resource.managerRooms)) };
forbid (principal is Member, action == Action::"sendMessage", resource is Agent)
when { principal.packAgents < 2 && resource.stopRank > 1 };
`;
cedar.preparsePolicySet("g", { staticPolicies: policies }); cedar.preparseSchema("g", schema);
const R = (i: number) => ({ __entity: { type: "Room", id: `room-${i}-xxxxxxxx` } });
const rooms = Array.from({ length: 20 }, (_, i) => R(i));
const entities = [
  ...rooms.map((r) => ({ uid: r.__entity, attrs: {}, parents: [] })),
  { uid: { type: "Member", id: "m" }, parents: [], attrs: { role: "member", rooms, packAgents: 2 } },
  { uid: { type: "Agent", id: "agent-1774747441394-bm2g" }, parents: [], attrs: { room: R(3), managerRooms: rooms.slice(0, 10), wroteTo: Array.from({ length: 50 }, (_, i) => ({ __entity: { type: "ApiToken", id: `pat-${i}` } })), stopRank: 4 } },
];
for (const validateRequest of [true, false]) {
  const N = 10000; const t0 = performance.now(); let d = "";
  for (let i = 0; i < N; i++) {
    const r = cedar.statefulIsAuthorized({ principal: { type: "Member", id: "m" }, action: { type: "Action", id: "sendMessage" }, resource: { type: "Agent", id: "agent-1774747441394-bm2g" }, context: { steer: false }, preparsedPolicySetId: "g", ...(validateRequest ? { preparsedSchemaName: "g" } : {}), validateRequest, entities });
    if (r.type === "success") d = r.response.decision; else d = JSON.stringify(r.errors).slice(0, 300);
  }
  console.log(`validateRequest=${validateRequest} decision=${d} usPerCall=${((performance.now() - t0) * 1000 / N).toFixed(1)}`);
}
