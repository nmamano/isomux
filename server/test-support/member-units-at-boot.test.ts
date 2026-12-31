// The units of a member with their own OS user that an office move stopped
// (server/office-move-wiring.ts restoreMemberUnitsAtConnect), when the
// member's runner connected before the server started, as at each boot of the
// office (task 3bb87129). What the restore runs: office-move-members.test.ts.
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { STATE_ROOT } from "../config.ts";
import { setMemberRunnerRoot } from "../member-hosts.ts";
import { memberOsUserState } from "../member-os-users.ts";
import {
  readMemberUnitsRecord,
  writeMemberUnitsRecord,
} from "../office-move-members.ts";
import { getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

let srv: TestServer;
let iso: IsolatedMember | null = null;
let dir: string;
const PATH = process.env.PATH;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "member-units-"));
  // No runner listens here, so no unit of this machine is touched.
  setMemberRunnerRoot(join(dir, "run"));
  srv = await startTestServer();
  await srv.seedOwner("Morgan");
  await srv.seedMember("Alice");
});
afterEach(async () => {
  process.env.PATH = PATH;
  iso?.dispose();
  iso = null;
  await srv.stop();
  setMemberRunnerRoot(null);
  rmSync(dir, { recursive: true, force: true });
});

// The system's user database, with the fixture's OS user in it.
function addToPasswd(name: string, uid: number, home: string): void {
  writeFileSync(
    join(dir, "getent"),
    `#!/bin/sh
for last; do :; done
[ "$1 $last" = "passwd ${name}" ] || exit 2
echo "${name}:x:${uid}:${uid}::${home}:/bin/sh"
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${dir}:${PATH}`;
}

it("the boot puts them back for a member who is connected already, and leaves those of the others", async () => {
  const alice = getUserByName("Alice")!.id;
  iso = await isolateMember(alice);
  const state = memberOsUserState(alice);
  if (state.kind !== "isolated") throw new Error("not isolated");
  addToPasswd(state.osUser.name, state.osUser.uid, iso.home);
  const unit = {
    name: "bot.service",
    fragmentPath: join(iso.home, ".config/systemd/user/bot.service"),
    unitFileState: "enabled",
    activeState: "active",
    transient: false,
  };
  writeMemberUnitsRecord(STATE_ROOT, [
    { userId: alice, osUser: state.osUser.name, units: [unit] },
    { userId: "u-not-connected", osUser: "isomux-other", units: [unit] },
  ]);
  srv = await srv.restart();
  // Her entry goes when her units were handled.
  expect(readMemberUnitsRecord(STATE_ROOT).map((r) => r.userId)).toEqual([
    "u-not-connected",
  ]);
});
