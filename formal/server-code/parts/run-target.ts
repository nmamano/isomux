// The send of a schedule to its target agent, and the end of the schedules above a pack, out of server/isomux-office.ts.
import { functionText, read } from "../text.ts";

export default () => {
  const text = read("server/isomux-office.ts");
  return `import { isPolicyFailure } from "../../../server/policy/schedules.ts";
import { runsInFolder } from "../../../shared/types.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
export const createRunTarget = (cronjobManager: any, agentManager: any, webhookAgentReachable: any, getUserById: any) => {
${functionText(text, "deliverCronjobToAgent")}
${functionText(text, "turnOffSchedulesAbovePack")}
  return { deliverCronjobToAgent, turnOffSchedulesAbovePack };
};
`;
};
