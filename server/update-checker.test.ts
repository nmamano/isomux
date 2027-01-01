// server/update-checker.ts - the pure pieces of both modes: CalVer ordering,
// the releases/latest response mapping, the availability decisions, the
// commit-mode compare-base/lineage/status derivations, and the REPO_URL →
// owner/repo derivation. The fetch/timer plumbing is deliberately untested;
// zero network, zero LLM. The commit-mode COPY per state is asserted in
// shared/update-notice.test.ts (the signed-off matrix).

import { afterEach, describe, it, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { createAuditStore, openOfficeDatabase } from "./audit-store.ts";
import { removeStateDir } from "./test-support/temp-state.ts";
import type { ProgressRecord } from "./update-progress.ts";
import {
  auditFinishedUpdate,
  compareCalver,
  computeCommitStatus,
  computeImageLineageStatus,
  computeSecurityFloor,
  computeReleaseStatus,
  fetchReleaseChannel,
  getUpdateStatus,
  githubOwnerRepo,
  hasSecurityReleaseMarker,
  imageLineageStatusAfterScan,
  onUpdateChange,
  parseCompare,
  parseLineage,
  parseUpdateOutcome,
  pickCheckerMode,
  pickCompareBase,
  pickRelease,
  pickReleasePage,
  hostStatusAfterScan,
  releaseStatusAfterScan,
  setRestartDue,
  statusChanged,
  UPDATE_OUTCOME_PATH,
  withProgress,
} from "./update-checker.ts";

describe("compareCalver", () => {
  it("orders by year, month, day, same-day counter", () => {
    expect(compareCalver("v2026.7.20", "v2026.7.19")).toBeGreaterThan(0);
    expect(compareCalver("v2026.7.19", "v2026.7.19")).toBe(0);
    expect(compareCalver("v2026.7.19.2", "v2026.7.19")).toBeGreaterThan(0);
    expect(compareCalver("v2026.7.19", "v2026.7.19.2")).toBeLessThan(0);
    expect(compareCalver("v2027.1.1", "v2026.12.31")).toBeGreaterThan(0);
    // Numeric, not lexicographic: month 10 > month 9.
    expect(compareCalver("v2026.10.1", "v2026.9.30")).toBeGreaterThan(0);
  });
});

describe("githubOwnerRepo", () => {
  it("accepts https and ssh github URLs, with and without .git", () => {
    expect(githubOwnerRepo("https://github.com/nmamano/isomux.git")).toBe(
      "nmamano/isomux",
    );
    expect(githubOwnerRepo("https://github.com/nmamano/isomux")).toBe(
      "nmamano/isomux",
    );
    expect(githubOwnerRepo("git@github.com:fork/isomux.git")).toBe(
      "fork/isomux",
    );
  });

  it("rejects non-github remotes and URL syntax that would reach the api.github.com path", () => {
    expect(githubOwnerRepo("https://gitlab.com/x/y")).toBeNull();
    expect(githubOwnerRepo("/srv/git/isomux.git")).toBeNull();
    expect(githubOwnerRepo("")).toBeNull();
    expect(githubOwnerRepo("https://github.com/a/b?x=1")).toBeNull();
    expect(githubOwnerRepo("https://github.com/a/b#frag")).toBeNull();
    expect(githubOwnerRepo("https://github.com/a/b/c")).toBeNull();
    expect(githubOwnerRepo("https://github.com/a/b/../c")).toBeNull();
  });
});

describe("pickRelease", () => {
  it("maps tag_name/published_at/html_url", () => {
    expect(
      pickRelease({
        tag_name: "v2026.7.19",
        published_at: "2026-07-19T00:00:00Z",
        html_url: "https://github.com/nmamano/isomux/releases/tag/v2026.7.19",
      }),
    ).toEqual({
      tag: "v2026.7.19",
      publishedAt: "2026-07-19T00:00:00Z",
      url: "https://github.com/nmamano/isomux/releases/tag/v2026.7.19",
    });
  });
});

describe("security release marker and sticky channel", () => {
  const listed = (tag: string, security = false) => ({
    tag,
    publishedAt: null,
    url: null,
    security,
  });

  it("accepts only the exact marker as a complete line", () => {
    expect(
      hasSecurityReleaseMarker("notes\nisomux-severity: security\nmore"),
    ).toBe(true);
    expect(hasSecurityReleaseMarker("isomux-severity: security-fix")).toBe(
      false,
    );
    expect(hasSecurityReleaseMarker("Isomux-Severity: security")).toBe(false);
    expect(hasSecurityReleaseMarker(null)).toBe(false);
  });

  it("maps only published, stable CalVer releases and rejects a malformed page", () => {
    expect(
      pickReleasePage([
        { tag_name: "v2026.8.2", body: "isomux-severity: security" },
        { tag_name: "v2026.8.1", draft: true },
        { tag_name: "v1.0.0" },
      ]),
    ).toEqual([
      {
        tag: "v2026.8.2",
        publishedAt: null,
        url: null,
        security: true,
      },
    ]);
    expect(pickReleasePage({})).toBeNull();
    expect(pickReleasePage([null])).toBeNull();
  });

  it("keeps a security release sticky behind later ordinary ones until the running tag includes it", () => {
    const releases = [
      listed("v2026.8.4"),
      listed("v2026.8.3", true),
      listed("v2026.8.2"),
    ];
    expect(computeSecurityFloor("v2026.8.2", releases)?.tag).toBe("v2026.8.3");
    expect(computeSecurityFloor("v2026.8.3", releases)).toBeNull();
    expect(computeSecurityFloor("v2026.8.4", releases)).toBeNull();
  });

  it("cold-scans more than one page until it reaches an old running tag", async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({
      tag_name: `v2026.8.13.${100 - i}`,
      body: i === 50 ? "isomux-severity: security" : "",
    }));
    const pages: unknown[] = [
      { tag_name: "v2026.8.13.100" },
      first,
      [{ tag_name: "v2026.7.1", body: "" }],
    ];
    const calls: string[] = [];
    const fakeFetch = async (input: string | URL | Request) => {
      calls.push(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      return Response.json(pages.shift());
    };

    const channel = await fetchReleaseChannel(
      "nmamano/isomux",
      "v2026.7.1",
      fakeFetch,
    );
    expect(calls).toHaveLength(3);
    expect(channel?.latest?.tag).toBe("v2026.8.13.100");
    expect(channel?.security?.tag).toBe("v2026.8.13.50");
  });

  it("fails the complete scan when a later pagination call fails", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      tag_name: `v2026.8.13.${100 - i}`,
      body: i === 0 ? "isomux-severity: security" : "",
    }));
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      if (calls === 1) return Response.json({ tag_name: "v2026.8.13.100" });
      return calls === 2
        ? Response.json(full)
        : new Response("unavailable", { status: 503 });
    };

    const channel = await fetchReleaseChannel(
      "nmamano/isomux",
      "v2026.7.1",
      fakeFetch,
    );
    expect(channel).toBeNull();
    expect(
      releaseStatusAfterScan(
        { release: "v2026.7.1", version: "v2026.7.1" },
        channel,
      ),
    ).toBeNull();
    expect(calls).toBe(3);
  });

  it("keeps a zero-release repository quiet through releases/latest 404", async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return new Response("not found", { status: 404 });
    };
    const channel = await fetchReleaseChannel(
      "nmamano/isomux",
      "v2026.7.1",
      fakeFetch,
    );
    expect(channel).toEqual({ latest: null, security: null });
    expect(calls).toBe(1);
    const next = releaseStatusAfterScan(
      { release: "v2026.7.1", version: "v2026.7.1" },
      channel,
    );
    expect(next?.updateAvailable).toBe(false);
    if (next?.mode === "release") {
      expect(next.latest).toBeNull();
      expect(next.securityUpdate).toBeNull();
    }
  });

  it("scans history when releases/latest is outside the CalVer channel", async () => {
    const responses: unknown[] = [
      { tag_name: "preview" },
      [
        {
          tag_name: "v2026.8.13",
          body: "isomux-severity: security",
        },
      ],
    ];
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return Response.json(responses.shift());
    };
    const channel = await fetchReleaseChannel(
      "fork/isomux",
      "v2026.7.1",
      fakeFetch,
    );
    expect(calls).toBe(2);
    expect(channel?.latest).toBeNull();
    expect(channel?.security?.tag).toBe("v2026.8.13");
  });
});

