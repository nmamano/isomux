// The one file that talks to Google: the sign-in and the Gmail MCP server, as
// plain HTTPS calls. Reads and new drafts go to /mcp/v1self; a reply goes to
// /mcp/v1, where Google asks the member before it sends. No error carries a
// token, a key, an address or the text of an email.

import { normaliseGmailSender, type GmailLabel } from "../../shared/gmail.ts";
import type { GmailDraftArgs, GmailReplyArgs } from "../../shared/types.ts";
import { cleanEmailText } from "./block.ts";

// What went wrong, for the caller to decide on.
//   signed_out, key_deleted, admin_policy - the renewal or the exchange says so
//   token_refused - the MCP server's 401: only a renewal says what it means
//   minute_limit, day_limit - 429
//   not_found     - the email is gone
//   refused       - the tool's own error, in words that we do not know
//   failed        - anything else: no answer, a 5xx, a form we do not know
export type GoogleErrorKind =
  | "signed_out"
  | "key_deleted"
  | "admin_policy"
  | "token_refused"
  | "minute_limit"
  | "day_limit"
  | "not_found"
  | "refused"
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

// The address that an email names for answers.
//   address    - its Reply-To is this one plain address, in lower case
//   none       - it has no Reply-To
//   unreadable - Google does not give this email's headers, or its Reply-To is
//                not one plain address
export type GmailReplyTo =
  { kind: "address"; address: string } | { kind: "none" | "unreadable" };

// Google's question before it sends, in its own words.
export interface GoogleQuestion {
  title: string;
  // Without the marks and the invisible characters of Google's Markdown.
  text: string;
  choices: { value: string; label: string }[];
  // Google's own state, for the second call as it came.
  state: string;
}

// How a reply ended.
//   sent     - it went out
//   question - nothing went out: Google asks the member first
//   refused  - Google answered with an error. usedUp: the question took its
//              one answer before, or is too old. gone: the email is not there.
//   failed   - nothing went out: Google did not take the call
//   unknown  - no answer, or one that says nothing: it may have gone out
export type GmailReplyEnd =
  | { end: "sent"; id: string }
  | { end: "question"; question: GoogleQuestion }
  | { end: "refused"; why: "used_up" | "gone" | "other" }
  | { end: "failed"; why: "token" | "permission" | "limit" | "other" }
  | { end: "unknown" };

// How a draft ended.
//   made    - it is in Gmail. url opens it, when Google gave a good one.
//   gone    - the email is not there, so nothing was made
//   failed  - nothing was made
//   unknown - no answer, or one that says nothing: there may be a draft
export type GmailDraftEnd =
  | { end: "made"; url?: string }
  | { end: "gone" }
  | { end: "failed"; why: "token" | "permission" | "limit" | "other" }
  | { end: "unknown" };

// A page of the drafts in the mailbox, the member's own too. A draft whose
// conversation Google does not name is left out.
export interface GmailDraftPage {
  drafts: { threadId: string; url?: string }[];
  nextPageToken?: string;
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
  replyToOf(accessToken: string, id: string): Promise<GmailReplyTo>;
  // One call of the reply tool, and never a second one. Never rejects.
  // `answer`: the member's answer to Google's question of the first call.
  reply(
    accessToken: string,
    args: GmailReplyArgs,
    opts: { language: string; answer?: { state: string; choice: string } },
  ): Promise<GmailReplyEnd>;
  listDrafts(accessToken: string, pageToken?: string): Promise<GmailDraftPage>;
  // One call of the create_draft tool, and never a second one. Never rejects.
  createDraft(
    accessToken: string,
    args: GmailDraftArgs,
  ): Promise<GmailDraftEnd>;
}

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_DRAFT_SCOPE =
  "https://www.googleapis.com/auth/gmail.drafts.create";
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GMAIL_MCP_URL = "https://gmailmcp.googleapis.com/mcp/v1self";
export const GMAIL_MCP_ASKS_URL = "https://gmailmcp.googleapis.com/mcp/v1";

// Google's approval question needs this version of the protocol.
const MCP_PROTOCOL = "2026-07-28";

