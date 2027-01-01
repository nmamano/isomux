// The one file that talks to Google: the sign-in and the Gmail MCP server
// (/mcp/v1self), as plain HTTPS calls. No error carries a token, a key, an
// address or the text of an email.

import type { GmailLabel } from "../../shared/gmail.ts";

// What went wrong, for the caller to decide on.
//   signed_out, key_deleted, admin_policy - the renewal or the exchange says so
//   token_refused - the MCP server's 401: only a renewal says what it means
//   minute_limit, day_limit - 429
//   not_found     - the email is gone
//   failed        - anything else: no answer, a 5xx, a form we do not know
export type GoogleErrorKind =
  | "signed_out"
  | "key_deleted"
  | "admin_policy"
  | "token_refused"
  | "minute_limit"
  | "day_limit"
  | "not_found"
  | "failed";

export class GoogleError extends Error {
  constructor(
    readonly kind: GoogleErrorKind,
    // The HTTP status; 0 when Google did not answer.
    readonly status: number,
  ) {
    super(`Google: ${kind} (HTTP ${status})`);
    this.name = "GoogleError";
  }
}

export interface GoogleKey {
  clientId: string;
  clientSecret: string;
}

export interface GoogleTokens {
  accessToken: string;
  // Epoch ms.
  expiresAt: number;
  // Google sends one only with the member's consent.
  refreshToken?: string;
  scopes: string[];
}

// An email in a search result: no body.
export interface GmailHit {
  id: string;
  threadId: string;
  // When Gmail received it, epoch ms.
  receivedAt: number;
  // The bare address, in lower case.
  from: string;
  subject: string;
  labelIds: string[];
}

export interface GmailThread {
  id: string;
  // All its emails; hits has the newest 5 at most.
  messageCount: number;
  hits: GmailHit[];
}

export interface GmailSearchPage {
  threads: GmailThread[];
  nextPageToken?: string;
  // Google's clock when it answered, epoch ms.
  googleNow: number;
  // omittedContent: the threads that Google left out, per reason.
  heldBack?: Record<string, number>;
}

export interface GmailEmail extends GmailHit {
  // The sender's name as the email gives it.
  fromName?: string;
  text: string;
  attachments: string[];
}

export interface GoogleApiDeps {
  fetch: typeof fetch;
  now(): number;
}

// Each call has a time limit and a size limit, and rejects with a GoogleError.
export interface GoogleApi {
  exchange(
    key: GoogleKey,
    code: string,
    verifier: string,
    redirectUri: string,
  ): Promise<GoogleTokens>;
  renew(key: GoogleKey, refreshToken: string): Promise<GoogleTokens>;
  // Ends every sign-in of the key's Google project.
  revoke(refreshToken: string): Promise<void>;
  // metadataOnly: no subject (THREAD_VIEW_METADATA_ONLY).
  search(
    accessToken: string,
    query: string,
    opts: { pageSize: number; pageToken?: string; metadataOnly?: boolean },
  ): Promise<GmailSearchPage>;
  getMessage(accessToken: string, id: string): Promise<GmailEmail>;
  getThread(accessToken: string, id: string): Promise<GmailHit[]>;
  listLabels(accessToken: string): Promise<GmailLabel[]>;
}

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GMAIL_MCP_URL = "https://gmailmcp.googleapis.com/mcp/v1self";

const CALL_TIMEOUT_MS = 30_000;
const ANSWER_MAX_BYTES = 20 * 1024 * 1024;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Json[] =>
  Array.isArray(v) ? v.filter(isObject) : [];

// The whole body, or null when it is longer than ANSWER_MAX_BYTES.
async function readBody(res: Response): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ANSWER_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parsed(text: string): Json | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

// What the token endpoint's refusal means.
const TOKEN_ERRORS: Record<string, GoogleErrorKind> = {
  invalid_grant: "signed_out",
  deleted_client: "key_deleted",
  invalid_client: "key_deleted",
  admin_policy_enforced: "admin_policy",
};

// The address of "Name <address>", or of an address alone, in lower case.
function bareAddress(sender: string): string {
  return (/<([^<>]*)>\s*$/.exec(sender)?.[1] ?? sender).trim().toLowerCase();
}

function hitOf(m: Json): GmailHit {
  const internal = Number(m.internalDate);
  const receivedAt =
    m.internalDate !== undefined && Number.isFinite(internal)
      ? internal
      : Date.parse(str(m.date));
  return {
    id: str(m.id),
    threadId: str(m.threadId),
    receivedAt,
    from: bareAddress(str(m.sender)),
    subject: str(m.subject),
    labelIds: Array.isArray(m.labelIds) ? m.labelIds.map(str) : [],
  };
}

// An email with no id or no time cannot be told from an old one.
const usable = (hit: GmailHit) =>
  hit.id !== "" && Number.isFinite(hit.receivedAt);

