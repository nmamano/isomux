// A ClaudeSession over FakeSdkClient, for the server/backends/claude.*.test.ts files.

import type {
  CanUseTool,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeSession } from "../backends/claude";
import { FakeSdkClient, type FakeSdkConversation } from "./fake-sdk-client.ts";

export function minimalSdkOpts() {
  return {
    model: "claude-opus-4-8",
    pathToClaudeCodeExecutable: "/bin/echo",
    cwd: "/tmp",
    permissionMode: "default" as const,
  };
}

export function makeSession(
  fake: FakeSdkClient,
  resumeSessionId?: string,
): {
  session: ClaudeSession;
  conv: FakeSdkConversation;
  canUseTool: CanUseTool;
} {
  const session = new ClaudeSession(
    "test-agent",
    fake,
    minimalSdkOpts(),
    resumeSessionId,
  );
  const conv = fake.conversations.at(-1)!;
  const opts = resumeSessionId
    ? fake.resumeCalls.at(-1)!.opts
    : fake.createCalls.at(-1)!.opts;
  const canUseTool = opts.canUseTool!;
  return { session, conv, canUseTool };
}

export function nextEvent<T extends { kind: string }>(
  it: AsyncIterator<T>,
): Promise<T | undefined> {
  return it.next().then((r) => (r.done ? undefined : r.value));
}

export function fakeCallOpts(
  toolUseID: string,
  extras: {
    suggestions?: PermissionUpdate[];
    title?: string;
    description?: string;
    decisionReason?: string;
    // Not in the public CanUseTool type: sdk.mjs copies it from the control
    // request (SDK 0.3.322), e.g. "safetyCheck" or "rule".
    decisionReasonType?: string;
    matchedAskRule?: Parameters<CanUseTool>[2]["matchedAskRule"];
    signal?: AbortSignal;
  } = {},
): Parameters<CanUseTool>[2] {
  const opts: Parameters<CanUseTool>[2] = {
    toolUseID,
    // Required since SDK 0.3.219: the control_request envelope's request_id.
    // Derived from toolUseID so the fixture stays deterministic and each
    // approval in a test gets a distinct value.
    requestId: `req-${toolUseID}`,
    signal: extras.signal ?? new AbortController().signal,
    suggestions: extras.suggestions,
    title: extras.title,
    description: extras.description,
    decisionReason: extras.decisionReason,
    matchedAskRule: extras.matchedAskRule,
  };
  return extras.decisionReasonType === undefined
    ? opts
    : Object.assign(opts, { decisionReasonType: extras.decisionReasonType });
}
