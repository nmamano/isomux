import { describe, expect, it } from "bun:test";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";
import { createClaudeBackend, primeClaudeStartProbe } from "./claude";
import { officeAgentHost, setOfficeAgentHost } from "../agent-host.ts";
import { setVendorReach, vendorReach, type Reach } from "./vendor-reach.ts";

// WebFetch's domain check (task 1e1530e3): Claude Code asks api.anthropic.com
// about each domain before WebFetch, on every route. An office that does not
// use Anthropic directly launches its sessions with the check skipped; an
// office on Anthropic keeps it. The route is the env the session runs with,
// the office base env when the agent has none of its own.
describe("Claude WebFetch domain check by route", () => {
  const BEDROCK = { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" };
  const opts = (env?: Record<string, string>) => ({
    agentId: "preflight-test",
    effort: "low",
    cwd: "/tmp",
    systemPrompt: "sys",
    modelFamily: "sonnet",
    permissionMode: "default",
    env,
  });
  // The settings of a create and a resume, in that order.
  function launches(env?: Record<string, string>) {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    backend.createSession(opts(env));
    backend.resumeSession("preflight-session", opts(env));
    return [
      fake.createCalls[0].opts.settings,
      fake.resumeCalls[0].opts.settings,
    ];
  }
  async function withBase(
    base: Record<string, string>,
    body: () => void,
  ): Promise<void> {
    const { officeAgentHost, setOfficeAgentHost } =
      await import("../agent-host.ts");
    const host = officeAgentHost();
    setOfficeAgentHost({ ...host, baseEnv: () => base });
    try {
      body();
    } finally {
      setOfficeAgentHost(host);
    }
  }
  const LAUNCH_BASE = {
    autoMemoryEnabled: false,
    env: { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" },
  };

  for (const [route, env] of [
    ["Bedrock", BEDROCK],
    ["Vertex", { CLAUDE_CODE_USE_VERTEX: "true" }],
    ["Foundry", { CLAUDE_CODE_USE_FOUNDRY: "1" }],
    ["a gateway", { ANTHROPIC_BASE_URL: "https://llm-gateway.example.com" }],
  ] as const) {
    it(`skips the check on ${route}, launch settings kept`, () => {
      for (const settings of launches(env)) {
        expect(settings).toMatchObject({
          ...LAUNCH_BASE,
          skipWebFetchPreflight: true,
        });
      }
    });
  }

  it("keeps the check on Anthropic, also after a launch that skips it", () => {
    // The Bedrock launch first: a skip written into the shared base object
    // would show up in the Anthropic launches after it.
    launches(BEDROCK);
    const anthropic: Record<string, string>[] = [
      {},
      { ANTHROPIC_BASE_URL: "https://api.anthropic.com" },
    ];
    for (const env of anthropic) {
      for (const settings of launches(env)) {
        expect(settings).toMatchObject(LAUNCH_BASE);
        expect(settings).not.toHaveProperty("skipWebFetchPreflight");
      }
    }
  });

  it("decides from the office base env when the agent has no env", async () => {
    await withBase(BEDROCK, () => {
      for (const settings of launches()) {
        expect(settings).toMatchObject({ skipWebFetchPreflight: true });
      }
    });
    await withBase({}, () => {
      for (const settings of launches()) {
        expect(settings).not.toHaveProperty("skipWebFetchPreflight");
      }
    });
  });
});

// Claude Code on a gateway route calls api.anthropic.com at start and waits
// about 10 s for it when a firewall drops the host (task 7fb543c9). When the
// host is silent, the launch turns on Claude Code's switch for non-essential
// traffic; a refused host costs nothing, so it keeps the calls. Other routes
// make no such call and never ask.
describe("Claude start call to Anthropic on a gateway route", () => {
  const SWITCH = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";
  const BASE_ENV = { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" };
  const GATEWAY = { ANTHROPIC_BASE_URL: "https://llm-gateway.example.com" };
  const OTHER_ROUTES: [string, Record<string, string>][] = [
    ["Anthropic", {}],
    ["Anthropic by URL", { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }],
    ["Bedrock", { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" }],
    ["Vertex", { CLAUDE_CODE_USE_VERTEX: "true" }],
    ["Foundry", { CLAUDE_CODE_USE_FOUNDRY: "1" }],
  ];

  // The hosts asked about while `body` runs, every one answered `answer`.
  async function withReach(
    answer: Reach,
    body: () => Promise<void> | void,
  ): Promise<string[]> {
    const asked: string[] = [];
    const ask = (host: string): Reach => {
      asked.push(host);
      return answer;
    };
    const before = vendorReach();
    setVendorReach({ reachNow: ask, reach: async (host) => ask(host) });
    try {
      await body();
    } finally {
      setVendorReach(before);
    }
    return asked;
  }

  // The settings of a create, a resume and a one-shot, in that order. With
  // no env, each takes the office base env.
  async function launches(env?: Record<string, string>) {
    const fake = new FakeSdkClient();
    const backend = createClaudeBackend(fake);
    const opts = {
      agentId: "start-call-test",
      effort: "low",
      cwd: "/tmp",
      systemPrompt: "sys",
      modelFamily: "sonnet",
      permissionMode: "default",
      env,
    };
    backend.createSession(opts);
    backend.resumeSession("start-call-session", opts);
    await backend.oneShotPrompt("p", { modelFamily: "haiku", env });
    return [
      fake.createCalls[0].opts.settings,
      fake.resumeCalls[0].opts.settings,
      fake.oneShotCalls[0].settings,
    ];
  }

  async function withBase(
    base: Record<string, string>,
    body: () => Promise<void>,
  ): Promise<void> {
    const host = officeAgentHost();
    setOfficeAgentHost({ ...host, baseEnv: () => base });
    try {
      await body();
    } finally {
      setOfficeAgentHost(host);
    }
  }

  it("turns on the switch for each launch when api.anthropic.com is silent", async () => {
    let all: unknown[] = [];
    const asked = await withReach("silent", async () => {
      all = [...(await launches(GATEWAY))];
      await withBase(GATEWAY, async () => {
        all.push(...(await launches()));
      });
    });
    expect(all).toHaveLength(6);
    for (const settings of all) {
      expect(settings).toMatchObject({
        autoMemoryEnabled: false,
        skipWebFetchPreflight: true,
      });
      expect((settings as { env: unknown }).env).toEqual({
        ...BASE_ENV,
        [SWITCH]: "1",
      });
    }
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(["api.anthropic.com"]));
  });

  for (const answer of ["answered", "refused"] as const) {
    it(`keeps the start calls when api.anthropic.com is ${answer}`, async () => {
      let all: unknown[] = [];
      const asked = await withReach(answer, async () => {
        all = await launches(GATEWAY);
      });
      expect(all).toHaveLength(3);
      for (const settings of all)
        expect((settings as { env: unknown }).env).toEqual(BASE_ENV);
      expect(asked.length).toBeGreaterThan(0);
      expect(new Set(asked)).toEqual(new Set(["api.anthropic.com"]));
    });
  }

  it("never asks on the other routes, also after a gateway launch turned the switch on", async () => {
    for (const [route, env] of OTHER_ROUTES) {
      let gateway: unknown[] = [];
      let other: unknown[] = [];
      const asked: string[] = [];
      asked.push(
        ...(await withReach("silent", async () => {
          // The gateway launch first: a switch written into the shared
          // launch settings would show in the launches after it.
          gateway = await launches(GATEWAY);
        })),
      );
      expect(gateway).toHaveLength(3);
      for (const settings of gateway)
        expect((settings as { env: object }).env).toHaveProperty(SWITCH);
      expect(asked.length).toBeGreaterThan(0);
      const askedOther = await withReach("silent", async () => {
        other = await launches(env);
      });
      expect(other).toHaveLength(3);
      for (const settings of other)
        expect([route, (settings as { env: unknown }).env]).toEqual([
          route,
          BASE_ENV,
        ]);
      expect([route, askedOther]).toEqual([route, []]);
    }
  });

  it("starts the probe at boot on a gateway route only", async () => {
    expect(
      await withReach("answered", () => primeClaudeStartProbe(GATEWAY)),
    ).toEqual(["api.anthropic.com"]);
    for (const [route, env] of OTHER_ROUTES)
      expect([
        route,
        await withReach("answered", () => primeClaudeStartProbe(env)),
      ]).toEqual([route, []]);
  });
});
