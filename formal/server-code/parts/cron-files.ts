// The file calls of the schedules' manager and of the parts that it is made of, which read them from deps.persistence.
import { read } from "../text.ts";

const READERS = [
  "server/cronjob-manager.ts",
  "server/cronjob-next-slot.ts",
  "server/cronjob-run-session.ts",
  "server/cronjob-run-environment.ts",
  "server/cronjob-run-log.ts",
  "server/cronjob-run-follow-ups.ts",
];

export default () => {
  const names = new Set(
    READERS.flatMap((file) => {
      const list = read(file).match(/const \{([^{}]*)\} = deps\.persistence;/);
      if (!list) throw new Error(`${file} reads no file calls`);
      return list[1].match(/\w+/g)!;
    }),
  );
  return `import * as files from "../../../server/cronjob-persistence.ts";
export const cronFiles = { ${[...names].map((name) => `${name}: files.${name}`).join(", ")} };
`;
};
