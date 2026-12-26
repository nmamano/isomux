// Company sign-in, groups and roles: the shipped decisions of
// server/company-sign-in/rules.ts with two members, Olga (an owner) and Anna.
// The writes are one step here; check.tla.ts takes them apart.
// "Ghost" marks what the steps write down only for the rules.
import {
  afterExempt,
  afterGood,
  afterRefusal,
  afterSignIn,
  entryOf,
  groupDecidesRole,
  ownerCanComeIn,
  roleAfter,
  settleCheck,
  standingOf,
  type AccountRecord,
  type CompanyRules,
  type Groups,
} from "../../server/company-sign-in/rules.ts";

const OLGA_CONNECTED: boolean = true;
const ANNA_OWNER: boolean = false;
const SETTINGS: number = 2; // changes of the group settings
const BY_HAND: number = 1; // role changes and marks by an owner
const TOO_MANY: boolean = false; // the provider sends its marker

type Id = "olga" | "anna";
type Role = "owner" | "member";
type Group = "users" | "owners";

const fresh = afterSignIn({
  record: undefined,
  account: "acc",
  issuer: "idp",
  now: 0,
});
const token = { token: "t", account: "acc", clientKey: "c" };
let roles: Record<Id, Role> = {
  olga: "owner",
  anna: ANNA_OWNER ? "owner" : "member",
};
let records: Record<Id, AccountRecord | null> = {
  olga: OLGA_CONNECTED ? fresh : null,
  anna: fresh,
};
let inGroups: Record<Id, Record<Group, boolean>> = {
  olga: { users: true, owners: true },
  anna: { users: true, owners: ANNA_OWNER },
};
let tooMany: Record<Id, boolean> = { olga: false, anna: false };
let rules: CompanyRules = {
  on: true,
  onlyCompany: false,
  issuer: "idp",
  clientKey: "c",
  groupsKey: "g",
  allowedGroups: ["users"],
  ownersGroup: null,
  autoMembers: true,
};
let signedIn: Record<Id, boolean> = { olga: true, anna: true };
let count = { settings: 0, byHand: 0 };
let told = false; // "the last owner is not in the owners group"

// Ghost: refused by the provider or its groups, and no sign-in or mark since.
let refused: Record<Id, boolean> = { olga: false, anna: false };
// Ghost: the last role that a claim decided; null after any other step.
let last: {
  id: Id;
  before: Role;
  inOwners: boolean; // in the owners group at the provider
  another: boolean; // another owner may come in
} | null = null;

const others: Record<Id, Id> = { olga: "anna", anna: "olga" };
const standing = (id: Id) =>
  standingOf({
    record: records[id] ?? undefined,
    stored: token,
    rules,
    unreadable: false,
    now: 0,
  });
// An owner who is in now, and can do something by hand.
const ownerIsIn = (id: Id) =>
  roles[id] === "owner" && standing(id) === "open" && signedIn[id];
const mayComeIn = (id: Id) =>
  roles[id] === "owner" &&
  ownerCanComeIn({
    standing: standing(id),
    signedIn: signedIn[id],
    record: records[id] ?? undefined,
    rules,
  });
const refuse = (id: Id) => {
  records = { ...records, [id]: afterRefusal(records[id]!) };
  signedIn = { ...signedIn, [id]: false };
};
const claims = (id: Id): Groups =>
  tooMany[id]
    ? "too-many"
    : (["users", "owners"] as Group[]).filter((group) => inGroups[id][group]);
// What the provider's groups say of a person, by the settings of now.
const allowed = (id: Id): "yes" | "no" | "cannot tell" => {
  const { allowedGroups, ownersGroup } = rules;
  if (tooMany[id]) return allowedGroups || ownersGroup ? "cannot tell" : "yes";
  return !allowedGroups || inGroups[id].users ? "yes" : "no";
};
const applyRole = (id: Id, inOwnersGroup: boolean) => {
  const other = others[id];
  last = {
    id,
    before: roles[id],
    inOwners: inGroups[id].owners,
    another:
      roles[other] === "owner" &&
      !refused[other] &&
      (signedIn[other] || records[other] !== null),
  };
  const after = roleAfter({
    role: roles[id],
    inOwnersGroup,
    rules,
    otherOpenOwner: mayComeIn(other),
  });
  roles = { ...roles, [id]: after.role };
  told = after.tellOwners;
};

