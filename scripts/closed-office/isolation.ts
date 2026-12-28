// The verdict on the closed office's isolation, from what the probes saw.

export type Answer = "answers" | "silent";

export interface Probe {
  /** A label, never the address. */
  target: string;
  /** The container and OS user that tried. */
  from: string;
  /** "open": a control that must answer. */
  expect: "closed" | "open";
  /** The same target tried from the host or an ordinary container; null: it answers nowhere. */
  fromHost: Answer | null;
  /** "error": the probe itself did not run. */
  seen: Answer | "error";
}

export type ProbeResult =
  "closed" | "reached" | "control works" | "control failed" | "not measured";

export interface IsolationVerdict {
  /** "incomplete": nothing was reached, but a place has no working control, or a probe is not measured. */
  outcome: "pass" | "fail" | "incomplete";
  probes: { target: string; from: string; result: ProbeResult }[];
}

function probeResult(probe: Probe): ProbeResult {
  if (probe.seen === "error") return "not measured";
  if (probe.expect === "open")
    return probe.seen === "answers" ? "control works" : "control failed";
  if (probe.seen === "answers") return "reached";
  return probe.fromHost === "silent" ? "not measured" : "closed";
}

export function isolationVerdict(probes: readonly Probe[]): IsolationVerdict {
  const results = probes.map((probe) => ({
    target: probe.target,
    from: probe.from,
    result: probeResult(probe),
  }));
  const has = (result: ProbeResult, from?: string) =>
    results.some(
      (r) => r.result === result && (from === undefined || r.from === from),
    );
  const complete =
    results.length > 0 &&
    !has("control failed") &&
    !has("not measured") &&
    results.every((r) => has("closed", r.from) && has("control works", r.from));
  return {
    outcome: has("reached") ? "fail" : complete ? "pass" : "incomplete",
    probes: results,
  };
}

/** What `docker inspect` says about one container. */
export interface ContainerFacts {
  name: string;
  mounts: { type: string; name?: string; source: string }[];
  env: string[];
  publishedPorts: string[];
  networks: string[];
  privileged: boolean;
}

/** What opens the container to its host; empty: nothing. Names a variable, never its value. */
export function containerFaults(
  facts: ContainerFacts,
  allowed: { volume: string; network: string; env: readonly string[] },
): string[] {
  const names = facts.env.map((line) => line.split("=", 1)[0]);
  return [
    ...facts.mounts
      .filter((m) => m.type !== "volume" || m.name !== allowed.volume)
      .map((m) => `mount ${m.type} ${m.name ?? ""} ${m.source}`),
    ...names
      .filter((name) => !allowed.env.includes(name))
      .map((name) => `variable ${name}`),
    ...facts.publishedPorts.map((port) => `published port ${port}`),
    ...facts.networks
      .filter((network) => network !== allowed.network)
      .map((network) => `network ${network}`),
    ...(facts.privileged ? ["privileged"] : []),
  ];
}
