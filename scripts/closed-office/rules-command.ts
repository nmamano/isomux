// Prints the rule list of an office image as JSON, from the image's own code.
//
//   bun scripts/closed-office/rules-command.ts IMAGE > rules.json
import { join } from "node:path";
import { CODE, run } from "./docker.ts";
import { accessRules, uncoveredRoutes } from "./rules.ts";
import type { RuleSource } from "./types.ts";

const [image] = process.argv.slice(2);
if (!image) throw new Error("usage: rules-command.ts IMAGE");
const commit = run("docker", [
  "image",
  "inspect",
  "--format",
  '{{index .Config.Labels "org.opencontainers.image.revision"}}',
  image,
]).trim();
// This version's reader, bundled, runs over the image's tables.
const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "rules.ts")],
  target: "bun",
});
const reader = `${await built.outputs[0].text()}
console.log(JSON.stringify(await readRuleSource(${JSON.stringify(CODE)}, ${JSON.stringify(commit)})));`;
const source = JSON.parse(
  run(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      "--network",
      "none",
      "--entrypoint",
      "bun",
      image,
      "run",
      "-",
    ],
    reader,
  ),
) as RuleSource;
const list = accessRules(source);
const uncovered = uncoveredRoutes(source, list.rules);
if (uncovered.length > 0)
  throw new Error(`routes under no rule: ${uncovered.join(", ")}`);
console.log(JSON.stringify({ source, list }));
console.error(
  `${list.rules.length} rules over ${source.routes.length} routes of ${commit}`,
);