const NOT_FOUND = /could not be found|not found/i;
const CALL_TIMEOUT_MS = 30_000;
// The most that Google gives in a page.
const DRAFTS_PAGE = 50;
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

// One plain address in lower case, or null.
export function plainAddress(value: string): string | null {
  const address = value.includes("@") ? normaliseGmailSender(value) : null;
  return address?.includes("@") ? address : null;
}

// A name in front of <address>: one quoted text, or words without the marks of
// a list, a group or a comment.
const NAMED_ADDRESS = /^(?:"(?:[^"\\]|\\.)*"[ \t]*|[^"<>,;:()\\]*)<([^<>]*)>$/;

// The Reply-To of an email's source. Only the headers count: the text of the
// email can hold such a line too.
function replyToIn(source: string): GmailReplyTo {
  const end = /\r?\n\r?\n/.exec(source)?.index ?? source.length;
  const headers = source
    .slice(0, end)
    .replace(/\r?\n(?=[ \t])/g, "")
    .split(/\r?\n/)
    .flatMap((line) => /^reply-to[ \t]*:(.*)$/i.exec(line)?.[1] ?? []);
  if (headers.length === 0) return { kind: "none" };
  const value = headers[0].trim();
  const address =
    headers.length === 1
      ? plainAddress(NAMED_ADDRESS.exec(value)?.[1] ?? value)
      : null;
  return address ? { kind: "address", address } : { kind: "unreadable" };
}

const GMAIL_ORIGIN = "https://mail.google.com";
const GMAIL_LINK_MAX = 1_000;

// Google's link to a draft, or nothing when it is no address of Gmail: it goes
// into the agent's chat.
function gmailLink(value: unknown): { url?: string } {
  const link = str(value);
  if (!URL.canParse(link)) return {};
  const { origin, username, href } = new URL(link);
  return origin === GMAIL_ORIGIN && !username && href.length <= GMAIL_LINK_MAX
    ? { url: href }
    : {};
}

// The name of Google's question, and of the one field in its form.
const ASKS = "approval_choice";

// Google's Markdown as plain text.
const unmarked = (text: string, oneLine = false) =>
  cleanEmailText(text, { oneLine })
    .replace(/\uFF20/g, "@")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

