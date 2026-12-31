// The fallback switch and state (server/provider-fallback.ts, task 2008c993).
// Seam: the store's own API, with an injected clock and in-memory storage for
// the entry rules, and the office singleton over the test state root for the
// persistence across a server restart (resetProviderFallback).

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { STATE_ROOT } from "./config.ts";
import {
  createProviderFallback,
  providerFallback,
  resetProviderFallback,
} from "./provider-fallback.ts";
import { removeStateDir } from "./test-support/temp-state.ts";

const HOUR = 60 * 60 * 1000;

// A store over in-memory storage and a clock the test moves.
function memoryStore(start = 1_800_000_000_000) {
  const clock = { now: start };
  const disk: { enabled: boolean; state: unknown } = {
    enabled: false,
    state: undefined,
  };
  const open = () =>
    createProviderFallback({
      load: () => disk.enabled,
      save: (enabled) => {
        disk.enabled = enabled;
      },
      loadState: () => disk.state,
      saveState: (state) => {
        // What a file write keeps: plain JSON.
        disk.state = JSON.parse(JSON.stringify(state));
      },
      now: () => clock.now,
    });
  return { clock, disk, open, store: open() };
}

describe("fallback entries", () => {
  it("count until their time, and not at it", () => {
    const { clock, store } = memoryStore();
    const until = clock.now + HOUR;
    store.start("alice", "claude", { until });
    expect(store.entry("alice", "claude")).toMatchObject({ until });
    clock.now = until - 1;
    expect(store.entry("alice", "claude")).toMatchObject({ until });
    clock.now = until;
    expect(store.entry("alice", "claude")).toBeNull();
  });

  it("are per member and provider, and a family stop covers only its family", () => {
    const { clock, store } = memoryStore();
    const until = clock.now + HOUR;
    store.start("alice", "claude", { until, family: "opus" });
    expect(store.entry("alice", "claude", "opus")).toMatchObject({
      until,
      family: "opus",
    });
    expect(store.entry("alice", "claude", "sonnet")).toBeNull();
    expect(store.entry("alice", "claude")).toBeNull();
    expect(store.entry("alice", "codex", "opus")).toBeNull();
    expect(store.entry("bob", "claude", "opus")).toBeNull();
  });

  // Task a65eea34: a general stop that ends first took the opus entry with
  // it, and an opus stop took the cover of every other model.
  for (const [order, stops] of [
    ["the family's stop first", ["opus", "general"]],
    ["the general stop first", ["general", "opus"]],
  ] as const)
    it(`stops of two scopes both count, ${order}, also after a reload`, () => {
      const m = memoryStore();
      const until = {
        general: m.clock.now + HOUR,
        opus: m.clock.now + 5 * HOUR,
      };
      for (const scope of stops)
        m.store.start("alice", "claude", {
          until: until[scope],
          ...(scope === "opus" ? { family: "opus" as const } : {}),
        });
      const covered = (store: ReturnType<typeof m.open>) =>
        ["opus", "sonnet", undefined].map(
          (family) => store.entry("alice", "claude", family)?.until ?? null,
        );
      for (const store of [m.store, m.open()])
        // For opus the one that lasts longer.
        expect(covered(store)).toEqual([
          until.opus,
          until.general,
          until.general,
        ]);
      m.clock.now = until.general;
      for (const store of [m.store, m.open()])
        expect(covered(store)).toEqual([until.opus, null, null]);
      m.clock.now = until.opus;
      expect(covered(m.store)).toEqual([null, null, null]);
    });

  it("a later stop replaces the entry of its own scope", () => {
    for (const family of ["opus", undefined] as const) {
      const { clock, store } = memoryStore();
      const scope = family ? { family } : {};
      store.start("alice", "claude", { until: clock.now + 5 * HOUR, ...scope });
      const earlier = clock.now + HOUR;
      store.start("alice", "claude", { until: earlier, ...scope });
      expect(store.entry("alice", "claude", "opus")?.until).toBe(earlier);
    }
  });

  it("an account change ends the entries of every scope", () => {
    const m = memoryStore();
    const until = m.clock.now + HOUR;
    m.store.start("alice", "claude", { until, family: "opus" });
    m.store.start("alice", "claude", { until, family: "sonnet" });
    m.store.start("alice", "claude", { until });
    expect(m.store.entry("alice", "claude", "opus")).not.toBeNull();
    m.store.accountChanged("alice", "claude");
    for (const store of [m.store, m.open()])
      for (const family of ["opus", "sonnet", undefined])
        expect(store.entry("alice", "claude", family)).toBeNull();
  });

  // The file of the release before the scopes, and that release on the file
  // of this one (a rollback): `entries` holds one entry per provider.
  it("loads a file with one entry per provider, and still writes the last stop there", () => {
    const m = memoryStore();
    const until = m.clock.now + 5 * HOUR;
    m.disk.state = {
      entries: {
        alice: { claude: { until, account: 2, family: "opus" } },
        bob: { claude: { until, account: 0 } },
      },
      accounts: { alice: { claude: 2 } },
    };
    const store = m.open();
    expect(store.entry("alice", "claude", "opus")?.until).toBe(until);
    expect(store.entry("alice", "claude", "sonnet")).toBeNull();
    expect(store.entry("bob", "claude", "sonnet")?.until).toBe(until);

    // A stop of another scope keeps the entry the old file held.
    const general = m.clock.now + HOUR;
    store.start("alice", "claude", { until: general });
    expect(m.open().entry("alice", "claude", "opus")?.until).toBe(until);
    expect(m.disk.state).toMatchObject({
      entries: {
        alice: { claude: { until: general, account: 2 } },
        bob: { claude: { until, account: 0 } },
      },
      accounts: { alice: { claude: 2 } },
    });
  });

  // Task b353f52a: why the entry started, and which key it is about.
  it("keep the refused OpenCode key's mark and fingerprint across a reload, until the next stop", () => {
    const m = memoryStore();
    const until = m.clock.now + HOUR;
    const stop = {
      until,
      guessed: true,
      cannotPay: true,
      key: "0123456789abcdef",
    } as const;
    m.store.start("alice", "opencode", stop);
    for (const store of [m.store, m.open()])
      expect(store.entry("alice", "opencode")).toStrictEqual({
        ...stop,
        account: 0,
      });
    // A plain usage limit after it is no cannot-pay entry.
    m.store.start("alice", "opencode", { until, key: "fedcba9876543210" });
    for (const store of [m.store, m.open()])
      expect(store.entry("alice", "opencode")).toStrictEqual({
        until,
        key: "fedcba9876543210",
        account: 0,
      });
  });

  it("count without a mark or a fingerprint that is malformed or, in an older file, absent", () => {
    for (const fields of [{}, { cannotPay: "yes", key: 7 }]) {
      const m = memoryStore();
      const entry = {
        until: m.clock.now + HOUR,
        account: 0,
        guessed: true as const,
      };
      m.disk.state = {
        entries: { alice: { opencode: { ...entry, ...fields } } },
      };
      expect(m.open().entry("alice", "opencode")).toStrictEqual(entry);
    }
  });

  it("end when the member's own account changes, and a new stop counts again", () => {
    const { clock, store } = memoryStore();
    const until = clock.now + HOUR;
    store.start("alice", "claude", { until });
    // Another member's or provider's change leaves it.
    store.accountChanged("bob", "claude");
    store.accountChanged("alice", "codex");
    expect(store.entry("alice", "claude")).toMatchObject({ until });
    store.accountChanged("alice", "claude");
    expect(store.entry("alice", "claude")).toBeNull();
    store.start("alice", "claude", { until });
    expect(store.entry("alice", "claude")).toMatchObject({ until });
  });

  it("an unreadable stored state is no entry, and the store still works", () => {
    for (const junk of ["x", 7, null, [1], { alice: "claude" }]) {
      const m = memoryStore();
      m.disk.state = junk;
      const store = m.open();
      expect(store.entry("alice", "claude")).toBeNull();
      store.start("alice", "claude", { until: m.clock.now + HOUR });
      expect(store.entry("alice", "claude")?.until).toBe(m.clock.now + HOUR);
    }
  });
});