describe("computeReleaseStatus", () => {
  const on = { release: "v2026.7.19", version: "v2026.7.19" };
  const rel = (tag: string) => ({ tag, publishedAt: null, url: null });

  it("newer release -> available; same or older -> quiet", () => {
    expect(computeReleaseStatus(on, rel("v2026.7.20")).updateAvailable).toBe(
      true,
    );
    expect(computeReleaseStatus(on, rel("v2026.7.19")).updateAvailable).toBe(
      false,
    );
    // Box ahead of the latest published release (e.g. a same-day re-tag was
    // deleted upstream): never nag about a "downgrade".
    expect(computeReleaseStatus(on, rel("v2026.7.18")).updateAvailable).toBe(
      false,
    );
  });

  it("managed box not on a release tag -> any release is available (the hop onto the channel)", () => {
    const offChannel = { release: null, version: "253dd5c" };
    expect(
      computeReleaseStatus(offChannel, rel("v2026.7.19")).updateAvailable,
    ).toBe(true);
    expect(computeReleaseStatus(offChannel, null).updateAvailable).toBe(false);
  });

  // An office with own commits on a release (task c2cd1f7f): no tag at its
  // commit, and the release under it is `base`.
  it("own commits on a release: offers only what is newer than that release, and misses only its security releases", async () => {
    const listed = [
      { tag_name: "v2026.8.4" },
      { tag_name: "v2026.8.3", body: "isomux-severity: security" },
      { tag_name: "v2026.8.2", body: "isomux-severity: security" },
      { tag_name: "v2026.8.1" },
    ];
    const fetchImpl = async (input: string | URL | Request) =>
      Response.json(
        String(input).includes("/releases/latest") ? listed[0] : listed,
      );
    const offers: Record<string, unknown> = {};
    for (const base of ["v2026.8.4", "v2026.8.3", "v2026.8.2", "v2026.8.1"]) {
      const s = await hostStatusAfterScan(
        "o/r",
        { release: null, version: `${base}-2-gabc1234`, base },
        { kind: "host" },
        fetchImpl as never,
      );
      if (s?.mode !== "release") throw new Error("no release status");
      expect(s.current.base).toBe(base);
      offers[base] = [s.updateAvailable, s.securityUpdate?.tag ?? null];
    }
    expect(offers).toEqual({
      "v2026.8.4": [false, null],
      "v2026.8.3": [true, null],
      "v2026.8.2": [true, "v2026.8.3"],
      "v2026.8.1": [true, "v2026.8.3"],
    });
  });

  it("carries the security target apart from the latest, and the apply action (host by default)", () => {
    const latest = rel("v2026.8.4");
    const security = rel("v2026.8.3");
    const host = computeReleaseStatus(on, latest, security);
    expect(host.mode === "release" && host.latest?.tag).toBe("v2026.8.4");
    expect(host.mode === "release" && host.securityUpdate?.tag).toBe(
      "v2026.8.3",
    );
    expect(host.mode === "release" && host.apply).toEqual({ kind: "host" });
    const image = { kind: "image", guide: "kubernetes" } as const;
    const next = releaseStatusAfterScan(on, { latest, security: null }, image);
    expect(next?.updateAvailable).toBe(true);
    expect(next?.mode === "release" && next.apply).toEqual(image);
  });
});

