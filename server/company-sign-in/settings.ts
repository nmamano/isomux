// The provider settings of company sign-in: settings.json, and the client
// secrets in a file of their own, out of backups (files.ts).

import { createHash, randomBytes } from "crypto";
import type {
  CompanyAccessWire,
  CompanyProviderWire,
  CompanySignInBlockerWire,
  CompanySignInReq,
} from "../../shared/contract-shapes.ts";
import {
  companySignInReady,
  GOOGLE_ISSUER,
} from "../../shared/company-sign-in.ts";
import type { SessionContext } from "../../shared/types.ts";
import { buildPublicOrigin } from "../public-origin.ts";
import {
  isJson,
  readCompanyFile,
  writeCompanyFile,
  type Json,
} from "./files.ts";
import type { CompanyRules } from "./rules.ts";
import {
  MEMBER_PACK_PRESETS,
  PACK_VERSION,
  parseMemberPack,
  storedPackNow,
  type MemberPack,
} from "../../shared/pack-fit.ts";

export interface CompanyProvider {
  issuer: string;
  clientId: string;
  // Empty when the file is gone: a restored backup, or a lockdown.
  clientSecret: string;
  domain: string | null;
  groupsClaim: string;
  // The day on which the secret ends, "YYYY-MM-DD". A reminder only: it is in no
  // hash, and closes nothing.
  secretEndsOn: string | null;
  // How near that day was in the last card about it (owner-cards.ts).
  secretTold: SecretStage | null;
}
export type SecretStage = "month" | "week";

// The groups of one provider. `allowed` null: everyone the provider lets in.
export interface CompanyGroups {
  allowed: string[] | null;
  owners: string | null;
}
// What the first sign-in makes of a new member. `pack` null: full access.
export interface NewMemberDefaults {
  rooms: string[];
  pack: MemberPack | null;
}

export interface CompanySignInSettings {
  enabled: boolean;
  live: CompanyProvider | null;
  draft: CompanyProvider | null;
  // Hash of the provider values that passed a test, or null.
  testedHash: string | null;
  // That test passed although the provider sent too many groups to name them:
  // it says nothing about a rule with a group.
  testedTooMany: boolean;
  // By groupsKeyOf, of the live provider and the draft only. No entry: the owner
  // chose nobody yet.
  groups: Readonly<Record<string, CompanyGroups>>;
  // The first sign-in makes the member. With newMembers, of the office and not
  // of a provider.
  autoMembers: boolean;
  newMembers: NewMemberDefaults;
  // The second switch. False whenever `enabled` is.
  onlyCompany: boolean;
  // links.json was there when the switch went on. Missing after that, it is
  // damaged, not empty.
  hasRecords: boolean;
}

export type SaveDraftResult =
  | { ok: true; settings: CompanySignInSettings }
  | {
      ok: false;
      code:
        | "invalid_issuer"
        | "issuer_needs_tenant"
        | "invalid_client_id"
        | "secret_needed"
        | "domain_needed"
        | "invalid_secret_end"
        | "invalid_request";
    };

const NOTHING: CompanySignInSettings = {
  enabled: false,
  live: null,
  draft: null,
  testedHash: null,
  testedTooMany: false,
  groups: {},
  autoMembers: true,
  newMembers: { rooms: [], pack: MEMBER_PACK_PRESETS.workWithAgents },
  onlyCompany: false,
  hasRecords: false,
};

const ENTRA_HOSTS = [
  "login.microsoftonline.com",
  "login.microsoftonline.us",
  "login.partner.microsoftonline.cn",
];
// The tenant of an Entra issuer; null for another provider.
export function entraTenant(issuer: string): string | null {
  const url = new URL(issuer);
  return ENTRA_HOSTS.includes(url.hostname)
    ? url.pathname.split("/")[1].toLowerCase()
    : null;
}

// ---- The file ----

// A provider on disk names its secret by an id: the secret is saved first, and
// the settings then point to it, so a stop between the two changes nothing.
interface Stored extends Omit<CompanyProvider, "clientSecret"> {
  secretId: string;
}
let cache: { settings: CompanySignInSettings; ids: SecretIds } | null = null;
type SecretIds = { live: string | null; draft: string | null };

