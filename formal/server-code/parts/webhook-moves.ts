// What a manager change (moveAgentWebhooks of server/office-webhooks.ts) and a member's removal (server/office-users-routes.ts) do with webhooks.
import { constant, functionText, read } from "../text.ts";

export default () => {
  const routes = read("server/office-users-routes.ts");
  return `import { msg } from "../../../shared/i18n/log-message.ts";
export const hookMoves = (webhookRegistry: any, cronjobManager: any) => {
  // Notices, which no rule reads.
  const settleWebhookRefusals = (_id: string) => {};
  const routeNewSecretNotice = () => "agent";
  const webhookRefusals: any = null, noticeDeps = null;
  const turnOffScheduleOf = ${constant(routes, "turnOffScheduleOf")};
${["turnOffMemberRecords", "turnOffWebhook", "passMemberRecordsToHeir"].map((name) => functionText(routes, name)).join("\n")}
${functionText(read("server/office-webhooks.ts"), "moveAgentWebhooks").replace("export ", "")}
  const moveMadeHooks = (agentId: string, from: string | null, to: any) =>
    moveAgentWebhooks(agentId, (record: any) => record.createdByAgentId === agentId && record.userId === from, to);
  return { turnOffMemberRecords, passMemberRecordsToHeir, moveMadeHooks };
};
`;
};
