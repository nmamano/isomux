// The durable OAuth grants behind the Cloud MCP. These are account credentials:
// code binding, rotation, revocation and session-epoch checks must survive a
// second Store and must not put a bearer value in the database or audit log.

import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "bun:test";
import pg from "pg";
import {
  createGrant,
  exchangeCode,
  grantsForAccount,
  recordAppCall,
  refreshTokens,
  resolveAccessToken,
  revokeGrantFor,
  revokeToken,
} from "./app-access.ts";
import type { AppClient, AppTokens } from "./app-access.ts";
import type { Store } from "./store.ts";
import {
  openTestStore,
  openTestStoreOn,
  PG_TEST_HOOK_TIMEOUT_MS,
  releaseTestStores,
} from "./testing/pg.ts";

const ACCOUNT_ID = "app-access-account";
const OTHER_ACCOUNT_ID = "other-app-access-account";
const CLIENT: AppClient = {
  clientId: "https://assistant.example/client.json",
  name: "Assistant",
  host: "assistant.example",
};
const REDIRECT = "https://assistant.example/callback";
const RESOURCE = "https://cloud.example/mcp";
const VERIFIER = "q".repeat(43);
const BASE_TIME = 1_800_000_000_000;
const TOKEN_PATTERN = /^imc_[A-Za-z0-9_-]{43}$/;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_IDLE_MS = 30 * 24 * 60 * 60_000;
const GRANT_MAX_MS = 90 * 24 * 60 * 60_000;
const LAST_USED_INTERVAL_MS = 60_000;
const CODE_TTL_MS = 60_000;

let store: Store;
let now = BASE_TIME;

afterEach(async () => {
  await releaseTestStores();
}, PG_TEST_HOOK_TIMEOUT_MS);

async function setupStore(): Promise<Store> {
  now = BASE_TIME;
  store = await openTestStore(() => now);
  for (const [id, email] of [
    [ACCOUNT_ID, "app-access@example.test"],
    [OTHER_ACCOUNT_ID, "other-app-access@example.test"],
  ]) {
    await store.sqlRun(
      "insert into accounts (id, email, version, created_at, updated_at) " +
        "values ($1, $2, 1, $3, $3)",
      [id, email, now],
    );
  }
  return store;
}

function challenge(verifier = VERIFIER): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

async function consent(accountId = ACCOUNT_ID) {
  const result = await createGrant(store, {
    accountId,
    client: CLIENT,
    redirectUri: REDIRECT,
    scopes: ["read"],
    codeChallenge: challenge(),
    resource: RESOURCE,
  });
  if (!result.ok) throw new Error("the seeded account did not receive consent");
  return result;
}

async function exchange(code: string) {
  const result = await exchangeCode(store, {
    code,
    codeVerifier: VERIFIER,
    redirectUri: REDIRECT,
    clientId: CLIENT.clientId,
    resource: RESOURCE,
  });
  if (!result.ok) throw new Error(`the code did not exchange: ${result.error}`);
  return result.tokens;
}

function sha256Encodings(value: string): string[] {
  const digest = createHash("sha256").update(value).digest();
  return [
    digest.toString("hex"),
    digest.toString("base64url"),
    digest.toString("base64"),
  ];
}

async function tokenRows() {
  return store.sqlAll<{ token_hash: string; kind: string }>(
    "select token_hash, kind from app_tokens order by kind",
  );
}

async function auditRows() {
  return store.sqlAll<{
    actor: string;
    action: string;
    target: string;
    outcome: string;
    detail: string | null;
  }>(
    "select actor, action, target, outcome, detail from audit_events order by seq",
  );
}

