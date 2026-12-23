// The member OS users in the real container image (scripts/split-rig.sh
// member mode; internal-docs/member-os-user-design.md, slice 1b of task
// b94dfd25). The office runs as node; two members, Alice and Bob, get their
// own OS users through the root command, as an admin does it. Needs Docker
// and an image built from the committed HEAD:
//
//   systemd-run --user --scope -p MemoryMax=6G scripts/split-rig.sh build-member isomux-member-rig
//   ISOMUX_TEST_MEMBER_RIG=1 MEMBER_RIG_TAG=isomux-member-rig bun test server/test-support/member-rig.integration.test.ts
//
// MEMBER_RIG_PREFIX names the containers and volumes (default: the pid).
// The cases share one container and run in order.

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import {
  ALICE,
  BOB,
  HOST,
  KEY,
  MEMBERS,
  OFFICE_UID,
  ORIGIN,
  PREFIX,
  RIG,
  STATE,
  TAG,
  alice,
  aliceCookie,
  api,
  bob,
  bootRig,
  claim,
  command,
  cookie,
  cookieOf,
  member,
  name,
  office,
  reportsOf,
  roomId,
  root,
  run,
  setAliceCookie,
  sh,
  started,
  tryAs,
  uidOf,
  waitFor,
} from "./member-rig-fixture.ts";
import { folderCases } from "./member-rig-folder-cases.ts";
import { scheduleCases } from "./member-rig-schedule-cases.ts";
import { appCases } from "./member-rig-app-cases.ts";
import { openCodeCases } from "./member-rig-opencode-cases.ts";

const ENABLED = process.env.ISOMUX_TEST_MEMBER_RIG === "1";
setDefaultTimeout(180_000);

const CANARY = "member-rig-canary";

// An admin.sock verb as root, the way the command sends it.
function admin(name: string, verb: string, body: unknown) {
  const r = root(
    name,
    `curl -s --unix-socket ${STATE}/admin.sock -X POST -H 'Content-Type: application/json' --data '${JSON.stringify(body)}' http://localhost/admin/member-user/${verb}`,
  );
  return JSON.parse(r.out) as Record<string, unknown>;
}

// The pid of the member's runner (bun runner.js), or "".
const runnerPid = (name: string, user: string) =>
  root(name, `pgrep -u ${user} -f 'runner.js runner' | head -1`).out.trim();

// A runner request as one user, in Python so that the client is not the
// code under test. The frames it got back: control messages as objects.
function runnerRequest(
  name: string,
  user: string,
  socket: string,
  request: unknown,
) {
  const r = run(
    "docker",
    ["exec", "-i", "-u", user, name, "python3", "-"],
    `import json, socket, struct
s = socket.socket(socket.AF_UNIX)
s.settimeout(10)
try:
    s.connect("${socket}")
except OSError as error:
    print(json.dumps({"connect": error.errno}))
    raise SystemExit
payload = ${JSON.stringify(JSON.stringify(request))}.encode()
try:
    s.sendall(struct.pack(">IB", len(payload) + 1, 1) + payload)
except OSError:
    # A refused peer: the runner may close before the request is written.
    print(json.dumps([]))
    raise SystemExit
data = b""
while True:
    try:
        chunk = s.recv(65536)
    except OSError:
        break
    if not chunk:
        break
    data += chunk
got = []
while len(data) >= 5:
    length, kind = struct.unpack(">IB", data[:5])
    frame = data[5:4 + length]
    data = data[4 + length:]
    got.append(json.loads(frame) if kind == 1 else {"stdout": frame.decode()})
print(json.dumps(got))`,
  );
  if (r.status !== 0) throw new Error(`runner request failed: ${r.err}`);
  return JSON.parse(r.out.trim()) as unknown;
}

// Remove the containers and volumes this file started (MEMBER_RIG_KEEP=1
// keeps them for a look).
function stopAll(): void {
  if (process.env.MEMBER_RIG_KEEP === "1") return;
  for (const n of started.splice(0)) run("bash", [RIG, "stop", n]);
}

const socketOf = (user: string) => `/run/isomux-runner-${user}/runner.sock`;

// An office client in the container: a WebSocket with a member's cookie
// that opens the terminal panel of an agent and reports the shell's uid.
const TERMINAL = `
const [cookie, agentId, host, origin, waitMs] = JSON.parse(process.env.RIG_ARGS);
const ws = new WebSocket("ws://127.0.0.1:10000/ws", { headers: { Cookie: cookie, Host: host, Origin: origin } });
let out = "";
const finish = (value) => { console.log(JSON.stringify(value)); process.exit(0); };
setTimeout(() => finish({ timeout: true, out }), waitMs ?? 30000);
ws.onopen = () => ws.send(JSON.stringify({ type: "terminal_open", agentId }));
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.type === "terminal_output" && msg.agentId === agentId) {
    out += msg.data;
    if (!out.includes("RIG_UID=") && /[$#] $/.test(out))
      ws.send(JSON.stringify({ type: "terminal_input", agentId, data: "echo RIG_UID=$(id -u)\\n" }));
    const m = /RIG_UID=(\\d+)\\r?\\n/.exec(out.split("echo RIG_UID=").pop() ?? "");
    if (m) finish({ uid: Number(m[1]) });
  }
};
`;

// A member with a key in their own variables and an agent per engine, run
// once as the office (cwd /tmp: both users reach it).
const officeMember = async (who: string, engines: string[]) => {
  const id = member(name, cookie, who, [roomId]);
  api(name, cookie, "PUT", `/api/users/${who}/env/ANTHROPIC_API_KEY`, {
    value: "rig-key",
  });
  const theirCookie = cookieOf(id, who);
  const agents: Record<string, string> = {};
  engines.forEach((agentType) => {
    const made = api(name, theirCookie, "POST", "/api/agents", {
      name: `Rig ${who} ${agentType}`,
      cwd: "/tmp",
      roomId,
      desk: null,
      agentType,
      ...(agentType === "codex" ? { modelFamily: "gpt-rig" } : {}),
    });
    const agentId = (made.agent as { id: string } | undefined)?.id;
    if (!agentId)
      throw new Error(`spawn ${who} ${agentType}: ${JSON.stringify(made)}`);
    agents[agentType] = agentId;
  });
  const send = (agentId: string, text: string) =>
    api(name, theirCookie, "POST", `/api/agents/${agentId}/messages`, {
      text,
    });
  const first: Record<string, Record<string, unknown>> = {};
  for (const agentId of Object.values(agents)) send(agentId, "one");
  for (const [engine, agentId] of Object.entries(agents)) {
    [first[engine]] = await reportsOf(agentId, 1);
    expect([who, engine, first[engine]?.uid]).toEqual([
      who,
      engine,
      String(OFFICE_UID),
    ]);
  }
  return { id, agents, send, first };
};
const OFFICE = String(OFFICE_UID);
const sessionOf = (transcript: unknown) =>
  /([0-9a-f-]{36})\.jsonl$/.exec(String(transcript))?.[1] ?? "";

