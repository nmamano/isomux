// The checks of a run's start, out of server/office-managers.ts.
import { member, between, read } from "../text.ts";

export default () => {
  const text = read("server/office-managers.ts");
  const checks = between(
    text,
    "  const packRefusal = (job: Cronjob) => {",
    "  cronjobManager = createProductionCronjobManager({",
  ).replace("  cronjobManager = createProductionCronjobManager({", "");
  return `import { STATE_ROOT } from "../../../server/config.ts";
import { resolveCwd } from "../../../server/cwd-utils.ts";
import { folderForRules } from "../../../server/agent-folder.ts";
import { stateFolderRefusal } from "../../../server/agent-folder-rules.ts";
import { isFolderFailure } from "../../../server/policy/folders.ts";
import { isPolicyFailure } from "../../../server/policy/schedules.ts";
import { runsInFolder } from "../../../shared/types.ts";
import { msg } from "../../../shared/i18n/log-message.ts";
import { scheduleFolderAnswerFor, scheduleLimitAnswerWith, scheduleLimitBreach, scheduleRunRefusal } from "../../../server/cron-agent-limits.ts";
export const createRunLimits = (getUserById: any, scheduleMakerLimits: any) => {
${checks}
  return { memberLimitCheck, ${member(text, "limitRefusal")} };
};
`;
};
