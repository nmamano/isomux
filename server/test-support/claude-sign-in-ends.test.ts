// The end of a Claude sign-in on the real server (task e37cfbbf): the
// credentials file on disk, the real Inbox, account wire, usage source and
// the records in the state folder across cold boots. The rules of the cards
// are in claude-sign-in-end.test.ts; this is the wiring around them. The
// harness starts no scheduler, so the test starts the checks.

import { afterEach, expect, it } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ringsNobody } from "../asks.ts";
import { STATE_ROOT } from "../config.ts";
import { buildEnvForUserId, buildOfficeEnv } from "../env-loader.ts";
import { CLAUDE_SIGN_IN_ENDS_FILE } from "../office-claude-sign-in-ends.ts";
import * as managers from "../office-managers.ts";
import { memberOfficeFolder } from "../provider-folders.ts";
import { usageAccountKey } from "../usage-account.ts";
import { getUserByName } from "../users.ts";
import type { AccountUsageSource } from "../account-usage.ts";
import type { ProviderAccountWire } from "../../shared/types.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  clearTestManagedOfficeEnv,
  setTestManagedOfficeEnv,
} from "./managed-office-env.ts";
import { isolateMember, type IsolatedMember } from "./member-host-fixture.ts";

const EMAIL = "office@example.test";
const DAY = 24 * 60 * 60_000;

let server: TestServer | null = null;
let iso: IsolatedMember | null = null;
let connected = true;

afterEach(async () => {
  iso?.dispose();
  iso = null;
  await server?.stop();
  server = null;
  clearTestManagedOfficeEnv();
});

async function office() {
  connected = true;
  server = await startTestServer({
    startServer: {
      createClaudeAccountClient: () =>
        ({
          start: async () => {},
          read: async () =>
            connected ? { connected, label: EMAIL } : { connected },
          close: async () => {},
        }) as never,
    },
  });
  const dir = join(STATE_ROOT, "office-claude");
  mkdirSync(dir, { recursive: true });
  setTestManagedOfficeEnv({ CLAUDE_CONFIG_DIR: dir });
  const owner = await server.seedOwner("Nil");
  await server.seedMember("Kim");
  return {
    owner,
    ownerId: getUserByName("Nil")!.id,
    kimId: getUserByName("Kim")!.id,
    // The file as Claude writes it: `token` "" at the end of the sign-in.
    write: (token: string, rest: object) =>
      writeFileSync(
        join(dir, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: { accessToken: token, refreshToken: token, ...rest },
        }),
      ),
    wire: async () => {
      const res = await server!.http("/api/me/provider-accounts", {
        rawSessionId: owner.rawSessionId,
      });
      const { accounts } = (await res.json()) as {
        accounts: ProviderAccountWire[];
      };
      return accounts.find(
        (a) => a.provider === "claude" && a.scope === "office",
      );
    },
  };
}

// The open cards, as [member id, whether it rings].
const cards = () =>
  managers
    .askStore!.listAll()
    .filter((e) => e.office?.feature === "claude-sign-in")
    .map((e) => [e.memberUserId, !ringsNobody(e)]);
const dismissAll = () => {
  for (const e of managers.askStore!.listAll())
    managers.askStore!.remove(e.id, {
      outcome: "dismissed",
      byUserId: e.memberUserId,
    });
};
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
  expect(condition()).toBe(true);
};
const source = (
  env: Record<string, string | undefined>,
): AccountUsageSource => ({
  key: usageAccountKey("claude", env)!,
  provider: "claude",
  env,
  office: false,
  owners: [],
});

it("tells the owner before and at the end, once each across cold boots, and the account and usage cards follow", async () => {
  const o = await office();
  const end = Date.now() + 2 * DAY;
  o.write("t", { refreshTokenExpiresAt: end });
  managers.claudeSignInEnds.start();
  await until(() => cards().length > 0);
  expect(cards()).toEqual([[o.ownerId, false]]);
  expect(await o.wire()).toMatchObject({
    accountStatus: "connected",
    signInEnd: { state: "may_end", at: end },
  });
  await until(() =>
    readFileSync(CLAUDE_SIGN_IN_ENDS_FILE, "utf8").includes(EMAIL),
  );
  expect(statSync(CLAUDE_SIGN_IN_ENDS_FILE).mode & 0o777).toBe(0o600);

  dismissAll();
  server = await server!.restart();
  await managers.claudeSignInEnds.check();
  expect(cards()).toEqual([]);
  expect((await o.wire())?.signInEnd?.state).toBe("may_end");

  o.write("", { refreshTokenExpiresAt: end, loginEnded: "time_limit" });
  connected = false;
  // The account status is kept for 30 s; Refresh reads it again.
  await managers.providerAccountManager.list(o.ownerId, true);
  await managers.claudeSignInEnds.check();
  expect(cards()).toEqual([[o.ownerId, true]]);
  expect(await o.wire()).toMatchObject({
    accountStatus: "not_connected",
    accountLabel: EMAIL,
    signInEnd: { state: "expired" },
  });

  dismissAll();
  server = await server!.restart();
  await managers.claudeSignInEnds.check();
  expect(cards()).toEqual([]);
  // The usage rows that run on it: the office's, and the copy of it in the
  // own folder of a member with their own OS user. Not one with its own token.
  iso = await isolateMember(o.kimId);
  const copy = memberOfficeFolder(o.kimId, "claude")!;
  const env = { ...buildEnvForUserId(o.kimId), CLAUDE_CONFIG_DIR: copy };
  const { expired } = managers.claudeSignInEnds;
  expect(expired(source(buildOfficeEnv()))).toEqual({ email: EMAIL });
  expect(expired(source(env))).toEqual({ email: EMAIL });
  expect(expired(source({ ...env, CLAUDE_CODE_OAUTH_TOKEN: "t" }))).toBeNull();
});

it("boots on a broken records file, and keeps the good records of a partly broken one", async () => {
  const o = await office();
  o.write("", { loginEnded: "time_limit" });
  connected = false;
  const good = {
    dir: join(STATE_ROOT, "office-claude"),
    endsAt: null,
    email: EMAIL,
    step: "ended",
  };
  server = await server!.restart({
    beforeBoot: () =>
      writeFileSync(
        CLAUDE_SIGN_IN_ENDS_FILE,
        JSON.stringify({ [`member:${o.kimId}`]: null, office: good }),
      ),
  });
  await managers.claudeSignInEnds.check();
  // The office's record says the page went out already.
  expect(cards()).toEqual([]);
  expect(await o.wire()).toMatchObject({
    accountLabel: EMAIL,
    signInEnd: { state: "expired" },
  });

  server = await server!.restart({
    beforeBoot: () => writeFileSync(CLAUDE_SIGN_IN_ENDS_FILE, '{"office":{"di'),
  });
  await managers.claudeSignInEnds.check();
  expect(cards()).toEqual([[o.ownerId, true]]);
  expect(JSON.parse(readFileSync(CLAUDE_SIGN_IN_ENDS_FILE, "utf8"))).toEqual({
    office: { ...good, email: null },
  });
});