// The question of an answer that asks for input, or null for a form that we do
// not know: the member then gets no half of a question.
function questionOf(result: Json): GoogleQuestion | null {
  const asks = isObject(result.inputRequests) ? result.inputRequests : {};
  const request = asks[ASKS];
  if (Object.keys(asks).length !== 1 || !isObject(request)) return null;
  const { params } = request;
  if (request.method !== "elicitation/create" || !isObject(params)) return null;
  const schema = params.requestedSchema;
  const fields =
    isObject(schema) && isObject(schema.properties) ? schema.properties : {};
  const field = fields[ASKS];
  if (Object.keys(fields).length !== 1 || !isObject(field)) return null;
  const values = Array.isArray(field.enum) ? field.enum.map(str) : [];
  const names = Array.isArray(field.enumNames) ? field.enumNames.map(str) : [];
  const choices = values.map((value, i) => ({
    value,
    label: unmarked(names[i] ?? "", true),
  }));
  const state = str(result.requestState);
  const text = unmarked(str(params.message));
  const labels = new Set(choices.map((c) => c.label.toLowerCase()));
  if (
    !state ||
    !text ||
    choices.length === 0 ||
    names.length !== values.length ||
    labels.size !== choices.length ||
    !choices.every((c) => /^(ALLOW|DENY)/.test(c.value) && c.label !== "")
  )
    return null;
  return { title: unmarked(str(field.title), true), text, choices, state };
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

  // The JSON of an MCP answer, which can come as a stream of events.
  const rpcAnswer = (res: Response, text: string) =>
    parsed(
      res.headers.get("content-type")?.startsWith("text/event-stream")
        ? text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("")
        : text,
    );
  const saidIn = (result: Json) =>
    list(result.content)
      .map((c) => str(c.text))
      .join("");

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
    const result = rpcAnswer(res, text)?.result;
    if (!res.ok || !isObject(result)) throw new GoogleError("failed", status);
    const said = saidIn(result);
    if (result.isError)
      throw new GoogleError(
        NOT_FOUND.test(said) ? "not_found" : "refused",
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

    async replyToOf(accessToken, id) {
      try {
        const { value } = await tool(accessToken, "get_message", {
          messageId: id,
          messageFormat: "RAW",
        });
        const raw = str(value.raw);
        if (!raw) throw new GoogleError("failed", 200);
        return replyToIn(Buffer.from(raw, "base64url").toString("utf8"));
      } catch (err) {
        // Google gives no source of an email with an attachment.
        if (err instanceof GoogleError && err.kind === "refused")
          return { kind: "unreadable" };
        throw err;
      }
    },

    async reply(accessToken, args, { language, answer }) {
      let res: Response;
      let text: string;
      try {
        ({ res, text } = await post(
          GMAIL_MCP_ASKS_URL,
          {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "Accept-Language": language,
            "MCP-Protocol-Version": MCP_PROTOCOL,
            "Mcp-Method": "tools/call",
            "Mcp-Name": "reply",
          },
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "reply",
              arguments: args,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL,
                "io.modelcontextprotocol/clientInfo": {
                  name: "Isomux",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {
                  elicitation: { form: {} },
                },
              },
              ...(answer
                ? {
                    requestState: answer.state,
                    inputResponses: {
                      [ASKS]: {
                        action: "accept",
                        content: { [ASKS]: answer.choice },
                      },
                    },
                  }
                : {}),
            },
          }),
        ));
      } catch {
        return { end: "unknown" };
      }
      const { status } = res;
      if (status === 401) return { end: "failed", why: "token" };
      if (status === 403) return { end: "failed", why: "permission" };
      if (status === 429) return { end: "failed", why: "limit" };
      if (status >= 400 && status < 500) return { end: "failed", why: "other" };
      const result = res.ok ? rpcAnswer(res, text)?.result : null;
      if (!isObject(result)) return { end: "unknown" };
      if (result.resultType === "input_required") {
        const question = questionOf(result);
        return question
          ? { end: "question", question }
          : { end: "failed", why: "other" };
      }
      const said = saidIn(result);
      if (result.isError)
        return {
          end: "refused",
          why: /precondition check failed/i.test(said)
            ? "used_up"
            : NOT_FOUND.test(said)
              ? "gone"
              : "other",
        };
      const value = isObject(result.structuredContent)
        ? result.structuredContent
        : parsed(said);
      const id = str(value?.id);
      return id ? { end: "sent", id } : { end: "unknown" };
    },

    async listDrafts(accessToken, pageToken) {
      const { value } = await tool(accessToken, "list_drafts", {
        pageSize: DRAFTS_PAGE,
        ...(pageToken ? { pageToken } : {}),
      });
      return {
        drafts: list(value.drafts).flatMap(({ threadId, viewUrl }) =>
          str(threadId)
            ? [{ threadId: str(threadId), ...gmailLink(viewUrl) }]
            : [],
        ),
        ...(str(value.nextPageToken)
          ? { nextPageToken: str(value.nextPageToken) }
          : {}),
      };
    },

    async createDraft(accessToken, args) {
      try {
        const { value } = await tool(accessToken, "create_draft", { ...args });
        return str(value.id)
          ? { end: "made", ...gmailLink(value.viewUrl) }
          : { end: "unknown" };
      } catch (err) {
        if (!(err instanceof GoogleError)) return { end: "unknown" };
        switch (err.kind) {
          case "token_refused":
            return { end: "failed", why: "token" };
          case "minute_limit":
          case "day_limit":
            return { end: "failed", why: "limit" };
          case "not_found":
            return { end: "gone" };
          case "refused":
            return { end: "failed", why: "other" };
        }
        // Only a 4xx says that Google did not take the call.
        if (err.status < 400 || err.status >= 500) return { end: "unknown" };
        return {
          end: "failed",
          why: err.status === 403 ? "permission" : "other",
        };
      }
    },
  };
}
