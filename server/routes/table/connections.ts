// Variables, secrets, MCP servers, and the lists of connections.

import { resourceTargets, selectedTargets } from "../audit.ts";
import type {
  UserEnvNamesRes,
  OfficeEnvNamesRes,
  AgentConnectionsRes,
  ConnectionsListRes,
  UserEnvReplaceReq,
  UserEnvSetReq,
  UserEnvRes,
  SecretCreateReq,
  SecretListRes,
  OfficeSecretListRes,
  SecretRes,
  SecretValueRes,
  McpServerCreateReq,
  McpServerListRes,
  OfficeMcpServerListRes,
  McpServerRes,
  AgentMcpServerListRes,
  AgentMcpServerRes,
  McpServerSignInReq,
  McpServerSignInRes,
  ConnectionTestRes,
  McpServerUpdateReq,
  SecretRotateReq,
  SecretUpdateReq,
  IntegrationChangesRes,
} from "../../../shared/contract-shapes.ts";
import type { CopySetupRes } from "../../../shared/office-copy.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  member,
  agentSelf,
  type NoContent,
} from "../route-def.ts";

export const CONNECTION_ROUTES: readonly RouteDef[] = [
  // Managed per-user environment. Cleartext values stay self-only, but a
  // durable API identity has the same reach as its issuing user.
  defineRoute<void, UserEnvRes>({
    opId: "userEnv.get",
    method: "GET",
    path: "/api/users/:username/env",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<UserEnvReplaceReq, NoContent>({
    opId: "userEnv.replace",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/env",
    auth: member(cap("user:env", "selfUserOrApi")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // One variable at a time, for the member or an office owner for any member
  // (Nil, 2026-10-13), by cookie, API token or privileged agent (Nil,
  // 2026-10-14). The owner manages a member's variables without reading
  // them: the values stay with userEnv.get, self-only, because members kept
  // tokens there before Secrets. Creates or replaces; 204, no body.
  defineRoute<UserEnvSetReq, NoContent>({
    opId: "userEnv.set",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/env/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "userEnv.remove",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/env/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Names and notes without values: an office owner reads WHICH managed
  // variables a user has set, so they can see who is still unconfigured. The
  // subject is someone else, and the caller must be an office owner, by
  // cookie, API token or privileged agent. A member's cookie, token and
  // agents get the uniform 403, and so does every non-privileged agent.
  defineRoute<void, UserEnvNamesRes>({
    opId: "userEnv.names",
    method: "GET",
    path: "/api/users/:username/env/names",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  // The office variables' names and notes, read-only, for members too (Nil,
  // 2026-10-13). The values stay with officeEnv.get, owner-only.
  defineRoute<void, OfficeEnvNamesRes>({
    opId: "officeEnv.names",
    method: "GET",
    path: "/api/office/env/names",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<void, UserEnvRes>({
    opId: "officeEnv.get",
    method: "GET",
    path: "/api/office/env",
    auth: cap("user:env", "officeEnvOwner"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<UserEnvReplaceReq, NoContent>({
    opId: "officeEnv.replace",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/env",
    auth: cap("user:env", "officeEnvOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // One office variable at a time, as userEnv.set and userEnv.remove: an
  // owner, or an owner's API token or privileged agent, sets or removes it
  // without reading the other values.
  defineRoute<UserEnvSetReq, NoContent>({
    opId: "officeEnv.set",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/env/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "officeEnv.remove",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "DELETE",
    path: "/api/office/env/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Secrets (internal-docs/secrets-design.md, section 1). The same gates as
  // the variables above; no response but Show carries a value, and the audit
  // rows name the secret and the body's field names only. No events: the list
  // reloads after its own change, as the variables editor does.
  defineRoute<void, SecretListRes>({
    opId: "secrets.list",
    method: "GET",
    path: "/api/users/:username/secrets",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<SecretCreateReq, SecretRes>({
    opId: "secrets.create",
    audit: { owner: "executor", targets: selectedTargets({ body: ["name"] }) },
    method: "POST",
    path: "/api/users/:username/secrets",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<SecretRotateReq, SecretRes>({
    opId: "secrets.rotate",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/users/:username/secrets/:name/value",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Show: the value, to the secret's own member only. An office owner manages
  // a member's secrets but never reads one (Nil, 2026-10-13), so the guard is
  // selfUserOrApi, not integrationSelfOrOwner. secret:show is held by no
  // agent scope.
  // A GET, so the handler writes the audit row: the secret's name, never the
  // value.
  defineRoute<void, SecretValueRes>({
    opId: "secrets.reveal",
    method: "GET",
    path: "/api/users/:username/secrets/:name/value",
    auth: cap("secret:show", "selfUserOrApi"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<SecretUpdateReq, SecretRes>({
    opId: "secrets.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/users/:username/secrets/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "secrets.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/secrets/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // A new placeholder for a secret (the generation goes up).
  defineRoute<void, SecretRes>({
    opId: "secrets.reissue",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/secrets/:name/reissue",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // The Test button (integrations A3): the server checks the secret against
  // its service's identity endpoint. Audited like pagerSettings.test.
  defineRoute<void, ConnectionTestRes>({
    opId: "secrets.test",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/secrets/:name/test",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Members read the office secrets too, as names, hosts and notes only
  // (OfficeSecretSummaryWire); an owner gets the full rows.
  defineRoute<void, OfficeSecretListRes>({
    opId: "officeSecrets.list",
    method: "GET",
    path: "/api/office/secrets",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<SecretCreateReq, SecretRes>({
    opId: "officeSecrets.create",
    audit: {
      owner: "executor",
      targets: selectedTargets({ body: ["name"], fixed: "office" }),
    },
    method: "POST",
    path: "/api/office/secrets",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<SecretRotateReq, SecretRes>({
    opId: "officeSecrets.rotate",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PUT",
    path: "/api/office/secrets/:name/value",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, SecretValueRes>({
    opId: "officeSecrets.reveal",
    method: "GET",
    path: "/api/office/secrets/:name/value",
    auth: cap("secret:show", "officeEnvOwner"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<SecretUpdateReq, SecretRes>({
    opId: "officeSecrets.update",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PATCH",
    path: "/api/office/secrets/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "officeSecrets.delete",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "DELETE",
    path: "/api/office/secrets/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, SecretRes>({
    opId: "officeSecrets.reissue",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/secrets/:name/reissue",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, ConnectionTestRes>({
    opId: "officeSecrets.test",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/secrets/:name/test",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Remote MCP servers (integrations loop, A2). The same gates as the
  // secrets above. Audit rows name the server and the body's field names,
  // never the URL, whose path can carry a token.
  // An agent caller gets the host in place of the URL (AgentMcpServerWire).
  defineRoute<void, McpServerListRes | AgentMcpServerListRes>({
    opId: "mcpServers.list",
    method: "GET",
    path: "/api/users/:username/mcp-servers",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<McpServerCreateReq, McpServerRes | AgentMcpServerRes>({
    opId: "mcpServers.create",
    audit: { owner: "executor", targets: selectedTargets({ body: ["name"] }) },
    method: "POST",
    path: "/api/users/:username/mcp-servers",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<McpServerUpdateReq, McpServerRes | AgentMcpServerRes>({
    opId: "mcpServers.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/users/:username/mcp-servers/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "mcpServers.delete",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/users/:username/mcp-servers/:name",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // The Test button (integrations A3): initialize, then tools/list.
  defineRoute<void, ConnectionTestRes>({
    opId: "mcpServers.test",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/mcp-servers/:name/test",
    auth: cap("integration:manage", "integrationSelfOrOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // The MCP authorization flow (integrations A2b): the authorization URL
  // for the member's browser. user:env, so no agent starts it.
  defineRoute<McpServerSignInReq, McpServerSignInRes>({
    opId: "mcpServers.signIn",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/users/:username/mcp-servers/:name/sign-in",
    auth: member(cap("user:env", "selfOrEnvOwner")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // Members read the office servers too, as names, hosts and notes only
  // (OfficeMcpServerSummaryWire); an owner gets the full rows.
  defineRoute<void, OfficeMcpServerListRes>({
    opId: "officeMcpServers.list",
    method: "GET",
    path: "/api/office/mcp-servers",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<McpServerCreateReq, McpServerRes | AgentMcpServerRes>({
    opId: "officeMcpServers.create",
    audit: {
      owner: "executor",
      targets: selectedTargets({ body: ["name"], fixed: "office" }),
    },
    method: "POST",
    path: "/api/office/mcp-servers",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<McpServerUpdateReq, McpServerRes | AgentMcpServerRes>({
    opId: "officeMcpServers.update",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "PATCH",
    path: "/api/office/mcp-servers/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "officeMcpServers.delete",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "DELETE",
    path: "/api/office/mcp-servers/:name",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<void, ConnectionTestRes>({
    opId: "officeMcpServers.test",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/mcp-servers/:name/test",
    auth: cap("integration:manage", "integrationOfficeOwner"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  defineRoute<McpServerSignInReq, McpServerSignInRes>({
    opId: "officeMcpServers.signIn",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/office/mcp-servers/:name/sign-in",
    auth: member(cap("user:env", "officeEnvOwner")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),
  // The authorization server sends the member's browser back here. A human
  // session only, and the member who started the flow (the state names
  // them). A GET, so the handler writes its own audit row.
  defineRoute<void, void>({
    opId: "mcpOAuth.callback",
    method: "GET",
    path: "/api/mcp-oauth/callback",
    query: ["state", "code"],
    auth: member(cap("user:env", "userScope")),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),

  // The page "Finish the copy" of an office made from a copy (task 63490736):
  // names only. The caller's member, by cookie, API token or privileged agent;
  // an office owner also gets the office's rows.
  defineRoute<void, CopySetupRes>({
    opId: "copySetup.get",
    method: "GET",
    path: "/api/copy-setup",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  defineRoute<{ id: string }, NoContent>({
    opId: "copySetup.skip",
    audit: { owner: "executor", targets: selectedTargets({ fixed: "office" }) },
    method: "POST",
    path: "/api/copy-setup/skip",
    auth: cap("integration:manage", "integrationOfficeReader"),
    tokenArea: { area: "environment", level: "write" },
    emits: [],
  }),

  // "Changed for you" (task 7a3b4114): the Integrations changes someone else
  // made for the caller, from the audit log. The caller's own cookie or API
  // token; no agent, so an owner's agent cannot read a member's list.
  defineRoute<void, IntegrationChangesRes>({
    opId: "integrationChanges.list",
    method: "GET",
    path: "/api/me/integration-changes",
    auth: member(cap("user:env", "userOrApi")),
    tokenArea: { area: "environment", level: "read" },
    emits: [],
  }),
  // The integrations list: names of variables, connected sign-ins and the
  // claude.ai connectors each Claude sign-in carries. Never a variable value.
  // Same gate as providerAccounts.list, whose data it includes; office
  // variable names follow officeEnv.get's owner rule inside the handler.
  defineRoute<void, ConnectionsListRes>({
    opId: "connections.list",
    tokenArea: "always",
    method: "GET",
    path: "/api/me/connections",
    auth: member(cap("user:self", "userScope")),
    emits: [],
  }),
  // A member's integrations list, for an office owner who helps them (task
  // b85f4051): the same list the member reads, sign-in accounts included.
  // Account emails reach browser sessions only, so unlike userEnv.names an
  // owner's API token and agents are refused too.
  defineRoute<void, ConnectionsListRes>({
    opId: "memberConnections.list",
    tokenArea: { area: "environment", level: "read" },
    method: "GET",
    path: "/api/users/:username/connections",
    auth: cap("integration:manage", "officeOwner"),
    emits: [],
  }),
  // The connections the calling agent gets, with their usage notes
  // (integrations A4). Agent tokens only; the scope is the token's member.
  // Read by agents: no capability, as the agent holds none of user:env.
  defineRoute<void, AgentConnectionsRes>({
    opId: "agentConnections.list",
    method: "GET",
    path: "/api/agent-connections",
    auth: agentSelf(authn("agentTokenSender")),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
];
