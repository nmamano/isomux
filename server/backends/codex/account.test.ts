// The Codex sign-in client against a fake App Server, a real process that
// takes 400 ms to end at a SIGTERM (task 9666533c). A change of the member's
// host closes the client and waits for processEnded().
import { afterEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  localAgentHost,
  officeAgentHost,
  setOfficeAgentHost,
} from "../../agent-host.ts";
import { alive } from "../../test-support/opencode-server-process.ts";
import { CodexAccountClient } from "./account.ts";
import { prepareCodexSafetyHookArtifact } from "./safety-hook-install.ts";

const before = officeAgentHost();
const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  setOfficeAgentHost(before);
  for (const pid of pids.splice(0))
    if (alive(pid)) process.kill(pid, "SIGKILL");
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function signingIn() {
  // With the real Codex, before the fake takes its place.
  await prepareCodexSafetyHookArtifact();
  const dir = mkdtempSync(join(tmpdir(), "codex-account-"));
  dirs.push(dir);
  const pidFile = join(dir, "pid");
  const launcher = join(dir, "fake-app-server.cjs");
  writeFileSync(
    launcher,
    `process.on("SIGTERM", () => setTimeout(() => process.exit(0), 400));
const reply = (id, result) => process.stdout.write(JSON.stringify({ id, result }) + "\\n");
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  reply(msg.id, msg.method === "account/login/start"
    ? { type: "chatgpt", loginId: "login", authUrl: "https://auth.example.test/" }
    : { userAgent: "fake" });
});
setInterval(() => {}, 1000);
require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
`,
  );
  setOfficeAgentHost({ ...localAgentHost, codexLauncher: () => launcher });
  const client = new CodexAccountClient({
    PATH: process.env.PATH,
    CODEX_HOME: join(dir, "codex-home"),
  });
  await client.start();
  await client.login("browser");
  expect(existsSync(pidFile)).toBe(true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  pids.push(pid);
  const wait = client.waitForCompletion().then(
    () => "signed in",
    () => "failed",
  );
  const now = () =>
    Promise.race([wait, Bun.sleep(100).then(() => "still waits")]);
  expect([await now(), alive(pid)]).toEqual(["still waits", true]);
  return { client, pid, now };
}

it("a close fails the waiting sign-in, and the process counts as ended only when it has", async () => {
  const { client, pid, now } = await signingIn();
  let ended = false;
  const over = client.processEnded().then(() => (ended = true));
  await Bun.sleep(50);
  expect(ended).toBe(false);
  await client.close();
  // MUTANT: a close that leaves the wait open until its deadline.
  expect(await now()).toBe("failed");
  await over;
  expect(alive(pid)).toBe(false);
}, 15_000);

it("a process that exits fails the waiting sign-in", async () => {
  const { client, pid, now } = await signingIn();
  process.kill(pid, "SIGKILL");
  await client.processEnded();
  expect(await now()).toBe("failed");
  await client.close();
}, 15_000);
