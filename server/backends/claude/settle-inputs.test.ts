// ClaudeSession.settleInputs (task de7a5f14): which of the inputs a dead
// process took the stored conversation holds. The real SDK reader over a
// transcript on disk, so the uuids are read where the CLI writes them (the
// CLI keeps a streamed message's uuid on its line: probe, Claude 2.1.322).

import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_ROOT } from "../../config.ts";
import { claudeProjectDir } from "../../cwd-utils.ts";
import { removeStateDir } from "../../test-support/temp-state.ts";
import { FakeSdkClient } from "../../test-support/fake-sdk-client.ts";
import { ClaudeSession, realV1SdkClient } from "../claude.ts";

const minimalSdkOpts = () => ({
  model: "claude-opus-4-8",
  pathToClaudeCodeExecutable: "/bin/echo",
  permissionMode: "default" as const,
});

describe("ClaudeSession settleInputs", () => {
  const reader = () =>
    Object.assign(new FakeSdkClient(), {
      getSessionMessages: realV1SdkClient.getSessionMessages,
    });
  const roots: string[] = [];
  afterAll(() => roots.forEach((r) => removeStateDir(r)));

  function transcriptAt(
    lines: { type: "user" | "assistant"; uuid: string }[] | null,
  ) {
    const home = mkdtempSync(join(STATE_ROOT, "claude-settle-"));
    roots.push(home);
    const cwd = join(home, "cwd");
    const env = { CLAUDE_CONFIG_DIR: join(home, "config") };
    const sessionId = crypto.randomUUID();
    const dir = claudeProjectDir(cwd, env);
    mkdirSync(dir, { recursive: true });
    if (lines) {
      let parent: string | null = null;
      const text = lines
        .map((line) => {
          const row = {
            type: line.type,
            uuid: line.uuid,
            parentUuid: parent,
            sessionId,
            isSidechain: false,
            timestamp: new Date().toISOString(),
            message:
              line.type === "user"
                ? { role: "user", content: `input ${line.uuid}` }
                : {
                    role: "assistant",
                    content: [{ type: "text", text: "ok" }],
                  },
          };
          parent = line.uuid;
          return JSON.stringify(row) + "\n";
        })
        .join("");
      writeFileSync(join(dir, `${sessionId}.jsonl`), text);
    }
    const session = new ClaudeSession(
      "test-agent",
      reader(),
      { ...minimalSdkOpts(), cwd, env },
      sessionId,
    );
    return session;
  }

  // MUTANTS: every id answered as saved (dies on the absent one); the
  // assistant lines counted (dies on the assistant uuid).
  it("answers with the inputs the stored conversation holds", async () => {
    const [a, b, answer, absent] = Array.from({ length: 4 }, () =>
      crypto.randomUUID(),
    );
    const session = transcriptAt([
      { type: "user", uuid: a },
      { type: "assistant", uuid: answer },
      { type: "user", uuid: b },
    ]);
    try {
      expect(await session.settleInputs!([a, absent, b, answer])).toEqual(
        new Set([a, b]),
      );
    } finally {
      session.close();
    }
  });

  // No conversation to read: the CLI may have swept the file, which the
  // office puts back at the resume, so "none saved" would send everything
  // twice. MUTANT: an empty set for a missing or empty transcript.
  for (const [what, lines] of [
    ["a missing transcript", null],
    ["a transcript with no messages", []],
  ] as const) {
    it(`cannot tell for ${what}`, async () => {
      const session = transcriptAt(lines === null ? null : [...lines]);
      try {
        expect(await session.settleInputs!([crypto.randomUUID()])).toBeNull();
      } finally {
        session.close();
      }
    });
  }
});
