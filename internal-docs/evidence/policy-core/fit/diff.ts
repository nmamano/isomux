// Differential check: shared/pack-fit.ts fitsInside against the Cedar policy.
// Mode "random" (default): N random pairs. Mode "per-area": every area at
// every sender and target level (3x3) with the other areas fitting, for every
// target stop, sender ceiling, sender kind and room shape.
import * as cedar from "@cedar-policy/cedar-wasm/nodejs";
import { fitsInside, type PackSender, type FitTarget } from "../../../../shared/pack-fit.ts";
import { AGENT_ACCESS_STOPS, grantAt, stopHasPack, stopHasFolder, type AgentAccess } from "../../../../shared/agent-access.ts";
import { API_TOKEN_AREAS, type ApiTokenAreaLevels } from "../../../../shared/api-token-limits.ts";
import { schema, policies as rules, invariants } from "./gen.ts";
const policies = rules + invariants;

const v = cedar.validate({ validationSettings: { mode: "strict" }, schema, policies: { staticPolicies: policies } });
if (v.type !== "success" || v.validationErrors.length) { console.log("validate", JSON.stringify(v).slice(0, 2000)); process.exit(1); }
const pre = cedar.preparsePolicySet("fit", { staticPolicies: policies });
if (pre.type !== "success") { console.log(JSON.stringify(pre)); process.exit(1); }
cedar.preparseSchema("fit", schema);

const ROOMS = ["r1", "r2", "r3"];
const rank = (s: AgentAccess) => AGENT_ACCESS_STOPS.indexOf(s);
const lvNum = (areas: ApiTokenAreaLevels | undefined) =>
  Object.fromEntries(API_TOKEN_AREAS.map((a) => [a, areas?.[a] === "write" ? 2 : areas?.[a] === "read" ? 1 : 0]));
const roomUid = (id: string) => ({ __entity: { type: "Room", id } });

function cedarFits(s: PackSender, t: FitTarget): boolean {
  const entities = [
    ...ROOMS.map((id) => ({ uid: { type: "Room", id }, attrs: {}, parents: [] })),
    { uid: { type: "Sender", id: "s" }, parents: [], attrs: {
      isAgent: s.agent, lv: lvNum(s.areas), allRooms: s.rooms === undefined,
      rooms: (s.rooms ?? []).map(roomUid), ceilingRank: rank(s.ceiling) } },
    { uid: { type: "Agent", id: "t" }, parents: [], attrs: {
      stopRank: rank(t.access), hasPack: stopHasPack(t.access) && !!t.pack?.areas, hasFolder: stopHasFolder(t.access),
      lv: lvNum(t.pack?.areas), room: roomUid(t.roomId), managerAllRooms: t.managerRooms === undefined,
      managerRooms: (t.managerRooms ?? []).map(roomUid) } },
  ];
  const r = cedar.statefulIsAuthorized({
    principal: { type: "Sender", id: "s" }, action: { type: "Action", id: "fit" },
    resource: { type: "Agent", id: "t" }, context: {}, preparsedPolicySetId: "fit",
    preparsedSchemaName: "fit", validateRequest: true, entities,
  });
  if (r.type !== "success") throw new Error(JSON.stringify(r.errors));
  if (r.response.diagnostics.errors.length) throw new Error(JSON.stringify(r.response.diagnostics.errors));
  return r.response.decision === "allow";
}

let seed = 42;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const pick = <T,>(xs: readonly T[]) => xs[rnd(xs.length)]!;
const levels = [undefined, "read", "write"] as const;
function randAreas(dense: number): ApiTokenAreaLevels {
  const o: ApiTokenAreaLevels = {};
  for (const a of API_TOKEN_AREAS) { const l = rnd(dense) === 0 ? pick(levels) : "write"; if (l) o[a] = l; }
  return o;
}
const randRooms = () => rnd(3) === 0 ? undefined : ROOMS.filter(() => rnd(2) === 0);
function randTarget(): FitTarget {
  const access = pick(AGENT_ACCESS_STOPS);
  const pack = rnd(3) === 0 ? { areas: randAreas(2) } : grantAt(access).pack;
  return { access, pack, roomId: pick(ROOMS), managerRooms: randRooms() };
}
const randSender = (): PackSender => ({ agent: rnd(2) === 0, areas: randAreas(rnd(4) + 2), rooms: randRooms(), ceiling: pick(AGENT_ACCESS_STOPS) });

let n = 0, allow = 0, mismatch = 0;
const mode = process.argv[2] === "per-area" ? "per-area" : "random";
const N = Number(process.argv[3] ?? process.argv[2] ?? 20000);
function* perArea(): Generator<[PackSender, FitTarget]> {
  const roomShapes: [string[] | undefined, string[] | undefined][] = [[undefined, undefined], [["r1"], ["r1"]], [["r1"], ["r1", "r2"]], [["r2"], undefined]];
  for (const area of API_TOKEN_AREAS) for (const sl of levels) for (const tl of levels)
    for (const access of AGENT_ACCESS_STOPS) for (const ceiling of AGENT_ACCESS_STOPS) for (const agent of [false, true])
      for (const [rooms, managerRooms] of roomShapes) {
        const areas: ApiTokenAreaLevels = Object.fromEntries(API_TOKEN_AREAS.map((a) => [a, "write"]));
        if (sl) areas[area] = sl; else delete areas[area];
        const tAreas: ApiTokenAreaLevels = tl ? { [area]: tl } : {};
        yield [{ agent, areas, rooms, ceiling }, { access, pack: { areas: tAreas }, roomId: "r1", managerRooms }];
      }
}
const cases: Iterable<[PackSender, FitTarget]> = mode === "per-area" ? perArea() : (function* () { for (let i = 0; i < N; i++) yield [randSender(), randTarget()] as [PackSender, FitTarget]; })();
const t0 = performance.now();
for (const [s, t] of cases) {
  const a = fitsInside(s, t), b = cedarFits(s, t);
  n++; if (a) allow++;
  if (a !== b) { mismatch++; if (mismatch < 4) console.log("MISMATCH", JSON.stringify({ s, t, ts: a, cedar: b })); }
}
const ms = performance.now() - t0;
console.log(`mode=${mode} cases=${n} allowed=${allow} mismatches=${mismatch} cedarMsPerCall~${(ms / n).toFixed(3)} (incl. TS + entity build)`);
