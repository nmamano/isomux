// Writes the Cedar schema and policy for shared/pack-fit.ts fitsInside.
import { API_TOKEN_AREAS } from "../../../../shared/api-token-limits.ts";
const lv = API_TOKEN_AREAS.map((a) => `${a}: Long`).join(", ");
export const schema = `
entity Room;
type Levels = { ${lv} };
entity Sender = { isAgent: Bool, lv: Levels, allRooms: Bool, rooms: Set<Room>, ceilingRank: Long };
entity Agent = { stopRank: Long, hasPack: Bool, hasFolder: Bool, lv: Levels, room: Room, managerAllRooms: Bool, managerRooms: Set<Room> };
action fit appliesTo { principal: Sender, resource: Agent };
`;
const areaChecks = API_TOKEN_AREAS.map((a) =>
  a === "membersChat"
    ? `    principal.lv.membersChat >= (if resource.lv.membersChat > 0 then 1 else 0)`
    : `    principal.lv.${a} >= resource.lv.${a}`,
).join(" &&\n");
export const policies = `
// An agent at chat has no tools and fits every sender.
@id("fit-chat")
permit (principal is Sender, action == Action::"fit", resource is Agent)
when { resource.stopRank == 0 };

@id("fit-pack")
permit (principal is Sender, action == Action::"fit", resource is Agent)
when {
  resource.hasPack &&
  principal.ceilingRank >= resource.stopRank &&
  !(principal.isAgent && resource.hasFolder) &&
${areaChecks} &&
  (principal.allRooms ||
    (principal.rooms.contains(resource.room) &&
     !resource.managerAllRooms &&
     principal.rooms.containsAll(resource.managerRooms)))
};
`;
if (import.meta.main) {
  await Bun.write(new URL("./fit.cedarschema", import.meta.url), schema);
  await Bun.write(new URL("./fit.cedar", import.meta.url), policies);
}

// The facts' invariants as one forbid policy: a request whose facts no office
// can hold is denied. At run time it is the loader's check; in a proof it is
// the hypothesis, in the same text.
const lvOk = (who: string) =>
  API_TOKEN_AREAS.map((a) => `${who}.lv.${a} >= 0 && ${who}.lv.${a} <= 2`).join(" &&\n    ");
export const invariants = `
@id("facts-invalid")
forbid (principal is Sender, action == Action::"fit", resource is Agent)
unless {
  resource.stopRank >= 0 && resource.stopRank <= 5 &&
  principal.ceilingRank >= 0 && principal.ceilingRank <= 5 &&
  resource.hasPack == (resource.stopRank >= 1 && resource.stopRank <= 3) &&
  resource.hasFolder == (resource.stopRank == 2 || resource.stopRank == 3) &&
  ${lvOk("principal")} &&
  ${lvOk("resource")}
};
`;
if (import.meta.main) await Bun.write(new URL("./invariants.cedar", import.meta.url), invariants);
