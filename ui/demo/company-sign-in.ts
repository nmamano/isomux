// The demo's company sign-in (task ab6183d8): on, with Okta. Maya's coworkers
// come in with their company accounts, her family and a friend without one, and
// Jonas's account waits for an owner. What opens the page of a provider answers
// an error. While the feature is hidden no page asks any of this.
import type {
  CompanyAccessReq,
  CompanyAccessWire,
  CompanyAccountRes,
  CompanyPausedRes,
  CompanySignInWire,
  CompanyWaitingReq,
  CompanyWaitingRes,
} from "../../shared/contract-shapes.ts";
import { companySignInReady } from "../../shared/company-sign-in.ts";
import type {
  SessionContext,
  UserRecord,
  UserRole,
} from "../../shared/types.ts";
import { ApiError } from "../api.ts";
import { shimEmit } from "../ws.ts";
import { closeDemoCompanyCard } from "./asks.ts";
import {
  type DemoCall,
  NO_ROUTE,
  sessionContext,
  setSessionContext,
  users,
} from "./state.ts";

const STAFF = "AntiFeed staff";
const OWNERS = "AntiFeed owners";
const WAITING_ID = "demo-waiting-jonas";
// By lowercase name.
const NOT_CONNECTED = "jonas";
const NOT_AT_THE_COMPANY = ["diego", "victor", "ines", "lena"];

let enabled = true;
let onlyCompany = false;
let jonasWaits = true;
// By member id.
let accounts = new Map<string, { email: string; at: number }>();
let marked = new Set<string>();
let access: CompanyAccessWire;

const emailOf = (name: string) => `${name.toLowerCase()}@antifeed.example`;

// After the members are there: their ids are new at each boot.
export function seedDemoCompany(): void {
  const at = Date.now() - 20 * 86400000;
  enabled = true;
  onlyCompany = false;
  jonasWaits = true;
  accounts = new Map();
  marked = new Set();
  for (const [key, user] of users) {
    if (NOT_AT_THE_COMPANY.includes(key)) marked.add(user.id);
    else if (key !== NOT_CONNECTED)
      accounts.set(user.id, { email: emailOf(user.name), at });
  }
  access = {
    version: "1",
    chosen: true,
    allowedGroups: [STAFF],
    ownersGroup: OWNERS,
    autoMembers: true,
    newMembers: { rooms: [], pack: null },
  };
}

// What the session of the demo's member says about it.
export function demoCompanyContext(
  role: UserRole,
): Pick<SessionContext, "companySignIn" | "companyOwnersGroup"> {
  if (!companySignInReady() || !enabled) return {};
  return {
    companySignIn: true,
    ...(role === "owner" && access.ownersGroup !== null
      ? { companyOwnersGroup: true }
      : {}),
  };
}

function sayContext(): void {
  if (!sessionContext) return;
  const {
    companySignIn: _on,
    companyOwnersGroup: _group,
    ...rest
  } = sessionContext;
  const context = { ...rest, ...demoCompanyContext(rest.role) };
  setSessionContext(context);
  shimEmit({ type: "session_context", context });
}

export function demoCompanySettings(): CompanySignInWire {
  const line = ({ name, role }: UserRecord) => ({
    username: name,
    owner: role === "owner",
  });
  const members = [...users.values()];
  return {
    enabled,
    live: enabled,
    redirectUri: "https://office.example.com/auth/company/callback",
    provider: {
      issuer: "https://example.okta.com",
      clientId: "demo-client",
      secretSet: true,
      domain: null,
      groupsClaim: "groups",
      secretEndsOn: null,
    },
    draft: null,
    blockers: [],
    test: null,
    access,
    onlyCompany,
    withoutAccount: members
      .filter(({ id }) => !accounts.has(id) && !marked.has(id))
      .map(line),
    marked: members
      .filter(({ id }) => marked.has(id))
      .map((user) => ({ ...line(user), refused: false })),
    keptOwner: null,
    enterpriseHint: false,
    onHold: { members: 0, signInAgain: 0, you: null },
    failing: null,
  };
}