const str = (v: unknown): v is string => typeof v === "string";
function storedProvider(v: unknown): Stored | null {
  if (v === null || v === undefined) return null;
  if (
    !isJson(v) ||
    !str(v.issuer) ||
    !str(v.clientId) ||
    !str(v.groupsClaim) ||
    !str(v.secretId) ||
    !(v.domain === null || str(v.domain))
  )
    throw new Error("not a provider");
  const { issuer, clientId, groupsClaim, secretId, domain } = v;
  // A damaged reminder is none: it says nothing about who may come in.
  const secretEndsOn = isDay(v.secretEndsOn) ? v.secretEndsOn : null;
  const secretTold =
    secretEndsOn && isStage(v.secretTold) ? v.secretTold : null;
  const reminder = { secretEndsOn, secretTold };
  return { issuer, clientId, groupsClaim, secretId, domain, ...reminder };
}
const isStage = (v: unknown): v is SecretStage => v === "month" || v === "week";
function isDay(v: unknown): v is string {
  if (!str(v) || !/^(20\d\d|2100)-\d\d-\d\d$/.test(v)) return false;
  const start = new Date(`${v}T00:00:00Z`);
  // February 30 reads as a day in March.
  return !isNaN(start.getTime()) && start.toISOString().startsWith(v);
}

const MAX_GROUPS = 100;
const MAX_GROUP_NAME = 256;
// A name counts exactly as the provider sends it, so nothing trims it here.
const isGroup = (v: unknown): v is string =>
  str(v) && v.trim() !== "" && v.length <= MAX_GROUP_NAME;
const isGroupList = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= MAX_GROUPS &&
  v.every(isGroup);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);
// Null is full access, so a pack that does not parse is never read as null.
function readPack(v: unknown): MemberPack | null | "invalid" {
  return v === null ? null : (parseMemberPack(v) ?? "invalid");
}

type StoredAccess = Pick<
  CompanySignInSettings,
  "groups" | "autoMembers" | "newMembers"
>;
// Any damaged value makes the file unreadable: read as "not set", it would let
// in people whom the owner keeps out.
function storedAccess({
  groups,
  autoMembers,
  newMembers,
  packVersion,
}: Json): StoredAccess {
  // From before these settings.
  if ([groups, autoMembers, newMembers].every((v) => v === undefined))
    return NOTHING;
  if (
    !isJson(groups) ||
    typeof autoMembers !== "boolean" ||
    !isJson(newMembers) ||
    !isTexts(newMembers.rooms)
  )
    throw new Error("not who may come in");
  const pack = readPack(newMembers.pack);
  if (pack === "invalid") throw new Error("not an access level");
  return {
    groups: Object.fromEntries(
      Object.entries(groups).map(([key, v]) => [key, storedGroups(v)]),
    ),
    autoMembers,
    newMembers: {
      rooms: newMembers.rooms,
      pack: pack && storedPackNow(pack, packVersion),
    },
  };
}
function storedGroups(v: unknown): CompanyGroups {
  if (
    !isJson(v) ||
    !(v.allowed === null || isGroupList(v.allowed)) ||
    !(v.owners === null || isGroup(v.owners))
  )
    throw new Error("not the groups of a provider");
  return { allowed: v.allowed, owners: v.owners };
}

function secrets(): Record<string, string> {
  const file = readCompanyFile("client-secret", (json) => json);
  if (file === null || file === "unreadable") return {};
  return Object.fromEntries(
    Object.entries(file).filter((e): e is [string, string] => str(e[1])),
  );
}

