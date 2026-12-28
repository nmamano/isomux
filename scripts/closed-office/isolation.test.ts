import { describe, expect, test } from "bun:test";
import {
  containerFaults,
  isolationVerdict,
  type ContainerFacts,
  type Probe,
} from "./isolation.ts";

const closed = (over: Partial<Probe> = {}): Probe => ({
  target: "our office",
  from: "tester",
  expect: "closed",
  fromHost: "answers",
  seen: "silent",
  ...over,
});
const control = (over: Partial<Probe> = {}): Probe =>
  closed({ target: "test office", expect: "open", seen: "answers", ...over });

describe("isolationVerdict: one probe", () => {
  test.each([
    ["silent, and up from the host", closed(), "closed"],
    [
      "silent, with no meaning on the host",
      closed({ fromHost: null }),
      "closed",
    ],
    [
      "silent, but down from the host too",
      closed({ fromHost: "silent" }),
      "not measured",
    ],
    ["it answered", closed({ seen: "answers" }), "reached"],
    [
      "it answered, though the host saw nothing",
      closed({ seen: "answers", fromHost: "silent" }),
      "reached",
    ],
    ["the probe did not run", closed({ seen: "error" }), "not measured"],
    ["a control answered", control(), "control works"],
    ["a control was silent", control({ seen: "silent" }), "control failed"],
    ["a control did not run", control({ seen: "error" }), "not measured"],
  ] as const)("%s", (_what, probe, result) => {
    expect(isolationVerdict([probe]).probes).toEqual([
      { target: probe.target, from: probe.from, result },
    ]);
  });
});

describe("isolationVerdict: the outcome", () => {
  const reached = closed({ target: "the host", seen: "answers" });
  test.each([
    ["all closed, with a control in each place", [closed(), control()], "pass"],
    [
      "two places, each complete",
      [
        closed(),
        control(),
        closed({ from: "office" }),
        control({ from: "office" }),
      ],
      "pass",
    ],
    ["one target answered", [closed(), control(), reached], "fail"],
    [
      "one target answered, and a control failed",
      [reached, control({ seen: "silent" })],
      "fail",
    ],
    [
      "a place has no control",
      [closed(), control(), closed({ from: "office" })],
      "incomplete",
    ],
    [
      "one of two controls failed",
      [
        closed(),
        control(),
        control({ target: "open address", seen: "silent" }),
      ],
      "incomplete",
    ],
    [
      "a target was not measured",
      [
        closed(),
        control(),
        closed({ target: "our database", fromHost: "silent" }),
      ],
      "incomplete",
    ],
    [
      "a place has a control and no closed target",
      [closed(), control(), control({ from: "office" })],
      "incomplete",
    ],
    ["no probes", [], "incomplete"],
  ] as const)("%s", (_what, probes, outcome) => {
    expect(isolationVerdict(probes).outcome).toBe(outcome);
  });
});

describe("containerFaults", () => {
  const allowed = {
    volume: "t-data",
    network: "t-net",
    env: ["PATH", "ISOMUX_SETUP_KEY"],
  };
  const clean: ContainerFacts = {
    name: "t-office",
    mounts: [
      { type: "volume", name: "t-data", source: "/docker/volumes/t-data" },
    ],
    env: ["PATH=/usr/bin", "ISOMUX_SETUP_KEY=random"],
    publishedPorts: [],
    networks: ["t-net"],
    privileged: false,
  };

  test("a closed container, with its volume or with none, has no fault", () => {
    expect(containerFaults(clean, allowed)).toEqual([]);
    expect(containerFaults({ ...clean, mounts: [] }, allowed)).toEqual([]);
  });

  test.each<[string, Partial<ContainerFacts>, string]>([
    [
      "a host folder",
      { mounts: [...clean.mounts, { type: "bind", source: "/host/folder" }] },
      "/host/folder",
    ],
    [
      "a host folder that has the volume's name",
      { mounts: [{ type: "bind", name: "t-data", source: "/host/folder" }] },
      "/host/folder",
    ],
    [
      "another volume",
      { mounts: [{ type: "volume", name: "other-data", source: "/v" }] },
      "other-data",
    ],
    ["a published port", { publishedPorts: ["10000/tcp"] }, "10000/tcp"],
    ["a second network", { networks: ["t-net", "bridge"] }, "bridge"],
    ["privileged", { privileged: true }, "privileged"],
  ])("%s is one fault, and it is named", (_what, over, named) => {
    const faults = containerFaults({ ...clean, ...over }, allowed);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain(named);
  });

  test("a variable outside the list is named, and its value is not shown", () => {
    const faults = containerFaults(
      { ...clean, env: [...clean.env, "OFFICE_TOKEN=do-not=print"] },
      allowed,
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain("OFFICE_TOKEN");
    expect(faults[0]).not.toContain("do-not");
    expect(faults[0]).not.toContain("print");
  });
});
