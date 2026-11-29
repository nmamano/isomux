// A prompt child for prompt.test.ts: argv[2] = what to do, argv[3] = a file
// that receives its argv and the ISOMUX_ variables as JSON. Mode "slow"
// answers session after a short wait.
import { writeFileSync } from "node:fs";

const [mode, out] = process.argv.slice(2);
writeFileSync(
  out,
  JSON.stringify({
    argv: process.argv.slice(2),
    agent: process.env.ISOMUX_AGENT,
    app: process.env.ISOMUX_APP,
    whole: process.env.ISOMUX_WHOLE,
    pid: process.pid,
  }),
);
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "crash") process.exit(2);
else if (mode === "slow")
  setTimeout(() => process.stdout.write("session\n"), 800);
else process.stdout.write(mode + "\n");