function load(): typeof cache {
  if (cache) return cache;
  const file = readCompanyFile("settings.json", parseSettings);
  if (file === "unreadable") return null;
  return (cache = file ?? {
    settings: NOTHING,
    ids: { live: null, draft: null },
  });
}
function parseSettings(file: Json): NonNullable<typeof cache> {
  const live = storedProvider(file.live);
  const draft = storedProvider(file.draft);
  if (typeof file.enabled !== "boolean") throw new Error("no switch");
  // Absent: from before the second switch.
  const { onlyCompany = false } = file;
  if (typeof onlyCompany !== "boolean") throw new Error("no second switch");
  const { groups, autoMembers, newMembers } = storedAccess(file);
  // The switch goes on only with a choice.
  if (file.enabled && live && !groups[groupsKeyOf(live)])
    throw new Error("nobody chose who may come in");
  const known = secrets();
  const full = (p: Stored | null): CompanyProvider | null => {
    if (!p) return null;
    const { secretId, ...rest } = p;
    return { ...rest, clientSecret: known[secretId] ?? "" };
  };
  return {
    settings: {
      enabled: file.enabled,
      live: full(live),
      draft: full(draft),
      testedHash: str(file.testedHash) ? file.testedHash : null,
      testedTooMany: file.testedTooMany === true,
      groups,
      autoMembers,
      newMembers,
      onlyCompany: file.enabled && onlyCompany,
      hasRecords: file.hasRecords === true,
    },
    ids: { live: live?.secretId ?? null, draft: draft?.secretId ?? null },
  };
}

// "unreadable" when the file exists and cannot be read: the caller must fail
// closed, never read it as "not set up".
export function loadCompanySignIn(): CompanySignInSettings | "unreadable" {
  return load()?.settings ?? "unreadable";
}

function save(changed: CompanySignInSettings): CompanySignInSettings {
  const now = load();
  if (!now) throw new Error("company sign-in settings are unreadable");
  // The groups of a provider go with it.
  const kept = [changed.live, changed.draft].flatMap((p) =>
    p ? [groupsKeyOf(p)] : [],
  );
  const next = {
    ...changed,
    groups: Object.fromEntries(
      Object.entries(changed.groups).filter(([key]) => kept.includes(key)),
    ),
  };
  // The same secret keeps its id, so a new reminder does not write it again.
  const idOf = (p: CompanyProvider | null): string | null => {
    if (!p) return null;
    const { live, draft } = now.settings;
    const holds = (known: CompanyProvider | null) =>
      p === known ||
      (!!p.clientSecret && p.clientSecret === known?.clientSecret);
    if (holds(live)) return now.ids.live;
    if (holds(draft)) return now.ids.draft;
    return randomBytes(8).toString("hex");
  };
  const ids = { live: idOf(next.live), draft: idOf(next.draft) };
  const known = secrets();
  const all = { ...known };
  for (const [id, p] of [
    [ids.live, next.live],
    [ids.draft, next.draft],
  ] as const)
    if (id && p?.clientSecret) all[id] = p.clientSecret;
  if (Object.keys(all).some((id) => known[id] !== all[id]))
    writeCompanyFile("client-secret", all);
  const stored = (p: CompanyProvider | null, id: string | null) => {
    if (!p) return null;
    const { clientSecret: _secret, ...rest } = p;
    return { ...rest, secretId: id };
  };
  writeCompanyFile("settings.json", {
    ...next,
    packVersion: PACK_VERSION,
    live: stored(next.live, ids.live),
    draft: stored(next.draft, ids.draft),
  });
  cache = { settings: next, ids };
  // The secrets that nothing names any more.
  const named = Object.entries(all).filter(
    ([id]) => id === ids.live || id === ids.draft,
  );
  if (named.length < Object.keys(all).length)
    try {
      writeCompanyFile("client-secret", Object.fromEntries(named));
    } catch {
      console.error("[company-sign-in] an old client secret was not removed");
    }
  return next;
}

// In place of a damaged file (start-empty.ts): off, with no provider. Throws
// when it cannot be written, and then nothing changed. `hasRecords`: the caller
// made links.json, or it is there. The secrets go last: nothing names them now.
export function emptyCompanySettings(): void {
  const settings = { ...NOTHING, hasRecords: true };
  writeCompanyFile("settings.json", { ...settings, packVersion: PACK_VERSION });
  cache = { settings, ids: { live: null, draft: null } };
  try {
    writeCompanyFile("client-secret", {});
  } catch {
    console.error("[company-sign-in] an old client secret was not removed");
  }
}