describe("the switch", () => {
  it("is off by default and saved when set", () => {
    const m = memoryStore();
    expect(m.store.isEnabled()).toBe(false);
    m.store.setEnabled(true);
    expect(m.disk.enabled).toBe(true);
    expect(m.open().isEnabled()).toBe(true);
  });
});

// The office singleton keeps its state in the state root: a server restart
// (resetProviderFallback, which a boot runs) reads it back.
describe("across a server restart", () => {
  beforeEach(() => {
    removeStateDir(STATE_ROOT);
    mkdirSync(STATE_ROOT, { recursive: true });
    resetProviderFallback();
  });
  afterEach(() => {
    resetProviderFallback();
  });

  it("keeps the switch, the entries and the account changes", () => {
    const until = Date.now() + HOUR;
    providerFallback().setEnabled(true);
    providerFallback().start("alice", "claude", { until, family: "sonnet" });
    providerFallback().start("alice", "codex", { until });

    resetProviderFallback();
    expect(providerFallback().isEnabled()).toBe(true);
    expect(providerFallback().entry("alice", "claude", "sonnet")).toMatchObject(
      { until, family: "sonnet" },
    );

    // An account change still counts after the next restart.
    providerFallback().accountChanged("alice", "claude");
    resetProviderFallback();
    expect(providerFallback().entry("alice", "claude", "sonnet")).toBeNull();
    expect(providerFallback().entry("alice", "codex")?.until).toBe(until);
  });
});
