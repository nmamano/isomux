// What uses the secrets of a scope (task 07fddc2a), for the list's usedBy:
// the MCP servers of the scope, and the GitHub link of each open room for an
// office secret. The apps are on the row itself. Throws when the MCP servers
// or the links cannot be read.

import type { SecretUsedBy } from "../shared/contract-shapes.ts";
import type { GithubLinkStore } from "./github-sync.ts";
import type { McpServerStore } from "./mcp-server-store.ts";
import type { SecretScope } from "./secret-store.ts";

export function secretUsers(
  scope: SecretScope,
  servers: Pick<McpServerStore, "secretsUsed">,
  links: Pick<GithubLinkStore, "list">,
  roomOpen: (roomId: string) => boolean,
): (name: string) => SecretUsedBy {
  const used = servers.secretsUsed(scope);
  // A closed room's link stays until the next sync, which reads no secret
  // for it.
  const linked =
    scope.kind === "office"
      ? links.list().filter((link) => roomOpen(link.roomId))
      : [];
  return (name) => ({
    mcpServers: used
      .filter((server) => server.secrets.includes(name))
      .map((server) => server.name),
    roomIds: linked
      .filter((link) => link.secretName === name)
      .map((link) => link.roomId),
  });
}
