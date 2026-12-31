// The cards for lost MCP sign-ins (mcp-sign-in-lost.ts) on the real office:
// its records in <STATE_ROOT>/mcp-sign-in-lost.json.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AskStore } from "./asks.ts";
import { STATE_ROOT } from "./config.ts";
import { translatorForUserId } from "./i18n.ts";
import { listOAuthSignInNeeded } from "./mcp-oauth-tokens.ts";
import { createMcpServerSources, mcpServerSignIn } from "./mcp-servers.ts";
import {
  createMcpSignInLost,
  type LostMcpSignIn,
  type McpSignInLost,
  type McpSignInLostDeps,
} from "./mcp-sign-in-lost.ts";
import { atomicWriteFileSync } from "./persistence.ts";
import { stepScope } from "./step-asks-common.ts";
import { listUsers } from "./users.ts";

export const MCP_SIGN_IN_LOST_FILE = join(STATE_ROOT, "mcp-sign-in-lost.json");

function isRecord(value: unknown): value is LostMcpSignIn {
  const r = value as Partial<LostMcpSignIn> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.name === "string" &&
    typeof r.scope === "object" &&
    r.scope !== null &&
    (r.scope.kind === "office" ||
      (r.scope.kind === "user" && typeof r.scope.userId === "string")) &&
    Array.isArray(r.members) &&
    r.members.every((id) => typeof id === "string")
  );
}

// A missing or broken file, or a broken record in it, is no record.
function load(): LostMcpSignIn[] {
  try {
    const value: unknown = JSON.parse(
      readFileSync(MCP_SIGN_IN_LOST_FILE, "utf8"),
    );
    return Array.isArray(value) ? value.filter(isRecord) : [];
  } catch {
    return [];
  }
}

export interface OfficeMcpSignInLost extends McpSignInLost {
  // No check after it: the office ends.
  stop(): void;
}

export function createOfficeMcpSignInLost(
  asks: Pick<AskStore, "listAll">,
  pager: McpSignInLostDeps["pager"],
): OfficeMcpSignInLost {
  const sources = createMcpServerSources();
  const lost = createMcpSignInLost({
    marked: listOAuthSignInNeeded,
    signIn: (scope, name) => mcpServerSignIn(sources, scope, name),
    users: listUsers,
    signInAsks: () =>
      asks.listAll().flatMap(({ step, memberUserId }) => {
        if (step?.kind !== "mcp-sign-in" || !memberUserId) return [];
        const scope = stepScope(step);
        return scope ? [{ scope, name: step.name, userId: memberUserId }] : [];
      }),
    pager,
    text(userId, servers) {
      const { tn, language } = translatorForUserId(userId);
      const names = new Intl.ListFormat(language).format(
        servers.map((server) => server.name),
      );
      // An office server serves the agents of every member.
      const office = servers.some((server) => server.scope === "office");
      return [
        tn("mcpSignInAsk.title", servers.length, { names }),
        tn(
          office ? "mcpSignInAsk.officeBody" : "mcpSignInAsk.body",
          servers.length,
        ),
      ];
    },
    load,
    save: (records) =>
      atomicWriteFileSync(
        MCP_SIGN_IN_LOST_FILE,
        JSON.stringify(records, null, 2),
        0o600,
      ),
  });
  let stopped = false;
  return {
    ...lost,
    check() {
      if (!stopped) lost.check();
    },
    stop() {
      stopped = true;
    },
  };
}