describe("pickCompareBase (commit-mode drift reference)", () => {
  const sha = "abc1234abc1234abc1234abc1234abc1234abc12";

  it("untagged HEAD counts drift from itself", () => {
    expect(pickCompareBase(null, "v2026.7.22", sha)).toBe(sha);
    expect(pickCompareBase(null, null, sha)).toBe(sha);
  });

  it("behind box counts from the RELEASE, not its own stale tag - 'main has N commits beyond that' (matrix row 4) stays truthful", () => {
    // A future "simplify to always-HEAD" change must fail here: the drift
    // number would silently change meaning from beyond-the-release to
    // beyond-the-box.
    expect(pickCompareBase("v2026.7.20", "v2026.7.22", sha)).toBe("v2026.7.22");
    expect(pickCompareBase("v2026.7.22", "v2026.7.22", sha)).toBe("v2026.7.22");
    // Tag newer than the listed release (listing lag): count from the tag.
    expect(pickCompareBase("v2026.7.23", "v2026.7.22", sha)).toBe("v2026.7.23");
    expect(pickCompareBase("v2026.7.20", null, sha)).toBe("v2026.7.20");
  });
});

describe("parseCompare (compare response mapping)", () => {
  it("maps nonnegative integer ahead_by/behind_by", () => {
    expect(parseCompare({ ahead_by: 4, behind_by: 0 })).toEqual({
      aheadBy: 4,
      behindBy: 0,
    });
    // Valid zero-drift (identical to main) is a real result, not an error.
    expect(parseCompare({ ahead_by: 0, behind_by: 0 })).toEqual({
      aheadBy: 0,
      behindBy: 0,
    });
  });

  it("malformed 200 is transient (null), never a fresh 'no drift'", () => {
    expect(parseCompare({})).toBeNull();
    expect(parseCompare({ ahead_by: 4 })).toBeNull();
    expect(parseCompare({ ahead_by: "4", behind_by: "0" })).toBeNull();
    expect(parseCompare({ ahead_by: -1, behind_by: 0 })).toBeNull();
    expect(parseCompare({ ahead_by: 1.5, behind_by: 0 })).toBeNull();
    expect(parseCompare({ ahead_by: NaN, behind_by: 0 })).toBeNull();
    expect(parseCompare(null)).toBeNull();
  });
});