export const itChangesGroup = (id: Id, group: Group) => {
  last = null;
  inGroups = {
    ...inGroups,
    [id]: { ...inGroups[id], [group]: !inGroups[id][group] },
  };
};
export const itAddsMany = (id: Id) => {
  if (!TOO_MANY) return;
  last = null;
  tooMany = { ...tooMany, [id]: !tooMany[id] };
};
export const checked = (id: Id) => {
  last = null;
  if (records[id]?.account && allowed(id) === "no")
    refused = { ...refused, [id]: true };
  const result = settleCheck({
    answer: { kind: "groups", groups: claims(id), groupsKey: "g" },
    sent: token,
    stored: token,
    record: records[id] ?? undefined,
    rules,
  });
  if (result.do === "refuse") refuse(id);
  if (result.do !== "good") return;
  records = { ...records, [id]: afterGood(records[id]!, 0) };
  applyRole(id, result.inOwnersGroup);
};
export const signIn = (id: Id) => {
  if (!records[id]?.account) return;
  last = null;
  if (allowed(id) !== "cannot tell")
    refused = { ...refused, [id]: allowed(id) === "no" };
  const entry = entryOf(claims(id), rules);
  if (!entry.ok) {
    if (entry.reason === "not_in_group") refuse(id);
    return;
  }
  records = { ...records, [id]: fresh };
  signedIn = { ...signedIn, [id]: true };
  applyRole(id, entry.inOwnersGroup);
};
export const signOut = (id: Id) => {
  if (!signedIn[id]) return;
  last = null;
  signedIn = { ...signedIn, [id]: false };
};
export const setAllowed = (everyone: boolean) => {
  if (count.settings === SETTINGS) return;
  if ((rules.allowedGroups === null) === everyone) return;
  last = null;
  count = { ...count, settings: count.settings + 1 };
  rules = { ...rules, allowedGroups: everyone ? null : ["users"] };
};
export const setOwnersGroup = (set: boolean) => {
  if (count.settings === SETTINGS || (rules.ownersGroup !== null) === set)
    return;
  last = null;
  count = { ...count, settings: count.settings + 1 };
  rules = { ...rules, ownersGroup: set ? "owners" : null };
};
// By hand, by an owner who is in. No role that the owners group decides, and
// one owner stays signed in.
export const setRole = (id: Id, role: Role) => {
  if (count.byHand === BY_HAND || roles[id] === role) return;
  if (!ownerIsIn("olga") && !ownerIsIn("anna")) return;
  if (groupDecidesRole({ record: records[id] ?? undefined, rules })) return;
  if (role === "member" && !ownerIsIn(others[id])) return;
  last = null;
  count = { ...count, byHand: count.byHand + 1 };
  roles = { ...roles, [id]: role };
};
export const exempt = (id: Id) => {
  if (count.byHand === BY_HAND || records[id]?.exempt) return;
  if (!ownerIsIn("olga") && !ownerIsIn("anna")) return;
  last = null;
  refused = { ...refused, [id]: false };
  count = { ...count, byHand: count.byHand + 1 };
  records = { ...records, [id]: afterExempt(records[id] ?? undefined, 0) };
};

// ---- The rules ----

const ids: Id[] = ["olga", "anna"];

// In when the provider's groups allow it, and only then. "Too many groups"
// changes nothing, and the owners group alone does not let a person in.
export const groupsDecide = (): boolean =>
  ids.every((id) => (standing(id) === "open") === !refused[id]);
// With an owners group, it alone decides who is an owner; but the last owner
// who may come in stays one, and the owners hear of it.
export const ownersGroupDecides = (): boolean =>
  !last ||
  rules.ownersGroup === null ||
  (roles[last.id] === "owner") ===
    (last.inOwners || (last.before === "owner" && !last.another));
export const keptOwnerIsTold = (): boolean =>
  !last ||
  told ===
    (rules.ownersGroup !== null &&
      !last.inOwners &&
      last.before === "owner" &&
      !last.another);
// Without an owners group, no claim changes a role.
export const noClaimWithoutGroup = (): boolean =>
  !last || rules.ownersGroup !== null || roles[last.id] === last.before;
