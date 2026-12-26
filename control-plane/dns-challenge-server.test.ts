// The HTTP end that lego's httpreq provider talks to: who may call it, what
// reaches the hook, and that it ends with no hook call left running.
import { afterEach, expect, test } from "bun:test";
import {
  startChallengeServer,
  type ChallengeHook,
  type ChallengeServer,
} from "./dns-challenge-server.ts";

const FQDN = "_acme-challenge.office.example.";
let server: ChallengeServer | undefined;
afterEach(async () => {
  await server?.stop();
  server = undefined;
});

/** As lego's httpreq provider posts it. */
function post(
  s: ChallengeServer,
  path: string,
  body: unknown,
  auth: string | null = `Basic ${btoa(`${s.username}:${s.password}`)}`,
): Promise<Response> {
  return fetch(`${s.url.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(auth === null ? {} : { Authorization: auth }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("each verb reaches the hook with lego's exact name and value", async () => {
  const calls: Parameters<ChallengeHook>[] = [];
  server = startChallengeServer(async (...call) => {
    calls.push(call);
  });
  expect(new URL(server.url).hostname).toBe("127.0.0.1");
  // Two values on one name: the office's name and its wildcard.
  for (const [path, value] of [
    ["/present", "value-A_1"],
    ["/present", "value-B_2"],
    ["/cleanup", "value-A_1"],
    ["/cleanup", "value-B_2"],
  ])
    expect((await post(server, path, { fqdn: FQDN, value })).ok).toBe(true);
  expect(calls).toEqual([
    ["present", FQDN, "value-A_1"],
    ["present", FQDN, "value-B_2"],
    ["cleanup", FQDN, "value-A_1"],
    ["cleanup", FQDN, "value-B_2"],
  ]);
});

test("a caller without this run's password, another path and a bad body never reach the hook", async () => {
  let calls = 0;
  const hook: ChallengeHook = async () => {
    calls++;
  };
  const s = (server = startChallengeServer(hook));
  const other = startChallengeServer(hook);
  await other.stop();
  expect(other.password).not.toBe(s.password);
  const good = { fqdn: FQDN, value: "v" };
  const basic = (user: string, password: string) =>
    `Basic ${btoa(`${user}:${password}`)}`;

  const refused: [string, number, Promise<Response>][] = [
    ["no header", 401, post(s, "/present", good, null)],
    [
      "another run's password",
      401,
      post(s, "/present", good, basic(s.username, other.password)),
    ],
    ["no password", 401, post(s, "/cleanup", good, basic(s.username, ""))],
    ["another path", 404, post(s, "/other", good)],
    ["not JSON", 400, post(s, "/present", "{")],
    ["null", 400, post(s, "/present", "null")],
    ["no value", 400, post(s, "/present", { fqdn: FQDN })],
    ["an empty name", 400, post(s, "/present", { fqdn: "", value: "v" })],
    ["a number", 400, post(s, "/cleanup", { fqdn: FQDN, value: 7 })],
  ];
  for (const [label, status, answer] of refused)
    expect([label, (await answer).status]).toEqual([label, status]);
  expect(calls).toBe(0);
  // The same server does take the right call.
  expect((await post(s, "/present", good)).ok).toBe(true);
  expect(calls).toBe(1);
});

test("a hook that fails gives 500 with its cause, without the known secrets", async () => {
  const secret = "plain-lowercase-secret";
  server = startChallengeServer(async () => {
    throw new Error(`Cloudflare DNS returned HTTP 403 for ${secret}`);
  }, [secret]);
  const answer = await post(server, "/present", { fqdn: FQDN, value: "v" });
  expect(answer.status).toBe(500);
  const body = await answer.text();
  expect(body).toContain("Cloudflare DNS returned HTTP 403");
  expect(body).not.toContain(secret);
  // The message only: a stack names our files in the operator's one line.
  expect(body).not.toContain(".ts:");
});

test("stop waits for the hook call in flight, starts no new one, and then the port refuses", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  const s = startChallengeServer(async (_verb, _fqdn, value) => {
    order.push(`hook began ${value}`);
    entered.resolve();
    await release.promise;
    order.push(`hook ended ${value}`);
  });
  // lego may be gone by now, so its side may fail.
  const call = post(s, "/present", { fqdn: FQDN, value: "v" }).catch(
    () => undefined,
  );
  await entered.promise;
  const stopped = s.stop().then(() => order.push("stopped"));
  // A call that comes while stop waits: nobody would wait for its hook.
  const late = post(s, "/cleanup", { fqdn: FQDN, value: "late" }).then(
    (answer) => answer.ok,
    () => false,
  );
  // Time for a stop that does not wait, and for the late call to arrive.
  await Bun.sleep(50);
  expect(order).toEqual(["hook began v"]);
  release.resolve();
  await stopped;
  expect(order).toEqual(["hook began v", "hook ended v", "stopped"]);
  expect(await late).toBe(false);
  await call;
  const after = await post(s, "/present", { fqdn: FQDN, value: "v" }).then(
    () => "answered",
    () => "refused",
  );
  expect(after).toBe("refused");
});