export function createGoogleApi(deps: GoogleApiDeps): GoogleApi {
  // One call. No error names what went out or what came back.
  async function post(
    url: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<{ res: Response; text: string }> {
    let res: Response;
    let text: string | null;
    try {
      res = await deps.fetch(url, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      text = await readBody(res);
    } catch {
      throw new GoogleError("failed", 0);
    }
    if (text === null) throw new GoogleError("failed", res.status);
    return { res, text };
  }

  async function form(url: string, fields: Record<string, string>) {
    const { res, text } = await post(
      url,
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams(fields).toString(),
    );
    const body = parsed(text);
    if (!res.ok) {
      const code = res.status < 500 ? str(body?.error) : "";
      throw new GoogleError(
        Object.hasOwn(TOKEN_ERRORS, code) ? TOKEN_ERRORS[code] : "failed",
        res.status,
      );
    }
    return { status: res.status, body };
  }

  async function tokens(fields: Record<string, string>): Promise<GoogleTokens> {
    const { status, body } = await form(GOOGLE_TOKEN_URL, fields);
    const accessToken = str(body?.access_token);
    if (!body || !accessToken) throw new GoogleError("failed", status);
    const seconds = Number(body.expires_in);
    return {
      accessToken,
      expiresAt:
        deps.now() + (Number.isFinite(seconds) ? seconds : 3600) * 1000,
      ...(str(body.refresh_token)
        ? { refreshToken: str(body.refresh_token) }
        : {}),
      scopes: str(body.scope).split(" ").filter(Boolean),
    };
  }

  // One tool of the Gmail MCP server: what it gives, and Google's clock.
  async function tool(
    accessToken: string,
    name: string,
    args: Json,
  ): Promise<{ value: Json; googleNow: number }> {
    const { res, text } = await post(
      GMAIL_MCP_URL,
      {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    const { status } = res;
    if (status === 401) throw new GoogleError("token_refused", status);
    if (status === 429)
      throw new GoogleError(
        /per day/i.test(text) ? "day_limit" : "minute_limit",
        status,
      );
    const stream = res.headers
      .get("content-type")
      ?.startsWith("text/event-stream");
    const answer = parsed(
      stream
        ? text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("")
        : text,
    );
    const result = answer?.result;
    if (!res.ok || !isObject(result)) throw new GoogleError("failed", status);
    const said = list(result.content)
      .map((c) => str(c.text))
      .join("");
    if (result.isError)
      throw new GoogleError(
        /not found/i.test(said) ? "not_found" : "failed",
        status,
      );
    const value = isObject(result.structuredContent)
      ? result.structuredContent
      : parsed(said);
    if (!value) throw new GoogleError("failed", status);
    const date = Date.parse(res.headers.get("date") ?? "");
    return { value, googleNow: Number.isFinite(date) ? date : deps.now() };
  }

  return {
    exchange: (key, code, verifier, redirectUri) =>
      tokens({
        grant_type: "authorization_code",
        client_id: key.clientId,
        client_secret: key.clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),

    renew: (key, refreshToken) =>
      tokens({
        grant_type: "refresh_token",
        client_id: key.clientId,
        client_secret: key.clientSecret,
        refresh_token: refreshToken,
      }),

    async revoke(refreshToken) {
      await form(GOOGLE_REVOKE_URL, { token: refreshToken });
    },

    async search(accessToken, query, { pageSize, pageToken, metadataOnly }) {
      const { value, googleNow } = await tool(accessToken, "search_threads", {
        query,
        pageSize,
        ...(pageToken ? { pageToken } : {}),
        ...(metadataOnly ? { view: "THREAD_VIEW_METADATA_ONLY" } : {}),
      });
      const counts = isObject(value.omittedContent)
        ? list(value.omittedContent.omittedReasonCounts)
        : [];
      const heldBack: Record<string, number> = {};
      for (const c of counts) {
        const count = Number(c.omittedCount);
        if (count > 0) heldBack[str(c.reason) || "OTHER"] = count;
      }
      return {
        threads: list(value.threads).map((t) => {
          const hits = list(t.messages).map(hitOf).filter(usable);
          const count = Number(t.messageCount);
          return {
            id: str(t.id),
            messageCount: Number.isFinite(count) ? count : hits.length,
            hits,
          };
        }),
        ...(str(value.nextPageToken)
          ? { nextPageToken: str(value.nextPageToken) }
          : {}),
        googleNow,
        ...(Object.keys(heldBack).length > 0 ? { heldBack } : {}),
      };
    },

    async getMessage(accessToken, id) {
      const { value } = await tool(accessToken, "get_message", {
        messageId: id,
      });
      const hit = hitOf(value);
      const name = list(value.addressDisplayNames).find(
        (n) => bareAddress(str(n.emailAddress)) === hit.from,
      );
      return {
        ...hit,
        ...(str(name?.displayName) ? { fromName: str(name?.displayName) } : {}),
        text: str(value.plaintextBody),
        attachments: list(value.attachments).map((a) => str(a.filename)),
      };
    },

    async getThread(accessToken, id) {
      const { value } = await tool(accessToken, "get_thread", {
        threadId: id,
        messageFormat: "MINIMAL",
      });
      return list(value.messages).map(hitOf).filter(usable);
    },

    async listLabels(accessToken) {
      const { value } = await tool(accessToken, "list_labels", {});
      return list(value.labels)
        .filter((l) => l.labelType !== "SYSTEM" && str(l.labelId) !== "")
        .map((l) => ({ id: str(l.labelId), name: str(l.name) }));
    },
  };
}
