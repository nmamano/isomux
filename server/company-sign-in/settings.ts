// The provider settings of company sign-in: settings.json, and the client
// secrets in a file of their own, out of backups (files.ts).

import { createHash, randomBytes } from "crypto";
import type {
  CompanyProviderWire,
  CompanySignInBlockerWire,
  CompanySignInReq,
} from "../../shared/contract-shapes.ts";
import {
  companySignInReady,
  GOOGLE_ISSUER,
} from "../../shared/company-sign-in.ts";
import { buildPublicOrigin } from "../public-origin.ts";
import {
  isJson,
  readCompanyFile,
  writeCompanyFile,
  type Json,
} from "./files.ts";
import type { CompanyRules } from "./rules.ts";

export interface CompanyProvider {
  issuer: string;
  clientId: string;
  // Empty when the file is gone: a restored backup, or a lockdown.
  clientSecret: string;
  domain: string | null;
  groupsClaim: string;
}

export interface CompanySignInSettings {
  enabled: boolean;
  live: CompanyProvider | null;
  draft: CompanyProvider | null;
  // Hash of the provider values that passed a test, or null.
  testedHash: string | null;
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
        | "invalid_request";
    };

const NOTHING: CompanySignInSettings = {
  enabled: false,
  live: null,
  draft: null,
  testedHash: null,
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
  return { issuer, clientId, groupsClaim, secretId, domain };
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

function save(next: CompanySignInSettings): CompanySignInSettings {
  const now = load();
  if (!now) throw new Error("company sign-in settings are unreadable");
  const idOf = (p: CompanyProvider | null): string | null => {
    if (!p) return null;
    if (p === now.settings.live) return now.ids.live;
    if (p === now.settings.draft) return now.ids.draft;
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
    live: stored(next.live, ids.live),
    draft: stored(next.draft, ids.draft),
  });
  cache = { settings: next, ids };
  // The secrets that nothing names any more.
  const kept = Object.entries(all).filter(
    ([id]) => id === ids.live || id === ids.draft,
  );
  if (kept.length < Object.keys(all).length)
    try {
      writeCompanyFile("client-secret", Object.fromEntries(kept));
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
  writeCompanyFile("settings.json", settings);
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
  const next = { issuer, clientId, clientSecret, domain, groupsClaim };
  const isLive = live !== null && providerHash(live) === providerHash(next);
  return {
    ok: true,
    settings: save({ ...now.settings, draft: isLive ? null : next }),
  };
}

// The live values are the only ones again. A save of the live values cannot do
// this when the draft has another secret for the same client.
export function dropCompanyDraft(): void {
  const now = load();
  if (!now) throw new Error("company sign-in settings are unreadable");
  save({ ...now.settings, draft: null, testedHash: null });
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

// Records a passed test. False when the draft changed since the test began.
export function markTested(hash: string): boolean {
  const now = loadCompanySignIn();
  if (now === "unreadable") return false;
  if (!now.draft || providerHash(now.draft) !== hash) return false;
  if (now.testedHash !== hash) save({ ...now, testedHash: hash });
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

// What stops a turn-on now, in the order the page shows it.
export function companySignInBlockers(
  now: CompanySignInSettings,
): CompanySignInBlockerWire[] {
  const { live, draft, testedHash } = now;
  const blockers: CompanySignInBlockerWire[] = [];
  if (!publicUrl()) blockers.push("public_url_needed");
  const next = draft ?? live;
  if (!next?.clientSecret) blockers.push("provider_needed");
  else if (draft && providerHash(draft) !== testedHash)
    blockers.push("test_needed");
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
    save({ ...now, enabled: false });
    return { ok: true };
  }
  const [code] = companySignInBlockers(now);
  if (code) return { ok: false, code };
  save({
    ...now,
    enabled: true,
    live: now.draft ?? now.live,
    draft: null,
    testedHash: null,
    hasRecords: true,
  });
  return { ok: true };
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

// The rules as rules.ts reads them. `on` is the switch: without a secret no
// check can run, and the members still have only their company account.
export function companyRules(): CompanyRules | "unreadable" {
  const now = loadCompanySignIn();
  if (now === "unreadable") return "unreadable";
  return {
    on: now.enabled && companySignInReady(),
    onlyCompany: false,
    issuer: now.live?.issuer ?? "",
    clientKey: now.live ? clientKeyOf(now.live) : "",
    allowedGroups: null,
    ownersGroup: null,
    autoMembers: false,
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
  const { clientSecret, ...rest } = provider;
  return { ...rest, secretSet: clientSecret !== "" };
}

export function _testResetCompanySettings(): void {
  cache = null;
}
