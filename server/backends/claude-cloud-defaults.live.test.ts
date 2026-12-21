// Claude cloud defaults, live tier (ISOMUX_TEST_LIVE=1), task 5e52d2c5: the
// model the bundled Claude Code sends on Bedrock and Vertex, per region and
// family, against the model Isomux shows for it (claudeFamilyModels, which
// also decides the effort and Auto limits). The family aliases resolve
// inside the CLI and differ per region, and an SDK bump can move them, so
// this runs the real CLI. Run it at every SDK bump (model release rule,
// internal-docs/model-discovery-design.md).
//
// No model is called and no cloud account is needed: the Bedrock and Vertex
// base URLs are a local server that records each request and refuses it, and
// the CLI skips cloud auth.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

import { createClaudeBackend, realV1SdkClient } from "./claude.ts";
import {
  claudeFamilyModels,
  limitedClaudeFamilies,
} from "./claude-install-check.ts";
import { CLAUDE_NATIVE_BIN } from "../engine-binaries.ts";
import { LIVE } from "../test-support/live-gate.ts";
import {
  MODEL_FAMILIES,
  claudeModelFor,
  type ModelFamily,
} from "../../shared/types.ts";

type Env = { [key: string]: string | undefined };

// "opus 5.6" for any Anthropic id or provider profile of a model.
function modelOf(id: string, family: string): string | undefined {
  const m = id.match(new RegExp(`claude-${family}-(\\d+)-(\\d+)(?!\\d)`));
  return m ? `${family} ${m[1]}.${m[2]}` : undefined;
}

// Starts a recorder, runs `turn` against it, and returns the models of
// `family` the turn streamed from: the model in a Bedrock
// invoke-with-response-stream or a Vertex streamRawPredict path. The CLI
// also probes older models with plain invoke and rawPredict calls; those are
// not the turn.
async function sentModels(
  family: string,
  cloudEnv: (base: string) => Env,
  turn: (env: Env) => Promise<void>,
): Promise<string[]> {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      // A Bedrock id can hold a colon (…-v1:0); a Vertex method follows one.
      const model = (path.match(
        /\/model\/([^/]+)\/invoke-with-response-stream$/,
      ) ?? path.match(/\/models\/([^/:]+):streamRawPredict$/))?.[1];
      if (model) seen.push(model);
      return Response.json(
        {
          type: "error",
          error: { type: "invalid_request_error", message: "recorded" },
        },
        { status: 400 },
      );
    },
  });
  const home = mkdtempSync(join(tmpdir(), "claude-cloud-live-"));
  mkdirSync(join(home, ".claude"));
  try {
    await turn({
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      DISABLE_TELEMETRY: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_MAX_RETRIES: "0",
      ...cloudEnv(`http://127.0.0.1:${server.port}`),
    });
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
  return [
    ...new Set(seen.flatMap((text) => modelOf(text, family) ?? [])),
  ].sort();
}

// One Isomux turn on `family`, as an agent runs it: the backend applies the
// cloud defaults and passes the family alias.
async function isomuxTurn(family: ModelFamily, env: Env): Promise<void> {
  const session = createClaudeBackend(realV1SdkClient).createSession({
    agentId: `cloud-live-${family}`,
    cwd: env.HOME!,
    systemPrompt: "",
    modelFamily: family,
    effort: "low",
    permissionMode: "default",
    env,
  });
  const done = (async () => {
    try {
      for await (const ev of session.stream())
        if (ev.kind === "turn_completed" || ev.kind === "error") return;
    } catch {}
  })();
  try {
    await session.send("Reply OK.");
    await Promise.race([
      done,
      Bun.sleep(45_000).then(() => {
        throw new Error("the turn did not end");
      }),
    ]);
  } finally {
    session.close();
    await done;
  }
}

// One turn of the bare CLI on the alias, with no Isomux pins.
async function cliTurn(family: string, env: Env): Promise<void> {
  async function* prompt() {
    yield {
      type: "user" as const,
      message: { role: "user" as const, content: "Reply OK." },
      parent_tool_use_id: null,
      session_id: "",
    };
  }
  const q = query({
    prompt: prompt(),
    options: {
      env,
      cwd: env.HOME!,
      model: family,
      settingSources: [],
      persistSession: false,
      pathToClaudeCodeExecutable: CLAUDE_NATIVE_BIN,
    },
  });
  try {
    for await (const m of q) if (m.type === "result") break;
  } catch {
  } finally {
    q.close();
  }
}