describe("Cloud MCP app grants", () => {
  test("a code is bound to client, redirect, resource and S256 verifier, then works once", async () => {
    await setupStore();
    const granted = await consent();

    expect(TOKEN_PATTERN.test(granted.code)).toBe(true);
    const storedCode = await store.sqlGet<{ code_hash: string }>(
      "select code_hash from app_codes where grant_id = $1",
      [granted.grantId],
    );
    if (!storedCode) throw new Error("the authorization code was not stored");
    expect(sha256Encodings(granted.code)).toContain(storedCode.code_hash);

    const wrongVerifier = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: "r".repeat(43),
      redirectUri: REDIRECT,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    const wrongRedirect = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: VERIFIER,
      redirectUri: "https://attacker.example/callback",
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    const wrongClient = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
      clientId: "https://other.example/client.json",
      resource: RESOURCE,
    });
    const wrongResource = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
      clientId: CLIENT.clientId,
      resource: "https://other.example/mcp",
    });
    for (const refused of [
      wrongVerifier,
      wrongRedirect,
      wrongClient,
      wrongResource,
    ]) {
      expect(refused).toStrictEqual({ ok: false, error: "invalid_grant" });
    }

    const tokens = await exchange(granted.code);
    expect(TOKEN_PATTERN.test(tokens.accessToken)).toBe(true);
    expect(TOKEN_PATTERN.test(tokens.refreshToken)).toBe(true);
    expect(tokens.expiresIn).toBe(ACCESS_TTL_MS / 1000);
    expect(tokens.scopes).toStrictEqual(["read"]);

    const rows = await tokenRows();
    expect(rows.length).toBe(2);
    expect(
      rows.some((row) =>
        sha256Encodings(tokens.accessToken).includes(row.token_hash),
      ),
    ).toBe(true);
    expect(
      rows.some((row) =>
        sha256Encodings(tokens.refreshToken).includes(row.token_hash),
      ),
    ).toBe(true);
    expect(rows.some((row) => row.token_hash === tokens.accessToken)).toBe(
      false,
    );
    expect(rows.some((row) => row.token_hash === tokens.refreshToken)).toBe(
      false,
    );

    const usedAgain = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(usedAgain).toStrictEqual({
      ok: false,
      error: "invalid_grant",
    });
  });

  test("an authorization code expires at its short deadline", async () => {
    await setupStore();
    const granted = await consent();
    now += CODE_TTL_MS;

    const result = await exchangeCode(store, {
      code: granted.code,
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });

    expect(result).toStrictEqual({ ok: false, error: "invalid_grant" });
    expect(await tokenRows()).toStrictEqual([]);
  });

  test("two cold exchanges cannot spend the same code at once", async () => {
    await setupStore();
    const granted = await consent();
    const firstStore = await openTestStoreOn(store.url, () => now);
    const secondStore = await openTestStoreOn(store.url, () => now);
    const locker = new pg.Client({ connectionString: store.url });
    locker.on("error", () => {});
    await locker.connect();
    await locker.query("begin");
    const lockedCode = await locker.query(
      "select code_hash from app_codes where grant_id = $1 for update",
      [granted.grantId],
    );
    expect(lockedCode.rowCount).toBe(1);

    const exchangeOn = (target: Store) =>
      exchangeCode(target, {
        code: granted.code,
        codeVerifier: VERIFIER,
        redirectUri: REDIRECT,
        clientId: CLIENT.clientId,
        resource: RESOURCE,
      });
    const attempts = [exchangeOn(firstStore), exchangeOn(secondStore)];
    let waiters = 0;
    let released = false;
    try {
      const applicationName = new URL(store.url).searchParams.get(
        "application_name",
      );
      if (!applicationName)
        throw new Error("the Postgres test schema has no application name");
      const deadline = Date.now() + 1_500;
      while (Date.now() < deadline) {
        const rows = await locker.query<{ count: string }>(
          "select count(*)::text as count from pg_stat_activity " +
            "where application_name = $1 and wait_event_type = 'Lock'",
          [applicationName],
        );
        waiters = Number(rows.rows[0]?.count ?? 0);
        if (waiters === 2) break;
        await Bun.sleep(5);
      }
      await locker.query("rollback");
      released = true;
      const results = await Promise.all(attempts);

      expect(waiters).toBe(2);
      expect(results.filter((result) => result.ok).length).toBe(1);
      const winner = results.find((result) => result.ok);
      if (!winner?.ok) throw new Error("no exchange won the race");
      expect(
        (await resolveAccessToken(store, winner.tokens.accessToken))?.accountId,
      ).toBe(ACCOUNT_ID);
      expect(await tokenRows()).toHaveLength(2);
    } finally {
      if (!released) await locker.query("rollback").catch(() => {});
      await Promise.allSettled(attempts);
      await locker.end().catch(() => {});
    }
  });

  test("two cold refreshes of one token rotate once and detect reuse", async () => {
    await setupStore();
    const granted = await consent();
    const initial = await exchange(granted.code);
    const firstStore = await openTestStoreOn(store.url, () => now);
    const secondStore = await openTestStoreOn(store.url, () => now);
    const locker = new pg.Client({ connectionString: store.url });
    locker.on("error", () => {});
    await locker.connect();
    await locker.query("begin");
    const lockedToken = await locker.query(
      "select token_hash from app_tokens where grant_id = $1 " +
        "and kind = 'refresh' for update",
      [granted.grantId],
    );
    expect(lockedToken.rowCount).toBe(1);

    const refreshOn = (target: Store) =>
      refreshTokens(target, {
        refreshToken: initial.refreshToken,
        clientId: CLIENT.clientId,
        resource: RESOURCE,
      });
    const attempts = [refreshOn(firstStore), refreshOn(secondStore)];
    let waiters = 0;
    let released = false;
    try {
      const applicationName = new URL(store.url).searchParams.get(
        "application_name",
      );
      if (!applicationName)
        throw new Error("the Postgres test schema has no application name");
      const deadline = Date.now() + 1_500;
      while (Date.now() < deadline) {
        const rows = await locker.query<{ count: string }>(
          "select count(*)::text as count from pg_stat_activity " +
            "where application_name = $1 and wait_event_type = 'Lock'",
          [applicationName],
        );
        waiters = Number(rows.rows[0]?.count ?? 0);
        if (waiters === 2) break;
        await Bun.sleep(5);
      }
      await locker.query("rollback");
      released = true;
      const results = await Promise.all(attempts);

      expect(waiters).toBe(2);
      expect(results.filter((result) => result.ok).length).toBe(1);
      const winner = results.find((result) => result.ok);
      if (!winner?.ok) throw new Error("no refresh won the race");
      expect(
        await resolveAccessToken(store, winner.tokens.accessToken),
      ).toBeNull();
      const audit = await auditRows();
      expect(
        audit.some(
          (row) =>
            row.action === "app.revoked" &&
            row.outcome === "succeeded" &&
            row.detail === "reuse",
        ),
      ).toBe(true);
    } finally {
      if (!released) await locker.query("rollback").catch(() => {});
      await Promise.allSettled(attempts);
      await locker.end().catch(() => {});
    }
  });

  test("refresh rotates the bearer; reuse of the old refresh token ends the grant", async () => {
    await setupStore();
    const granted = await consent();
    const first = await exchange(granted.code);
    const rotation = await refreshTokens(store, {
      refreshToken: first.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(rotation.ok).toBe(true);
    if (!rotation.ok) throw new Error("the first refresh was refused");
    const second: AppTokens = rotation.tokens;
    expect(second.refreshToken === first.refreshToken).toBe(false);
    expect(second.accessToken === first.accessToken).toBe(false);

    const caller = await resolveAccessToken(store, second.accessToken);
    expect(caller?.grantId).toBe(granted.grantId);

    const reuse = await refreshTokens(store, {
      refreshToken: first.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(reuse).toStrictEqual({ ok: false, error: "invalid_grant" });
    expect(await resolveAccessToken(store, second.accessToken)).toBeNull();
    const currentRefresh = await refreshTokens(store, {
      refreshToken: second.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(currentRefresh).toStrictEqual({
      ok: false,
      error: "invalid_grant",
    });

    const audit = await auditRows();
    expect(
      audit.some(
        (row) =>
          row.action === "app.revoked" &&
          row.outcome === "succeeded" &&
          row.detail === "reuse",
      ),
    ).toBe(true);
  });

  test("refresh idle and absolute grant deadlines both refuse an otherwise valid refresh", async () => {
    await setupStore();
    const idleGrant = await consent();
    const idleTokens = await exchange(idleGrant.code);
    now += REFRESH_IDLE_MS;
    const idle = await refreshTokens(store, {
      refreshToken: idleTokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(idle).toStrictEqual({ ok: false, error: "invalid_grant" });

    // A separate grant proves the absolute deadline, rather than only the
    // shorter refresh-idle limit, is enforced.
    now = BASE_TIME;
    const absoluteGrant = await consent();
    const absoluteTokens = await exchange(absoluteGrant.code);
    // Refresh twice before the absolute end so refresh-idle expiry moves beyond
    // it. The absolute deadline must still stop the grant.
    now = BASE_TIME + REFRESH_IDLE_MS - 24 * 60 * 60_000;
    const firstRotation = await refreshTokens(store, {
      refreshToken: absoluteTokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(firstRotation.ok).toBe(true);
    if (!firstRotation.ok) throw new Error("the first refresh was refused");
    now = BASE_TIME + 2 * REFRESH_IDLE_MS - 2 * 24 * 60 * 60_000;
    const secondRotation = await refreshTokens(store, {
      refreshToken: firstRotation.tokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(secondRotation.ok).toBe(true);
    if (!secondRotation.ok) throw new Error("the second refresh was refused");
    now = BASE_TIME + 3 * REFRESH_IDLE_MS - 3 * 24 * 60 * 60_000;
    const thirdRotation = await refreshTokens(store, {
      refreshToken: secondRotation.tokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(thirdRotation.ok).toBe(true);
    if (!thirdRotation.ok) throw new Error("the third refresh was refused");
    now = BASE_TIME + GRANT_MAX_MS;
    const absolute = await refreshTokens(store, {
      refreshToken: thirdRotation.tokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(absolute).toStrictEqual({ ok: false, error: "invalid_grant" });
  });

  test("expiry, account epoch changes and revocation stop access-token use", async () => {
    await setupStore();
    const granted = await consent();
    const tokens = await exchange(granted.code);
    expect(
      (await resolveAccessToken(store, tokens.accessToken))?.accountId,
    ).toBe(ACCOUNT_ID);

    now += ACCESS_TTL_MS;
    expect(await resolveAccessToken(store, tokens.accessToken)).toBeNull();

    now = BASE_TIME;
    const freshGrant = await consent();
    const freshTokens = await exchange(freshGrant.code);
    await store.sqlRun("update accounts set session_epoch = 1 where id = $1", [
      ACCOUNT_ID,
    ]);
    expect(await resolveAccessToken(store, freshTokens.accessToken)).toBeNull();
    const epochRefresh = await refreshTokens(store, {
      refreshToken: freshTokens.refreshToken,
      clientId: CLIENT.clientId,
      resource: RESOURCE,
    });
    expect(epochRefresh).toStrictEqual({
      ok: false,
      error: "invalid_grant",
    });

    const other = await consent(OTHER_ACCOUNT_ID);
    const otherTokens = await exchange(other.code);
    await revokeToken(store, otherTokens.accessToken);
    expect(await resolveAccessToken(store, otherTokens.accessToken)).toBeNull();
    const stillLive = await resolveAccessToken(store, freshTokens.accessToken);
    expect(stillLive).toBeNull();
  });

  test("last-used writes are throttled, the account list is scoped, and revoke hides foreign grants", async () => {
    await setupStore();
    const first = await consent();
    const firstTokens = await exchange(first.code);
    const firstCaller = await resolveAccessToken(
      store,
      firstTokens.accessToken,
    );
    expect(firstCaller?.grantId).toBe(first.grantId);

    const initiallyUsed = await store.sqlGet<{ last_used_at: number | null }>(
      "select last_used_at from app_grants where id = $1",
      [first.grantId],
    );
    expect(initiallyUsed?.last_used_at).toBe(now);
    now += LAST_USED_INTERVAL_MS - 1;
    await resolveAccessToken(store, firstTokens.accessToken);
    const stillThrottled = await store.sqlGet<{
      last_used_at: number | null;
    }>("select last_used_at from app_grants where id = $1", [first.grantId]);
    expect(stillThrottled?.last_used_at).toBe(initiallyUsed?.last_used_at);

    now += 1;
    await resolveAccessToken(store, firstTokens.accessToken);
    const updated = await store.sqlGet<{ last_used_at: number | null }>(
      "select last_used_at from app_grants where id = $1",
      [first.grantId],
    );
    expect(updated?.last_used_at).toBe(now);

    const foreign = await consent(OTHER_ACCOUNT_ID);
    const rows = await grantsForAccount(store, ACCOUNT_ID);
    expect(rows.length).toBe(1);
    expect(rows[0]?.grantId).toBe(first.grantId);
    expect(rows[0]?.clientName).toBe(CLIENT.name);
    expect(rows[0]?.clientHost).toBe(CLIENT.host);
    expect(rows[0]?.lastUsedAt).toBe(now);

    const hidden = await revokeGrantFor(store, ACCOUNT_ID, foreign.grantId);
    expect(hidden).toStrictEqual({ ok: false, reason: "not_found" });
    const revoked = await revokeGrantFor(store, ACCOUNT_ID, first.grantId);
    expect(revoked).toStrictEqual({ ok: true });
    expect(await resolveAccessToken(store, firstTokens.accessToken)).toBeNull();
    expect(await grantsForAccount(store, ACCOUNT_ID)).toStrictEqual([]);

    const audit = await auditRows();
    expect(audit.every((row) => !row.actor.includes(CLIENT.name))).toBe(true);
  });

  test("MCP calls use the grant as actor, not the client-chosen display name", async () => {
    await setupStore();
    const granted = await consent();
    const tokens = await exchange(granted.code);
    const caller = await resolveAccessToken(store, tokens.accessToken);
    if (!caller) throw new Error("the new access token did not resolve");

    await recordAppCall(store, caller, "get_account", "succeeded");

    const call = (await auditRows()).find((row) => row.action === "app.call");
    expect(call?.actor).toBe(`app:${granted.grantId}`);
    expect(call?.target).toBe("get_account");
    expect(call?.outcome).toBe("succeeded");
    expect(call?.detail).toContain(granted.grantId);
    expect(call?.detail).toContain(CLIENT.clientId);
    expect(call?.actor).not.toContain(CLIENT.name);
  });

  test("refresh can find its resource without scanning every retained code", async () => {
    await setupStore();
    const plan = await store.tx(async () => {
      await store.sqlRun("set local enable_seqscan = off");
      return store.sqlAll<{ "QUERY PLAN": string }>(
        "explain (costs off) select resource from app_codes " +
          "where grant_id = $1 limit 1",
        ["grant-not-present"],
      );
    });

    expect(plan.some((row) => /Index Scan/.test(row["QUERY PLAN"]))).toBe(true);
  });
});
