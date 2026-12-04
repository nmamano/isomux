import * as cedar from "@cedar-policy/cedar-wasm/nodejs";
import { schema, policies } from "./gen.ts";
import { API_TOKEN_AREAS } from "../../../../shared/api-token-limits.ts";
cedar.preparsePolicySet("fit", { staticPolicies: policies }); cedar.preparseSchema("fit", schema);
const lv = Object.fromEntries(API_TOKEN_AREAS.map((a) => [a, 2]));
const R = (id: string) => ({ __entity: { type: "Room", id } });
const entities = [
  { uid: { type: "Room", id: "r1" }, attrs: {}, parents: [] },
  { uid: { type: "Sender", id: "s" }, parents: [], attrs: { isAgent: false, lv, allRooms: false, rooms: [R("r1")], ceilingRank: 4 } },
  { uid: { type: "Agent", id: "t" }, parents: [], attrs: { stopRank: 2, hasPack: true, hasFolder: true, lv, room: R("r1"), managerAllRooms: false, managerRooms: [R("r1")] } },
];
for (const validateRequest of [true, false]) {
  const N = 20000; const t0 = performance.now(); let d = "";
  for (let i = 0; i < N; i++) {
    const r = cedar.statefulIsAuthorized({ principal: { type: "Sender", id: "s" }, action: { type: "Action", id: "fit" }, resource: { type: "Agent", id: "t" }, context: {}, preparsedPolicySetId: "fit", ...(validateRequest ? { preparsedSchemaName: "fit" } : {}), validateRequest, entities });
    if (r.type === "success") d = r.response.decision;
  }
  console.log(`validateRequest=${validateRequest} decision=${d} usPerCall=${((performance.now() - t0) * 1000 / N).toFixed(1)}`);
}
