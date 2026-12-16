import { describe, expect, it } from "bun:test";
import { FakeSdkClient } from "../test-support/fake-sdk-client.ts";
import { createClaudeBackend } from "./claude";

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
