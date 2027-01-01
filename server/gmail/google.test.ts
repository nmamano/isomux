// What the Google client makes of Google's answers: the kind of each error,
// and the fields of an email. The rest of it runs in checks.test.ts and
// connection.test.ts.

import { describe, expect, it } from "bun:test";
import { FakeGoogle, googleSays } from "../test-support/gmail-fake-api.ts";
import {
  createGoogleApi,
  GoogleError,
  type GoogleApi,
  type GoogleErrorKind,
} from "./google.ts";

const T = Date.UTC(2027, 0, 5, 20);
const REDIRECT = "https://office.example.com/api/gmail/callback";

async function signedIn() {
  const google = new FakeGoogle(() => T);
  const client = google.client();
  const key = { clientId: client.id, clientSecret: client.secret };
  const api = createGoogleApi({ fetch: google.fetch, now: () => T });
  const verifier = "v".repeat(43);
  const challenge = new Bun.CryptoHasher("sha256")
    .update(verifier)
    .digest("base64url");
  const query = google.consent(
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: client.id,
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
      access_type: "offline",
      prompt: "consent",
      state: "s",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
  );
  const tokens = await api.exchange(
    key,
    query.get("code")!,
    verifier,
    REDIRECT,
  );
  return { google, client, key, api, tokens };
}

// The kind and the status of the error that a call ends with.
async function failure(call: Promise<unknown>) {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof GoogleError))
    throw new Error(`no GoogleError: ${String(error)}`);
  return { kind: error.kind, status: error.status };
}

describe("an error of Google", () => {
  it("of a renewal says if the sign-in, the key or the admin is the reason", async () => {
    const { google, key, api, tokens } = await signedIn();
    for (const [status, code, kind] of [
      [400, "invalid_grant", "signed_out"],
      [401, "deleted_client", "key_deleted"],
      [401, "invalid_client", "key_deleted"],
      [400, "admin_policy_enforced", "admin_policy"],
      [400, "invalid_request", "failed"],
      [503, "invalid_grant", "failed"],
    ] as [number, string, GoogleErrorKind][]) {
      google.intercept = () => googleSays.error(status, code);
      const got = await failure(api.renew(key, tokens.refreshToken!));
      expect([code, got]).toEqual([code, { kind, status }]);
    }
  });

  it("of the mail server has its own kind", async () => {
    const { google, api, tokens } = await signedIn();
    const at = tokens.accessToken;
    const search = () => api.search(at, "in:inbox", { pageSize: 50 });
    expect(await failure(api.getMessage(at, "1900000000000000"))).toEqual({
      kind: "not_found",
      status: 200,
    });
    google.requestsToday = 5_000;
    expect(await failure(search())).toEqual({ kind: "day_limit", status: 429 });
    google.requestsToday = 0;
    google.intercept = () => googleSays.minuteLimit();
    expect(await failure(search())).toEqual({
      kind: "minute_limit",
      status: 429,
    });
    google.intercept = null;
    google.expireAccess();
    expect(await failure(search())).toEqual({
      kind: "token_refused",
      status: 401,
    });
  });

  it("is failed for no answer, for a page that is no JSON, and for an endless one", async () => {
    const endless = () =>
      new Response(
        new ReadableStream({
          pull: (c) => c.enqueue(new Uint8Array(1024 * 1024).fill(32)),
        }),
      );
    const { google, api, tokens } = await signedIn();
    for (const answer of [
      () => {
        throw new TypeError("no network");
      },
      () => googleSays.unavailable(),
      () => new Response("<html></html>"),
      () => Response.json({ jsonrpc: "2.0", id: 1 }),
      endless,
    ]) {
      google.intercept = answer;
      const { kind } = await failure(
        api.search(tokens.accessToken, "in:inbox", { pageSize: 50 }),
      );
      expect(kind).toBe("failed");
    }
  });

  it("holds no token and no word of the answer", async () => {
    const { google, key, api, tokens } = await signedIn();
    google.intercept = () =>
      new Response(
        `${key.clientSecret} ${tokens.refreshToken} ${tokens.accessToken} sam@example.com`,
        { status: 500 },
      );
    for (const call of [
      api.renew(key, tokens.refreshToken!),
      api.search(tokens.accessToken, "in:inbox", { pageSize: 1 }),
      api.revoke(tokens.refreshToken!),
    ]) {
      const error = (await call.then(
        () => null,
        (e: unknown) => e,
      )) as Error;
      expect(error).toBeInstanceOf(GoogleError);
      const said = Bun.inspect(error);
      for (const secret of [
        key.clientSecret,
        tokens.refreshToken!,
        tokens.accessToken,
        "sam@example.com",
      ])
        expect([secret, said.includes(secret)]).toEqual([secret, false]);
    }
  });
});

it("gives up on a call that Google never answers: each request has a signal", async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const { google, key, tokens } = await signedIn();
  const api: GoogleApi = createGoogleApi({
    fetch: ((input: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return google.fetch(input, init);
    }) as typeof fetch,
    now: () => T,
  });
  await api.search(tokens.accessToken, "in:inbox", { pageSize: 1 });
  await api.renew(key, tokens.refreshToken!);
  await api.revoke(tokens.refreshToken!);
  expect(signals.length).toBe(3);
  for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
});

it("reads an email: the sender's own name, the text and the names of the attachments", async () => {
  const { google, api, tokens } = await signedIn();
  const mail = google.mail({
    from: "Ana@Shop.Example",
    fromName: "Ana",
    text: "Hello",
    attachments: ["a.pdf", "b.txt"],
  });
  expect(await api.getMessage(tokens.accessToken, mail.id)).toEqual({
    id: mail.id,
    threadId: mail.threadId,
    receivedAt: T,
    from: "ana@shop.example",
    fromName: "Ana",
    subject: mail.subject,
    labelIds: mail.labels,
    text: "Hello",
    attachments: ["a.pdf", "b.txt"],
  });
  const page = await api.search(tokens.accessToken, "in:inbox", {
    pageSize: 50,
  });
  expect(page.googleNow).toBe(T);
  expect(page.nextPageToken).toBeUndefined();
  expect(page.threads.map((t) => [t.id, t.messageCount])).toEqual([
    [mail.threadId, 1],
  ]);
  // No email at all is an empty object at Google.
  const none = await api.search(tokens.accessToken, "in:sent", { pageSize: 1 });
  expect(none.threads).toEqual([]);
});
