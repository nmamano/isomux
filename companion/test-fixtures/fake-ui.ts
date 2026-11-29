// A one-shot window for ui-runner.test.ts and pair-dialog.test.ts: argv[2] =
// a file that receives its argv, its ISOMUX_ environment variables (not
// credentials an agent shell passes down) and its pid as JSON; argv[3] = what to do: print:<text> (prints it with a Windows
// line end, exits 0), exit:<n>, sleep:<ms> (then exits 0) or hang.
import { writeFileSync } from "node:fs";

const [out, mode] = process.argv.slice(2);
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => k.startsWith("ISOMUX_") && !/TOKEN|SECRET|PASSWORD|KEY/i.test(k),
  ),
);
writeFileSync(
  out,
  JSON.stringify({ argv: process.argv.slice(2), env, pid: process.pid }),
);
if (mode.startsWith("print:")) {
  process.stdout.write(mode.slice(6) + "\r\n");
} else if (mode.startsWith("exit:")) process.exit(Number(mode.slice(5)));
else if (mode.startsWith("sleep:")) await Bun.sleep(Number(mode.slice(6)));
else if (mode === "hang") setInterval(() => {}, 1000);