describe.skipIf(!ENABLED)("member OS users in the container", () => {
  beforeAll(bootRig);
  afterAll(stopAll);

  it("ships no file that a group or others can write under /opt/isomux", () => {
    expect(
      root(name, "find /opt/isomux -xdev ! -type l -perm /022 | head -5").out,
    ).toBe("");
  });

  it("gives each member a uid above the office's, recorded on the volume", () => {
    const users = JSON.parse(root(name, `cat ${MEMBERS}/users.json`).out);
    const a = uidOf(name, ALICE);
    const b = uidOf(name, BOB);
    expect(users).toEqual({
      [ALICE]: { uid: a, gid: a },
      [BOB]: { uid: b, gid: b },
    });
    expect(a).toBeGreaterThan(OFFICE_UID);
    expect(b).toBeGreaterThan(a);
  });

  it("runs each runner as its member with no group, capability or new privilege, outside root's session", () => {
    for (const user of [ALICE, BOB]) {
      const uid = uidOf(name, user);
      const pid = runnerPid(name, user);
      expect([user, pid]).not.toEqual([user, ""]);
      const status = root(name, `cat /proc/${pid}/status`).out;
      const field = (key: string) =>
        new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(status)?.[1].trim();
      expect([user, field("Uid")!.split(/\s+/).map(Number)]).toEqual([
        user,
        [uid, uid, uid, uid],
      ]);
      expect([user, field("Groups")]).toEqual([user, ""]);
      expect([
        user,
        field("CapEff"),
        field("CapPrm"),
        field("NoNewPrivs"),
      ]).toEqual([user, "0000000000000000", "0000000000000000", "1"]);
      // The loop is the runner's parent: tini's child, a session of its own,
      // its stdin on /dev/null and no other fd of root's.
      const loop = root(name, `ps -o ppid= -p ${pid}`).out.trim();
      const stat = root(name, `cat /proc/${loop}/stat`).out;
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      expect([user, fields[1], fields[3]]).toEqual([user, "1", loop]);
      const fds = sh(
        name,
        user,
        `for f in /proc/${loop}/fd/*; do echo "\${f##*/} $(readlink $f)"; done`,
      )
        .out.split("\n")
        .filter(Boolean);
      for (const line of fds) {
        const [fd, target] = line.split(" ");
        if (fd === "255") continue; // bash's own fd on the loop script
        expect([user, fd, target]).toEqual([user, fd, "/dev/null"]);
      }
      // It starts in its home, as the member, not in a folder root chose.
      expect(sh(name, user, `readlink /proc/${pid}/cwd`).out.trim()).toBe(
        `${MEMBERS}/home/${user}`,
      );
    }
  });

  it("answers only the office, with the member's uid, a fixed environment and the hash of runtime/current", () => {
    for (const user of [ALICE, BOB]) {
      const hash = root(
        name,
        `readlink ${MEMBERS}/share/${user}/runtime/current`,
      ).out.trim();
      const [info] = runnerRequest(name, "node", socketOf(user), {
        op: "info",
      }) as {
        uid: number;
        bundleHash: string;
        env: Record<string, string>;
      }[];
      expect(info.uid).toBe(uidOf(name, user));
      expect(info.bundleHash).toBe(hash);
      // L1: what the loop got from root, plus what bash and the loop add.
      expect(Object.keys(info.env).sort()).toEqual(
        [
          "HOME",
          "LANG",
          "LOGNAME",
          "PATH",
          "PWD",
          "SHELL",
          "SHLVL",
          "TMPDIR",
          "USER",
          "_",
        ].sort(),
      );
      expect(JSON.stringify(info.env)).not.toContain(CANARY);
      expect(info.env.TMPDIR).toBe(`${MEMBERS}/home/${user}/.tmp`);
      // The member itself, root and the other member get no answer.
      for (const other of [user, "0", user === ALICE ? BOB : ALICE])
        expect([
          other,
          runnerRequest(name, other, socketOf(user), { op: "info" }),
        ]).toEqual([other, []]);
    }
  });

  it("keeps a member's shell out of the office, admin.sock and the other member", () => {
    const denied = {
      "the office home": `os.listdir("/var/data/home")`,
      "the state": `open("${STATE}/users.json").read()`,
      "the workspaces": `os.listdir("/var/data/workspaces")`,
      "the other member's home": `os.listdir("${MEMBERS}/home/${BOB}")`,
      "the other member's share": `os.listdir("${MEMBERS}/share/${BOB}")`,
      "users.json for writing": `open("${MEMBERS}/users.json", "a")`,
      "the marks": `os.listdir("${MEMBERS}/etc") and open("${MEMBERS}/etc/${ALICE}.made").read()`,
      "admin.sock": `socket.socket(socket.AF_UNIX).connect("${STATE}/admin.sock")`,
    };
    for (const [what, op] of Object.entries(denied))
      expect([what, tryAs(name, ALICE, op)]).toEqual([what, "EACCES"]);
    // Its own share it reads but does not change.
    expect(tryAs(name, ALICE, `os.listdir("${MEMBERS}/share/${ALICE}")`)).toBe(
      "ok",
    );
    expect(tryAs(name, ALICE, `open("${MEMBERS}/share/${ALICE}/x", "w")`)).toBe(
      "EACCES",
    );
  });

  it("refuses a runner that another uid serves on the member's socket", () => {
    const aliceUid = uidOf(name, ALICE);
    expect(
      root(
        name,
        `python3 -I /opt/isomux/deploy/container/member-users.py stop ${ALICE}`,
      ).status,
    ).toBe(0);
    // Bob's runtime on Alice's socket path: the uid behind it is Bob's.
    const bobShare = `${MEMBERS}/share/${BOB}/runtime/current`;
    expect(
      root(
        name,
        `chown ${BOB} /run/isomux-runner-${ALICE} && rm -f ${socketOf(ALICE)} && (setpriv --reuid ${BOB} --regid ${BOB} --clear-groups --no-new-privs -- ${bobShare}/bun ${bobShare}/runner.js runner --socket ${socketOf(ALICE)} --server-uid ${OFFICE_UID} --socket-mode 0666 </dev/null >/dev/null 2>&1 &) && for i in $(seq 40); do test -S ${socketOf(ALICE)} && break; sleep 0.25; done; test -S ${socketOf(ALICE)}`,
      ).status,
    ).toBe(0);
    const refused = admin(name, "go-on", {
      member: alice,
      osUser: ALICE,
      uid: aliceUid,
    });
    expect(refused.ready).toBe(false);
    expect(String(refused.reason)).toContain(String(aliceUid));
    // The record stays: Alice's agents do not move to the office's user.
    expect(admin(name, "info", { member: alice }).state).toBe("isolated");
    expect(
      root(
        name,
        `pkill -KILL -u ${BOB} -f 'runner --socket ${socketOf(ALICE)}'`,
      ).status,
    ).toBe(0);
    expect(
      root(
        name,
        `python3 -I /opt/isomux/deploy/container/member-users.py start ${ALICE}`,
      ).status,
    ).toBe(0);
    expect(
      admin(name, "go-on", { member: alice, osUser: ALICE, uid: aliceUid }),
    ).toMatchObject({ ready: true });
  });

  // The office repairs a runtime folder at its install, so the entry goes on
  // the share itself, which the check reads before any install.
  it("refuses a share with a named-user ACL entry that lets the member write", () => {
    const aliceUid = uidOf(name, ALICE);
    const share = `${MEMBERS}/share/${ALICE}`;
    expect(root(name, `setfacl -m u:${ALICE}:rwx ${share}`).status).toBe(0);
    try {
      const refused = admin(name, "go-on", {
        member: alice,
        osUser: ALICE,
        uid: aliceUid,
      });
      expect(refused.ready).toBe(false);
      expect(String(refused.reason)).toContain(share);
      // The entry is real: the member's write goes through.
      expect(tryAs(name, ALICE, `open("${share}/planted", "w").close()`)).toBe(
        "ok",
      );
    } finally {
      root(name, `setfacl -b ${share}; rm -f ${share}/planted`);
    }
    expect(root(name, `stat -c %a ${share}`).out.trim()).toBe("2750");
    expect(
      admin(name, "go-on", { member: alice, osUser: ALICE, uid: aliceUid }),
    ).toMatchObject({ ready: true });
  });

  it("restarts the runner after the exit op, as the unit's Restart=always does", async () => {
    const before = runnerPid(name, ALICE);
    runnerRequest(name, "node", socketOf(ALICE), { op: "exit" });
    await waitFor(
      "a new runner",
      () => {
        const now = runnerPid(name, ALICE);
        return now !== "" && now !== before;
      },
      30_000,
    );
    await waitFor(
      "the runner socket",
      () =>
        Array.isArray(
          runnerRequest(name, "node", socketOf(ALICE), { op: "info" }),
        ) &&
        (
          runnerRequest(name, "node", socketOf(ALICE), {
            op: "info",
          }) as unknown[]
        ).length === 1,
    );
  });

  it("opens a terminal panel of the member's agent as the member", () => {
    const invite = api(name, cookie, "POST", "/api/invites", { userId: alice });
    const token = /\/i\/([^/?#"\s]+)/.exec(JSON.stringify(invite))?.[1];
    expect(token).toBeTruthy();
    const accepted = root(
      name,
      `curl -s -i -X POST http://127.0.0.1:10000/auth/accept -H 'Host: ${HOST}' -H 'Origin: ${ORIGIN}' --data-urlencode 'token=${token}' --data-urlencode 'name=Alice'`,
    );
    setAliceCookie(
      /set-cookie: (__Host-isomux_session_[0-9a-f]{12}=[^;]+)/i.exec(
        accepted.out,
      )?.[1] ?? "",
    );
    expect(aliceCookie).toBeTruthy();
    const made = api(name, aliceCookie, "POST", "/api/agents", {
      name: "Rig Alice",
      cwd: `${MEMBERS}/home/${ALICE}`,
      roomId,
      desk: 1,
      agentType: "claude",
    });
    const agentId = (made.agent as { id: string } | undefined)?.id;
    expect(JSON.stringify(made)).toContain('"agent"');
    const r = run(
      "docker",
      [
        "exec",
        "-i",
        "-e",
        `RIG_ARGS=${JSON.stringify([aliceCookie, agentId, HOST, ORIGIN])}`,
        name,
        "bun",
        "-",
      ],
      TERMINAL,
    );
    expect(JSON.parse(r.out.trim())).toEqual({ uid: uidOf(name, ALICE) });
  });

  // Slice 2c: Alice reaches no process or file of an agent that runs as the
  // office user. The owner's terminal on the office agent opens as the
  // office user (the enabling condition); Alice's gets no output, and her
  // editor open and save are refused before any file is touched.
  it("keeps a member out of an office agent's terminal and editor", () => {
    const made = api(name, cookie, "POST", "/api/agents", {
      name: "Rig office agent",
      roomId,
      desk: 7,
      agentType: "claude",
    });
    const officeAgent = (made.agent as { id: string } | undefined)?.id;
    if (!officeAgent) throw new Error(`spawn: ${JSON.stringify(made)}`);
    const terminal = (who: string, waitMs: number) =>
      JSON.parse(
        run(
          "docker",
          [
            "exec",
            "-i",
            "-e",
            `RIG_ARGS=${JSON.stringify([who, officeAgent, HOST, ORIGIN, waitMs])}`,
            name,
            "bun",
            "-",
          ],
          TERMINAL,
        ).out.trim(),
      ) as unknown;
    expect(terminal(cookie, 30000)).toEqual({ uid: OFFICE_UID });
    expect(terminal(aliceCookie, 8000)).toEqual({ timeout: true, out: "" });

    const target = "/var/data/rig-reach.txt";
    const opened = api(
      name,
      aliceCookie,
      "GET",
      `/api/agents/${officeAgent}/file?path=${encodeURIComponent("/etc/hostname")}`,
      undefined,
    );
    expect((opened.error as { code?: string } | undefined)?.code).toBe(
      "member_reach",
    );
    const saved = api(
      name,
      aliceCookie,
      "PUT",
      `/api/agents/${officeAgent}/file`,
      { path: target, content: "alice", mtime: 0 },
    );
    expect((saved.error as { code?: string } | undefined)?.code).toBe(
      "member_reach",
    );
    expect(root(name, `test -e ${target}`).status).not.toBe(0);
    api(name, cookie, "DELETE", `/api/agents/${officeAgent}`, {});
  });

  // Slice 1c-i: the member's engines keep their files in the member's own
  // space (<home>/.isomux-agent, and ~/.claude in the member's home), Codex
  // resumes its thread there after a restart, and the office's agent space
  // gains nothing.
  it("runs the member's Claude and Codex sessions in their own space, and resumes Codex after a restart", async () => {
    const home = `${MEMBERS}/home/${ALICE}`;
    const space = `${home}/.isomux-agent`;
    const aliceUid = String(uidOf(name, ALICE));
    // A key in the member's own variables: the stubs need no sign-in, the
    // office's checks see one.
    for (const key of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"])
      api(name, cookie, "PUT", `/api/users/Alice/env/${key}`, {
        value: "rig-key",
      });
    // The office's own OpenCode profiles change at boot (model discovery):
    // the member's profile is checked by its name below.
    const officeSpace = [
      `${STATE}/provider-homes`,
      `${STATE}/codex-home`,
      `${STATE}/codex`,
      "/var/data/home/.claude",
    ].join(" ");
    const officeFiles = () =>
      root(name, `find ${officeSpace} -type f 2>/dev/null | sort`).out;
    const before = officeFiles();
    const spawn = (agentType: string, desk: number, modelFamily?: string) => {
      const made = api(name, aliceCookie, "POST", "/api/agents", {
        name: `Rig Alice ${agentType}`,
        cwd: home,
        roomId,
        desk,
        agentType,
        ...(modelFamily ? { modelFamily } : {}),
      });
      const id = (made.agent as { id: string } | undefined)?.id;
      if (!id) throw new Error(`spawn ${agentType}: ${JSON.stringify(made)}`);
      return id;
    };
    const send = (agentId: string, text: string) =>
      api(name, aliceCookie, "POST", `/api/agents/${agentId}/messages`, {
        text,
      });
    const reports = async (agentId: string, count: number) => {
      const deadline = Date.now() + 90_000;
      for (;;) {
        const found = root(
          name,
          `cat ${STATE}/logs/${agentId}/*.jsonl 2>/dev/null`,
        )
          .out.split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { kind: string; content: string })
          .filter(
            (l) =>
              l.kind === "text" &&
              typeof l.content === "string" &&
              l.content.startsWith("RIG_REPORT "),
          )
          .map(
            (l) =>
              JSON.parse(l.content.slice("RIG_REPORT ".length)) as Record<
                string,
                unknown
              >,
          );
        if (found.length >= count || Date.now() > deadline) return found;
        await Bun.sleep(250);
      }
    };

    const agents = {
      claude: spawn("claude", 2),
      codex: spawn("codex", 3, "gpt-rig"),
    };
    // Only the profile folder of her OpenCode agent is checked here: hers,
    // in her space. Its turn is in member-rig-opencode-cases.ts.
    const openCode = spawn("opencode", 4, "rig/stub");
    send(openCode, "one");
    await waitFor(
      "the member's OpenCode profile",
      () =>
        root(
          name,
          `stat -c %u ${space}/opencode/profiles/*/opencode.json 2>/dev/null`,
        ).out.trim() === aliceUid,
    );
    for (const id of Object.values(agents)) send(id, "one");
    const first: Record<string, Record<string, unknown>> = {};
    for (const [engine, id] of Object.entries(agents)) {
      [first[engine]] = await reports(id, 1);
      expect([engine, first[engine]?.uid]).toEqual([engine, aliceUid]);
    }
    expect(
      String(first.claude.transcript).startsWith(`${home}/.claude/projects/`),
    ).toBe(true);
    expect(first.codex.codexHome).toBe(`${space}/codex-home`);
    // Slice 2d-i: the member's Codex ran the Isomux hook from their runtime
    // in the share (the stub runs the command hooks.json names), as the
    // member, and the hook refused the stub's "rm -rf /". The office wrote
    // the hook and the member cannot change it; their runner wrote the
    // configuration.
    const hookPath = `${MEMBERS}/share/${ALICE}/runtime/current/bin/isomux-codex-safety-hook`;
    const hook = first.codex.hook as {
      command: string;
      exitCode: number;
      stdout: string;
    } | null;
    expect(hook?.command).toBe(hookPath);
    expect(hook?.exitCode).toBe(0);
    expect(JSON.parse(hook?.stdout ?? "null")).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    expect(root(name, `stat -L -c '%F %u %a' ${hookPath}`).out.trim()).toBe(
      `regular file ${OFFICE_UID} 755`,
    );
    expect(tryAs(name, ALICE, `open("${hookPath}", "r+")`)).toBe("EACCES");
    for (const file of ["hooks.json", "config.toml"])
      expect([
        file,
        root(name, `stat -c %u ${space}/codex-home/${file}`).out.trim(),
      ]).toEqual([file, aliceUid]);
    // Each engine's folders in the member's space are the member's.
    for (const dir of [
      `${space}/codex-home`,
      `${space}/opencode/profiles`,
      `${home}/.claude/projects`,
    ])
      expect([dir, root(name, `stat -c %u ${dir}`).out.trim()]).toEqual([
        dir,
        aliceUid,
      ]);
    expect(root(name, `stat -c '%u %a' ${space}`).out.trim()).toBe(
      `${aliceUid} 700`,
    );

    // A restart: each session resumes from the member's space.
    const restartedAt = new Date().toISOString();
    expect(run("docker", ["restart", name]).status).toBe(0);
    await office(name);
    await waitFor("Alice connected after the restart", () => {
      const r = run("docker", ["logs", "--since", restartedAt, name]);
      return (r.out + r.err).includes(
        `[member-hosts] ${alice} runs as ${ALICE}`,
      );
    });
    for (const id of Object.values(agents)) send(id, "two");
    for (const [engine, id] of Object.entries(agents)) {
      const all = await reports(id, 2);
      expect([engine, all.length]).toEqual([engine, 2]);
      expect([engine, all[1].uid]).toEqual([engine, aliceUid]);
    }
    // Claude's resume is not proven here: the stub starts a new session
    // after a restart for an office agent too. Its second turn still runs
    // in the member's space.
    const claudeTurns = await reports(agents.claude, 2);
    for (const turn of claudeTurns)
      expect(
        String(turn.transcript).startsWith(`${home}/.claude/projects/`),
      ).toBe(true);
    const codexSecond = (await reports(agents.codex, 2))[1];
    expect(codexSecond.threadId).toBe(first.codex.threadId);
    expect((codexSecond.hook as { command?: string } | null)?.command).toBe(
      hookPath,
    );
    expect(officeFiles()).toBe(before);
    const profile = root(name, `ls ${space}/opencode/profiles`).out.trim();
    expect(profile).toMatch(/^[0-9a-f]{16}$/);
    expect(
      root(name, `test -e ${STATE}/opencode/profiles/${profile}`).status,
    ).toBe(1);
  });

  // Slice 2a: a file that the member's agent names is read as the member. A
  // file only the office can read, in a folder the member can reach by path,
  // is refused at every surface; the member's own file is read. The agent
  // calls the office with its own token (the stub's RIG_CALL).
  it("reads the files that a member's agent names as the member, and never a file only the office can read", async () => {
    const home = `${MEMBERS}/home/${ALICE}`;
    const office = "/var/data/rig-files";
    const SECRET = "member-rig-office-only";
    root(
      name,
      `mkdir -p ${office} && chmod 0755 ${office} && printf ${SECRET} > ${office}/office.txt && printf ${SECRET} > ${office}/office.mp4 && chown -R ${OFFICE_UID} ${office} && chmod 0600 ${office}/office.txt ${office}/office.mp4`,
    );
    expect(
      sh(
        name,
        ALICE,
        `printf mine-notes > ${home}/rig-notes.txt && printf 0123456789 > ${home}/rig-clip.mp4`,
      ).status,
    ).toBe(0);
    // The condition: the member can stat the office's files but not read them.
    expect(sh(name, ALICE, `cat ${office}/office.txt`).status).not.toBe(0);
    expect(sh(name, ALICE, `stat -c %s ${office}/office.mp4`).out.trim()).toBe(
      String(SECRET.length),
    );
    const made = api(name, aliceCookie, "POST", "/api/agents", {
      name: "Rig Alice files",
      cwd: home,
      roomId,
      desk: 5,
      agentType: "claude",
    });
    const agentId = (made.agent as { id: string } | undefined)?.id;
    if (!agentId) throw new Error(`spawn: ${JSON.stringify(made)}`);
    let turns = 0;
    const call = async (path: string, body: unknown) => {
      api(name, aliceCookie, "POST", `/api/agents/${agentId}/messages`, {
        text: `RIG_CALL ${JSON.stringify({ method: "POST", path, body })}`,
      });
      turns++;
      const report = (await reportsOf(agentId, turns))[turns - 1];
      return report?.call as { status: number; body: string } | undefined;
    };
    const officeHas = (text: string) =>
      root(name, `grep -rl ${text} ${STATE} 2>/dev/null | head -1`).out.trim();

    expect(
      (
        await call(`/api/agents/${agentId}/read-file`, {
          path: `${home}/rig-notes.txt`,
        })
      )?.status,
    ).toBe(200);
    expect(officeHas("mine-notes")).not.toBe("");
    // Each refusal is a system line of the agent's chat that names the file.
    const refusals = () =>
      root(name, `cat ${STATE}/logs/${agentId}/*.jsonl 2>/dev/null`)
        .out.split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { kind: string; content: unknown })
        .filter(
          (l) =>
            l.kind === "system" &&
            String(l.content).includes(`${office}/office.txt`),
        ).length;
    expect(
      (
        await call(`/api/agents/${agentId}/read-file`, {
          path: `${office}/office.txt`,
        })
      )?.status,
    ).toBe(200);
    expect(refusals()).toBe(1);
    expect(
      (
        await call(`/api/agents/${agentId}/edit-file`, {
          path: `${office}/office.txt`,
        })
      )?.status,
    ).toBe(200);
    expect(refusals()).toBe(2);

    const asked = await call(`/api/agents/${agentId}/asks`, {
      text: "Look?",
      readFiles: [`${home}/rig-clip.mp4`, `${office}/office.mp4`],
    });
    expect(asked?.status).toBe(201);
    const ask = JSON.parse(asked!.body) as {
      id: string;
      readFiles: { filename: string; path: string }[];
    };
    const fetched = (path: string) => {
      const file = ask.readFiles.find((f) => f.path === path)!;
      const r = root(
        name,
        `curl -s -H 'Host: ${HOST}' -H 'Origin: ${ORIGIN}' -H 'Cookie: ${aliceCookie}' -H 'Range: bytes=3-5' -w '\\n%{http_code}' http://127.0.0.1:10000/api/asks/${ask.id}/files/${file.filename}`,
      ).out;
      const nl = r.lastIndexOf("\n");
      return { status: Number(r.slice(nl + 1)), body: r.slice(0, nl) };
    };
    expect(fetched(`${home}/rig-clip.mp4`)).toEqual({
      status: 206,
      body: "345",
    });
    expect(fetched(`${office}/office.mp4`).status).toBe(404);
    // Nothing of the office-only file reached the office's state.
    expect(officeHas(SECRET)).toBe("");
    root(name, `rm -rf ${office}`);
  });

  // Slice 2b-iii: a member's agent screenshots a page as the member. Alice's
  // page server writes the uid of every connection (from /proc/net/tcp), so
  // the pre-flight and the browser must both be Alice's; a root ps loop shows
  // the browser processes, their uid and their argv, which must hold no part
  // of the URL. The capture folder is gone after each capture.
  it("captures a page as the member, with no URL in any argv, and leaves no capture folder", async () => {
    const home = `${MEMBERS}/home/${ALICE}`;
    const aliceUid = String(uidOf(name, ALICE));
    const PORT = 47611;
    const URL = `http://127.0.0.1:${PORT}/rig-page?token=rig-secret-token`;
    const seen = "/tmp/rig-page-uids.log";
    const psLog = "/tmp/rig-ps.log";
    root(
      name,
      `rm -f ${seen} ${psLog} /tmp/rig-ps-stop; touch ${seen} && chmod 0666 ${seen}`,
    );
    expect(
      run(
        "docker",
        [
          "exec",
          "-i",
          "-u",
          ALICE,
          name,
          "bash",
          "-c",
          `cat > ${home}/rig-page.py`,
        ],
        `import http.server, sys
port = int(sys.argv[1]); log = sys.argv[2]
def uid_of(client_port):
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            rows = open(table).read().splitlines()[1:]
        except OSError:
            continue
        for row in rows:
            f = row.split()
            if int(f[1].split(":")[1], 16) == client_port and int(f[2].split(":")[1], 16) == port:
                return f[7]
    return "?"
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with open(log, "a") as out:
            out.write(uid_of(self.client_address[1]) + " " + self.path + "\\n")
        body = b"<html><body style='background:#0a0'><h1>rig page</h1></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass
http.server.ThreadingHTTPServer(("127.0.0.1", port), Page).serve_forever()
`,
      ).status,
    ).toBe(0);
    run("docker", [
      "exec",
      "-d",
      "-u",
      ALICE,
      name,
      "python3",
      `${home}/rig-page.py`,
      String(PORT),
      seen,
    ]);
    await waitFor(
      "Alice's page server",
      () =>
        root(
          name,
          `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${PORT}/ready`,
        ).out === "200",
    );
    // The enabling condition of the uid log: root's own request is root's.
    expect(root(name, `cat ${seen}`).out.trim()).toBe("0 /ready");
    root(name, `: > ${seen}`);

    const made = api(name, aliceCookie, "POST", "/api/agents", {
      name: "Rig Alice preview",
      cwd: home,
      roomId,
      desk: 6,
      agentType: "claude",
    });
    const agentId = (made.agent as { id: string } | undefined)?.id;
    if (!agentId) throw new Error(`spawn: ${JSON.stringify(made)}`);
    let turns = 0;
    const call = async (path: string, body: unknown) => {
      api(name, aliceCookie, "POST", `/api/agents/${agentId}/messages`, {
        text: `RIG_CALL ${JSON.stringify({ method: "POST", path, body })}`,
      });
      turns++;
      const report = (await reportsOf(agentId, turns))[turns - 1];
      return report?.call as { status: number; body: string } | undefined;
    };
    const captureDirs = () =>
      root(name, `ls -A ${home}/.isomux-agent/preview 2>/dev/null`).out.trim();

    run("docker", [
      "exec",
      "-d",
      "-u",
      "0",
      name,
      "bash",
      "-c",
      `end=$((SECONDS+90)); while [ $SECONDS -lt $end ] && [ ! -e /tmp/rig-ps-stop ]; do ps -eo uid=,args= | grep -F -- '--user-data-dir=' >> ${psLog}; sleep 0.05; done`,
    ]);
    const shot = await call(`/api/agents/${agentId}/preview-url`, { url: URL });
    root(name, "touch /tmp/rig-ps-stop");
    if (shot?.status !== 200)
      throw new Error(`preview-url: ${JSON.stringify(shot)}`);

    // Slice 2d-ii-b: the path names the copy in Alice's share, which Alice
    // can read: folders 02750 and a 0640 file, of the office user and
    // Alice's group.
    const shotPath = (JSON.parse(shot.body) as { path: string }).path;
    const shotDir = `${MEMBERS}/share/${ALICE}/files/${agentId}`;
    expect(shotPath.startsWith(`${shotDir}/`)).toBe(true);
    const aliceGid = root(name, `id -g ${ALICE}`).out.trim();
    expect(
      root(
        name,
        `stat -c '%a %u %g' ${MEMBERS}/share/${ALICE}/files ${shotDir} ${shotPath}`,
      )
        .out.trim()
        .split("\n"),
    ).toEqual([
      `2750 ${OFFICE_UID} ${aliceGid}`,
      `2750 ${OFFICE_UID} ${aliceGid}`,
      `640 ${OFFICE_UID} ${aliceGid}`,
    ]);
    expect(
      sh(name, ALICE, `head -c 4 ${shotPath} | od -An -tx1`).out.trim(),
    ).toBe("89 50 4e 47");
    expect(sh(name, BOB, `cat ${shotPath}`).status).not.toBe(0);

    // Both requests to the page, the pre-flight and the browser's, were
    // Alice's.
    const requests = root(name, `cat ${seen}`)
      .out.trim()
      .split("\n")
      .filter(Boolean);
    const pageLoads = requests.filter((l) =>
      l.endsWith(" /rig-page?token=rig-secret-token"),
    );
    expect(pageLoads.length).toBe(2);
    expect(
      requests.map((l) => l.split(" ")[0]).filter((uid) => uid !== aliceUid),
    ).toEqual([]);

    // The browser ran as Alice, in a folder of her agent space, and no
    // process's argv held the URL.
    const browserLines = root(name, `cat ${psLog}`)
      .out.split("\n")
      .filter((l) =>
        l.includes(`--user-data-dir=${home}/.isomux-agent/preview/`),
      );
    expect(browserLines.length).toBeGreaterThan(0);
    expect(
      browserLines
        .map((l) => l.trim().split(/\s+/)[0])
        .filter((uid) => uid !== aliceUid),
    ).toEqual([]);
    const leaks = root(name, `cat ${psLog}`)
      .out.split("\n")
      .filter(
        (l) => l.includes(String(PORT)) || l.includes("rig-secret-token"),
      );
    expect(leaks).toEqual([]);
    expect(captureDirs()).toBe("");

    // A page that is not served: unreachable, as Alice's pre-flight finds.
    const closed = await call(`/api/agents/${agentId}/preview-url`, {
      url: `http://127.0.0.1:${PORT + 1}/`,
    });
    expect(closed?.status).toBe(500);
    expect(
      (JSON.parse(closed!.body) as { error?: { code?: string } }).error?.code,
    ).toBe("unreachable");
    expect(captureDirs()).toBe("");
    root(
      name,
      `pkill -u ${ALICE} -f rig-page.py; rm -f ${home}/rig-page.py ${seen} ${psLog} /tmp/rig-ps-stop`,
    );
  });

  // Slice 2d-ii-b: an upload to a member's agent. Alice's agent below
  // standard at folder gets the file from her runner in its folder's
  // attachments/, as Alice, byte for byte (not UTF-8, so a copy through a
  // string would show), and the notice names that copy; the share copy it
  // came from is Alice's to read and not Bob's.
  it("copies an upload into a member's agent folder as the member, from the copy in their share", async () => {
    // Its own folder: a folder-stop agent's folder may not overlap Alice's
    // other agents' (her home).
    const folder = "/srv/rig-upload-alice";
    root(
      name,
      `mkdir -p ${folder} && chown ${ALICE} ${folder} && chmod 700 ${folder}`,
    );
    const made = api(name, aliceCookie, "POST", "/api/agents", {
      name: "Rig Alice upload",
      cwd: folder,
      roomId,
      desk: null,
      agentType: "claude",
      access: "folder",
    });
    const agentId = (made.agent as { id: string } | undefined)?.id;
    if (!agentId) throw new Error(`spawn: ${JSON.stringify(made)}`);
    root(
      name,
      "printf '\\x89PNG\\r\\n\\x1a\\n\\xff\\xfe\\x00\\x80rig' > /tmp/rig-up.png",
    );
    const uploaded = root(
      name,
      `curl -s -X POST -H 'Host: ${HOST}' -H 'Origin: ${ORIGIN}' -H 'Cookie: ${aliceCookie}' -F 'file=@/tmp/rig-up.png;type=image/png' http://127.0.0.1:10000/api/agents/${agentId}/uploads`,
    ).out;
    const attachments = (
      JSON.parse(uploaded) as { attachments?: { filename: string }[] }
    ).attachments;
    if (!attachments?.length) throw new Error(`upload: ${uploaded}`);
    const file = attachments[0].filename;
    api(name, aliceCookie, "POST", `/api/agents/${agentId}/messages`, {
      text: "RIG_UPLOAD",
      attachments,
    });
    const [report] = await reportsOf(agentId, 1);
    const copy = `${folder}/attachments/${file}`;
    const shared = `${MEMBERS}/share/${ALICE}/files/${agentId}/${file}`;
    expect(String(report.said)).toContain(copy);
    expect(String(report.said)).not.toContain(`${STATE}/logs`);
    expect(String(report.said)).not.toContain(shared);
    const aliceUid = root(name, `id -u ${ALICE}`).out.trim();
    const aliceGid = root(name, `id -g ${ALICE}`).out.trim();
    expect(
      root(name, `stat -c '%a %u' ${folder}/attachments ${copy}`)
        .out.trim()
        .split("\n"),
    ).toEqual([`700 ${aliceUid}`, `600 ${aliceUid}`]);
    expect(root(name, `cmp /tmp/rig-up.png ${copy}`).status).toBe(0);
    expect(root(name, `stat -c '%a %u %g' ${shared}`).out.trim()).toBe(
      `640 ${OFFICE_UID} ${aliceGid}`,
    );
    expect(sh(name, ALICE, `cmp ${shared} ${copy}`).status).toBe(0);
    expect(sh(name, BOB, `cat ${shared}`).status).not.toBe(0);
    root(name, `rm -rf /tmp/rig-up.png ${folder}`);

    // Her OpenCode agent's authority socket, in her share: the office's
    // socket with her group (the share's setgid bit), which she can reach
    // and Bob cannot. A message binds the broker; its answer does
    // not matter here.
    const authority = `${MEMBERS}/share/${ALICE}/authority`;
    const socket = `${authority}/authority.sock`;
    const openCode = api(name, aliceCookie, "POST", "/api/agents", {
      name: "Rig Alice socket",
      cwd: `${MEMBERS}/home/${ALICE}`,
      roomId,
      desk: null,
      agentType: "opencode",
      modelFamily: "rig/stub",
    });
    const openCodeId = (openCode.agent as { id: string } | undefined)?.id;
    if (!openCodeId) throw new Error(`spawn: ${JSON.stringify(openCode)}`);
    api(name, aliceCookie, "POST", `/api/agents/${openCodeId}/messages`, {
      text: "one",
    });
    const reach = (user: string) =>
      sh(
        name,
        user,
        `curl -s -o /dev/null -w '%{http_code}' --max-time 5 --unix-socket ${socket} http://isomux/api/agents`,
      ).out.trim();
    await waitFor("Alice's authority socket", () => reach(ALICE) !== "000");
    expect(
      root(name, `stat -c '%a %u %g' ${authority} ${socket}`)
        .out.trim()
        .split("\n"),
    ).toEqual([
      `2750 ${OFFICE_UID} ${aliceGid}`,
      `660 ${OFFICE_UID} ${aliceGid}`,
    ]);
    expect(reach(BOB)).toBe("000");
  });

  // Slice 2b-i: the office's sync session checks cannot read a member's
  // space, so they trust the stored conversation, and recovery must come
  // from the engine's own error. Each conversation is broken in the member's
  // space, the office restarts, and a message must get an answer in a new
  // conversation, and the next message one more, with no loop. A signed-out
  // Codex ends its turn with the sign-in card an office agent gets, and
  // answers once signed in again.
  let codexGone: { outcome: string; quiet: boolean } | undefined;
  it("recovers a member's agent whose stored conversation is gone or empty, and treats a signed-out member Codex as an office one", async () => {
    const home = `${MEMBERS}/home/${ALICE}`;
    const codexHome = `${home}/.isomux-agent/codex-home`;
    const aliceUid = String(uidOf(name, ALICE));
    const spawn = (label: string, agentType: string, desk: number | null) => {
      const made = api(name, aliceCookie, "POST", "/api/agents", {
        name: `Rig Alice ${label}`,
        cwd: home,
        roomId,
        desk,
        agentType,
        ...(agentType === "codex" ? { modelFamily: "gpt-rig" } : {}),
      });
      const id = (made.agent as { id: string } | undefined)?.id;
      if (!id) throw new Error(`spawn ${label}: ${JSON.stringify(made)}`);
      return id;
    };
    const agents = {
      claudeGone: spawn("claude gone", "claude", 6),
      claudeEmpty: spawn("claude empty", "claude", 7),
      codexGone: spawn("codex gone", "codex", null),
      codexOut: spawn("codex out", "codex", null),
    };
    // The control for the stub's sign-out: an office agent, whose Codex home
    // is the office's. Its member is no owner, as Alice is not: an owner is
    // told to sign in, a member to ask an owner.
    const noraCookie = cookieOf(member(name, cookie, "Nora", [roomId]), "Nora");
    const officeMade = api(name, noraCookie, "POST", "/api/agents", {
      name: "Rig office codex out",
      cwd: "/tmp",
      roomId,
      desk: null,
      agentType: "codex",
      modelFamily: "gpt-rig",
    });
    const officeOut = (officeMade.agent as { id: string } | undefined)?.id;
    if (!officeOut)
      throw new Error(`spawn office: ${JSON.stringify(officeMade)}`);
    const officeCodexHome = "/var/data/home/.isomux/codex-home";
    const send = (id: string, text: string) =>
      api(name, aliceCookie, "POST", `/api/agents/${id}/messages`, { text });
    const logLines = (id: string) =>
      root(
        name,
        `cat ${STATE}/logs/${id}/*.jsonl 2>/dev/null | wc -l`,
      ).out.trim();
    for (const id of Object.values(agents)) send(id, "one");
    api(name, noraCookie, "POST", `/api/agents/${officeOut}/messages`, {
      text: "one",
    });
    expect((await reportsOf(officeOut, 1)).length).toBe(1);
    const first: Record<string, Record<string, unknown>> = {};
    for (const [key, id] of Object.entries(agents)) {
      [first[key]] = await reportsOf(id, 1);
      expect([key, first[key]?.uid]).toEqual([key, aliceUid]);
    }

    // Break each conversation in the member's space, as the member. Isomux
    // puts a lost transcript back from its own copy
    // (server/engine-session-store.ts), so a gone one has no copy either.
    const goneTranscript = String(first.claudeGone.transcript);
    const goneStore = `${home}/.isomux-agent/engine-sessions/${agents.claudeGone}`;
    const goneCopy = root(
      name,
      `find ${goneStore} -name '${sessionOf(goneTranscript)}.jsonl'`,
    ).out.trim();
    const emptyTranscript = String(first.claudeEmpty.transcript);
    const goneRollout = root(
      name,
      `find ${codexHome}/sessions -name '*-${String(first.codexGone.threadId)}.jsonl'`,
    ).out.trim();
    // The condition: each stored conversation exists before it is broken.
    expect(
      [goneTranscript, goneCopy, emptyTranscript, goneRollout].map((p) =>
        p.startsWith(home),
      ),
    ).toEqual([true, true, true, true]);
    expect(
      sh(
        name,
        ALICE,
        `rm ${goneTranscript} ${goneRollout} && rm -r ${goneStore} && printf '{"type":"summary","summary":"rig"}\\n' > ${emptyTranscript}`,
      ).status,
    ).toBe(0);

    const restartedMs = Date.now();
    const restartedAt = new Date(restartedMs).toISOString();
    expect(run("docker", ["restart", name]).status).toBe(0);
    await office(name);
    await waitFor("Alice connected after the restart", () => {
      const r = run("docker", ["logs", "--since", restartedAt, name]);
      return (r.out + r.err).includes(
        `[member-hosts] ${alice} runs as ${ALICE}`,
      );
    });
    for (const id of Object.values(agents)) send(id, "two");
    api(name, noraCookie, "POST", `/api/agents/${officeOut}/messages`, {
      text: "two",
    });
    // The last error or system lines of an agent, for a red outcome.
    // `since`: only lines written from then on.
    const lastLines = (id: string, since = 0) =>
      root(name, `cat ${STATE}/logs/${id}/*.jsonl 2>/dev/null`)
        .out.split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              kind: string;
              content: unknown;
              timestamp: number;
            },
        )
        .filter(
          (l) =>
            (l.kind === "error" || l.kind === "system") && l.timestamp >= since,
        )
        .sort((a, b) => a.timestamp - b.timestamp)
        .map((l) => String(l.content).slice(0, 160));

    // A new conversation answers each broken one, and the next message too.
    // Every outcome is collected first, so one red run names each agent.
    const outcome: Record<string, string> = {};
    const recovered = {
      claudeGone: "transcript",
      claudeEmpty: "transcript",
      codexGone: "threadId",
    } as const;
    for (const [key, field] of Object.entries(recovered)) {
      const id = agents[key as keyof typeof agents];
      const second = (await reportsOf(id, 2))[1];
      if (!second) {
        outcome[key] = `no answer (${lastLines(id).slice(-2).join(" | ")})`;
        continue;
      }
      if (second.uid !== aliceUid || second[field] === first[key][field]) {
        outcome[key] =
          `answered as ${String(second.uid)} in ${String(second[field])}`;
        continue;
      }
      send(id, "three");
      outcome[key] =
        (await reportsOf(id, 3)).length === 3
          ? "recovered"
          : "no answer to the next message";
    }

    // The signed-out Codex: no answer, and the sign-out adds to its lines
    // what it adds to the office agent's; signed in again, the same agent
    // answers. The sign-out is the member's whole Codex home, so it starts
    // after codexGone had its turn. A turn before it gives each agent's lines
    // that do not come from the sign-out (the resume note; a member's Codex
    // safety check, part 2d). The lines are compared as a set.
    const signedIn = await Promise.all([
      reportsOf(agents.codexOut, 2),
      reportsOf(officeOut, 2),
    ]);
    expect(signedIn.map((r) => r.length)).toEqual([2, 2]);
    const everyTurn = (id: string) => new Set(lastLines(id, restartedMs));
    const memberEveryTurn = everyTurn(agents.codexOut);
    const officeEveryTurn = everyTurn(officeOut);
    const signedOutAt = Date.now();
    expect(sh(name, ALICE, `touch ${codexHome}/rig-signed-out`).status).toBe(0);
    expect(
      sh(name, String(OFFICE_UID), `touch ${officeCodexHome}/rig-signed-out`)
        .status,
    ).toBe(0);
    send(agents.codexOut, "three");
    api(name, noraCookie, "POST", `/api/agents/${officeOut}/messages`, {
      text: "three",
    });
    // Each signed-out turn gets its sign-in card; the lines it ends with are
    // read once the logs are quiet (below), so a later line is not missed.
    const reachedCard = (id: string) =>
      waitFor(
        "the signed-out turn",
        () =>
          root(
            name,
            `grep -c '"providerLogin":"codex"' ${STATE}/logs/${id}/*.jsonl 2>/dev/null | awk -F: '{s+=$NF} END {print s+0}'`,
          ).out.trim() !== "0",
        30_000,
      ).then(
        () => true,
        () => false,
      );
    const memberCard = await reachedCard(agents.codexOut);
    const officeCard = await reachedCard(officeOut);
    const answeredOut = (await reportsOf(agents.codexOut, 2)).length === 2;
    // No loop: no agent writes more to its log once its turn has ended.
    const settled = Object.fromEntries(
      Object.values(agents).map((id) => [id, logLines(id)]),
    );
    await Bun.sleep(5000);
    const quiet = Object.fromEntries(
      Object.entries(agents).map(([key, id]) => [
        key,
        logLines(id) === settled[id],
      ]),
    );
    const signedOutLines = (id: string, every: Set<string>) =>
      JSON.stringify(
        lastLines(id, signedOutAt)
          .filter((l) => !every.has(l))
          .sort(),
      );
    const memberOut = signedOutLines(agents.codexOut, memberEveryTurn);
    const officeOutLine = signedOutLines(officeOut, officeEveryTurn);
    expect(
      sh(name, String(OFFICE_UID), `rm ${officeCodexHome}/rig-signed-out`)
        .status,
    ).toBe(0);
    expect(sh(name, ALICE, `rm ${codexHome}/rig-signed-out`).status).toBe(0);
    send(agents.codexOut, "four");
    const signedInAgain = (await reportsOf(agents.codexOut, 3)).length === 3;
    outcome.codexOut =
      !memberCard || !officeCard
        ? `no sign-in card (member ${memberCard}, office ${officeCard})`
        : memberOut === "[]"
          ? "no line from the sign-out"
          : memberOut !== officeOutLine
            ? `${memberOut} where the office agent has ${officeOutLine}`
            : !answeredOut
              ? "answered while signed out"
              : signedInAgain
                ? "recovered"
                : "no answer once signed in";

    // The next case judges codexGone.
    codexGone = { outcome: outcome.codexGone, quiet: quiet.codexGone };
    delete outcome.codexGone;
    delete quiet.codexGone;
    expect({ outcome, quiet }).toEqual({
      outcome: {
        claudeGone: "recovered",
        claudeEmpty: "recovered",
        codexOut: "recovered",
      },
      quiet: { claudeGone: true, claudeEmpty: true, codexOut: true },
    });
    // A red run waits out each missing answer (90 s each), so it may take
    // minutes; a green run takes about one.
  }, 900_000);

  it.failing(
    "recovers a member's Codex agent whose stored conversation is gone (open: task b4532776)",
    () => {
      expect(codexGone).toEqual({ outcome: "recovered", quiet: true });
    },
  );

  openCodeCases();
  folderCases();
  scheduleCases();
  appCases();

  it.failing(
    "moves a member's office conversations into their space at enable, they resume there, and disable moves them back (open: task 0410d3d9)",
    async () => {
      const erinUser = "erin";
      const erinHome = `${MEMBERS}/home/${erinUser}`;
      const space = `${erinHome}/.isomux-agent`;
      const {
        id: erin,
        agents,
        send,
        first,
      } = await officeMember("Erin", ["claude", "codex"]);
      const sid = sessionOf(first.claude.transcript);
      expect(String(first.claude.transcript)).toBe(
        `/var/data/home/.claude/projects/-tmp/${sid}.jsonl`,
      );
      // The stub's report has no thread id: the sessions map is keyed by it.
      const codexThreads = () =>
        Object.keys(
          JSON.parse(
            root(name, `cat ${STATE}/logs/${agents.codex}/sessions.json`).out,
          ) as object,
        );
      const [threadId] = codexThreads();
      expect(threadId).toMatch(/^[0-9a-f-]{36}$/);
      // The stub's rollout of the thread, written again by the test so its
      // bytes are known.
      const rolloutRel = `sessions/2026/11/15/rollout-2026-11-15T10-00-00-${threadId}.jsonl`;
      const officeRollout = `${first.codex.codexHome}/${rolloutRel}`;
      sh(
        name,
        OFFICE,
        `mkdir -p $(dirname ${officeRollout}) && printf '{"rig":"rollout"}\\n' > ${officeRollout}`,
      );
      // Erin's personal home in the office: her file, and a link and a hard
      // link to a file only the office may read.
      const officeHome = `${STATE}/provider-homes/${erin}/claude`;
      const secret = `${STATE}/rig-office-only.txt`;
      sh(
        name,
        OFFICE,
        `printf 'RIG-OFFICE-ONLY' > ${secret} && chmod 600 ${secret} && mkdir -p ${officeHome} && printf 'ERIN' > ${officeHome}/kept.txt && ln -s ${secret} ${officeHome}/leak && ln ${secret} ${officeHome}/hard`,
      );

      const enabled = command(name, "enable", "Erin");
      if (enabled.status !== 0) throw new Error(`enable Erin: ${enabled.err}`);
      const erinUid = String(uidOf(name, erinUser));
      const ownerOf = (path: string) =>
        root(name, `stat -c %u ${path}`).out.trim();

      // The Claude transcript is in her root, hers, and pinned there; the
      // office copy is gone.
      const moved = `${erinHome}/.claude/projects/-tmp/${sid}.jsonl`;
      expect(ownerOf(moved)).toBe(erinUid);
      expect(root(name, `test -e ${first.claude.transcript}`).status).toBe(1);
      const sessions = JSON.parse(
        root(name, `cat ${STATE}/logs/${agents.claude}/sessions.json`).out,
      ) as Record<string, { claudeConfigDir?: string }>;
      expect(sessions[sid]?.claudeConfigDir).toBe(`${erinHome}/.claude`);
      // The rollout is in her Codex home; the office copy is gone.
      expect(ownerOf(`${space}/codex-home/${rolloutRel}`)).toBe(erinUid);
      expect(root(name, `test -e ${officeRollout}`).status).toBe(1);
      // Her file moved; neither link carried the office's file, and the
      // office's file is still there.
      const landedHome = `${space}/provider-homes/${erin}/claude`;
      expect(root(name, `cat ${landedHome}/kept.txt`).out).toBe("ERIN");
      expect(ownerOf(`${landedHome}/kept.txt`)).toBe(erinUid);
      expect(root(name, `grep -rl RIG-OFFICE-ONLY ${erinHome}`).out).toBe("");
      expect(
        root(name, `ls -A ${landedHome}`).out.trim().split("\n").sort(),
      ).toEqual(["kept.txt"]);
      expect(root(name, `cat ${secret}`).out).toBe("RIG-OFFICE-ONLY");
      expect(root(name, `test -e ${officeHome}/kept.txt`).status).toBe(1);
      expect(root(name, `ls -A ${space}/.move-in 2>/dev/null`).out).toBe("");

      // The same conversations go on as Erin.
      for (const agentId of Object.values(agents)) send(agentId, "two");
      const claudeTwo = (await reportsOf(agents.claude, 2))[1];
      const codexTwo = (await reportsOf(agents.codex, 2))[1];
      expect([claudeTwo?.uid, codexTwo?.uid]).toEqual([erinUid, erinUid]);
      // The Claude stub starts a new session after its process ends, for an
      // office agent too, so the resume of the moved transcript is proven by
      // its pin above; the new turn runs in her root.
      expect(
        String(claudeTwo.transcript).startsWith(
          `${erinHome}/.claude/projects/`,
        ),
      ).toBe(true);
      // The same thread resumed: no new one in the sessions map.
      expect(codexThreads()).toEqual([threadId]);

      // Slice 1c-ii-b: disable moves them back to the office, with their pins,
      // and the next turns run as the office.
      const sid2 = sessionOf(claudeTwo.transcript);
      const disabled = command(name, "disable", "Erin");
      if (disabled.status !== 0)
        throw new Error(`disable Erin: ${disabled.err}`);
      const pinsAfter = JSON.parse(
        root(name, `cat ${STATE}/logs/${agents.claude}/sessions.json`).out,
      ) as Record<string, { claudeConfigDir?: string }>;
      for (const id of [sid, sid2]) {
        expect([
          id,
          ownerOf(`/var/data/home/.claude/projects/-tmp/${id}.jsonl`),
        ]).toEqual([id, OFFICE]);
        expect([id, pinsAfter[id]?.claudeConfigDir]).toEqual([
          id,
          "/var/data/home/.claude",
        ]);
        expect([
          id,
          root(name, `test -e ${erinHome}/.claude/projects/-tmp/${id}.jsonl`)
            .status,
        ]).toEqual([id, 1]);
      }
      expect(ownerOf(officeRollout)).toBe(OFFICE);
      expect(
        root(name, `test -e ${space}/codex-home/${rolloutRel}`).status,
      ).toBe(1);
      expect(root(name, `cat ${officeHome}/kept.txt`).out).toBe("ERIN");
      expect(root(name, `test -e ${landedHome}/kept.txt`).status).toBe(1);
      for (const agentId of Object.values(agents)) send(agentId, "three");
      const claudeThree = (await reportsOf(agents.claude, 3))[2];
      const codexThree = (await reportsOf(agents.codex, 3))[2];
      expect([claudeThree?.uid, codexThree?.uid]).toEqual([OFFICE, OFFICE]);
      expect(
        String(claudeThree.transcript).startsWith(
          "/var/data/home/.claude/projects/",
        ),
      ).toBe(true);
      expect(codexTwo.codexHome).toBe(`${space}/codex-home`);
    },
  );

  it.failing(
    "keeps the office copy and undoes the member's side when the place meets a file of theirs (open: task 0410d3d9)",
    async () => {
      const frankUser = "frank";
      const frankHome = `${MEMBERS}/home/${frankUser}`;
      const space = `${frankHome}/.isomux-agent`;
      const frank = member(name, cookie, "Frank", [roomId]);
      // An enable with nothing to move makes the user; the admin verb then
      // drops the record and leaves the user and runner.
      expect(command(name, "enable", "Frank").status).toBe(0);
      const frankUid = uidOf(name, frankUser);
      expect(admin(name, "disable", { member: frank }).ok).toBe(true);
      // Frank's next conversation runs as the office.
      for (const key of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"])
        api(name, cookie, "PUT", `/api/users/Frank/env/${key}`, {
          value: "rig-key",
        });
      const frankCookie = cookieOf(frank, "Frank");
      const made = api(name, frankCookie, "POST", "/api/agents", {
        name: "Rig Frank claude",
        cwd: "/tmp",
        roomId,
        desk: null,
        agentType: "claude",
      });
      const agentId = (made.agent as { id: string }).id;
      api(name, frankCookie, "POST", `/api/agents/${agentId}/messages`, {
        text: "one",
      });
      const [first] = await reportsOf(agentId, 1);
      expect(first?.uid).toBe(OFFICE);
      const sid = sessionOf(first.transcript);
      const officeHome = `${STATE}/provider-homes/${frank}/claude`;
      sh(
        name,
        OFFICE,
        `mkdir -p ${officeHome} && printf 'X' > ${officeHome}/x.txt`,
      );
      // A file of Frank's own where the transcript would go.
      const dest = `${frankHome}/.claude/projects/-tmp/${sid}.jsonl`;
      sh(
        name,
        frankUser,
        `mkdir -p $(dirname ${dest}) && printf 'DAVE-OWN' > ${dest}`,
      );

      const answer = admin(name, "go-on", {
        member: frank,
        osUser: frankUser,
        uid: frankUid,
      });
      expect(answer.ok).toBe(false);
      expect(admin(name, "info", { member: frank }).state).toBe("none");
      expect(root(name, `cat ${dest}`).out).toBe("DAVE-OWN");
      // The tree file placed before the conflict is undone; the office keeps
      // its copies.
      expect(
        root(name, `test -e ${space}/provider-homes/${frank}/claude/x.txt`)
          .status,
      ).toBe(1);
      expect(root(name, `cat ${officeHome}/x.txt`).out).toBe("X");
      expect(root(name, `test -f ${first.transcript}`).status).toBe(0);
      // Frank's agent runs again, as the office.
      api(name, frankCookie, "POST", `/api/agents/${agentId}/messages`, {
        text: "two",
      });
      const after = await reportsOf(agentId, 2);
      expect(after[1]?.uid).toBe(OFFICE);
    },
  );

  // 4c-ii (D1, C4): the office stops during go-on, after the record says the
  // files move and before they have. Through any number of restarts the
  // member stays not ready and their agent starts nothing; the same enable
  // run again finishes the move and the conversation goes on as them.
  it.failing(
    "keeps a member whose move a restart cut not ready until enable runs again, then their conversation goes on as them (open: task 0410d3d9)",
    async () => {
      const ginaUser = "gina";
      const ginaHome = `${MEMBERS}/home/${ginaUser}`;
      const space = `${ginaHome}/.isomux-agent`;
      const {
        id: gina,
        agents,
        send,
        first,
      } = await officeMember("Gina", ["claude"]);
      const sid = sessionOf(first.claude.transcript);
      // Enough to move that go-on is still out when the mark is seen.
      const officeHome = `${STATE}/provider-homes/${gina}/claude`;
      sh(
        name,
        OFFICE,
        `mkdir -p ${officeHome}/bulk && for i in $(seq 1 3000); do printf "$i" > ${officeHome}/bulk/f$i; done && head -c 200M /dev/urandom > ${officeHome}/big`,
      );
      const marked = () =>
        root(
          name,
          `jq -e '.["${gina}"].moving == true' ${STATE}/member-os-users.json`,
        ).status === 0;
      const view = () =>
        api(name, cookie, "GET", "/api/users/Gina/os-user", undefined);
      const uids = async (count: number) =>
        (await reportsOf(agents.claude, count)).map((r) => r.uid);

      run("docker", [
        "exec",
        "-d",
        "-u",
        "0",
        name,
        "isomux-member-user",
        "enable",
        "Gina",
      ]);
      // As soon as the record says the files move, freeze Gina's processes
      // (her runner serves the move), then restart the container.
      const caught = root(
        name,
        `for i in $(seq 1 2400); do if jq -e '.["${gina}"].moving == true' ${STATE}/member-os-users.json >/dev/null 2>&1; then pkill -STOP -u ${ginaUser}; exit 0; fi; sleep 0.05; done; exit 1`,
      );
      expect(caught.status).toBe(0);
      expect(run("docker", ["restart", name]).status).toBe(0);
      await office(name);
      await waitFor("Gina's runner", () => runnerPid(name, ginaUser) !== "");
      // The enabling condition: the cut came before the move was done.
      expect(marked()).toBe(true);
      expect(view()).toMatchObject({ state: "not_ready", unfinished: true });
      expect(root(name, `test -e ${first.claude.transcript}`).status).toBe(0);

      // In the window, her agent starts nothing.
      send(agents.claude, "two");
      await Bun.sleep(15_000);
      // reportsOf answers at once with every report once there is one.
      expect(await uids(1)).toEqual([OFFICE]);

      // A second restart in the window keeps her not ready.
      expect(run("docker", ["restart", name]).status).toBe(0);
      await office(name);
      await waitFor("Gina's runner", () => runnerPid(name, ginaUser) !== "");
      expect(marked()).toBe(true);
      expect(view()).toMatchObject({ state: "not_ready", unfinished: true });
      send(agents.claude, "three");
      await Bun.sleep(15_000);
      expect(await uids(1)).toEqual([OFFICE]);

      // The same enable again finishes it.
      const again = command(name, "enable", "Gina");
      if (again.status !== 0)
        throw new Error(`enable Gina again: ${again.err}`);
      expect(marked()).toBe(false);
      await waitFor("Gina on", () => view().state === "on");
      const ginaUid = String(uidOf(name, ginaUser));
      // Her conversation moved, pinned in her root, and the office copy is
      // gone; so is the bulk.
      const sessions = JSON.parse(
        root(name, `cat ${STATE}/logs/${agents.claude}/sessions.json`).out,
      ) as Record<string, { claudeConfigDir?: string }>;
      expect(sessions[sid]?.claudeConfigDir).toBe(`${ginaHome}/.claude`);
      expect(root(name, `test -e ${first.claude.transcript}`).status).toBe(1);
      const landed = `${space}/provider-homes/${gina}/claude`;
      expect(root(name, `ls ${landed}/bulk | wc -l`).out.trim()).toBe("3000");
      expect(root(name, `stat -c %u ${landed}/big`).out.trim()).toBe(ginaUid);
      expect(root(name, `test -e ${officeHome}/big`).status).toBe(1);
      expect(root(name, `ls -A ${space}/.move-in 2>/dev/null`).out).toBe("");
      // Her agent goes on, as her: a message queued in the window, or a new
      // one when none was kept.
      if ((await reportsOf(agents.claude, 2)).length < 2)
        send(agents.claude, "four");
      const after = await reportsOf(agents.claude, 2);
      expect(after.slice(1).map((r) => r.uid)).toEqual([ginaUid]);
      expect(
        String(after[1]?.transcript).startsWith(
          `${ginaHome}/.claude/projects/`,
        ),
      ).toBe(true);
    },
    600_000,
  );

  // The mark is the user's, whoever's id it holds: only a user with no mark
  // is one the command did not make.
  it("disable --delete-user deletes nothing of a user this command did not make", () => {
    const mark = `${MEMBERS}/etc/${BOB}.made`;
    const away = "/var/data/rig-bob.made";
    expect(root(name, `mv ${mark} ${away}`).status).toBe(0);
    try {
      const r = command(name, "disable", "Bob", "--delete-user");
      expect(r.status).toBe(1);
      expect(root(name, `id -u ${BOB}`).status).toBe(0);
      expect(
        root(
          name,
          `test -d ${MEMBERS}/home/${BOB} && test -d ${MEMBERS}/share/${BOB}`,
        ).status,
      ).toBe(0);
      expect(
        JSON.parse(root(name, `cat ${MEMBERS}/users.json`).out)[BOB],
      ).toBeTruthy();
      expect(admin(name, "info", { member: bob }).state).toBe("isolated");
      expect(runnerPid(name, BOB)).not.toBe("");
    } finally {
      root(name, `mv ${away} ${mark}`);
    }
  });

  it("disable stops every process of the member and keeps the uid reserved", () => {
    // A process the member started outside the runner.
    sh(name, BOB, "setsid sleep 1000 </dev/null >/dev/null 2>&1 &");
    expect(root(name, `pgrep -u ${BOB} -x sleep`).status).toBe(0);
    const uid = uidOf(name, BOB);
    expect(command(name, "disable", "Bob").status).toBe(0);
    expect(root(name, `pgrep -u ${BOB}`).out).toBe("");
    expect(
      JSON.parse(root(name, `cat ${MEMBERS}/users.json`).out)[BOB],
    ).toEqual({
      uid,
      gid: uid,
      locked: true,
    });
    expect(root(name, `test -e ${MEMBERS}/share/${BOB}`).status).toBe(1);
    expect(admin(name, "info", { member: bob }).state).toBe("none");
  });

  it("brings the members back at a restart: Alice running and connected, Bob locked with no process", async () => {
    const aliceUid = uidOf(name, ALICE);
    const bobUid = uidOf(name, BOB);
    expect(run("docker", ["restart", name]).status).toBe(0);
    const ms = await office(name);
    await waitFor("Alice's runner", () => runnerPid(name, ALICE) !== "");
    // connectMemberHosts at boot: Alice's host is connected without a go-on.
    const connected = await waitFor(
      "Alice connected at boot",
      () =>
        run("docker", ["logs", name]).out.includes(
          `[member-hosts] ${alice} runs as ${ALICE}`,
        ) ||
        run("docker", ["logs", name]).err.includes(
          `[member-hosts] ${alice} runs as ${ALICE}`,
        ),
    );
    console.log(
      `office up ${ms} ms after the restart; Alice connected ${connected} ms later`,
    );
    expect(uidOf(name, ALICE)).toBe(aliceUid);
    expect(uidOf(name, BOB)).toBe(bobUid);
    expect(root(name, `passwd -S ${BOB}`).out.split(" ")[1]).toBe("L");
    expect(root(name, `pgrep -u ${BOB}`).out).toBe("");
    expect(run("docker", ["logs", name]).err).not.toContain("[member-users]");
  });

  it("gives a new member a uid above the locked one", () => {
    const bobUid = uidOf(name, BOB);
    member(name, cookie, "Carol");
    expect(command(name, "enable", "Carol").status).toBe(0);
    expect(uidOf(name, "carol")).toBeGreaterThan(bobUid);
  });

  it("brings the members back in a new container on the same volume", async () => {
    const aliceUid = uidOf(name, ALICE);
    expect(run("docker", ["rm", "-f", name]).status).toBe(0);
    expect(
      run("docker", [
        "run",
        "-d",
        "--name",
        name,
        "--label",
        "isomux.split-rig=1",
        "-e",
        `ISOMUX_RIG_CANARY=${CANARY}`,
        "-e",
        `ISOMUX_PUBLIC_URL=${ORIGIN}`,
        "-e",
        `ISOMUX_SETUP_KEY=${KEY}`,
        "-v",
        `${name}-data:/var/data`,
        TAG,
      ]).status,
    ).toBe(0);
    await office(name);
    await waitFor("Alice's runner", () => runnerPid(name, ALICE) !== "");
    expect(uidOf(name, ALICE)).toBe(aliceUid);
    expect(root(name, `passwd -S ${BOB}`).out.split(" ")[1]).toBe("L");
  });

  // Slice 2d-ii-a: the secret proxy ties each member OS user's uid to its
  // member, with the real peer lookup across real users, and the tie stays
  // after a disable (Bob, disabled above). Alice's share holds the CA
  // bundle her tools trust. The secret host does not resolve, so a swap the
  // proxy accepts ends in its 502, and a refused one is its 403.
  it("ties each member's OS user to their own secrets at the secret proxy, also after a disable", async () => {
    const HOSTNAME = "rig-secrets.invalid";
    const VALUES: Record<string, string> = {
      Alice: "rig-alice-value-FAKE0001",
      Bob: "rig-bob-value-FAKE0002",
    };
    for (const who of ["Alice", "Bob"]) {
      const made = api(name, cookie, "POST", `/api/users/${who}/secrets`, {
        name: "RIG_TOKEN",
        value: VALUES[who],
        hosts: [HOSTNAME],
        form: { kind: "authorization" },
      });
      expect([who, typeof made.secret]).toEqual([who, "object"]);
    }
    const bundle = `${MEMBERS}/share/${ALICE}/secrets/ca-bundle.pem`;
    await waitFor(
      "Alice's CA bundle and the proxy port",
      () =>
        root(name, `test -f ${bundle} && test -f ${STATE}/secrets/proxy.json`)
          .status === 0,
    );
    // The bundle: Alice reads it, it is the office's, and no key is in it.
    const officeBundle = root(name, `cat ${STATE}/secrets/ca-bundle.pem`).out;
    expect(officeBundle).toContain("-----BEGIN CERTIFICATE-----");
    expect(sh(name, ALICE, `cat ${bundle}`).out).toBe(officeBundle);
    expect(sh(name, ALICE, `grep -c 'PRIVATE KEY' ${bundle}`).out.trim()).toBe(
      "0",
    );
    // The password and the placeholders, from the office's own code and key.
    const script = `import { readFileSync } from "fs";
import { placeholderFor, proxyClientToken } from "/opt/isomux/server/secret-proxy/placeholders.ts";
const key = readFileSync("${STATE}/secrets/placeholder.key");
const ph = (userId, value) => placeholderFor(key, { kind: "user", userId }, "RIG_TOKEN", 1, value);
console.log(JSON.stringify({
  port: JSON.parse(readFileSync("${STATE}/secrets/proxy.json", "utf8")).port,
  password: proxyClientToken(key),
  alice: ph(${JSON.stringify(alice)}, ${JSON.stringify(VALUES.Alice)}),
  bob: ph(${JSON.stringify(bob)}, ${JSON.stringify(VALUES.Bob)}),
}));`;
    const computed = run(
      "docker",
      [
        "exec",
        "-i",
        name,
        "bash",
        "-c",
        `cat > /tmp/rig-ph.ts && ${MEMBERS}/share/${ALICE}/runtime/current/bun /tmp/rig-ph.ts`,
      ],
      script,
    );
    const facts = JSON.parse(computed.out) as {
      port: number;
      password: string;
      alice: string;
      bob: string;
    };
    // The HTTP status of one request through the proxy, as `user`. Alice
    // trusts the proxy through her share's bundle; the others skip the
    // check, which is not under test for them.
    const status = (user: string, placeholder: string) =>
      sh(
        name,
        user,
        `curl -s -o /dev/null -w '%{http_code}' --max-time 20 --proxy 'http://isomux:${facts.password}@127.0.0.1:${facts.port}' ${user === ALICE ? `--cacert ${bundle}` : "-k"} -H 'Authorization: Bearer ${placeholder}' https://${HOSTNAME}/`,
      ).out.trim();
    expect(status(ALICE, facts.alice)).toBe("502");
    expect(status(ALICE, facts.bob)).toBe("403");
    // Bob was disabled: his uid keeps its tie, so it gets only his own.
    expect(status(BOB, facts.alice)).toBe("403");
    // The office's own uid is not tied: every placeholder swaps.
    expect(status(String(OFFICE_UID), facts.bob)).toBe("502");
    root(name, "rm -f /tmp/rig-ph.ts");
  });

  it("starts no member but still the office when users.json can be changed by others", async () => {
    root(name, `chmod 664 ${MEMBERS}/users.json`);
    expect(run("docker", ["restart", name]).status).toBe(0);
    await office(name);
    expect(root(name, `id -u ${ALICE}`).status).toBe(0); // passwd survives a restart
    expect(runnerPid(name, ALICE)).toBe("");
    const logs = run("docker", ["logs", name]);
    expect(logs.out + logs.err).toContain(
      "[member-users] no member user starts",
    );
    root(name, `chmod 644 ${MEMBERS}/users.json`);
  });
});