// The notice each state shows (visible or quiet) is the matrix in
// shared/update-notice.test.ts; this pins the fields it reads.
describe("computeCommitStatus (the source-checkout decision)", () => {
  it("derives availability, release standing and main drift for each state", () => {
    const sha = "abc1234abc1234abc1234abc1234abc1234abc12";
    const L22 = { tag: "v2026.7.22", url: null };
    const cmp = (aheadBy: number, behindBy = 0) => ({ aheadBy, behindBy });
    const rows = [
      // On the latest release: quiet at the main tip, drift when main moved.
      ["v2026.7.22", "v2026.7.22", L22, cmp(0), false, "current", 0],
      ["v2026.7.22", "v2026.7.22", L22, cmp(4), true, "current", 4],
      // Behind the latest release: available with zero drift.
      ["v2026.7.20", "v2026.7.20", L22, cmp(0), true, "behind", 0],
      // Tag newer than the listed release (listing lag).
      ["v2026.7.23", "v2026.7.23", L22, cmp(3), true, "ahead", 3],
      // Untagged HEAD: standing from the reachable release.
      [null, "v2026.7.22", L22, cmp(5), true, "ahead", 5],
      [null, "v2026.7.20", L22, cmp(5), true, "behind", 5],
      [null, null, L22, cmp(5), true, "unknown", 5],
      // Ahead of main (diverged, or HEAD unknown to GitHub): quiet, absolutely.
      [null, "v2026.7.20", L22, cmp(2, 3), false, "behind", 0],
      [null, "v2026.7.20", L22, "unknown", false, "behind", 0],
      // No releases yet: pure main drift.
      [null, null, null, cmp(3), true, "unknown", 3],
    ] as const;
    for (const [
      release,
      reachable,
      latest,
      c,
      available,
      standing,
      ahead,
    ] of rows) {
      const s = computeCommitStatus({ release, sha }, reachable, latest, c);
      expect([release, reachable, c, s]).toMatchObject([
        release,
        reachable,
        c,
        {
          mode: "commit",
          updateAvailable: available,
          releaseStanding: standing,
          mainAhead: ahead,
        },
      ]);
    }
  });
});

describe("statusChanged (the publish/broadcast decision)", () => {
  it("notifies on any payload change, and only then", () => {
    const on = { release: "v2026.7.19", version: "v2026.7.19" };
    const rel = (tag: string) => ({ tag, publishedAt: null, url: null });
    const a = computeReleaseStatus(on, rel("v2026.7.20"));
    // available A -> available B: "Update now" must not target the stale tag.
    expect(statusChanged(a, computeReleaseStatus(on, rel("v2026.7.21")))).toBe(
      true,
    );
    // available -> current: the banner clears after the box updated.
    const current = { release: "v2026.7.20", version: "v2026.7.20" };
    expect(
      statusChanged(a, computeReleaseStatus(current, rel("v2026.7.20"))),
    ).toBe(true);
    // An identical payload stays silent (the hourly no-op re-check).
    expect(statusChanged(a, computeReleaseStatus(on, rel("v2026.7.20")))).toBe(
      false,
    );
  });
});