// ---- The draft ----

function readIssuer(
  raw: unknown,
): { issuer: string } | { code: "invalid_issuer" | "issuer_needs_tenant" } {
  const text = str(raw) ? raw.trim() : "";
  if (!/^https:\/\//i.test(text) || !URL.canParse(text))
    return { code: "invalid_issuer" };
  const url = new URL(text);
  if (url.search || url.hash || url.username || url.password)
    return { code: "invalid_issuer" };
  // The same address with and without the last slash is one issuer, and the
  // members' accounts carry it.
  const issuer = url.pathname === "/" ? url.origin : url.href;
  if (
    ["", "common", "organizations", "consumers"].includes(
      entraTenant(issuer) ?? "-",
    )
  )
    return { code: "issuer_needs_tenant" };
  return { issuer };
}

// Saves a draft; the live values go on until the switch takes it (setEnabled).
export function saveCompanyDraft(req: CompanySignInReq): SaveDraftResult {
  const now = load();
  if (!now) throw new Error("company sign-in settings are unreadable");
  const { live, draft } = now.settings;
  const read = readIssuer(req.issuer);
  if ("code" in read) return { ok: false, code: read.code };
  const { issuer } = read;
  const clientId = str(req.clientId) ? req.clientId.trim() : "";
  if (!clientId || clientId.length > 512)
    return { ok: false, code: "invalid_client_id" };
  // A stored secret belongs to its issuer and client. The live one is the way
  // back from a draft of another client.
  const kept = [draft, live].find(
    (p) => p?.clientSecret && p.issuer === issuer && p.clientId === clientId,
  );
  const typed = str(req.clientSecret) ? req.clientSecret.trim() : "";
  const clientSecret = typed || kept?.clientSecret;
  if (!clientSecret) return { ok: false, code: "secret_needed" };
  let domain: string | null = null;
  if (issuer === GOOGLE_ISSUER) {
    domain = str(req.domain) ? req.domain.trim().toLowerCase() : "";
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain))
      return { ok: false, code: "domain_needed" };
  }
  const groupsClaim =
    (str(req.groupsClaim) ? req.groupsClaim.trim() : "") || "groups";
  if (clientSecret.length > 4096 || groupsClaim.length > 256)
    return { ok: false, code: "invalid_request" };
  // The day belongs to the secret. The same one typed again is no new one.
  const same = [draft, live].find(
    (p) =>
      p?.issuer === issuer &&
      p.clientId === clientId &&
      p.clientSecret === clientSecret,
  );
  let secretEndsOn = same?.secretEndsOn ?? null;
  if (req.secretEndsOn !== undefined) {
    if (req.secretEndsOn !== null && !isDay(req.secretEndsOn))
      return { ok: false, code: "invalid_secret_end" };
    secretEndsOn = req.secretEndsOn;
  }
  // The secrets of Google have no end.
  if (issuer === GOOGLE_ISSUER) secretEndsOn = null;
  const secretTold =
    same?.secretEndsOn === secretEndsOn ? same.secretTold : null;
  const next: CompanyProvider = {
    issuer,
    clientId,
    clientSecret,
    domain,
    groupsClaim,
    secretEndsOn,
    secretTold,
  };
  const isLive = live !== null && providerHash(live) === providerHash(next);
  return {
    ok: true,
    settings: save({
      ...now.settings,
      ...(isLive ? { live: next, draft: null } : { draft: next }),
    }),
  };
}

// The live values are the only ones again. A save of the live values cannot do
// this when the draft has another secret for the same client.
export function dropCompanyDraft(): void {
  const now = load();
  if (!now) throw new Error("company sign-in settings are unreadable");
  save({
    ...now.settings,
    draft: null,
    testedHash: null,
    testedTooMany: false,
  });
}

// The hash of every value a test covers, the secret included.
export function providerHash(provider: CompanyProvider): string {
  const { issuer, clientId, clientSecret, domain, groupsClaim } = provider;
  return createHash("sha256")
    .update(
      JSON.stringify([issuer, clientId, clientSecret, domain, groupsClaim]),
    )
    .digest("hex");
}

