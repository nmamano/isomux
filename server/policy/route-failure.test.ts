// A route whose policy decision fails (task 00d83732, slice 2): the executor
// answers 500 with the failure's code, for every caller, a member's own
// session too. An ordinary refusal stays 403 (routes-api-token-replies.test.ts,
// routes-table-apps.test.ts). The decision itself: core.test.ts.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { startTestServer, type TestServer } from "../test-support/harness.ts";
import {
  restoreShippedCedarPolicies,
  setCedarPoliciesForTest,
  shippedPolicyText,
  unloadCedarPoliciesForTest,
} from "./cedar.ts";
import { POLICY_FACTS_INVALID, POLICY_IDS } from "./core.ts";
import { takePolicyEvents } from "./policy-events.ts";

const POLICY_ENGINE_ERROR = "policy_engine_error";

let server: TestServer | null = null;
let changed = false;
afterEach(async () => {
  if (changed) restoreShippedCedarPolicies();
  changed = false;
  await server?.stop();
  server = null;
});

async function office(): Promise<{ srv: TestServer; session: string }> {
  const srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  return { srv, session: owner.rawSessionId };
}

async function listAgents(
  srv: TestServer,
  session: string,
): Promise<{ status: number; code: unknown }> {
  const res = await srv.http("/agents", { rawSessionId: session });
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: unknown };
  } | null;
  return { status: res.status, code: body?.error?.code };
}

describe("a policy decision that fails is a 500 at the route", () => {
  test("facts-invalid: 500 policy_facts_invalid, recorded", async () => {
    const { srv, session } = await office();
    // Enabling condition: the member lists the agents.
    expect((await listAgents(srv, session)).status).toBe(200);
    // A route-facts-invalid rule that fires on every call: the executor
    // cannot tell it from a loader bug, which is the point.
    const id = `@id("${POLICY_IDS.routeFactsInvalid}")`;
    const text = shippedPolicyText();
    expect(text).toContain(id);
    changed = true;
    setCedarPoliciesForTest(
      `${text.replace(id, `@id("planted-shipped-facts-invalid")`)}
${id}
forbid (principal, action == Action::"route.call", resource);
`,
    );
    const error = spyOn(console, "error").mockImplementation(() => {});
    let got: { status: number; code: unknown };
    try {
      got = await listAgents(srv, session);
    } finally {
      error.mockRestore();
    }
    expect(got).toEqual({ status: 500, code: POLICY_FACTS_INVALID });
    expect(
      takePolicyEvents().some(
        (e) => e.kind === "facts-invalid" && e.action === "route.call",
      ),
    ).toBe(true);
  });

  test("no rule set loaded: 500 policy_engine_error, recorded", async () => {
    const { srv, session } = await office();
    expect((await listAgents(srv, session)).status).toBe(200);
    changed = true;
    unloadCedarPoliciesForTest();
    const error = spyOn(console, "error").mockImplementation(() => {});
    let got: { status: number; code: unknown };
    try {
      got = await listAgents(srv, session);
    } finally {
      error.mockRestore();
    }
    expect(got).toEqual({ status: 500, code: POLICY_ENGINE_ERROR });
    // A new rules load builds the caller's capability set first (slice 23,
    // server/policy/capabilities.ts), so that is the decision that fails.
    expect(
      takePolicyEvents().some(
        (e) => e.kind === "engine-error" && e.action === "capability.hold",
      ),
    ).toBe(true);
  });
});
