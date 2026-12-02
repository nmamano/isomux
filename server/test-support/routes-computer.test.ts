// Computer use end to end: the real office routes, the real companion socket
// client and checks (companion/office.ts, companion/core.ts), and a fake Cua
// Driver at the bottom.
import { afterAll, afterEach, test, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
} from "./harness";
import { memberRequest, ownedAgent } from "./browser-extension-route-fixture";
import { getAgentTokenRaw, mintRunToken } from "../identity/tokens";
import { mintApiToken } from "../api-tokens";
import { getUserByName } from "../users";
import {
  connect,
  parsePairingKey,
  socketUrl,
  type OfficeConnection,
} from "../../companion/office";
import { createCore } from "../../companion/core";
import { GrantStore, appKey } from "../../companion/grants";
import {
  COMPANION_UPDATE_PATH,
  type ComputerCall,
} from "../../shared/computer-protocol";
import { companionBuild } from "../companion-build";
import { fakeDriver } from "../../companion/test-fixtures/driver";
import { charmap } from "../../companion/test-fixtures/apps";

let server: TestServer | undefined;
let companion: OfficeConnection | undefined;
const dir = mkdtempSync(join(tmpdir(), "routes-computer-"));
afterEach(async () => {
  companion?.close();
  companion = undefined;
  await server?.stop();
  server = undefined;
});

const WINDOW = 4242;

async function until<T>(get: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = get();
    if (v !== undefined) return v;
    await Bun.sleep(5);
  }
  throw new Error("timed out waiting for " + what);
}

test("pair a computer, an agent reads and clicks an allowed app, another member's agent cannot, unpair ends it", async () => {
  server = await startTestServer();
  const owner = await server.seedOwner();
  const other = await server.seedMember("Other");
  const mine = await ownedAgent(server, owner, "computer agent");
  const theirs = await ownedAgent(server, other, "other agent");

  // The companion side: a fake driver with one Character Map window, and the
  // member already chose Always allow for it.
  const driver = fakeDriver(
    new Map([
      [
        WINDOW,
        {
          pid: 77,
          title: "Character Map",
          rows: ['[0] Button "Select" [actions=[invoke]]'],
        },
      ],
    ]),
  );
  const grants = new GrantStore(join(dir, "grants.json"));
  grants.allowAlways(appKey(charmap));
  const core = createCore({
    driver,
    resolveWindow: (id) =>
      Promise.resolve(id === WINDOW ? { pid: 77, identity: charmap } : null),
    prompt: () => Promise.resolve("deny"),
    grants,
    log: () => {},
    ownProcess: () => false,
  });
  const calls: ComputerCall[] = [];
  const pairing = await (
    await memberRequest(server, owner, "POST", "/api/me/computer/pair", {})
  ).json();
  const key = parsePairingKey(String(pairing.key))!;
  expect(key).toBeDefined();
  const url = socketUrl(key.origin)!;
  let credential: string | undefined;
  let refused = false;
  companion = connect(
    url,
    { code: key.code },
    (call) => {
      calls.push(call);
      return core.handleCall(call);
    },
    { companion: "test", os: "linux", computerName: "Mom laptop" },
    {
      paired: (c) => (credential = c),
      refused: () => (refused = true),
      reconnectMs: 50,
    },
  );
  await until(() => credential, "paired");
  for (let i = 0; i < 200; i++) {
    const s = await (
      await memberRequest(server, owner, "GET", "/api/me/computer")
    ).json();
    if (s.computers?.[0]?.online) break;
    await Bun.sleep(10);
  }
  const listed = await (
    await memberRequest(server, owner, "GET", "/api/me/computer")
  ).json();
  expect(listed.computers).toMatchObject([
    { name: "Mom laptop", online: true },
  ]);
  // A member's view of another member's computers is empty.
  expect(
    (
      await (
        await memberRequest(server, other, "GET", "/api/me/computer")
      ).json()
    ).computers,
  ).toHaveLength(0);

  // Task b9cbda78: the companion's update download goes through the front
  // door with no session, its credential the only gate. With the build the
  // office serves it is a 304 (no cross-compile in this test).
  const update = (bearer: string | undefined) =>
    server!.http(`${COMPANION_UPDATE_PATH}?target=windows-x64`, {
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        "If-None-Match": `"${companionBuild()}"`,
      },
    });
  expect((await update(credential)).status).toBe(304);
  expect((await update(undefined)).status).toBe(401);

  const agentCall = (agentId: string, body: unknown) =>
    server!.http(`/api/agents/${agentId}/computer`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAgentTokenRaw(agentId)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const stateRes = await agentCall(mine.id, {
    action: "state",
    window: WINDOW,
    screenshot: true,
  });
  expect(stateRes.status).toBe(200);
  const stateText = await stateRes.text();
  const state = JSON.parse(stateText);
  expect(state.tree).toContain("Select");
  // The screenshot is a file the agent opens, never base64 in the answer.
  expect(stateText).not.toContain("iVBORw0KGgo");
  expect(typeof state.path).toBe("string");
  expect(existsSync(state.path)).toBe(true);
  expect(readFileSync(state.path).subarray(0, 4).toString("hex")).toBe(
    "89504e47",
  );

  const click = await agentCall(mine.id, {
    action: "click",
    window: WINDOW,
    element: `${state.snapshot}:0`,
  });
  expect(click.status).toBe(200);
  expect(driver.inputCalls().map((c) => c.name)).toEqual(["click"]);

  // The other member's agent never reaches this computer.
  const before = calls.length;
  const denied = await agentCall(theirs.id, { action: "apps" });
  expect(denied.status).toBeGreaterThanOrEqual(400);
  expect(calls.length).toBe(before);
  // Nor does an agent through another agent's route.
  const cross = await server.http(`/api/agents/${mine.id}/computer`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getAgentTokenRaw(theirs.id)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "apps" }),
  });
  expect(cross.status).toBeGreaterThanOrEqual(400);
  expect(calls.length).toBe(before);

  // Unpair: the companion is told to stop and does not come back.
  const id = listed.computers[0].id as string;
  expect(
    (
      await memberRequest(
        server,
        owner,
        "DELETE",
        `/api/me/computer/computers/${id}`,
      )
    ).status,
  ).toBeLessThan(300);
  expect(await companion.done).toBe("refused");
  expect(refused).toBe(true);
  expect((await update(credential)).status).toBe(401);
  const after = await agentCall(mine.id, { action: "apps" });
  expect(after.status).toBeGreaterThanOrEqual(400);
});

