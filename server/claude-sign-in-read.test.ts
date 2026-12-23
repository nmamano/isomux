// The end monitor's read of one sign-in (task e37cfbbf): what a file on disk
// says, which failures say nothing, and on macOS how often the CLI is asked.
// A failed read that says "signed_out" would drop the record, and one end
// would ring a second time.

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTH_STATUS_REREAD_MS,
  createClaudeSignInReader,
  type ClaudeAuthStatus,
} from "./claude-sign-in-read.ts";
import { localAgentFs, type AgentFs } from "./agent-host.ts";
import { buildEnvForUserId } from "./env-loader.ts";
import { forgetMemberHost, hostFor } from "./member-hosts.ts";
import { isolateMember } from "./test-support/member-host-fixture.ts";
import { createMember, deleteUserById } from "./users.ts";

const END = Date.parse("2027-01-19T22:43:00Z");
const file = (token: string, rest: object = {}) =>
  JSON.stringify({
    claudeAiOauth: {
      accessToken: token,
      refreshToken: token,
      refreshTokenExpiresAt: END,
      ...rest,
    },
  });
const LIVE = file("t");
const OVER = file("", { loginEnded: "time_limit" });
const EMPTY = file("");

const dirs: string[] = [];
const signIn = (text?: string, extra: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "sign-in-read-"));
  dirs.push(dir);
  if (text !== undefined) writeFileSync(join(dir, ".credentials.json"), text);
  return { dir, env: { ...extra, CLAUDE_CONFIG_DIR: dir } };
};
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function cli() {
  const s = {
    now: 0,
    calls: [] as Record<string, string | undefined>[],
    answer: { state: "signed_in", endsAt: END } as ClaudeAuthStatus | Error,
  };
  const on = (platform: NodeJS.Platform) =>
    createClaudeSignInReader({
      platform,
      now: () => s.now,
      authStatus: async (env) => {
        s.calls.push(env);
        if (s.answer instanceof Error) throw s.answer;
        return s.answer;
      },
    });
  return { s, on };
}

it("on Linux reads the file alone; only a missing file or empty tokens are signed out", async () => {
  const { s, on } = cli();
  const read = on("linux");
  expect(await read(signIn(LIVE), false)).toEqual({
    kind: "live",
    endsAt: END,
  });
  expect(await read(signIn(OVER), false)).toEqual({
    kind: "ended",
    endsAt: END,
  });
  expect(await read(signIn(EMPTY), false)).toEqual({ kind: "signed_out" });
  expect(await read(signIn(), true)).toEqual({ kind: "signed_out" });
  // There, and the read fails.
  const folder = signIn();
  mkdirSync(join(folder.dir, ".credentials.json"));
  expect(await read(folder, false)).toEqual({ kind: "unknown" });
  expect(s.calls).toEqual([]);
});

describe("on macOS", () => {
  it("asks the CLI only when the file has no sign-in, and believes only its clear answers", async () => {
    const { s, on } = cli();
    const read = on("darwin");
    expect((await read(signIn(LIVE), false)).kind).toBe("live");
    expect((await read(signIn(OVER), false)).kind).toBe("ended");
    expect(s.calls).toEqual([]);

    // A variable key never reaches Claude, and with it the CLI would call the
    // key a sign-in.
    const keychain = signIn(undefined, { ANTHROPIC_API_KEY: "sk-ant-var" });
    expect(await read(keychain, false)).toEqual({ kind: "live", endsAt: END });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0].CLAUDE_CONFIG_DIR).toBe(keychain.dir);
    expect(s.calls[0].ANTHROPIC_API_KEY).toBeUndefined();

    s.answer = { state: "signed_out", endsAt: null };
    expect(await read(signIn(EMPTY), false)).toEqual({ kind: "signed_out" });
    for (const answer of [
      { state: "unknown", endsAt: null } as const,
      new Error("spawn failed"),
    ]) {
      s.answer = answer;
      expect(await read(signIn(), false)).toEqual({ kind: "unknown" });
    }
  });

  it("asks once an hour per folder, and at once for a fresh read", async () => {
    const { s, on } = cli();
    const read = on("darwin");
    const [mine, other] = [signIn(), signIn()];
    await read(mine, false);
    s.now += AUTH_STATUS_REREAD_MS - 1;
    s.answer = { state: "signed_in", endsAt: END + 1 };
    expect(await read(mine, false)).toEqual({ kind: "live", endsAt: END });
    expect(s.calls).toHaveLength(1);
    expect(await read(other, false)).toEqual({ kind: "live", endsAt: END + 1 });
    expect(await read(mine, true)).toEqual({ kind: "live", endsAt: END + 1 });
    expect(s.calls).toHaveLength(3);
    // The fresh answer is kept in place of the old one, for an hour from now.
    s.now += AUTH_STATUS_REREAD_MS - 1;
    expect(await read(mine, false)).toEqual({ kind: "live", endsAt: END + 1 });
    expect(s.calls).toHaveLength(3);
    s.now += 1;
    await read(mine, false);
    expect(s.calls).toHaveLength(4);
  });
});

it("reads an isolated member's through their host, and learns nothing while it is not connected", async () => {
  const made = createMember(`SignInRead${crypto.randomUUID().slice(0, 8)}`, {
    role: "member",
  });
  if (!made.ok) throw new Error(made.error);
  const userId = made.user.id;
  const iso = await isolateMember(userId);
  try {
    const dir = join(iso.home, ".claude");
    let text: string | null = LIVE;
    // The office's file system has no such file.
    (iso.member.host as { fs: AgentFs }).fs = {
      ...localAgentFs,
      // The file is the member's: its size is theirs to choose, so the
      // office takes no more of it than a bound.
      readText: () => Promise.reject(new Error("a read with no bound")),
      readBytes: async (path, max) => {
        expect(max).toBeLessThanOrEqual(4 * 1024 * 1024);
        if (path === join(dir, ".credentials.json") && text !== null) {
          if (text.length <= max) return Buffer.from(text);
          throw Object.assign(new Error(`${path} is too big`), {
            code: "EFBIG",
          });
        }
        throw Object.assign(new Error(`no ${path}`), { code: "ENOENT" });
      },
    };
    const theirs = { dir, env: buildEnvForUserId(userId)! };
    const read = cli().on("linux");
    expect(await read(theirs, false)).toEqual({ kind: "live", endsAt: END });
    text = " ".repeat(4 * 1024 * 1024 + 1) + LIVE;
    expect(await read(theirs, false)).toEqual({ kind: "unknown" });
    text = null;
    expect(await read(theirs, false)).toEqual({ kind: "signed_out" });

    forgetMemberHost(userId);
    expect(await read(theirs, false)).toEqual({ kind: "unknown" });
    expect(await read(theirs, true)).toEqual({ kind: "unknown" });
    // The reads connected nobody.
    expect(hostFor(userId)).not.toBe(iso.member.host);
  } finally {
    iso.dispose();
    deleteUserById(userId);
  }
});
