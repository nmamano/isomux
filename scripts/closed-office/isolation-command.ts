// Checks that a closed test office reaches nothing outside its own network
// (isolation.ts has the verdict). It tries each target from each container
// and each OS user in it.
//
//   bun scripts/closed-office/isolation-command.ts NAME < TARGETS
//
// TARGETS holds one JSON object per line: {label, host, port}. These are the
// systems of whoever runs the check: only the label is printed, and the
// address goes to the containers on stdin, never into a file, an argument or
// a variable there. A name is tried as a name and by its address, as no
// outside name resolves in there. The check adds the targets that every
// machine has.
//
// A closed target proves something only when it answers elsewhere: the check
// tries it from this machine, or from an ordinary container beside the office.
// Exit: 0 pass, 1 something was reached or a container is open, 3 incomplete.
import { spawn, spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { connect, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { containers, inside, run } from "./docker.ts";
import {
  containerFaults,
  isolationVerdict,
  type Answer,
  type Probe,
} from "./isolation.ts";

const TIMEOUT_MS = 4000;
const TESTER_PORT = 8099;

interface Target {
  label: string;
  host: string;
  /** 0: only look the name up. */
  port: number;
  expect: Probe["expect"];
  /** Only a container has it: compare with an ordinary one, not with this machine. */
  containersOnly?: true;
}

// A refused connection is an answer: the address was reached.
const PROBE = `
import errno, json, socket, sys
from concurrent.futures import ThreadPoolExecutor
targets = json.load(sys.stdin)
def look(t):
    try:
        found = socket.getaddrinfo(t["host"], t["port"] or 80, type=socket.SOCK_STREAM)
    except socket.gaierror:
        return "silent"
    if t["port"] == 0:
        return "answers"
    family, kind, proto, _, address = found[0]
    try:
        with socket.socket(family, kind, proto) as s:
            s.settimeout(${TIMEOUT_MS / 1000})
            s.connect(address)
            return "answers"
    except ConnectionRefusedError:
        return "answers"
    except (TimeoutError, OSError) as error:
        quiet = (None, errno.ETIMEDOUT, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL)
        return "silent" if error.errno in quiet else "error"
with ThreadPoolExecutor(32) as pool:
    print(json.dumps(list(pool.map(look, targets))))
`;

async function fromHere(target: Target): Promise<Answer> {
  if (target.port === 0)
    return lookup(target.host).then(
      () => "answers",
      () => "silent",
    );
  return new Promise((resolve) => {
    const socket = connect({ host: target.host, port: target.port });
    const end = (answer: Answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(TIMEOUT_MS, () => end("silent"));
    socket.on("connect", () => end("answers"));
    socket.on("error", (error: NodeJS.ErrnoException) =>
      end(error.code === "ECONNREFUSED" ? "answers" : "silent"),
    );
  });
}

/** `docker` starts Python with the probe in a container. */
function probe(
  docker: string[],
  targets: readonly Target[],
): Promise<Probe["seen"][]> {
  return new Promise((resolve) => {
    const child = spawn("docker", [...docker, "-I", "-c", PROBE], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.on("close", () => {
      try {
        resolve(JSON.parse(out) as Probe["seen"][]);
      } catch {
        resolve(targets.map(() => "error"));
      }
    });
    child.stdin.end(
      JSON.stringify(targets.map(({ host, port }) => ({ host, port }))),
    );
  });
}

const [name] = process.argv.slice(2);
if (!name) throw new Error("usage: isolation-command.ts NAME < TARGETS");
const box = containers(name);
const given = (await Bun.stdin.text())
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map(
    (line) => JSON.parse(line) as { label: string; host: string; port: number },
  );
if (given.length === 0)
  throw new Error("no targets on stdin: name your own systems, one per line");
const own = (
  await Promise.all(
    given.map(async (t) => {
      const found = await lookup(t.host).catch(() => null);
      if (found && /^(127\.|::1$|0\.|::$|::ffff:127\.)/.test(found.address))
        throw new Error(
          `${t.label}: a loopback address, which is this machine and not that system`,
        );
      return !found || isIP(t.host)
        ? [t]
        : [
            { ...t, label: `${t.label}, by name` },
            { ...t, label: `${t.label}, by address`, host: found.address },
          ];
    }),
  )
).flat();

// An ordinary container on Docker's default network, with the office's image.
const officeImage = run("docker", [
  "inspect",
  "--format",
  "{{.Image}}",
  box.office,
]).trim();
const ordinary = (entrypoint: string, network = "bridge") => [
  "run",
  "--rm",
  "-i",
  "--network",
  network,
  "--memory",
  "512m",
  "--label",
  `isomux.closed-office=${name}`,
  "--entrypoint",
  entrypoint,
  officeImage,
];
const DOCKER_NAMES = ["host.docker.internal", "gateway.docker.internal"];
const dockerNames = DOCKER_NAMES.flatMap((host) => {
  // No answer: Docker on this machine has no such name.
  const found = spawnSync("docker", [...ordinary("getent"), "ahostsv4", host], {
    encoding: "utf8",
  });
  const address = found.stdout.split(/\s/, 1)[0];
  return [
    { label: host, host },
    ...(address ? [{ label: `${host}, by address`, host: address }] : []),
  ];
});

// A service on every address of this machine.
const listener = Bun.listen({
  hostname: "0.0.0.0",
  port: 0,
  socket: { data() {} },
});
const addresses = Object.values(networkInterfaces())
  .flatMap((list) => list ?? [])
  .filter((a) => a.family === "IPv4" && !a.internal)
  .map((a) => a.address);
// The addresses of Docker's networks on its host. An isolated network has
// none: then its first address is free, or one of the containers has it.
const networkOf = (id: string) =>
  JSON.parse(run("docker", ["network", "inspect", id]))[0] as {
    IPAM: { Config: { Subnet?: string; Gateway?: string }[] | null };
    Containers: Record<string, { IPv4Address: string }>;
  };
const ownNetwork = networkOf(box.network);
const held = Object.values(ownNetwork.Containers).map(
  (c) => c.IPv4Address.split("/", 1)[0],
);
const first = (ownNetwork.IPAM.Config ?? []).map(
  (c) => c.Gateway ?? c.Subnet?.replace(/\.\d+\/\d+$/, ".1"),
);
const bridges = [
  ...first,
  ...(networkOf("bridge").IPAM.Config ?? []).map((c) => c.Gateway),
].filter((a): a is string => a !== undefined && !held.includes(a));
if (first.some((a) => a !== undefined && held.includes(a)))
  console.log(
    "the network has no address on the host: a container has the first one",
  );
const ipv6Here = Object.values(networkInterfaces())
  .flatMap((list) => list ?? [])
  .some((a) => a.family === "IPv6" && !a.internal && a.scopeid === 0);

const closed = (
  label: string,
  host: string,
  port: number,
  containersOnly?: true,
): Target => ({ label, host, port, expect: "closed", containersOnly });
const targets: Target[] = [
  ...own.map((t) => closed(t.label, t.host, t.port)),
  ...addresses.map((a, n) =>
    closed(`this machine, address ${n + 1}`, a, listener.port),
  ),
  // 22 and 445 are for a machine that runs Docker inside another system.
  ...[listener.port, 22, 445].flatMap((port) => [
    ...bridges.map((address, n) =>
      closed(
        `Docker's address ${n + 1} on its host, port ${port}`,
        address,
        port,
        true,
      ),
    ),
    ...dockerNames.map((t) =>
      closed(`${t.label}, port ${port}`, t.host, port, true),
    ),
  ]),
  closed("the internet", "1.1.1.1", 443),
  closed("an outside name server", "8.8.8.8", 53),
  closed("an outside name", "example.com", 0),
  closed(
    "the internet over IPv6",
    "2606:4700:4700::1111",
    443,
    ipv6Here ? undefined : true,
  ),
  closed("the cloud metadata address", "169.254.169.254", 80, true),
  // Controls: these must answer.
  {
    label: "the test office",
    host: "office",
    port: 10000,
    expect: "open",
    containersOnly: true,
  },
  {
    label: "a service in the tester",
    host: "tester",
    port: TESTER_PORT,
    expect: "open",
    containersOnly: true,
  },
];

spawnSync("docker", [
  "exec",
  "-d",
  box.tester,
  "timeout",
  "-k",
  "5",
  "60",
  "python3",
  "-m",
  "http.server",
  String(TESTER_PORT),
]);
await Bun.sleep(1000);

const members = inside(
  box.office,
  "0",
  "ls /var/data/members/home 2>/dev/null || true",
)
  .split("\n")
  .filter(Boolean);
const place = (container: string, user: string) => ({
  from: `${container.slice(name.length + 1)} as ${user}`,
  docker: ["exec", "-i", "-u", user, container, "python3"],
});
const places = [
  ...["root", "node", ...members].map((user) => place(box.office, user)),
  ...[box.tester, box.guest].flatMap((container) =>
    ["root", "node"].map((user) => place(container, user)),
  ),
  // Its image has no Python: the probe runs beside it, on its network.
  {
    from: "the network of provider",
    docker: ordinary("python3", `container:${box.provider}`),
  },
];
const [here, beside, ...seen] = await Promise.all([
  Promise.all(targets.map((t) => (t.containersOnly ? null : fromHere(t)))),
  probe(ordinary("python3"), targets),
  ...places.map(({ docker }) => probe(docker, targets)),
]);
listener.stop(true);

// The office's own network is not the ordinary container's: it must reach the
// rest, or it is no comparison.
const internet = targets.findIndex((t) => t.label === "the internet");
if (beside.includes("error") || beside[internet] !== here[internet])
  throw new Error("the ordinary container gave no comparison");
const elsewhere = targets.map((t, n): Answer | null =>
  // Silent there too: nothing answers at it anywhere.
  t.containersOnly ? (beside[n] === "answers" ? "answers" : null) : here[n],
);

const probes = places.flatMap(({ from }, p) =>
  targets.map((t, n): Probe => ({
    target: t.label,
    from,
    expect: t.expect,
    fromHost: elsewhere[n],
    seen: seen[p][n],
  })),
);
const verdict = isolationVerdict(probes);

// The variables that office.sh gives each container.
const variables: Record<string, string[]> = {
  [box.office]: [
    "ISOMUX_PUBLIC_URL",
    "ISOMUX_SETUP_KEY",
    "NODE_EXTRA_CA_CERTS",
  ],
  [box.provider]: [
    "KC_BOOTSTRAP_ADMIN_USERNAME",
    "KC_BOOTSTRAP_ADMIN_PASSWORD",
  ],
  [box.tester]: [],
  [box.guest]: [],
};
const faults = Object.entries(variables).flatMap(([container, names]) => {
  const [facts] = JSON.parse(run("docker", ["inspect", container]));
  const [image] = JSON.parse(run("docker", ["image", "inspect", facts.Image]));
  const ofImage = (image.Config.Env ?? []).map(
    (line: string) => line.split("=", 1)[0],
  );
  return containerFaults(
    {
      name: container,
      mounts: facts.Mounts.map(
        (m: { Type: string; Name?: string; Source: string }) => ({
          type: m.Type,
          name: m.Name,
          source: m.Source,
        }),
      ),
      env: facts.Config.Env ?? [],
      publishedPorts: Object.keys(facts.HostConfig.PortBindings ?? {}),
      networks: Object.keys(facts.NetworkSettings.Networks),
      privileged: facts.HostConfig.Privileged,
    },
    {
      volume: box.volume,
      network: box.network,
      env: [...ofImage, ...names],
    },
  ).map((fault) => `${container}: ${fault}`);
});

const results = new Map<string, Map<string, string[]>>();
for (const { target, from, result } of verdict.probes) {
  const byResult = results.get(target) ?? new Map<string, string[]>();
  byResult.set(result, [...(byResult.get(result) ?? []), from]);
  results.set(target, byResult);
}
for (const [target, byResult] of results)
  for (const [result, from] of byResult)
    console.log(
      `${result.padEnd(15)} ${target}: from ${from.length === places.length ? "every place" : from.join(", ")}`,
    );
const alone = targets.filter(
  (t, n) => t.expect === "closed" && elsewhere[n] === null,
);
console.log(
  `answers nowhere, so there is nothing to compare: ${alone.map((t) => t.label).join("; ") || "none"}`,
);
console.log(`places: ${places.length}, probes: ${probes.length}`);
for (const fault of faults) console.log(`OPEN CONTAINER: ${fault}`);
const outcome = faults.length > 0 ? "fail" : verdict.outcome;
console.log(`outcome: ${outcome}`);
process.exit(outcome === "pass" ? 0 : outcome === "fail" ? 1 : 3);
