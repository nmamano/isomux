// The file calls of the schedules' manager (server/cronjob-manager.ts reads them from deps.persistence).
import { between, read } from "../text.ts";

export default () => {
  const names = between(
    read("server/cronjob-manager.ts"),
    "  const {\n    loadCronjobs,",
    "  } = deps.persistence;",
  )
    .replace("} = deps.persistence;", "")
    .replace("const {", "")
    .match(/\w+/g)!;
  return `import * as files from "../../../server/cronjob-persistence.ts";
export const cronFiles = { ${names.map((name) => `${name}: files.${name}`).join(", ")} };
`;
};
