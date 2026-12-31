// The Inbox card for a lost sign-in to an MCP server (task f4c08421). When
// an authorization server refuses the refresh, or the stored refresh token
// is gone, agents have no tools from the server until a new sign-in. The
// member gets one quiet card that lists each such server with its Sign in
// button; for an office server, each owner. It says nothing of a server that
// nobody has signed in to, which is never marked (mcp-oauth-tokens.ts).

import { errMessage } from "../shared/errors.ts";
import type { McpSignInWire } from "../shared/types.ts";
import type { OAuthSignInState } from "./mcp-oauth-tokens.ts";
import type { SecretScope } from "./secret-store.ts";

export const MCP_SIGN_IN_OFFICE = {
  feature: "mcp-sign-in",
  name: "MCP servers",
} as const;
// One card per member, whatever it lists.
export const MCP_SIGN_IN_CARD_KEY = "mcp-sign-in";

export interface McpRegistration {
  scope: SecretScope;
  name: string;
}

// A lost sign-in the office has told. The mark of a refusal is in memory
// only and a restart sets it again: the record keeps the second one quiet.
// No URL: it can hold a token.
export interface LostMcpSignIn extends McpRegistration {
  // Whose open card lists it.
  members: string[];
}

export interface McpSignInLostDeps {
  // The registrations whose sign-in is lost now (listOAuthSignInNeeded).
  marked(): McpRegistration[];
  // mcpServerSignIn (mcp-servers.ts). Throws when the file cannot be read.
  signIn(
    scope: SecretScope,
    name: string,
  ): { oauth: OAuthSignInState | null } | null;
  users(): readonly { id: string; role: string }[];
  // The open asks of agents for a sign-in, each with the member it is for.
  signInAsks(): (McpRegistration & { userId: string })[];
  // officePager of MCP_SIGN_IN_OFFICE, which rings nobody.
  pager: {
    // False when the card could not be saved.
    raise(userId: string, key: string, title: string, body: string): boolean;
    close(userId: string, key: string): void;
    // Throws when the asks cannot be read: that is not "dismissed".
    isOpen(userId: string, key: string): boolean;
  };
  // The title and the body, in the member's language.
  text(userId: string, servers: readonly McpSignInWire[]): [string, string];
  // In the order of the loss.
  load(): LostMcpSignIn[];
  // May throw: the records in memory move all the same.
  save(records: LostMcpSignIn[]): void;
}

export interface McpSignInLost {
  // Reads the sign-ins and moves the cards. Never throws.
  check(): void;
  // What the open card of a member lists.
  serversOf(userId: string): McpSignInWire[];
}

const keyOf = ({ scope, name }: McpRegistration) =>
  `${scope.kind === "office" ? "office" : `user:${scope.userId}`}\n${name}`;

export function createMcpSignInLost(deps: McpSignInLostDeps): McpSignInLost {
  let records = deps.load();
  let saved = JSON.stringify(records);
  // The members whose open card could not be saved: it shows an older list.
  const behind = new Set<string>();
  // The last check failed, and the log has it.
  let failed = false;

  const listOf = (userId: string) =>
    records.filter((record) => record.members.includes(userId));

  function checkAll(): void {
    // Every read comes first: one that throws changes nothing.
    const marked = new Map(deps.marked().map((lost) => [keyOf(lost), lost]));
    const users = deps.users();
    const asked = new Set(
      deps.signInAsks().map((ask) => `${ask.userId}\n${keyOf(ask)}`),
    );
    const open = new Set(
      users
        .filter((user) => deps.pager.isOpen(user.id, MCP_SIGN_IN_CARD_KEY))
        .map((user) => user.id),
    );

    // "unknown" after a boot, until a refresh answers, and for a file that
    // cannot be read. A sign-in with no mark is good, or another one: the
    // server moved to another URL.
    const stateOf = (server: McpRegistration): "lost" | "over" | "unknown" => {
      let found: ReturnType<McpSignInLostDeps["signIn"]>;
      try {
        found = deps.signIn(server.scope, server.name);
      } catch {
        return "unknown";
      }
      if (!found?.oauth) return "over";
      if (marked.has(keyOf(server))) return "lost";
      return found.oauth === "unknown" ? "unknown" : "over";
    };
    const readersOf = ({ scope }: McpRegistration) =>
      users
        .filter((user) =>
          scope.kind === "office"
            ? user.role === "owner"
            : user.id === scope.userId,
        )
        .map((user) => user.id);
    // An agent's open ask told this member already.
    const askedOf = (userId: string, server: McpRegistration) =>
      asked.has(`${userId}\n${keyOf(server)}`);

    const before = new Map(users.map((user) => [user.id, listOf(user.id)]));
    const known = new Set(records.map(keyOf));
    const kept = records.flatMap((record) => {
      const readers = readersOf(record);
      if (record.scope.kind === "user" && readers.length === 0) return [];
      if (stateOf(record) === "over") return [];
      // With no open card, the member dismissed what it listed.
      record.members = record.members.filter(
        (id) => readers.includes(id) && open.has(id) && !askedOf(id, record),
      );
      return [record];
    });
    const fresh = [...marked].flatMap(([key, { scope, name }]) => {
      if (known.has(key) || stateOf({ scope, name }) !== "lost") return [];
      const readers = readersOf({ scope, name });
      // An office with no owner now: a later check tells it.
      if (readers.length === 0) return [];
      const members = readers.filter((id) => !askedOf(id, { scope, name }));
      return [{ scope, name, members }];
    });
    // Before the cards move: the push of a card reads serversOf.
    records = [...kept, ...fresh];

    // The new losses that a card told, or that need none.
    const told = new Set(fresh.filter((record) => record.members.length === 0));
    for (const { id } of users) {
      const list = listOf(id);
      if (list.length === 0) {
        behind.delete(id);
        if (open.has(id)) deps.pager.close(id, MCP_SIGN_IN_CARD_KEY);
        continue;
      }
      const news = fresh.filter((record) => record.members.includes(id));
      const same = list.map(keyOf).join() === before.get(id)!.map(keyOf).join();
      if (news.length === 0 && same && !behind.has(id)) continue;
      const [title, body] = deps.text(id, serversOf(id));
      if (deps.pager.raise(id, MCP_SIGN_IN_CARD_KEY, title, body)) {
        behind.delete(id);
        for (const record of news) told.add(record);
      } else {
        behind.add(id);
        for (const record of news)
          record.members = record.members.filter((member) => member !== id);
      }
    }
    // One that no card told is new again at the next check.
    records = [...kept, ...fresh.filter((record) => told.has(record))];

    const text = JSON.stringify(records);
    if (text === saved) return;
    deps.save(records);
    saved = text;
  }

  function serversOf(userId: string): McpSignInWire[] {
    return listOf(userId).map(({ scope, name }) => ({
      name,
      scope: scope.kind === "office" ? "office" : "personal",
    }));
  }

  return {
    check() {
      try {
        checkAll();
        failed = false;
      } catch (err) {
        if (!failed)
          console.error(
            `[mcp] the check for lost sign-ins failed and is tried again: ${errMessage(err)}`,
          );
        failed = true;
      }
    },
    serversOf,
  };
}