describe("pickCheckerMode (which checker runs)", () => {
  const absent = { state: "absent" } as const;
  const parsed = { state: "parsed", values: {} } as const;
  const invalid = { state: "invalid" } as const;
  const k8s = { KUBERNETES_SERVICE_HOST: "10.0.0.1" };
  const plainRoot = "/srv/isomux";
  // Real paths of a Homebrew keg's install root: Apple silicon and Intel.
  const kegRoots = [
    "/opt/homebrew/Cellar/isomux/2026.10.17.2/libexec",
    "/usr/local/Cellar/isomux/2026.10.17.2/libexec",
  ];
  const guide = (
    env: Record<string, string>,
    installRoot = plainRoot,
    source: "git" | "image" | null = "image",
  ) => {
    const mode = pickCheckerMode(absent, source, env, installRoot);
    return mode.kind === "image" && mode.apply.kind === "image"
      ? mode.apply.guide
      : mode.kind;
  };

  it("update.conf presence keeps the host updater, even on an image or with a damaged conf", () => {
    for (const conf of [parsed, invalid]) {
      for (const source of ["git", "image", null] as const) {
        for (const root of [plainRoot, ...kegRoots]) {
          expect(
            pickCheckerMode(conf, source, { ...k8s, RENDER: "true" }, root),
          ).toEqual({ kind: "host" });
        }
      }
    }
  });

  it("without update.conf, a checkout or an unknown identity keeps commit mode", () => {
    for (const root of [plainRoot, ...kegRoots]) {
      expect(guide({ RENDER: "true" }, root, "git")).toBe("commit");
      expect(guide(k8s, root, null)).toBe("commit");
    }
  });

  it("an image picks the guide: Kubernetes, then Render, else the container reference", () => {
    expect(guide({ ...k8s, RENDER: "true" })).toBe("kubernetes");
    expect(guide(k8s)).toBe("kubernetes");
    expect(guide({ RENDER: "true" })).toBe("render");
    expect(guide({ RENDER: "false" })).toBe("container");
    expect(guide({ KUBERNETES_SERVICE_HOST: "" })).toBe("container");
    expect(guide({})).toBe("container");
  });

  it("an image installed in a Homebrew keg gets the Homebrew guide, before any platform", () => {
    for (const root of kegRoots) {
      expect(guide({}, root)).toBe("homebrew");
      expect(guide({ ...k8s, RENDER: "true" }, root)).toBe("homebrew");
    }
    // Only an isomux keg counts: another formula's keg, or a directory whose
    // name merely contains the words, keeps the platform rule.
    for (const root of [
      "/opt/homebrew/Cellar/isomux-extra/1/libexec",
      "/home/user/Cellar-isomux/libexec",
      "/home/user/my-Cellar/isomux/libexec",
    ]) {
      expect(guide({}, root)).toBe("container");
    }
  });
});

describe("parseLineage (compare status of a release tag against the running commit)", () => {
  it("maps behind, contained and diverged; anything else is a failed check", () => {
    expect(parseLineage({ status: "behind" })).toBe("behind");
    expect(parseLineage({ status: "identical" })).toBe("contained");
    expect(parseLineage({ status: "ahead" })).toBe("contained");
    expect(parseLineage({ status: "diverged" })).toBe("unrelated");
    for (const bad of [null, [], "behind", {}, { status: "BEHIND" }]) {
      expect(parseLineage(bad)).toBeNull();
    }
  });
});

