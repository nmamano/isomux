// The process-wide state a test must leave as it found it (task 49f72b72):
// bun test runs many files in one process, so a test that leaves the office
// host or a member OS user changed breaks every later file. A module
// registers a probe of its state when it loads; the test preload compares
// the probes before and after each test, and with their baseline at the end
// of the run. In production the list fills and nobody reads it.
// No imports: the preload loads this before any test imports config.ts.

export interface TestStateProbe {
  // Compared with Object.is, so a cheap value: an object identity or a
  // short string. A probe reads its module's cache, or the file when nothing
  // is cached yet.
  read(): unknown;
  // The value when no test has changed anything.
  baseline: unknown;
  // The value in a failure message.
  show(value: unknown): string;
  // Puts back a value read before; a probe without it is only reported.
  restore?(value: unknown): void;
}

const probes = new Map<string, TestStateProbe>();

export function registerTestStateProbe(
  name: string,
  probe: TestStateProbe,
): void {
  probes.set(name, probe);
}

export function _testStateProbes(): ReadonlyMap<string, TestStateProbe> {
  return probes;
}