describe.skipIf(!ENABLED)("the command inside the container", () => {
  afterAll(stopAll);

  it("uses the container conf even when the host's update.conf is mounted", async () => {
    const name = `${PREFIX}-conf`;
    started.push(name);
    run("bash", [RIG, "stop", name]);
    const conf = run("mktemp", []).out.trim();
    await Bun.write(
      conf,
      "SERVICE_USER=isomux\nSTATE_ROOT=/var/lib/isomux\nSERVICE_KIND=system\nDEPLOYMENT_KIND=container\n",
    );
    try {
      expect(
        run("docker", [
          "run",
          "-d",
          "--name",
          name,
          "--label",
          "isomux.split-rig=1",
          "-e",
          `ISOMUX_PUBLIC_URL=${ORIGIN}`,
          "-e",
          `ISOMUX_SETUP_KEY=${KEY}`,
          "-v",
          `${name}-data:/var/data`,
          "-v",
          `${conf}:/etc/isomux/update.conf:ro`,
          TAG,
        ]).status,
      ).toBe(0);
      const cookie = await claim(name);
      member(name, cookie, "Dana");
      const r = command(name, "enable", "Dana");
      expect([r.status, r.err]).toEqual([0, ""]);
    } finally {
      run("rm", ["-f", conf]);
    }
  });
});