describe("untagged image lineage (Render main commit)", () => {
  const sha = "c".repeat(40);
  const current = { release: null, version: sha };
  const image = { kind: "image", guide: "render" } as const;
  const ordinary = (tag: string) => ({ tag_name: tag, body: "" });
  const security = (tag: string) => ({
    tag_name: tag,
    body: "isomux-severity: security",
  });

  // Routes each GitHub call by URL: the release scan, then compare calls
  // keyed by release tag. A Response value answers verbatim.
  function github(opts: {
    latest?: unknown;
    list?: unknown[];
    compare?: Record<string, unknown>;
  }) {
    const calls: string[] = [];
    const fakeFetch = async (input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      calls.push(url);
      const answer = (value: unknown) =>
        value instanceof Response ? value : Response.json(value);
      if (url.endsWith("/releases/latest")) return answer(opts.latest);
      if (url.includes("/releases?")) return answer(opts.list ?? []);
      const m = /\/compare\/([^.]+(?:\.[0-9]+)+)\.\.\.([a-f0-9]+)\?/.exec(url);
      if (m && m[2] === sha && opts.compare && m[1] in opts.compare) {
        return answer(opts.compare[m[1]]);
      }
      throw new Error(`unexpected call ${url}`);
    };
    return { calls, fakeFetch };
  }
  const compares = (calls: string[]) =>
    calls.filter((u) => u.includes("/compare/")).length;
  const run = (g: ReturnType<typeof github>) =>
    imageLineageStatusAfterScan(
      "nmamano/isomux",
      current,
      sha,
      image,
      g.fakeFetch,
    );

  it("behind the latest release: available, with the image action", async () => {
    const g = github({
      latest: ordinary("v2026.9.23"),
      list: [ordinary("v2026.9.23")],
      compare: { "v2026.9.23": { status: "behind" } },
    });
    const next = await run(g);
    expect(next?.updateAvailable).toBe(true);
    expect(next?.mode === "release" && next.apply).toEqual(image);
    expect(next?.mode === "release" && next.latest?.tag).toBe("v2026.9.23");
    expect(g.calls[g.calls.length - 1]).toBe(
      `https://api.github.com/repos/nmamano/isomux/compare/v2026.9.23...${sha}?per_page=1`,
    );
  });

  it("identical, ahead, diverged and 404 are definite quiet answers", async () => {
    for (const answer of [
      { status: "identical" },
      { status: "ahead" },
      { status: "diverged" },
      new Response("not found", { status: 404 }),
    ]) {
      const g = github({
        latest: ordinary("v2026.9.23"),
        list: [ordinary("v2026.9.23")],
        compare: { "v2026.9.23": answer },
      });
      const next = await run(g);
      expect(next).not.toBeNull();
      expect(next?.updateAvailable).toBe(false);
      expect(next?.mode === "release" && next.securityUpdate).toBeNull();
    }
  });

  it("a failed compare publishes nothing: 5xx, rate limit, malformed or network error", async () => {
    for (const answer of [
      new Response("unavailable", { status: 503 }),
      new Response("rate limited", { status: 403 }),
      new Response("rate limited", { status: 429 }),
      { status: "sideways" },
    ]) {
      const g = github({
        latest: ordinary("v2026.9.23"),
        list: [ordinary("v2026.9.23")],
        compare: { "v2026.9.23": answer },
      });
      expect(await run(g)).toBeNull();
    }
    const g = github({
      latest: ordinary("v2026.9.23"),
      list: [ordinary("v2026.9.23")],
      compare: {},
    });
    expect(await run(g)).toBeNull();
  });

  it("a failed release scan publishes nothing and makes no compare call", async () => {
    const g = github({
      latest: new Response("unavailable", { status: 502 }),
    });
    expect(await run(g)).toBeNull();
    expect(compares(g.calls)).toBe(0);
  });

  it("zero releases: quiet, no compare call", async () => {
    const g = github({ latest: new Response("none", { status: 404 }) });
    const next = await run(g);
    expect(next?.updateAvailable).toBe(false);
    expect(next?.mode === "release" && next.latest).toBeNull();
    expect(compares(g.calls)).toBe(0);
  });

  it("an older security release shows only when the commit is behind it", async () => {
    const list = [ordinary("v2026.9.23"), security("v2026.9.20")];
    const behindBoth = await run(
      github({
        latest: ordinary("v2026.9.23"),
        list,
        compare: {
          "v2026.9.23": { status: "behind" },
          "v2026.9.20": { status: "behind" },
        },
      }),
    );
    expect(behindBoth?.updateAvailable).toBe(true);
    expect(
      behindBoth?.mode === "release" && behindBoth.securityUpdate?.tag,
    ).toBe("v2026.9.20");

    for (const answer of [
      { status: "ahead" },
      { status: "identical" },
      { status: "diverged" },
      new Response("not found", { status: 404 }),
    ]) {
      const next = await run(
        github({
          latest: ordinary("v2026.9.23"),
          list,
          compare: {
            "v2026.9.23": { status: "behind" },
            "v2026.9.20": answer,
          },
        }),
      );
      expect(next?.updateAvailable).toBe(true);
      expect(next?.mode === "release" && next.securityUpdate).toBeNull();
    }
  });

  it("a failed security compare publishes nothing", async () => {
    const next = await run(
      github({
        latest: ordinary("v2026.9.23"),
        list: [ordinary("v2026.9.23"), security("v2026.9.20")],
        compare: {
          "v2026.9.23": { status: "behind" },
          "v2026.9.20": new Response("unavailable", { status: 500 }),
        },
      }),
    );
    expect(next).toBeNull();
  });

  it("an unrelated latest release quiets the security target without asking", async () => {
    const g = github({
      latest: ordinary("v2026.9.23"),
      list: [ordinary("v2026.9.23"), security("v2026.9.20")],
      compare: { "v2026.9.23": { status: "diverged" } },
    });
    const next = await run(g);
    expect(next?.updateAvailable).toBe(false);
    expect(next?.mode === "release" && next.securityUpdate).toBeNull();
    expect(compares(g.calls)).toBe(1);
  });

  it("the pure decision: a security release newer than a contained latest still shows", () => {
    const rel = (tag: string) => ({ tag, publishedAt: null, url: null });
    const behind = computeImageLineageStatus(
      current,
      rel("v2026.9.23"),
      "contained",
      rel("v2026.9.24"),
      "behind",
      image,
    );
    expect(behind.updateAvailable).toBe(false);
    expect(behind.mode === "release" && behind.securityUpdate?.tag).toBe(
      "v2026.9.24",
    );
  });

  it("a security release that is the latest release costs one compare", async () => {
    const g = github({
      latest: security("v2026.9.23"),
      list: [security("v2026.9.23")],
      compare: { "v2026.9.23": { status: "behind" } },
    });
    const next = await run(g);
    expect(next?.updateAvailable).toBe(true);
    expect(next?.mode === "release" && next.securityUpdate?.tag).toBe(
      "v2026.9.23",
    );
    expect(compares(g.calls)).toBe(1);
  });
});