// The issuer and client ID a refresh token belongs to; never the secret or
// the groups claim.
export function clientKeyOf(provider: CompanyProvider): string {
  return `${provider.issuer} ${provider.clientId}`;
}

// What the name of a group belongs to: another issuer has other groups, and
// another claim of the same one other names (Entra: ids, or app roles).
export function groupsKeyOf(
  provider: Pick<CompanyProvider, "issuer" | "groupsClaim">,
): string {
  return `${provider.issuer} ${provider.groupsClaim}`;
}

// Records a passed test. False when the draft changed since the test began.
// `tooMany`: see testedTooMany. The last test counts.
export function markTested(hash: string, tooMany: boolean): boolean {
  const now = loadCompanySignIn();
  if (now === "unreadable") return false;
  if (!now.draft || providerHash(now.draft) !== hash) return false;
  if (now.testedHash !== hash || now.testedTooMany !== tooMany)
    save({ ...now, testedHash: hash, testedTooMany: tooMany });
  return true;
}

// ---- The switch ----

// External access with a configured Public URL. An http one only on this
// machine: there the browser itself keeps the way private.
function publicUrl(): string | null {
  const { origin, isHttps, source } = buildPublicOrigin();
  if (source !== "config") return null;
  const { hostname } = new URL(origin);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  return isHttps || loopback ? origin : null;
}

// The provider that the switch makes live, and that the page is about.
export function nextProvider(
  now: CompanySignInSettings,
): CompanyProvider | null {
  return now.draft ?? now.live;
}

// What stops a turn-on now, in the order the page shows it.
export function companySignInBlockers(
  now: CompanySignInSettings,
): CompanySignInBlockerWire[] {
  const { draft, testedHash, testedTooMany } = now;
  const blockers: CompanySignInBlockerWire[] = [];
  if (!publicUrl()) blockers.push("public_url_needed");
  const next = nextProvider(now);
  if (!next?.clientSecret) return [...blockers, "provider_needed"];
  const chosen = now.groups[groupsKeyOf(next)];
  const usesGroups = !!(chosen?.allowed ?? chosen?.owners);
  if (
    draft &&
    (providerHash(draft) !== testedHash || (testedTooMany && usesGroups))
  )
    blockers.push("test_needed");
  if (!chosen) blockers.push("groups_needed");
  return blockers;
}

// Turns the switch. On: a tested draft becomes the live provider. The caller
// made links.json first (accounts.ts).
export function setCompanySignInEnabled(
  enabled: boolean,
): { ok: true } | { ok: false; code: CompanySignInBlockerWire } {
  const now = loadCompanySignIn();
  if (now === "unreadable")
    throw new Error("company sign-in settings are unreadable");
  if (!enabled) {
    // Else a member who is added before it goes on again would find links and
    // codes closed, and nobody would have asked.
    save({ ...now, enabled: false, onlyCompany: false });
    return { ok: true };
  }
  const [code] = companySignInBlockers(now);
  if (code) return { ok: false, code };
  save({
    ...now,
    enabled: true,
    live: nextProvider(now),
    draft: null,
    testedHash: null,
    testedTooMany: false,
    hasRecords: true,
  });
  return { ok: true };
}

// The second switch. The caller asked marks.ts membersWithoutAccount in this
// same step. Throws when it cannot be written, and then nothing changed.
export function setOnlyCompany(on: boolean): void {
  const now = loadCompanySignIn();
  if (now === "unreadable" || !now.enabled)
    throw new Error("company sign-in is not on");
  save({ ...now, onlyCompany: on });
}

