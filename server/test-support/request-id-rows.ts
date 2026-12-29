// What each field of a request holds (FIELDS, PATH_FIELDS), and for each route
// a request that must succeed for its caller (REQUESTS). routes-request-ids
// tests both against the route table: a field or a route with no row, and a
// row nothing uses, turn it red. The rows are in request-id-rows/: the fields
// in fields.ts, the requests by group of routes.

import { AGENT_ROWS } from "./request-id-rows/agents.ts";
import { APP_ROWS } from "./request-id-rows/apps.ts";
import { CHAT_ROWS } from "./request-id-rows/chats.ts";
import { CONNECTION_ROWS } from "./request-id-rows/connections.ts";
import { MEMBER_ROWS } from "./request-id-rows/members.ts";
import type { RequestRow } from "./request-id-rows/row.ts";

export {
  type FieldClass,
  PATH_FIELDS,
  FIELDS,
} from "./request-id-rows/fields.ts";
export type {
  Build,
  Answer,
  Variant,
  RequestRow,
} from "./request-id-rows/row.ts";

// A page's socket, whose first message names the connection.
interface Page {
  messages: unknown[];
}
const connectionOf = (page: Page) =>
  (
    page.messages.find(
      (m) => (m as { type?: string }).type === "session_context",
    ) as { context: { connectionId: string } }
  ).context.connectionId;
interface HeaderIds {
  own: (o: { socket: Page }) => string;
  theirs: (o: { carolSocket: Page }) => string;
}
const CONNECTION: Record<string, HeaderIds> = {
  "X-Isomux-Connection-Id": {
    own: (o) => connectionOf(o.socket),
    theirs: (o) => connectionOf(o.carolSocket),
  },
};

// A header with an id, by route.
export const HEADERS: Record<string, Record<string, HeaderIds>> = {
  "agents.openFile": CONNECTION,
  "agents.closeFile": CONNECTION,
};

// Every row. A route in two groups is an error: the second row would hide the
// first.
function mergeRows(
  ...groups: Record<string, RequestRow>[]
): Record<string, RequestRow> {
  const all = groups.flatMap((group) => Object.entries(group));
  const twice = all.find(([id], at) => all.findIndex((r) => r[0] === id) < at);
  if (twice) throw new Error(`${twice[0]} has a row in two groups`);
  return Object.fromEntries(all);
}

export const REQUESTS: Record<string, RequestRow> = mergeRows(
  AGENT_ROWS,
  CHAT_ROWS,
  CONNECTION_ROWS,
  MEMBER_ROWS,
  APP_ROWS,
);

// The routes that no caller of a plain member passes: an owner's.
export const OWNER_ONLY: readonly string[] = [
  "agents.setManager",
  "apiTokens.adminList",
  "apiTokens.adminRevoke",
  "apps.publish",
  "audit.list",
  "companyAccount.mark",
  "companyAccount.remove",
  "companyAccount.unmark",
  "companySignIn.get",
  "companySignIn.paused",
  "companySignIn.waiting",
  "companySignIn.decideWaiting",
  "companySignIn.set",
  "companySignIn.setAccess",
  "companySignIn.setEnabled",
  "companySignIn.setOnlyCompany",
  "companySignIn.startEmpty",
  "companySignIn.test",
  "cron.readInstructions",
  "cron.setInstructions",
  "emailSignIn.get",
  "emailSignIn.set",
  "githubSync.delete",
  "githubSync.get",
  "githubSync.set",
  "invites.extend",
  "invites.mint",
  "invites.mintRecovery",
  "mailSettings.get",
  "mailSettings.remove",
  "mailSettings.set",
  "mailSettings.test",
  "memberConnections.list",
  "memberEmail.remove",
  "memberEmail.sendSignInLink",
  "memberEmail.set",
  "memberProviderAccounts.callback",
  "memberProviderAccounts.cancel",
  "memberProviderAccounts.disconnect",
  "memberProviderAccounts.list",
  "memberProviderAccounts.refresh",
  "memberProviderAccounts.removeApiKey",
  "memberProviderAccounts.removeCloud",
  "memberProviderAccounts.setApiKey",
  "memberProviderAccounts.setCloud",
  "memberProviderAccounts.start",
  "office.cancelMove",
  "office.cancelMoveIn",
  "office.checkForRelease",
  "office.copyMoveInLive",
  "office.downloadExport",
  "office.enterprise.check",
  "office.enterprise.get",
  "office.enterprise.setEnabled",
  "office.enterprise.setSecret",
  "office.exportStatus",
  "office.finishMoveIn",
  "office.getAccess",
  "office.getMemberUsageStatus",
  "office.getMove",
  "office.getMoveIn",
  "office.getSettings",
  "office.lockMoveIn",
  "office.lockdown",
  "office.mintMoveCode",
  "office.readInstructions",
  "office.rerunMoveInPreflight",
  "office.restart",
  "office.retryMoveIn",
  "office.setAccess",
  "office.setInstructions",
  "office.setSettings",
  "office.startExport",
  "office.startMoveIn",
  "office.triggerUpdate",
  "office.updateInfo",
  "officeEnv.get",
  "officeEnv.remove",
  "officeEnv.replace",
  "officeEnv.set",
  "officeMcpServers.create",
  "officeMcpServers.delete",
  "officeMcpServers.signIn",
  "officeMcpServers.test",
  "officeMcpServers.update",
  "officeSecrets.create",
  "officeSecrets.delete",
  "officeSecrets.reissue",
  "officeSecrets.reveal",
  "officeSecrets.rotate",
  "officeSecrets.test",
  "officeSecrets.update",
  "officeVoice.update",
  "storage.compress",
  "storage.prune",
  "storage.setRetention",
  "sudoRequests.decline",
  "sudoRequests.run",
  "system.setBackupSettings",
  "tasks.restore",
  "terminalRecordings.get",
  "terminalRecordings.list",
  "unknownEmailCards.get",
  "userEnv.names",
  "users.create",
  "users.osUser.get",
  "users.osUser.run",
  "users.purge",
  "users.readPinned",
  "users.removedList",
  "users.restore",
  "users.setAccess",
  "users.setPinned",
];

// The public routes that take an id or a token. The executor does not run
// them; each has its own test.
export const PUBLIC_WITH_ID: Record<string, string> = {
  "auth.invitePage": "auth-wall.test.ts",
  "move.preflightStatus": "../office-move-routes.test.ts",
  "hooks.deliver": "routes-webhooks-rest.test.ts",
};

// The groups of routes (the first part of an opId) that
// routes-request-ids-agents.test.ts and routes-request-ids-apps.test.ts walk.
// routes-request-ids-others.test.ts takes every other group, a new one too.
export const AGENT_GROUPS: readonly string[] = [
  "agents",
  "chatFiles",
  "agentReference",
  "agentConnections",
];
export const APP_GROUPS: readonly string[] = [
  "apps",
  "webhooks",
  "cron",
  "memory",
  "skills",
];