// Task 1901f7af: anything a member does for their computers, their agent
// does for them - download the companion, make a pairing key, list and unpair.
// It reaches only its manager's computers; a run and an API token reach none.
test("an agent downloads the companion and pairs, lists and unpairs its manager's computers; nobody else's agent, run or API token does", async () => {
  server = await startTestServer();
  const owner = await server.seedOwner();
  const other = await server.seedMember("Other");
  const ownerId = getUserByName(owner.username)!.id;
  const mine = await ownedAgent(server, owner, "computer agent");
  const theirs = await ownedAgent(server, other, "other agent");
  const bearer = (raw: string) => (method: string, path: string) =>
    server!.http(path, {
      method,
      headers: {
        Authorization: `Bearer ${raw}`,
        "Content-Type": "application/json",
      },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
  const asMine = bearer(getAgentTokenRaw(mine.id)!);
  const asTheirs = bearer(getAgentTokenRaw(theirs.id)!);

  // Both companion builds are already in the office's cache, so a download
  // serves them and never cross-compiles.
  const built = (target: string, file: string, bytes: string) => {
    const at = join(server!.stateRoot, "companion", target, companionBuild());
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, file), bytes);
  };
  built("windows-x64", "isomux-companion.exe", "MZ windows companion");
  built("darwin-arm64", "isomux-companion", "mac companion");
  const exe = await asMine("GET", "/api/me/computer/companion.exe");
  expect(exe.status).toBe(200);
  expect(await exe.text()).toBe("MZ windows companion");
  const mac = await asMine("GET", "/api/me/computer/companion-mac.zip");
  expect(mac.status).toBe(200);
  expect([...new Uint8Array(await mac.arrayBuffer()).slice(0, 4)]).toEqual([
    80, 75, 3, 4,
  ]);

  // The agent's key pairs a companion on its manager's record.
  const pairing = await asMine("POST", "/api/me/computer/pair");
  expect(pairing.status).toBe(200);
  const key = parsePairingKey(String((await pairing.json()).key))!;
  expect(key).toBeDefined();
  let credential: string | undefined;
  companion = connect(
    socketUrl(key.origin)!,
    { code: key.code },
    // No agent uses this computer here.
    () => Promise.reject(new Error("no call expected")),
    { companion: "test", os: "windows", computerName: "Mom laptop" },
    { paired: (c) => (credential = c), refused: () => {}, reconnectMs: 50 },
  );
  await until(() => credential, "paired");
  const names = async (res: Response) => {
    expect(res.status).toBe(200);
    return ((await res.json()).computers as { name: string }[]).map(
      (c) => c.name,
    );
  };
  expect(
    await names(await memberRequest(server, owner, "GET", "/api/me/computer")),
  ).toEqual(["Mom laptop"]);
  const listed = await asMine("GET", "/api/me/computer");
  expect(listed.status).toBe(200);
  const computers = (await listed.json()).computers as {
    id: string;
    name: string;
  }[];
  expect(computers.map((c) => c.name)).toEqual(["Mom laptop"]);
  const id = computers[0].id;

  // Another member's agent sees only its own manager's (none), and cannot
  // unpair this one: the same 404 as an unknown id.
  expect(await names(await asTheirs("GET", "/api/me/computer"))).toEqual([]);
  const foreign = await asTheirs("DELETE", `/api/me/computer/computers/${id}`);
  const unknown = await asMine("DELETE", "/api/me/computer/computers/unknown");
  expect([foreign.status, unknown.status]).toEqual([404, 404]);
  expect(await foreign.json()).toEqual(await unknown.json());
  expect(
    await names(await memberRequest(server, owner, "GET", "/api/me/computer")),
  ).toEqual(["Mom laptop"]);

  // A cron run and an API token of the same member stay out of every route.
  const asRun = bearer(mintRunToken("job-1", "run-1", ownerId));
  const asApi = bearer(
    (await mintApiToken({ userId: ownerId, name: "t", expiresInDays: null }))
      .token,
  );
  for (const call of [asRun, asApi])
    for (const [method, path] of [
      ["GET", "/api/me/computer/companion.exe"],
      ["GET", "/api/me/computer/companion-mac.zip"],
      ["GET", "/api/me/computer"],
      ["POST", "/api/me/computer/pair"],
      ["DELETE", `/api/me/computer/computers/${id}`],
    ] as const)
      expect(`${method} ${path} ${(await call(method, path)).status}`).toBe(
        `${method} ${path} 403`,
      );

  // The agent unpairs it: the companion is told to stop.
  expect(
    (await asMine("DELETE", `/api/me/computer/computers/${id}`)).status,
  ).toBe(204);
  expect(await companion.done).toBe("refused");
  expect(
    await names(await memberRequest(server, owner, "GET", "/api/me/computer")),
  ).toEqual([]);

  // The audit log names the agent as the one who paired and unpaired, on its
  // manager's record (and the computer it unpaired).
  const audit = await memberRequest(server, owner, "GET", "/api/audit-log");
  expect(audit.status).toBe(200);
  const rows = (
    (await audit.json()) as {
      items: {
        operation: string;
        actor: { kind: string; id: string };
        targets: string[];
      }[];
    }
  ).items.filter((row) => row.operation.startsWith("computer."));
  expect(
    rows
      .map((row) => ({
        operation: row.operation,
        actor: { kind: row.actor.kind, id: row.actor.id },
        targets: [...row.targets].sort(),
      }))
      .sort((a, b) => a.operation.localeCompare(b.operation)),
  ).toEqual([
    {
      operation: "computer.pair",
      actor: { kind: "agent", id: mine.id },
      targets: [ownerId],
    },
    {
      operation: "computer.revokeOne",
      actor: { kind: "agent", id: mine.id },
      targets: [id, ownerId].sort(),
    },
  ]);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A companion with an allowed Character Map window, paired to `member`.
async function pairedCompanion(s: TestServer, member: SeededIdentity) {
  const driver = fakeDriver(
    new Map([
      [
        WINDOW,
        {
          pid: 77,
          title: "Character Map",
          rows: ['[0] Button "Select" [actions=[invoke]]'],
        },
      ],
    ]),
  );
  const grants = new GrantStore(join(dir, `grants-${member.username}.json`));
  grants.allowAlways(appKey(charmap));
  const core = createCore({
    driver,
    resolveWindow: (id) =>
      Promise.resolve(id === WINDOW ? { pid: 77, identity: charmap } : null),
    prompt: () => Promise.resolve("deny"),
    grants,
    log: () => {},
    ownProcess: () => false,
  });
  const calls: ComputerCall[] = [];
  const pairing = await (
    await memberRequest(s, member, "POST", "/api/me/computer/pair", {})
  ).json();
  const key = parsePairingKey(String(pairing.key))!;
  let credential: string | undefined;
  companion = connect(
    socketUrl(key.origin)!,
    { code: key.code },
    (call) => {
      calls.push(call);
      return core.handleCall(call);
    },
    { companion: "test", os: "linux", computerName: "Laptop" },
    { paired: (c) => (credential = c), reconnectMs: 50 },
  );
  await until(() => credential, "paired");
  for (let i = 0; i < 200; i++) {
    const st = await (
      await memberRequest(s, member, "GET", "/api/me/computer")
    ).json();
    if (st.computers?.[0]?.online) break;
    await Bun.sleep(10);
  }
  return { calls, driver };
}

test("the browser's rule: an agent's manager must still reach the agent's room", async () => {
  server = await startTestServer();
  const owner = await server.seedOwner();
  const other = await server.seedMember("Other");
  const room = server.agentManager.getOrdinaryRooms()[0].id;
  const access = (allowedRooms: string[]) =>
    memberRequest(
      server!,
      owner,
      "PUT",
      `/api/users/${other.username}/access`,
      { allowedRooms },
    );
  expect((await access([room])).status).toBe(200);
  const agent = await ownedAgent(server, other, "other agent");
  const { calls } = await pairedCompanion(server, other);
  const apps = () =>
    server!.http(`/api/agents/${agent.id}/computer`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAgentTokenRaw(agent.id)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "apps" }),
    });
  expect((await apps()).status).toBe(200);
  expect(calls).toHaveLength(1);
  // The member loses the agent's room: the agent no longer reaches their computer.
  expect((await access([])).status).toBe(200);
  expect((await apps()).status).toBeGreaterThanOrEqual(400);
  expect(calls).toHaveLength(1);
});