// The provider that sign-ins use now, or null: off, hidden, unreadable, no
// secret or no Public URL.
export function liveProvider(): CompanyProvider | null {
  if (!companySignInReady()) return null;
  const now = loadCompanySignIn();
  if (now === "unreadable" || !now.enabled || !now.live?.clientSecret)
    return null;
  return publicUrl() ? now.live : null;
}
export function companySignInLive(): boolean {
  return liveProvider() !== null;
}
// What the session context of an open page says about it.
export function companyContextFor(
  role: SessionContext["role"],
): Pick<SessionContext, "companySignIn" | "companyOwnersGroup"> {
  const rules = companyRules();
  // As rules.ts groupDecidesRole, which refuses a change by hand.
  const byGroup =
    rules !== "unreadable" && rules.on && rules.ownersGroup !== null;
  return {
    ...(companySignInLive() ? { companySignIn: true } : {}),
    ...(role === "owner" && byGroup ? { companyOwnersGroup: true } : {}),
  };
}

// The client whose refresh tokens count while the switch is on; while it is
// off, the one that would go live with it.
export function clientKeyWithSwitchOn(): string {
  const now = loadCompanySignIn();
  if (now === "unreadable") return "";
  const { live, draft } = now;
  const tested = draft && providerHash(draft) === now.testedHash;
  const next = !now.enabled && tested ? draft : live;
  return next ? clientKeyOf(next) : "";
}

// The client of the saved values that are not live yet.
export function draftClientKey(): string | null {
  const now = loadCompanySignIn();
  return now !== "unreadable" && now.draft ? clientKeyOf(now.draft) : null;
}

// The rules as rules.ts reads them, of the live provider. `on` is the switch:
// without a secret no check can run, and the members still have only their
// company account.
export function companyRules(): CompanyRules | "unreadable" {
  const now = loadCompanySignIn();
  return now === "unreadable" ? now : rulesFor(now.live);
}
// The same for the provider that answered: a draft has groups of its own. While
// nobody chose them, no group is asked for, and nobody becomes a member.
export function rulesFor(
  provider: CompanyProvider | null,
): CompanyRules | "unreadable" {
  const now = loadCompanySignIn();
  if (now === "unreadable") return "unreadable";
  const chosen = provider && now.groups[groupsKeyOf(provider)];
  return {
    on: now.enabled && companySignInReady(),
    onlyCompany: now.onlyCompany,
    issuer: provider?.issuer ?? "",
    clientKey: provider ? clientKeyOf(provider) : "",
    groupsKey: provider ? groupsKeyOf(provider) : "",
    allowedGroups: chosen?.allowed ?? null,
    ownersGroup: chosen?.owners ?? null,
    autoMembers: !!chosen && now.autoMembers,
  };
}

// ---- Who may come in ----

export type CompanyAccess = Omit<CompanyAccessWire, "version" | "chosen">;
export type AccessRefusal =
  | "groups_needed"
  | "groups_not_supported"
  | "invalid_rooms"
  | "invalid_pack"
  | "invalid_request";

