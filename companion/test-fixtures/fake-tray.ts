// A tray helper for tray.test.ts. argv[2] = a file that receives one JSON
// record per event; argv[3] = a plan: one group of steps per start of the
// helper, groups separated by "|" (starts past the last group run the last
// group), steps separated by ",":
//   ready | stop | unpair | open-log | <any word>  print that line
//   line                                           wait for one stdin line
//   exit:<n>                                       exit with code n
//   sleep:<ms>                                     wait, not reading stdin
//   ignore-eof                                     stay alive after stdin ends
// After its steps the helper records every stdin line and exits on end of
// stdin.
import { appendFileSync, readFileSync } from "node:fs";

const [out, plan] = process.argv.slice(2);
const record = (event: Record<string, unknown>) =>
  appendFileSync(out, JSON.stringify({ pid: process.pid, ...event }) + "\n");
record({ event: "start" });
const starts = readFileSync(out, "utf8")
  .split("\n")
  .filter((l) => l.includes('"event":"start"')).length;
const groups = plan.split("|");
const steps = groups[Math.min(starts, groups.length) - 1].split(",");

const lines = console[Symbol.asyncIterator]();
const nextLine = async (): Promise<string | undefined> => {
  for (;;) {
    const next = await lines.next();
    if (next.done) return undefined;
    if (next.value === "") continue;
    record({ event: "line", text: next.value });
    return next.value;
  }
};

let ignoreEof = false;
for (const step of steps) {
  if (step === "line") {
    if ((await nextLine()) === undefined) break;
  } else if (step.startsWith("exit:")) {
    record({ event: "exit" });
    process.exit(Number(step.slice(5)));
  } else if (step.startsWith("sleep:")) await Bun.sleep(Number(step.slice(6)));
  else if (step === "ignore-eof") ignoreEof = true;
  else process.stdout.write(step + "\n");
}
while ((await nextLine()) !== undefined);
record({ event: "eof" });
if (ignoreEof) setInterval(() => {}, 1000);
else process.exit(0);
