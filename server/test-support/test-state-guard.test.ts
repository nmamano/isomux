// The test preload fails a test that leaves the office host, the member OS
// user record or the connected member hosts changed (task 49f72b72): bun test runs many files in one
// process, and an isolated-member fixture that put back the wrong office host
// made every later command run in the process exit 1 with no output. The
// guard puts the office host back before it fails, so one leak gives one red
// test. A file that changes the office host in beforeAll and never puts it
// back fails the run at its end. Each case runs in a child `bun test` from the
// repo root, so the real preload (bunfig.toml) runs.

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const ROOT = new URL("../../", import.meta.url).pathname;
const AGENT_HOST = new URL("../agent-host.ts", import.meta.url).pathname;
const MEMBER_OS_USERS = new URL("../member-os-users.ts", import.meta.url)
  .pathname;
const MEMBER_HOSTS = new URL("../member-hosts.ts", import.meta.url).pathname;
const USERS = new URL("../users.ts", import.meta.url).pathname;
const FIXTURE = new URL("./member-host-fixture.ts", import.meta.url).pathname;

const AGENT_ENV = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "AGENT",
  "AI_AGENT",
]);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const HEADER = `import { afterAll, beforeAll, expect, test } from "bun:test";
import { localAgentHost, officeAgentHost, setOfficeAgentHost } from ${JSON.stringify(AGENT_HOST)};
import { forgetMemberOsUser, recordMemberOsUser } from ${JSON.stringify(MEMBER_OS_USERS)};
const other = () => ({ ...localAgentHost });
`;

async function runChild(
  name: string,
  body: string,
): Promise<{ exitCode: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "test-state-guard-"));
  dirs.push(dir);
  const file = join(dir, `${name}.fixture.ts`);
  writeFileSync(file, HEADER + body);
  const proc = Bun.spawn(["bun", "test", file], {
    cwd: ROOT,
    // The child's preload claims its own app ports and state home. Bun
    // leaves out "(pass)" lines when the env names an AI agent.
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("ISOMUX_TEST_") &&
          !AGENT_ENV.has(key) &&
          key !== "ISOMUX_HOME",
      ),
    ),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, out: `${stdout}${stderr}` };
}

// MUTANT: the guard without the office host restore (dies on "(pass) sees
// the office host put back"). MUTANT: no guard (dies on "(fail) leaks the
// office host").
test("a test that leaves the office host, a member record or a member host changed fails; the office host is put back for the next test", async () => {
  const [leaks, setupLeak, fixtureNested, setupUndone] = await Promise.all([
    runChild(
      "leaks",
      `test("changes the office host and puts it back", () => {
  const before = officeAgentHost();
  setOfficeAgentHost(other());
  expect(officeAgentHost() === before).toBe(false);
  setOfficeAgentHost(before);
});
test("leaks the office host", () => {
  setOfficeAgentHost(other());
  expect(officeAgentHost() === localAgentHost).toBe(false);
});
test("sees the office host put back", () => {
  expect(officeAgentHost() === localAgentHost).toBe(true);
});
test("records a member and forgets them", () => {
  recordMemberOsUser("guard-member-undone-5c1e", { name: "isomux-guard-a", uid: 61001 });
  forgetMemberOsUser("guard-member-undone-5c1e");
});
test("leaks a member record", () => {
  recordMemberOsUser("guard-member-leak-9d2b", { name: "isomux-guard-b", uid: 61002 });
});
`,
    ),
    // MUTANT: no end-of-run check (dies on the exit code).
    runChild(
      "setup-leak",
      `beforeAll(() => setOfficeAgentHost(other()));
test("runs with the office host changed in beforeAll", () => {
  expect(officeAgentHost() === localAgentHost).toBe(false);
});
`,
    ),
    // The isolated-member fixture passes the guard when a test isolates and
    // disposes a member while a member from beforeAll stays live. MUTANT: a
    // dispose that leaves its member's host connected (dies on the exit code:
    // the guard sees the connected member hosts changed).
    runChild(
      "fixture-nested",
      `import { createMember, deleteUserById } from ${JSON.stringify(USERS)};
import { hostFor, memberHostConnected } from ${JSON.stringify(MEMBER_HOSTS)};
import { isolateMember } from ${JSON.stringify(FIXTURE)};
const made = (name) => {
  const m = createMember(name, { role: "member" });
  if (!m.ok) throw new Error(m.error);
  return m.user.id;
};
let alice = "";
let isoAlice;
beforeAll(async () => {
  alice = made("GuardNestedAlice");
  isoAlice = await isolateMember(alice);
});
afterAll(() => {
  isoAlice.dispose();
  deleteUserById(alice);
});
test("isolates and disposes a second member while the first stays", async () => {
  const bob = made("GuardNestedBob");
  const isoBob = await isolateMember(bob);
  expect(memberHostConnected(bob)).toBe(true);
  expect(hostFor(bob) === isoBob.member.host).toBe(true);
  isoBob.dispose();
  deleteUserById(bob);
  expect(hostFor(alice) === isoAlice.member.host).toBe(true);
});
`,
    ),
    runChild(
      "setup-undone",
      `let before = officeAgentHost();
beforeAll(() => {
  before = officeAgentHost();
  setOfficeAgentHost(other());
});
afterAll(() => setOfficeAgentHost(before));
test("runs with the office host changed in beforeAll", () => {
  expect(officeAgentHost() === localAgentHost).toBe(false);
});
`,
    ),
  ]);

  expect(leaks.exitCode).not.toBe(0);
  expect(leaks.out).toMatch(
    /\(pass\) changes the office host and puts it back/,
  );
  expect(leaks.out).toMatch(/\(fail\) leaks the office host/);
  expect(leaks.out).toMatch(/\(pass\) sees the office host put back/);
  expect(leaks.out).toMatch(/\(pass\) records a member and forgets them/);
  expect(leaks.out).toMatch(/\(fail\) leaks a member record/);
  // The failure names the member it found.
  expect(leaks.out).toContain("guard-member-leak-9d2b");
  expect(leaks.out).not.toContain("guard-member-undone-5c1e");

  // The case itself passes, with the change in effect; the run fails at its end.
  expect(setupLeak.out).toMatch(
    /\(pass\) runs with the office host changed in beforeAll/,
  );
  expect(setupLeak.exitCode).not.toBe(0);

  expect(fixtureNested.out).toMatch(
    /\(pass\) isolates and disposes a second member while the first stays/,
  );
  expect(fixtureNested.exitCode).toBe(0);

  // The control: the same file that puts the host back in afterAll is green.
  expect(setupUndone.out).toMatch(
    /\(pass\) runs with the office host changed in beforeAll/,
  );
  expect(setupUndone.exitCode).toBe(0);
}, 30_000);
