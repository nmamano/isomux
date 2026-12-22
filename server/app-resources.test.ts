// The memory and CPU an app may use (task 74638432): what this server has, and
// which stated values are refused. The route's use of the check is in
// test-support/routes-apps-limits.test.ts.

import { describe, expect, it } from "bun:test";
import {
  checkAppResources,
  defaultMemoryMb,
  serverResources,
  type ServerResourceReaders,
} from "./app-resources.ts";

const GIB = 1024 ** 3;

const readers = (
  cgroup: { memory?: string; cpu?: string } = {},
  totalMemoryBytes = 16 * GIB,
): ServerResourceReaders => ({
  totalMemoryBytes: () => totalMemoryBytes,
  cpuCount: () => 8,
  readCgroupRoot: (file) =>
    (file === "memory.max" ? cgroup.memory : cgroup.cpu) ?? null,
});

describe("what this server has", () => {
  const host = { memoryMb: 16384, cpus: 8 };
  const cases: [string, ServerResourceReaders, typeof host][] = [
    ["the host's totals with no container files", readers(), host],
    [
      "the host's totals in a container with no limit",
      readers({ memory: "max\n", cpu: "max 100000\n" }),
      host,
    ],
    [
      "the container's limits when they are lower",
      readers({ memory: `${4 * GIB}\n`, cpu: "150000 100000\n" }),
      { memoryMb: 4096, cpus: 1.5 },
    ],
    [
      "the host's totals when the container's limits are higher",
      readers({ memory: `${64 * GIB}\n`, cpu: "3200000 100000\n" }),
      host,
    ],
    [
      "the host's totals when a container file cannot be parsed",
      readers({ memory: "", cpu: "?" }),
      host,
    ],
    // A stated memoryMb is a whole number, so the total is one too, and never
    // more than the server has.
    [
      "whole MiB, rounded down",
      readers({}, 16 * GIB - 1),
      {
        memoryMb: 16383,
        cpus: 8,
      },
    ],
  ];
  for (const [what, from, want] of cases)
    it(`is ${what}`, () => {
      expect(serverResources(from)).toEqual(want);
    });
});

describe("the memory limit of an app that never stated one", () => {
  it("is half of the server, and never below 512 MB", () => {
    expect(
      [16384, 1025, 1024, 600, 256].map((memoryMb) =>
        defaultMemoryMb({ memoryMb, cpus: 1 }),
      ),
    ).toEqual([8192, 512, 512, 512, 512]);
  });
});

describe("the check of the stated values", () => {
  const server = { memoryMb: 8000, cpus: 4 };
  const required = { required: true };

  it("accepts everything up to the whole server", () => {
    for (const input of [
      { memoryMb: 8000, cpus: 4 },
      { memoryMb: 2048, cpus: 1.5 },
      { memoryMb: 1, cpus: 0.01 },
    ])
      expect([input, checkAppResources(input, server, required)]).toEqual([
        input,
        null,
      ]);
  });

  it("refuses a value that is not one, or is more than the server has", () => {
    const fine = { memoryMb: 1000, cpus: 1 };
    for (const bad of [
      ...[8001, 0, -1, 1.5, NaN, Infinity, "512", null].map((memoryMb) => ({
        memoryMb,
      })),
      ...[4.01, 0, 0.001, -1, NaN, Infinity, "1", null].map((cpus) => ({
        cpus,
      })),
    ]) {
      // On a registration and on a change: the same check, for the same value.
      expect([
        bad,
        typeof checkAppResources({ ...fine, ...bad }, server, required),
        typeof checkAppResources(bad, server, { required: false }),
      ]).toEqual([bad, "string", "string"]);
    }
  });

  it("needs both on a registration, and only checks what a change sends", () => {
    for (const partial of [{}, { memoryMb: 1000 }, { cpus: 1 }])
      expect([
        partial,
        typeof checkAppResources(partial, server, required),
        checkAppResources(partial, server, { required: false }),
      ]).toEqual([partial, "string", null]);
  });

  it("a refusal says what to send and what this server has", () => {
    // Field names and the server's numbers: what an agent needs to send a
    // valid request next. Which field was wrong does not change that.
    for (const input of [{}, { memoryMb: 9999, cpus: 1 }]) {
      const message = checkAppResources(input, server, required) ?? "";
      for (const part of ["memoryMb", "cpus", "8000", "4"])
        expect(message).toContain(part);
    }
  });
});