// The values of a request, or why they cannot be saved. They are for
// nextProvider(). `rooms`: the rooms of the office now.
export function readCompanyAccess(
  body: Json,
  rooms: readonly string[],
): { ok: true; access: CompanyAccess } | { ok: false; code: AccessRefusal } {
  const no = (code: AccessRefusal) => ({ ok: false, code }) as const;
  const { allowedGroups, autoMembers, newMembers } = body;
  const ownersGroup = body.ownersGroup === "" ? null : body.ownersGroup;
  if (Array.isArray(allowedGroups) && allowedGroups.length === 0)
    return no("groups_needed");
  if (
    !(allowedGroups === null || isGroupList(allowedGroups)) ||
    !(ownersGroup === null || isGroup(ownersGroup)) ||
    typeof autoMembers !== "boolean" ||
    !isJson(newMembers)
  )
    return no("invalid_request");
  const now = loadCompanySignIn();
  const provider = now === "unreadable" ? null : nextProvider(now);
  if (provider?.issuer === GOOGLE_ISSUER && (allowedGroups || ownersGroup))
    return no("groups_not_supported");
  const wanted = newMembers.rooms;
  if (!isTexts(wanted) || !wanted.every((id) => rooms.includes(id)))
    return no("invalid_rooms");
  const pack = readPack(newMembers.pack);
  if (pack === "invalid") return no("invalid_pack");
  return {
    ok: true,
    access: {
      allowedGroups: allowedGroups && [...new Set(allowedGroups)],
      ownersGroup,
      autoMembers,
      newMembers: { rooms: [...new Set(wanted)], pack },
    },
  };
}
// The live rules with these values, before they are saved; null when they would
// not be live: the switch is off, or a draft waits with a groupsKey of its own.
export function liveRulesWith(access: CompanyAccess): CompanyRules | null {
  const rules = companyRules();
  const now = loadCompanySignIn();
  if (rules === "unreadable" || now === "unreadable" || !rules.on) return null;
  const next = nextProvider(now);
  if (!next || groupsKeyOf(next) !== rules.groupsKey) return null;
  const { allowedGroups, ownersGroup, autoMembers } = access;
  return { ...rules, allowedGroups, ownersGroup, autoMembers };
}
export function saveCompanyAccess(access: CompanyAccess): void {
  const now = loadCompanySignIn();
  const provider = now === "unreadable" ? null : nextProvider(now);
  if (now === "unreadable" || !provider)
    throw new Error("company sign-in has no provider");
  const { allowedGroups, ownersGroup, autoMembers, newMembers } = access;
  const chosen = { allowed: allowedGroups, owners: ownersGroup };
  save({
    ...now,
    groups: { ...now.groups, [groupsKeyOf(provider)]: chosen },
    autoMembers,
    newMembers,
  });
}
// What the page shows and sends back. Rooms that are gone are left out, and do
// not make an open page old.
export function companyAccessWire(rooms: readonly string[]): CompanyAccessWire {
  const read = loadCompanySignIn();
  const now = read === "unreadable" ? NOTHING : read;
  const { autoMembers, newMembers } = now;
  const next = nextProvider(now);
  const key = next && groupsKeyOf(next);
  const chosen = (key && now.groups[key]) || null;
  return {
    version: createHash("sha256")
      .update(JSON.stringify([key, chosen, autoMembers, newMembers]))
      .digest("hex"),
    chosen: chosen !== null,
    allowedGroups: chosen?.allowed ?? null,
    ownersGroup: chosen?.owners ?? null,
    autoMembers,
    newMembers: {
      ...newMembers,
      rooms: newMembers.rooms.filter((id) => rooms.includes(id)),
    },
  };
}

// <Public URL>/auth/company/callback, from the configured Public URL only.
export function companyRedirectUri(): string | null {
  const origin = publicUrl();
  return origin ? `${origin}/auth/company/callback` : null;
}

export function toCompanyProviderWire(
  provider: CompanyProvider | null,
): CompanyProviderWire | null {
  if (!provider) return null;
  const { clientSecret, secretTold: _told, ...rest } = provider;
  return { ...rest, secretSet: clientSecret !== "" };
}

// ---- The end of the client secret ----

export interface SecretEnd {
  // "YYYY-MM-DD"
  day: string;
  told: SecretStage | null;
}
// Of the live provider while the switch is on; null: it has no day. Undefined
// while the settings cannot be read.
export function secretEnd(): SecretEnd | null | undefined {
  if (loadCompanySignIn() === "unreadable") return undefined;
  const live = liveProvider();
  if (!live?.secretEndsOn) return null;
  return { day: live.secretEndsOn, told: live.secretTold };
}
// A card told the owners. Throws nothing: at worst a card comes twice.
export function noteSecretTold(stage: SecretStage): void {
  const now = loadCompanySignIn();
  if (now === "unreadable" || !now.live?.secretEndsOn) return;
  const { clientSecret, secretEndsOn } = now.live;
  // A draft with the same secret and day would bring the card again when it
  // goes live.
  const told = (p: CompanyProvider | null) =>
    p?.clientSecret === clientSecret && p.secretEndsOn === secretEndsOn
      ? { ...p, secretTold: stage }
      : p;
  try {
    save({ ...now, live: told(now.live), draft: told(now.draft) });
  } catch (err) {
    console.error("[company-sign-in] a reminder was not noted:", err);
  }
}

export function _testResetCompanySettings(): void {
  cache = null;
}
