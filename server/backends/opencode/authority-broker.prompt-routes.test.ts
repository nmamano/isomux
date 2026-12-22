// Keep every documented office route in step with the route table and broker.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OpenCodeAuthorityBroker } from "./authority-broker.ts";
import { buildSystemPrompt } from "../../system-prompt.ts";
import {
  AGENT_REFERENCE_TOPICS,
  agentReferenceContent,
} from "../../agent-reference.ts";

import {
  API_ROUTES,
  PUBLIC_ROUTES,
  type RouteDef,
} from "../../routes/table.ts";
import { matchRoute } from "../../routes/match.ts";
import { agentCapabilities } from "../../policy/capabilities.ts";

// Built at load, as the server does at boot: the first call loads the policy
// rules, and that is not part of the test's time.
const AGENT_CAPABILITIES = agentCapabilities(true);

// Independent expectation: changing the broker predicate must fail this test.
function agentStageOne(route: RouteDef): boolean {
  if (route.auth.kind === "authenticated") return true;
  if (route.auth.kind !== "capability") return false;
  const required =
    typeof route.auth.requiredCapability === "string"
      ? [route.auth.requiredCapability]
      : route.auth.requiredCapability;
  return required.some((cap) => AGENT_CAPABILITIES.includes(cap));
}

// The broker admits this many calls per activate(), then answers 429.
const CALLS_PER_ACTIVATION = 32;

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

type Occurrence = { route: string; where: string };

function documentedRoutes(): Occurrence[] {
  const prompt = buildSystemPrompt(
    "Agent",
    "agent-x",
    "Room",
    "room-1",
    null,
    null,
    null,
    "owner",
    null,
    true,
    null,
    "opencode",
  );
  expect(prompt).not.toMatch(/not available to OpenCode agents/i);
  const found: Occurrence[] = [];
  for (const command of prompt.split(/(?=\bcurl )/)) {
    if (!command.startsWith("curl ")) continue;
    const url = /http:\/\/isomux(\/[^\s"'?]*)/.exec(command);
    if (!url) continue;
    const method = /-X (\w+)/.exec(command)?.[1] ?? "GET";
    found.push({
      route: `${method} ${url[1]}`,
      where: "prompt",
    });
  }
  // The reference route serves the same bytes to every engine, so this is
  // the text an OpenCode agent reads.
  const privileged = {
    scope: "agent",
    agentId: "agent-x",
    userId: "u1",
    role: "owner",
    capabilities: AGENT_CAPABILITIES,
  } as const;
  const span = /`(GET|HEAD|POST|PUT|PATCH|DELETE) (\/[^`\s?]*)`/g;
  for (const topic of Object.keys(AGENT_REFERENCE_TOPICS)) {
    const markdown = agentReferenceContent(privileged, topic);
    if (typeof markdown !== "string") throw new Error(`${topic} unreadable`);
    expect(markdown, topic).not.toMatch(/not available to OpenCode agents/i);
    // Exact `METHOD /path` spans. The route-table test pins every agent route
    // in that form, so shorthand spans with {a,b} or a|b add nothing here.
    for (const match of markdown.matchAll(span)) {
      if (/[{|]/.test(match[2])) continue;
      found.push({
        route: `${match[1]} ${match[2]}`,
        where: topic,
      });
    }
  }
  return found;
}

async function status(
  socketPath: string,
  handle: string,
  method: string,
  path: string,
) {
  return await new Promise<number>((resolve, reject) => {
    let text = "";
    void Bun.connect({
      unix: socketPath,
      socket: {
        open(socket) {
          socket.write(
            `${method} ${path} HTTP/1.1\r\nHost: isomux\r\nX-Isomux-Turn: ${handle}\r\n\r\n`,
          );
        },
        data(_socket, chunk) {
          text += chunk.toString();
        },
        close() {
          resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]));
        },
        error(_socket, error) {
          reject(error);
        },
      },
    }).catch(reject);
  });
}

describe("OpenCode broker allowlist", () => {
  it("admits documented and table routes exactly when agent stage one allows them", async () => {
    const root = mkdtempSync(join(tmpdir(), "isomux-broker-prompt-routes-"));
    const socketPath = join(root, "private", "authority.sock");
    const upstream = Bun.serve({
      port: 0,
      fetch: () => Response.json({ ok: true }),
    });
    const broker = new OpenCodeAuthorityBroker(
      socketPath,
      process.getuid?.() ?? -1,
      `http://127.0.0.1:${upstream.port}`,
    );
    cleanup.push(async () => {
      broker.close();
      await upstream.stop(true);
      rmSync(root, { recursive: true, force: true });
    });
    const binding = broker.bind("agent-x", "token-x");

    const occurrences = documentedRoutes();
    const routes = [...new Set(occurrences.map((o) => o.route))].sort();
    // Guards against a prompt, reference, or parser change that leaves
    // nothing to check.
    expect(routes).toContain("GET /api/agent-reference/<page>");
    expect(routes).toContain("GET /agents");
    expect(routes).toContain("DELETE /api/skills/file");
    expect(routes).toContain("POST /api/apps");
    expect(routes).toContain("GET /api/rooms/:roomId/chat");
    expect(routes).toContain("GET /api/users/:username/instructions");
    expect(routes).toContain("PUT /api/users/:username/instructions");
    expect(routes).toContain("GET /api/apps/:name");
    expect(routes).toContain("POST /api/apps/:name/start");
    expect(routes).toContain("POST /api/api-token-inboxes/:tokenId/messages");

    // One request per distinct "METHOD path" text: most documented routes are
    // spelled as in the table. Every source keeps its own expected status.
    const expectedByRoute = new Map<string, Map<string, number>>();
    const expectStatus = (route: string, source: string, expected: number) => {
      const sources = expectedByRoute.get(route) ?? new Map<string, number>();
      sources.set(source, expected);
      expectedByRoute.set(route, sources);
    };
    for (const route of [...API_ROUTES, ...PUBLIC_ROUTES])
      expectStatus(
        `${route.method} ${route.path}`,
        route.opId,
        agentStageOne(route) ? 200 : 403,
      );
    for (const { route, where } of occurrences) {
      const [method, path] = route.split(" ");
      const matched = matchRoute(API_ROUTES, method, path);
      // A documented route cannot silently become an unknown-route exception.
      // GET /agents included: it is a table route (task d0d38eb9).
      expect(matched !== null, `${where}: ${route}`).toBe(true);
      expectStatus(
        route,
        where,
        matched && agentStageOne(matched.route) ? 200 : 403,
      );
    }

    const requests = [...expectedByRoute];
    for (let at = 0; at < requests.length; at += CALLS_PER_ACTIVATION) {
      const handle = binding.activate(process.pid);
      await Promise.all(
        requests
          .slice(at, at + CALLS_PER_ACTIVATION)
          .map(async ([route, sources]) => {
            const [method, path] = route.split(" ");
            const actual = await status(socketPath, handle, method, path);
            for (const [source, expected] of sources)
              expect(actual, `${source}: ${route}`).toBe(expected);
          }),
      );
    }
    // A specific user-only refusal also guards against replacing the predicate
    // with true, independently of the route table above.
    expect(
      await status(
        socketPath,
        binding.activate(process.pid),
        "PUT",
        "/api/agents/agent-x/privileged",
      ),
    ).toBe(403);
  });
});
