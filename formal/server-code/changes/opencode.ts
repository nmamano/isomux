// The OpenCode transport on servers in memory.
import type { Changes } from "../code.ts";
import { constant, functionText, member } from "../text.ts";

export const opencode: Changes = {
  globals: { fetch: "net.ts" },
  files: {
    // The real rule of a server for a turn. The start of a server, its health and its process come from the model.
    "server/backends/opencode/supervisor.ts": (text) => `
export type OpenCodeLease = any;
export type OpenCodeSupervisor = any;
export const OPENCODE_CRON_AGENT = ${constant(text, "OPENCODE_CRON_AGENT")};
export const openCodeAgentRules = (_agent: string) => [];
export const openCodeSupervisor: any = null;
export class ServerForTurn {
  record: any = null;
  unresponsive: any = null;
  constructor(readonly ensureServer: any, readonly turnHealthCheck: any, readonly runs: any) {}
  ${functionText(text, "validateServerForTurn").replace("private ", "").replace("processIdentityMatches(record.pid, record.startTicks)", "this.runs(record.pid)")}
  ${functionText(text, "markReplaceable").replace("private ", "")}
  marks: any = {
    ${member(text, "markUnresponsive")},
  };
}
`,
  },
};