export function demoCompanyWaiting(): CompanyWaitingRes {
  const jonas = users.get(NOT_CONNECTED);
  const waits = enabled && jonasWaits && jonas && !accounts.has(jonas.id);
  return {
    people: waits
      ? [
          {
            id: WAITING_ID,
            name: jonas.name,
            email: emailOf(jonas.name),
            groups: [STAFF],
            at: Date.now() - 25 * 60_000,
            why: "same-name",
            member: jonas.name,
            connect: true,
            restore: false,
            newName: "",
          },
        ]
      : [],
    more: false,
  };
}

function accountOf(user: UserRecord): CompanyAccountRes {
  const account = accounts.get(user.id);
  const mark = marked.has(user.id);
  return {
    available: enabled,
    connected: !!account,
    email: account?.email ?? null,
    connectedAt: account?.at ?? null,
    earlier: false,
    offered: null,
    marked: mark ? { refused: false } : null,
    refused: false,
    linksOff: enabled && !mark && (!!account || onlyCompany),
    onlyCompany,
    roleByGroup: enabled && !!account && access.ownersGroup !== null,
  };
}

function decide(body: CompanyWaitingReq): CompanyWaitingRes {
  const jonas = users.get(NOT_CONNECTED);
  if (body.do === "create")
    throw new ApiError(
      403,
      "members_disabled",
      "Creating members is disabled in the demo.",
    );
  if (!jonas || demoCompanyWaiting().people.length === 0)
    throw new ApiError(
      409,
      "changed",
      "This changed since the page opened. Look again.",
    );
  if (body.do === "connect") {
    accounts.set(jonas.id, { email: emailOf(jonas.name), at: Date.now() });
    marked.delete(jonas.id);
  } else jonasWaits = false;
  closeDemoCompanyCard();
  return demoCompanyWaiting();
}

const noProvider = () =>
  new ApiError(
    403,
    "demo",
    "The demo office has no provider to open. Install Isomux to use company sign-in.",
  );

// companySignIn.* and companyAccount.*
export function companySignInRoutes(call: DemoCall): unknown {
  const { method, pathname, route, body } = call;
  switch (route) {
    case "GET /api/company-sign-in":
      return demoCompanySettings();
    case "PUT /api/company-sign-in":
    case "POST /api/company-sign-in/test":
      throw noProvider();
    case "PUT /api/company-sign-in/enabled":
      enabled = (body as { enabled: boolean }).enabled;
      onlyCompany &&= enabled;
      if (!enabled) closeDemoCompanyCard();
      sayContext();
      return demoCompanySettings();
    case "PUT /api/company-sign-in/only-company":
      onlyCompany = (body as { on: boolean }).on;
      return demoCompanySettings();
    case "PUT /api/company-sign-in/access": {
      const { version, confirm: _confirm, ...next } = body as CompanyAccessReq;
      access = { ...next, version: String(Number(version) + 1), chosen: true };
      sayContext();
      return demoCompanySettings();
    }
    case "GET /api/company-sign-in/paused":
      return { members: [] } satisfies CompanyPausedRes;
    case "GET /api/company-sign-in/waiting":
      return demoCompanyWaiting();
    case `POST /api/company-sign-in/waiting/${WAITING_ID}`:
      return decide(body as CompanyWaitingReq);
  }
  const match = pathname.match(
    /^\/api\/users\/([^/]+)\/company-account(\/connect|\/mark)?$/,
  );
  if (!match) return NO_ROUTE;
  const user = users.get(decodeURIComponent(match[1]).toLowerCase());
  if (!user) throw new ApiError(404, "not_found", "Member not found.");
  switch (`${method} ${match[2] ?? ""}`) {
    case "GET ":
      return accountOf(user);
    case "DELETE ":
      accounts.delete(user.id);
      return undefined;
    case "POST /connect":
      throw noProvider();
    case "PUT /mark":
      accounts.delete(user.id);
      marked.add(user.id);
      return undefined;
    case "DELETE /mark":
      marked.delete(user.id);
      return undefined;
  }
  return NO_ROUTE;
}