// deploy/install.sh write_update_outcome is the producer
// (deploy/install-update-outcome.test.ts pins its shape).
describe("update outcome", () => {
  const note = {
    target: "v2026.10.7",
    at: "2026-10-07T12:00:00Z",
    messages: ["Restored installer-managed firewall rule: 443/tcp."],
  };
  const raw = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ ...note, ...over });

  it("reads the producer's file for the running release", () => {
    expect(UPDATE_OUTCOME_PATH).toBe(
      "/var/lib/isomux-update-public/outcome.json",
    );
    expect(parseUpdateOutcome(raw(), "v2026.10.7")).toEqual(note);
  });

  it("a note for another version, or with no running release, is no note", () => {
    expect(parseUpdateOutcome(raw(), "v2026.10.8")).toBeNull();
    expect(parseUpdateOutcome(raw(), null)).toBeNull();
  });

  it("an empty or malformed note is no note", () => {
    for (const bad of [
      raw({ messages: [] }),
      raw({ messages: [""] }),
      raw({ messages: ["ok", 3] }),
      raw({ messages: "ok" }),
      raw({ target: "main" }),
      raw({ at: "yesterday" }),
      raw({ at: 5 }),
      "[]",
      "null",
      "{",
    ]) {
      expect(parseUpdateOutcome(bad, "v2026.10.7")).toBeNull();
    }
  });

  // A release check result replaces the status: it must keep the progress
  // and the note, and a commit status carries neither.
  it("rides the release status with the progress only when present", () => {
    const release = computeReleaseStatus(
      { release: "v2026.10.7", version: "v2026.10.7" },
      { tag: "v2026.10.8", publishedAt: null, url: null },
    );
    const progress = {
      attempt: "a".repeat(32),
      phase: "build",
      result: "running",
    } as const;
    expect(withProgress(release, progress, note)).toMatchObject({
      progress,
      outcome: note,
    });
    expect(withProgress(release, null, null)).not.toHaveProperty("outcome");
    const commit = computeCommitStatus(
      { release: null, sha: "x" },
      null,
      null,
      "unknown",
    );
    const onCommit = withProgress(commit, progress, note);
    expect(onCommit).not.toHaveProperty("progress");
    expect(onCommit).not.toHaveProperty("outcome");
  });

  // Task 64773f9d: a release check result replaces the status; the
  // restart-due flag is the office's own and must ride it, in both modes.
  it("keeps the restart-due flag across a release check, in both modes", () => {
    const release = computeReleaseStatus(
      { release: "v2026.10.7", version: "v2026.10.7" },
      { tag: "v2026.10.8", publishedAt: null, url: null },
    );
    const commit = computeCommitStatus(
      { release: null, sha: "x" },
      null,
      null,
      "unknown",
    );
    for (const s of [release, commit]) {
      expect(withProgress(s, null, null, true).restartDue).toBe(true);
      expect(withProgress(s, null, null, false).restartDue).toBe(false);
      // The release check's own fields stay.
      expect(withProgress(s, null, null, true)).toMatchObject({
        mode: s.mode,
        updateAvailable: s.updateAvailable,
        current: s.current,
      });
    }
  });
});

describe("restart due (task 64773f9d)", () => {
  afterEach(() => {
    onUpdateChange(() => {});
    setRestartDue(false);
  });

  it("publishes the status when the flag changes, and only then", () => {
    setRestartDue(false);
    const seen: (boolean | undefined)[] = [];
    onUpdateChange((s) => void seen.push(s.restartDue));
    setRestartDue(true);
    expect(getUpdateStatus().restartDue).toBe(true);
    setRestartDue(true);
    setRestartDue(false);
    expect(getUpdateStatus().restartDue).toBe(false);
    expect(seen).toEqual([true, false]);
  });
});

