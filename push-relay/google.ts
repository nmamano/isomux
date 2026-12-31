// Google's push service (Firebase Cloud Messaging, HTTP v1).
import { createPrivateKey } from "node:crypto";
import { base64UrlEncode } from "../shared/web-push.ts";
import { signJwt } from "./jwt.ts";
import { errorCode, type Log } from "./log.ts";
import type { PushResult, PushService } from "./push-service.ts";

/** The fields of a service account file that the relay reads. */
export type GoogleAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id: string;
  token_uri: string;
};

export type GoogleOptions = {
  account: GoogleAccount;
  /** For a whole send: the access token and the message. */
  timeoutMs: number;
  now: () => number;
  log: Log;
  /** Tests: a stand-in for Google. */
  origin?: string;
};

const GOOGLE = "https://fcm.googleapis.com";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
// A new access token this long before the old one ends.
const EARLY_MS = 5 * 60_000;

type Failure = "refused" | "unavailable";
type AccessToken = { value: string; endsAt: number };
type Answer = { status: number; code: string };

type FcmError = {
  error?: { status?: unknown; details?: { errorCode?: unknown }[] };
};

/** Google's error code: FCM's own when there is one, else the general one. */
function codeOf(body: unknown): string {
  const error = (body as FcmError | null)?.error;
  const details = Array.isArray(error?.details) ? error.details : [];
  const own = details.find((detail) => detail?.errorCode !== undefined);
  return errorCode(own?.errorCode ?? error?.status);
}

export function createGoogle(options: GoogleOptions): PushService {
  const { account, log, now } = options;
  const key = createPrivateKey(account.private_key);
  const url = `${options.origin ?? GOOGLE}/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`;
  const running = new Set<Promise<unknown>>();
  let token: AccessToken | null = null;
  // One request for a token at a time; every send waits for the same one.
  let asking: Promise<AccessToken | Failure> | null = null;

  async function askToken(): Promise<AccessToken | Failure> {
    const at = now();
    const iat = Math.floor(at / 1000);
    try {
      const response = await fetch(account.token_uri, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: GRANT,
          assertion: signJwt(
            "RS256",
            account.private_key_id,
            {
              iss: account.client_email,
              scope: SCOPE,
              aud: account.token_uri,
              iat,
              exp: iat + 3600,
            },
            key,
          ),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const body = (await response.json().catch(() => null)) as {
        access_token?: unknown;
        expires_in?: unknown;
        error?: unknown;
      } | null;
      if (
        response.ok &&
        typeof body?.access_token === "string" &&
        typeof body.expires_in === "number"
      ) {
        return {
          value: body.access_token,
          endsAt: at + body.expires_in * 1000,
        };
      }
      const failure =
        response.status === 429 || response.status >= 500 || response.ok
          ? "unavailable"
          : "refused";
      log(`google: no access token: ${failure}: ${errorCode(body?.error)}`);
      return failure;
    } catch {
      log("google: no access token: no answer");
      return "unavailable";
    }
  }

  async function accessToken(): Promise<AccessToken | Failure> {
    if (token && now() < token.endsAt - EARLY_MS) return token;
    asking ??= askToken().then((result) => {
      if (typeof result === "object") token = result;
      asking = null;
      return result;
    });
    return asking;
  }

  /** The answer, or why there is none. */
  async function ask(body: unknown): Promise<Answer | Failure> {
    const signal = AbortSignal.timeout(options.timeoutMs);
    const late = Promise.withResolvers<"unavailable">();
    signal.addEventListener("abort", () => late.resolve("unavailable"));
    const access = await Promise.race([accessToken(), late.promise]);
    if (typeof access === "string") return access;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access.value}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal,
      });
      if (response.status === 401 && token === access) token = null;
      return {
        status: response.status,
        code: codeOf(await response.json().catch(() => null)),
      };
    } catch {
      log("google: no answer");
      return "unavailable";
    }
  }

  function resultOf(answer: Answer | Failure): PushResult {
    if (typeof answer === "string") return answer;
    const { status, code } = answer;
    if (status === 200) return "taken";
    // A plain 404 can be a wrong project of ours.
    if (status === 404 && code === "UNREGISTERED") return "dead";
    const result = status === 429 || status >= 500 ? "unavailable" : "refused";
    log(`google: ${result}: ${code}`);
    return result;
  }

  function track<T>(work: Promise<T>): Promise<T> {
    const done: Promise<unknown> = work.finally(() => running.delete(done));
    running.add(done);
    return work;
  }

  return {
    send: (message) =>
      track(
        ask({
          message: {
            token: message.token,
            data: { o: message.id, m: base64UrlEncode(message.body) },
            // No collapse_key: Google keeps only a few for each phone.
            android: { priority: "HIGH", ttl: `${message.ttl}s` },
          },
        }).then(resultOf),
      ),

    check: () =>
      track(
        ask({
          // Google checks it and sends nothing.
          validate_only: true,
          message: { token: "no-phone", data: { o: "check" } },
        }).then((answer) => {
          if (typeof answer === "object") {
            if (answer.status === 400 && answer.code === "INVALID_ARGUMENT")
              return true;
          }
          const result = resultOf(answer);
          return result === "taken" || result === "dead";
        }),
      ),

    async close() {
      await Promise.all(running);
    },
  };
}
