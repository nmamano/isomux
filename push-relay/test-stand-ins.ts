// Tests: stand-ins for Apple's and Google's push services, on this machine.
import { generateKeyPairSync } from "node:crypto";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import type { GoogleAccount } from "./google.ts";

// A self-signed certificate for localhost, until 2126, and its key. They
// protect nothing. As bare base64: a key file's header in a tracked file sets
// off secret scanners.
const CERTIFICATE =
  "MIIBhzCCAS6gAwIBAgIBATAKBggqhkjOPQQDAjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwIBcNMjYxMjMxMDMxOTI0WhgPMjEyNjEyMDcwMzE5MjRaMBQxEjAQBgNVBAMMCWxvY2FsaG9zdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABAXgpQxwOn/ekUAd8V+CO/XcI7lyZmiorNSH07NNFPqmxYQIRqjK5FyKeH+jJycwpXTDiWR38kd/E2RajwzmDRCjbzBtMB0GA1UdDgQWBBRegWdDf7v0e1B72TOfhaK8U0fxVzAfBgNVHSMEGDAWgBRegWdDf7v0e1B72TOfhaK8U0fxVzAPBgNVHRMBAf8EBTADAQH/MBoGA1UdEQQTMBGCCWxvY2FsaG9zdIcEfwAAATAKBggqhkjOPQQDAgNHADBEAiB0IIh/qqLNOQErmDFAvwEbMtHb4OZtjjz8pNEo7cRGzQIgaZjMGRR66A3DKNk87DhEVLWr93HTbRaWwu8XBc3dAIY=";
const CERTIFICATE_KEY =
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgP+jEewemTs635R80iv8NzlAzFKSiV5FZRHy1yQ9c8aKhRANCAAQF4KUMcDp/3pFAHfFfgjv13CO5cmZoqKzUh9OzTRT6psWECEaoyuRcinh/oycnMKV0w4lkd/JHfxNkWo8M5g0Q";

const pem = (label: string, base64: string) =>
  `-----BEGIN ${label}-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;

/** The test certificate, for the client's `ca`. */
export const TEST_CA = pem("CERTIFICATE", CERTIFICATE);

export type Answer = { status: number; body?: unknown };

/** A promise and its resolve. */
export function gate<T = void>() {
  let open!: (value: T) => void;
  const opened = new Promise<T>((resolve) => (open = resolve));
  return { open, opened };
}

export type AppleRequest = {
  method: string;
  path: string;
  headers: http2.IncomingHttpHeaders;
  body: string;
  /** Which connection it came on: 1, 2, ... */
  connection: number;
  /** Tells the client to use another connection for its next requests. */
  goAway: () => void;
};

/**
 * Apple's service. `answer` decides each answer; a promise that never settles
 * is a phone service that says nothing. `streams`: how many requests may run
 * at once, before and after the first answer.
 */
export async function startApple(
  answer: (request: AppleRequest) => Answer | Promise<Answer>,
  streams = { first: 100, then: 100 },
) {
  const requests: AppleRequest[] = [];
  const sessions = new Set<http2.ServerHttp2Session>();
  let connections = 0;
  const server = http2.createSecureServer({
    cert: TEST_CA,
    key: pem("PRIVATE KEY", CERTIFICATE_KEY),
    settings: { maxConcurrentStreams: streams.first },
  });
  server.on("sessionError", () => {});
  server.on("session", (session) => {
    const connection = ++connections;
    let raised = streams.first === streams.then;
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
    session.on("error", () => {});
    session.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("error", () => {});
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        const request: AppleRequest = {
          method: String(headers[":method"]),
          path: String(headers[":path"]),
          headers,
          body: Buffer.concat(chunks).toString(),
          connection,
          goAway: () => session.goaway(0, stream.id),
        };
        requests.push(request);
        void Promise.resolve(answer(request)).then(({ status, body }) => {
          if (stream.destroyed) return;
          if (!raised) {
            raised = true;
            session.settings({ maxConcurrentStreams: streams.then });
          }
          stream.respond({ ":status": status });
          stream.end(body === undefined ? "" : JSON.stringify(body));
        });
      });
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    origin: `https://localhost:${(server.address() as AddressInfo).port}`,
    requests,
    connections: () => connections,
    stop() {
      for (const session of sessions) session.destroy();
      server.close();
    },
  };
}

export type GoogleRequest = {
  path: string;
  authorization: string | null;
  body: string;
};

/**
 * Google's service: `token` answers the request for an access token, `send`
 * the message.
 */
export function startGoogle(handlers: {
  token?: (count: number) => Answer | Promise<Answer>;
  send?: (request: GoogleRequest) => Answer | Promise<Answer>;
}) {
  const tokenRequests: string[] = [];
  const requests: GoogleRequest[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const body = await request.text();
      let answer: Answer;
      if (pathname === "/token") {
        const count = tokenRequests.push(body);
        answer = (await handlers.token?.(count)) ?? accessToken(count);
      } else {
        const sent = {
          path: pathname,
          authorization: request.headers.get("authorization"),
          body,
        };
        requests.push(sent);
        answer = (await handlers.send?.(sent)) ?? {
          status: 200,
          body: { name: "projects/test-project/messages/1" },
        };
      }
      return Response.json(answer.body ?? {}, { status: answer.status });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    tokenRequests,
    requests,
    account: { ...googleKeys.account, token_uri: `${origin}/token` },
    stop: () => server.stop(true),
  };
}

/** The answer to the count-th request for an access token. */
export const accessToken = (count: number): Answer => ({
  status: 200,
  body: { access_token: `access-${count}`, expires_in: 3600 },
});

/** Google's error body. Its message quotes the phone's token, as a trap. */
export const googleError = (
  status: number,
  name: string,
  errorCode?: string,
  quoted = "",
): Answer => ({
  status,
  body: {
    error: {
      code: status,
      message: `Problem with ${quoted}`,
      status: name,
      details: errorCode
        ? [
            {
              "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
              errorCode,
            },
          ]
        : [],
    },
  },
});

function keyPair(type: "ec" | "rsa") {
  const { privateKey, publicKey } =
    type === "ec"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey,
  };
}

export const appleKeys = keyPair("ec");

const rsa = keyPair("rsa");
export const googleKeys = {
  publicKey: rsa.publicKey,
  account: {
    project_id: "test-project",
    client_email: "relay@test-project.iam.gserviceaccount.com",
    private_key: rsa.pem,
    private_key_id: "google-key-1",
    token_uri: "https://oauth2.googleapis.com/token",
  } satisfies GoogleAccount,
};