// One office.update entry per finished attempt, so a slow or stuck update is
// visible in the office audit log without touching the box. Both the server
// that sees a failure before the stop and the new server after the restart
// can see the same record, and so can every boot after it: the log itself
// says whether the attempt is in it.
describe("auditFinishedUpdate", () => {
  const roots: string[] = [];
  const handles: Database[] = [];
  afterEach(() => {
    for (const db of handles.splice(0)) db.close();
    for (const root of roots.splice(0)) removeStateDir(root);
  });
  function store() {
    const root = mkdtempSync(join(tmpdir(), "update-audit-test-"));
    roots.push(root);
    const db = openOfficeDatabase(join(root, "office.sqlite"));
    handles.push(db);
    return createAuditStore(db);
  }
  const T0 = 1_800_000_000;
  const A1 = "a".repeat(32);
  const A2 = "b".repeat(32);
  const finished = (over: Partial<ProgressRecord> = {}): ProgressRecord => ({
    attempt: A1,
    phase: "finalize",
    result: "ok",
    pid: 4242,
    pidStart: "777",
    boot: "0f0e0d0c-0b0a-0908-0706-050403020100",
    target: "v2026.11.5",
    started: T0,
    phases: [
      ["validate", T0],
      ["fetch", T0 + 3],
      ["deps", T0 + 10],
      ["checkout", T0 + 130],
      ["stop", T0 + 200],
      ["start", T0 + 202],
      ["readiness", T0 + 203],
      ["finalize", T0 + 238],
    ],
    ended: T0 + 240,
    ...over,
  });
  const updates = (audit: ReturnType<typeof store>) =>
    audit.list({ operation: "office.update" }).items;

  it("records the attempt, its result and each phase's seconds", () => {
    const audit = store();
    auditFinishedUpdate(finished(), audit);
    const items = updates(audit);
    expect(items).toHaveLength(1);
    const [entry] = items;
    expect(entry.actor.kind).toBe("updater");
    expect(entry.targets).toContain("v2026.11.5");
    expect(entry.update).toEqual({
      attempt: A1,
      target: "v2026.11.5",
      result: "ok",
      started: T0 * 1000,
      ended: (T0 + 240) * 1000,
      phases: [
        { phase: "validate", seconds: 3 },
        { phase: "fetch", seconds: 7 },
        { phase: "deps", seconds: 120 },
        { phase: "checkout", seconds: 70 },
        { phase: "stop", seconds: 2 },
        { phase: "start", seconds: 1 },
        { phase: "readiness", seconds: 35 },
        { phase: "finalize", seconds: 2 },
      ],
    });
    // Findable by its attempt: the entry is the attempt's record.
    expect(audit.list({ targetId: `update:${A1}` }).items).toHaveLength(1);
  });

  it("an attempt already in the log is not recorded again", () => {
    const audit = store();
    auditFinishedUpdate(finished({ result: "failed", ended: T0 + 900 }), audit);
    auditFinishedUpdate(finished({ result: "failed", ended: T0 + 900 }), audit);
    // A later boot reads the same file again.
    auditFinishedUpdate(finished({ result: "failed", ended: T0 + 900 }), audit);
    expect(updates(audit)).toHaveLength(1);
    auditFinishedUpdate(finished({ attempt: A2 }), audit);
    expect(updates(audit).map((e) => e.update?.attempt)).toEqual([A2, A1]);
  });

  // Durable for the owner after the update screen is gone (task 0cee48c9).
  it("a failed attempt keeps the updater's message", () => {
    const audit = store();
    const message = "checkout is dirty: /opt/isomux (changed: a.txt)";
    auditFinishedUpdate(
      finished({ result: "failed", phase: "validate", message }),
      audit,
    );
    expect(updates(audit)[0]?.update).toMatchObject({
      attempt: A1,
      result: "failed",
      message,
    });
  });

  it("an updater that died before its end leaves the last phase open", () => {
    const audit = store();
    const rec = finished({ result: "failed", phase: "build" });
    delete rec.ended;
    rec.phases = [
      ["validate", T0],
      ["build", T0 + 50],
    ];
    auditFinishedUpdate(rec, audit);
    expect(updates(audit)[0]?.update).toEqual({
      attempt: A1,
      target: "v2026.11.5",
      result: "failed",
      started: T0 * 1000,
      ended: null,
      phases: [
        { phase: "validate", seconds: 50 },
        { phase: "build", seconds: null },
      ],
    });
  });

  it("an older updater's record or an unfinished one is not recorded", () => {
    const audit = store();
    const older = finished();
    delete older.started;
    delete older.phases;
    delete older.ended;
    delete older.target;
    auditFinishedUpdate(older, audit);
    auditFinishedUpdate(finished({ attempt: A2, result: "running" }), audit);
    expect(updates(audit)).toEqual([]);
    // The same store records a finished attempt, so the case above is a
    // refusal, not a broken store.
    auditFinishedUpdate(finished(), audit);
    expect(updates(audit)).toHaveLength(1);
  });
});
