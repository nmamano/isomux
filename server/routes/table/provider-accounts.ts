// Model provider sign-ins and the usage of each account.

import { resourceTargets, selectedTargets } from "../audit.ts";
import type {
  ProviderAccountsWire,
  ProviderLoginStartReq,
  ProviderLoginStartRes,
  ProviderLoginCallbackReq,
  ProviderLoginCancelReq,
  MemberProviderLoginStartReq,
  MemberProviderLoginCallbackReq,
  MemberProviderScopeReq,
  ProviderDisconnectReq,
  ProviderApiKeySetReq,
  ProviderApiKeyRemoveReq,
  MemberProviderApiKeySetReq,
  ProviderCloudSetReq,
  ProviderCloudRemoveReq,
  MemberProviderCloudSetReq,
} from "../../../shared/types.ts";
import type {
  OpenCodeStatusRes,
  AccountUsageListRes,
  AccountUsageRowWire,
} from "../../../shared/contract-shapes.ts";
import { type RouteDef, defineRoute, cap, member } from "../route-def.ts";

export const PROVIDER_ACCOUNT_ROUTES: readonly RouteDef[] = [
  defineRoute<void, ProviderAccountsWire>({
    opId: "providerAccounts.list",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/me/provider-accounts",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  // OpenCode on the Model providers tab: the office's free-limit state and
  // where the caller's OPENCODE_API_KEY comes from. Same gate as
  // providerAccounts.list.
  defineRoute<void, OpenCodeStatusRes>({
    opId: "openCode.status",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/me/opencode",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  defineRoute<ProviderLoginStartReq, ProviderLoginStartRes>({
    opId: "providerAccounts.start",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/login",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<ProviderLoginCallbackReq, { submitted: true }>({
    opId: "providerAccounts.callback",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/callback",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<void, ProviderAccountsWire>({
    opId: "providerAccounts.refresh",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/refresh",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<ProviderLoginCancelReq, { canceled: true }>({
    opId: "providerAccounts.cancel",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/cancel",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<ProviderDisconnectReq, ProviderAccountsWire>({
    opId: "providerAccounts.disconnect",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/disconnect",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  // The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c): the
  // engine signs in with it. The office scope needs the office account rule,
  // as disconnect. The key never comes back in a reply.
  defineRoute<ProviderApiKeySetReq, ProviderAccountsWire>({
    opId: "providerAccounts.setApiKey",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/api-key",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<ProviderApiKeyRemoveReq, ProviderAccountsWire>({
    opId: "providerAccounts.removeApiKey",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/api-key/remove",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  // The Claude cloud route of a scope (task e1aabe70): Amazon Bedrock or
  // Google Vertex AI. Claude only. The office scope needs the office account
  // rule, as the key. No credential comes back in a reply.
  defineRoute<ProviderCloudSetReq, ProviderAccountsWire>({
    opId: "providerAccounts.setCloud",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/cloud",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<ProviderCloudRemoveReq, ProviderAccountsWire>({
    opId: "providerAccounts.removeCloud",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: selectedTargets({ self: true }) },
    method: "POST",
    path: "/api/me/provider-accounts/:provider/cloud/remove",
    auth: member(cap("user:self", "userScope")),
    emits: ["provider_accounts_updated"],
  }),
  // A member's own Claude and Codex sign-ins, for an office owner who sets
  // them up (task f183fac3): the /api/me/provider-accounts routes above, on
  // the member's personal sign-in. Like memberConnections.list, an owner's
  // browser session only: account emails and sign-in links never reach an
  // API token or an agent. The member gets the pushes.
  // The account usage card (task 3e70b6d4): every provider account the
  // office's agents can run on, read from the provider. Every member's
  // browser session; the handler cuts a member's rows to the office's
  // accounts and their own (task faf036ad). No agent or API token: rows
  // carry emails. refresh=1 reads again (10 s floor per account).
  defineRoute<void, AccountUsageListRes>({
    opId: "accountUsage.list",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/office/account-usage",
    query: ["refresh"],
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  // One row once its read ends (at most the 20 s probe bound).
  defineRoute<void, AccountUsageRowWire>({
    opId: "accountUsage.read",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/office/account-usage/:rowId",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  defineRoute<void, ProviderAccountsWire>({
    opId: "memberProviderAccounts.list",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/users/:username/provider-accounts",
    auth: cap("integration:manage", "officeOwner"),
    emits: [],
  }),
  defineRoute<void, ProviderAccountsWire>({
    opId: "memberProviderAccounts.refresh",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/refresh",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderLoginStartReq, ProviderLoginStartRes>({
    opId: "memberProviderAccounts.start",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/login",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderLoginCallbackReq, { submitted: true }>({
    opId: "memberProviderAccounts.callback",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/callback",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderScopeReq, { canceled: true }>({
    opId: "memberProviderAccounts.cancel",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/cancel",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderScopeReq, ProviderAccountsWire>({
    opId: "memberProviderAccounts.disconnect",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/disconnect",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderApiKeySetReq, ProviderAccountsWire>({
    opId: "memberProviderAccounts.setApiKey",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/api-key",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderScopeReq, ProviderAccountsWire>({
    opId: "memberProviderAccounts.removeApiKey",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/api-key/remove",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderCloudSetReq, ProviderAccountsWire>({
    opId: "memberProviderAccounts.setCloud",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/cloud",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
  defineRoute<MemberProviderScopeReq, ProviderAccountsWire>({
    opId: "memberProviderAccounts.removeCloud",
    tokenArea: { area: "environment", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/provider-accounts/:provider/cloud/remove",
    auth: cap("integration:manage", "officeOwner"),
    emits: ["provider_accounts_updated"],
  }),
];