const bedrock = (region: string) => (base: string) => ({
  CLAUDE_CODE_USE_BEDROCK: "1",
  AWS_REGION: region,
  CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1",
  ANTHROPIC_BEDROCK_BASE_URL: base,
});
const vertex = (region: string) => (base: string) => ({
  CLAUDE_CODE_USE_VERTEX: "1",
  CLOUD_ML_REGION: region,
  ANTHROPIC_VERTEX_PROJECT_ID: "cloud-live",
  CLAUDE_CODE_SKIP_VERTEX_AUTH: "1",
  ANTHROPIC_VERTEX_BASE_URL: base,
});

// One region of each geo of CLAUDE_BEDROCK_GEO_REGIONS, a region in none,
// and the Vertex multi-regions plus a regional endpoint.
const REGIONS: [string, (base: string) => Env][] = [
  ...[
    "us-east-1",
    "ca-central-1",
    "eu-west-1",
    "ap-southeast-2",
    "ap-northeast-1",
    "ap-south-1",
    "ap-southeast-1",
    "sa-east-1",
  ].map((r): [string, (base: string) => Env] => [`Bedrock ${r}`, bedrock(r)]),
  ...["global", "us", "eu", "us-east5"].map(
    (r): [string, (base: string) => Env] => [`Vertex ${r}`, vertex(r)],
  ),
];

// A Bedrock region in no geo goes through the global profile, which Isomux
// never pins and cannot predict per model, so an unpinned sonnet there shows
// the old CLI default and stays limited: an older model than it runs, never a
// newer one.
const SHOWN_OLDER: Record<string, string[]> = {
  "Bedrock sa-east-1": ["sonnet"],
};

const versionOf = (model: string | undefined) =>
  Number(
    model
      ?.match(/(\d+)\.(\d+)$/)
      ?.slice(1)
      .join(".") ?? NaN,
  );

describe.skipIf(!LIVE)("Claude cloud defaults, live", () => {
  for (const [name, cloudEnv] of REGIONS) {
    test(`${name}: each family shows the model the CLI sends`, async () => {
      const results = await Promise.all(
        MODEL_FAMILIES.map(async ({ family }) => {
          const sent = await sentModels(family, cloudEnv, (env) =>
            isomuxTurn(family, env),
          );
          const env = cloudEnv("http://x");
          const shown = modelOf(
            claudeModelFor(family, claudeFamilyModels(env)),
            family,
          );
          const limited = limitedClaudeFamilies(env).includes(family);
          return { family, sent, shown, limited };
        }),
      );
      // The enabling condition: each turn reached the recorder.
      expect(
        results.filter(({ sent }) => sent.length === 0).map((r) => r.family),
      ).toEqual([]);
      const older = SHOWN_OLDER[name] ?? [];
      expect(
        results
          .filter(({ family, sent, shown, limited }) =>
            older.includes(family)
              ? !(
                  sent.length === 1 &&
                  versionOf(shown) < versionOf(sent[0]) &&
                  limited
                )
              : sent.join() !== shown,
          )
          .map(
            ({ family, sent, shown }) =>
              `${family}: sent ${sent}, shown ${shown}`,
          ),
      ).toEqual([]);
    }, 60_000);
  }

  // The opus pins hold the model the alias picks by itself, so they change
  // no model; at an SDK bump this names each region where the CLI moved.
  test("the opus pins match the alias's own model", async () => {
    const mismatches: string[] = [];
    await Promise.all(
      REGIONS.map(async ([name, cloudEnv]) => {
        const [own, pinned] = await Promise.all([
          sentModels("opus", cloudEnv, (env) => cliTurn("opus", env)),
          sentModels("opus", cloudEnv, (env) => isomuxTurn("opus", env)),
        ]);
        expect(own.length).toBeGreaterThan(0);
        if (own.join() !== pinned.join())
          mismatches.push(`${name}: CLI ${own}, Isomux ${pinned}`);
      }),
    );
    expect(mismatches).toEqual([]);
  }, 90_000);
});
