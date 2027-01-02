// Test support: a stand-in for Google, as one fetch. It has the sign-in, the
// renewal, the revoke and the Gmail MCP server (/mcp/v1self), and it answers
// as Google did in the test of 2026-12-31 (internal-docs/
// gmail-source-design.md, "Part 0: results"):
//
//   - a search matches emails and gives their whole threads, each with its
//     newest 5 emails. Without after: the threads are in the order of their
//     first email;
//   - after:<seconds> also takes an email of the second before;
//   - a tab that is off shows its emails in Primary, under their own label;
//   - no result is {}, an error is a tool result with isError: true;
//   - a renewal token comes only with the member's consent, and a revoke ends
//     every sign-in of the Google project.
//
// /mcp/v1 has the reply tool, as in the test of 2027-01-01 (the same doc,
// "Part 4: results of the test"):
//
//   - a call without the three Mcp headers, or without the protocol version and
//     the capabilities in _meta, is refused with a JSON-RPC error;
//   - the first call sends nothing and gives a question; the same arguments with
//     its requestState and a choice send, once. Other arguments give a new
//     question;
//   - a deny, and an allow after any answer, is an error in words only. The words
//     follow Accept-Language, as Google's guide says;
//   - "always" lasts: the next reply to that address, or any reply, goes out
//     with no question;
//   - RAW gives the email's headers, but not for an email with an attachment.
//
// Drafts, on /mcp/v1self (the same doc, "Drafts"):
//
//   - create_draft asks no question. It needs gmail.drafts.create: gmail.send is
//     not enough, and reply does not take gmail.drafts.create;
//   - the draft is in the conversation of replyToMessageId, and has no subject
//     when the call gives none;
//   - list_drafts takes the permission to read and costs 10 requests. get_thread
//     and search_threads leave drafts out;
//   - a draft that the member sent or deleted is not in the list.
//
// Not seen at Google: the order of list_drafts (here the newest first), and its
// threadId, which Google's page names (listsThreads = false leaves it out).
//
// Not seen at Google, so a guess: the text of the limit for a day, and that
// category:primary leaves out the emails of a tab that is on
// (Mailbox.primaryShowsAll is the other answer).
//
// A query, a tool or an address that it does not know throws in the test.

import { createHash } from "node:crypto";
import type { GmailTab } from "../../shared/gmail.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const MCP_URL = "https://gmailmcp.googleapis.com/mcp/v1self";
const MCP_ASKS_URL = "https://gmailmcp.googleapis.com/mcp/v1";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";

export const DRAFT_SCOPE =
  "https://www.googleapis.com/auth/gmail.drafts.create";

export interface FakeMail {
  id: string;
  threadId: string;
  // Epoch ms.
  at: number;
  from: string;
  fromName?: string;
  subject: string;
  text: string;
  labels: string[];
  attachments?: string[];
  // The header lines after From, as the email has them: "Reply-To: a@b.example".
  headers?: string[];
  // Gmail's search finds it from then on; absent: at once.
  foundFrom?: number;
}

// A draft that waits in Gmail. args: absent on the member's own.
export interface FakeDraft {
  id: string;
  messageId: string;
  threadId: string;
  viewUrl: string;
  args?: Record<string, unknown>;
}

export interface Mailbox {
  address: string;
  mails: FakeMail[];
  // In the order that they were made.
  drafts: FakeDraft[];
  labels: { id: string; name: string }[];
  // The tabs that the member has turned off.
  tabsOff: Set<GmailTab>;
  primaryShowsAll: boolean;
  // omittedContent of every search.
  omitted: Record<string, number>;
}

export interface GoogleClient {
  id: string;
  secret: string;
  project: string;
  mailbox: string;
  redirects: string[];
  deleted?: boolean;
}

export interface FakeCall {
  // A tool's name, or "token", "renew", "revoke".
  name: string;
  args: Record<string, unknown>;
}

// An email that went out through the reply tool.
export interface SentReply {
  id: string;
  mailbox: string;
  args: Record<string, unknown>;
}

interface Grant {
  client: GoogleClient;
  scope: string;
}

const TAB_LABELS: Record<string, GmailTab> = {
  CATEGORY_PERSONAL: "primary",
  CATEGORY_UPDATES: "updates",
  CATEGORY_PROMOTIONS: "promotions",
  CATEGORY_SOCIAL: "social",
  CATEGORY_FORUMS: "forums",
};
export const tabLabel = (tab: GmailTab): string =>
  Object.keys(TAB_LABELS).find((l) => TAB_LABELS[l] === tab)!;

const COSTS: Record<string, { requests: number; units: number }> = {
  search_threads: { requests: 10, units: 700 },
  get_message: { requests: 1, units: 60 },
  get_thread: { requests: 1, units: 110 },
  list_labels: { requests: 1, units: 1 },
  reply: { requests: 1, units: 160 },
  list_drafts: { requests: 10, units: 110 },
  create_draft: { requests: 1, units: 110 },
};
// The protocol version that /mcp/v1 took.
const PROTOCOL = "2026-07-28";

// Google's words of the reply tool. The Spanish question is Google's own; the
// Spanish errors are a guess.
interface Words {
  to: string;
  subject: string;
  body: string;
  title: string;
  choices: string[];
  denied: string;
  usedUp: string;
  gone: string;
  badAddress: string;
}
const ENGLISH: Words = {
  to: "To",
  subject: "Subject",
  body: "Body",
  title: "Allow Isomux to use reply for this recipient?",
  choices: [
    "Allow once",
    "Always allow for this recipient",
    "Always allow this tool",
    "Don't allow",
  ],
  denied: "Action canceled. The user declined the confirmation request.",
  usedUp: "Precondition check failed.",
  gone: "The requested message could not be found.",
  badAddress:
    "Invalid email address. Please provide a raw email address in the format 'user@example.com'.",
};
const WORDS: Record<string, Words | undefined> = {
  en: ENGLISH,
  es: {
    to: "Para",
    subject: "Asunto",
    body: "Cuerpo",
    title: "¿Permitir que Isomux use reply en este destinatario?",
    choices: [
      "Permitir una vez",
      "Permitir siempre en este destinatario",
      "Permitir siempre esta herramienta",
      "No permitir",
    ],
    denied: "Acción cancelada.",
    usedUp: "No se cumple una condición previa.",
    gone: "No se ha encontrado el mensaje.",
    badAddress: "La dirección no es válida.",
  },
};

const reSubject = (subject: string) =>
  /^re:/i.test(subject) ? subject : `Re: ${subject}`;
// The text of an HTML part, as Google's question shows it.
const htmlText = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
// Google's Markdown: marks escaped, and an address that no client makes a link.
const shown = (text: string) =>
  text
    .replace(/[\\*_`\]<>&~#|]/g, "\\$&")
    .replace(/@/g, "\uFF20")
    .replace(/\.(?=\w)/g, ".\u2060")
    .replace(/:\/\//g, ":\u2060//");

const MINUTE_UNITS = 15_000;
const DAY_REQUESTS = 5_000;

// ---------------------------------------------------------------- the query

type Test = (mail: FakeMail, box: Mailbox) => boolean;

const addressFits = (value: string, address: string) =>
  address.toLowerCase().includes(value.toLowerCase());

function operator(name: string, value: string): Test {
  const seconds = Number(value);
  switch (name) {
    case "in":
      if (value === "inbox") return (m) => m.labels.includes("INBOX");
      if (value === "sent") return (m) => m.labels.includes("SENT");
      break;
    case "after":
      if (/^\d+$/.test(value)) return (m) => m.at >= (seconds - 1) * 1000;
      break;
    case "before":
      if (/^\d+$/.test(value)) return (m) => m.at < seconds * 1000;
      break;
    case "label":
      return (m, box) =>
        box.labels.some(
          (l) =>
            l.name.toLowerCase() === value.toLowerCase() &&
            m.labels.includes(l.id),
        );
    case "from":
      return (m) => addressFits(value, m.from);
    case "category":
      if (value === "primary")
        return (m, box) => {
          const tab = m.labels.map((l) => TAB_LABELS[l]).find(Boolean);
          return (
            box.primaryShowsAll ||
            tab === undefined ||
            tab === "primary" ||
            box.tabsOff.has(tab)
          );
        };
      return (m) => m.labels.includes(tabLabel(value as GmailTab));
  }
  throw new Error(`the Gmail stand-in does not know ${name}:${value}`);
}

// Gmail's search words that the source may use: operators, quotes, ( ), { },
// OR and a minus.
function parseQuery(query: string): Test {
  const tokens =
    query.match(/-?[a-z_]+:"[^"]*"|[(){}]|-?[a-z_]+:[^\s(){}"]+|\S+/gi) ?? [];
  let i = 0;
  const all =
    (tests: Test[]): Test =>
    (m, b) =>
      tests.every((t) => t(m, b));
  const any =
    (tests: Test[]): Test =>
    (m, b) =>
      tests.some((t) => t(m, b));

  function one(): Test {
    const token = tokens[i++];
    if (token === "(") return until(")", false);
    if (token === "{") return until("}", true);
    const m = /^(-?)([a-z_]+):(?:"([^"]*)"|(.+))$/i.exec(token ?? "");
    if (!m) throw new Error(`the Gmail stand-in cannot read: ${query}`);
    const test = operator(m[2].toLowerCase(), m[3] ?? m[4]);
    return m[1] ? (mail, box) => !test(mail, box) : test;
  }
  // OR binds its two neighbours, as in Gmail.
  function until(end: string | null, or: boolean): Test {
    const groups: Test[][] = [];
    while (i < tokens.length && tokens[i] !== end) {
      if (tokens[i] === "OR" && groups.length > 0) {
        i++;
        groups.at(-1)!.push(one());
      } else groups.push([one()]);
    }
    if (end !== null && tokens[i++] !== end)
      throw new Error(`the Gmail stand-in misses a ${end}: ${query}`);
    return (or ? any : all)(groups.map(any));
  }
  return until(null, false);
}

// The test of one query, read once for the whole mailbox.
function fits(query: string): Test {
  const test = parseQuery(query);
  return (mail, box) => !mail.labels.includes("DRAFT") && test(mail, box);
}
export function queryFits(
  query: string,
  mail: FakeMail,
  box: Mailbox,
): boolean {
  return fits(query)(mail, box);
}

export function emptyMailbox(address = "sam@example.com"): Mailbox {
  return {
    address,
    mails: [],
    drafts: [],
    labels: [],
    tabsOff: new Set(),
    primaryShowsAll: false,
    omitted: {},
  };
}

// --------------------------------------------------------------- the answers

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function messageView(mail: FakeMail, view: "hit" | "metadata" | "full") {
  return {
    id: mail.id,
    threadId: mail.threadId,
    sender: mail.from,
    toRecipients: ["sam@example.com"],
    date: `${new Date(mail.at).toISOString().slice(0, 19)}Z`,
    internalDate: String(mail.at),
    historyId: "77",
    sizeEstimate: 900,
    labelIds: mail.labels,
    viewUrl: `https://mail.google.com/mail/#all/${mail.id}`,
    ...(mail.fromName === undefined
      ? {}
      : {
          addressDisplayNames: [
            { emailAddress: "sam@example.com", displayName: "Sam" },
            { emailAddress: mail.from, displayName: mail.fromName },
          ],
        }),
    ...(view === "metadata"
      ? {}
      : { subject: mail.subject, snippet: mail.text.slice(0, 40) }),
    ...(view === "full"
      ? {
          plaintextBody: mail.text,
          ...(mail.attachments
            ? {
                attachmentIds: mail.attachments.map((_, i) => `a${i}`),
                attachments: mail.attachments.map((filename, i) => ({
                  id: `a${i}`,
                  mimeType: "text/plain",
                  filename,
                  partId: String(i + 1),
                })),
              }
            : {}),
        }
      : {}),
  };
}

// --------------------------------------------------------------- the fake

export class FakeGoogle {
  readonly boxes = new Map<string, Mailbox>();
  readonly clients = new Map<string, GoogleClient>();
  // Every call that reached Google, in order, also one that failed.
  readonly calls: FakeCall[] = [];
  // The Google projects whose sign-ins were revoked, in order.
  readonly revoked: string[] = [];
  requestsToday = 0;
  // What went out, in order.
  readonly sent: SentReply[] = [];
  // Runs after Google did what a call asked, before its answer leaves: a throw
  // loses the answer, a promise holds it.
  after: ((call: FakeCall) => void | Promise<void>) | null = null;
  // Google's Workspace admin or an earlier "always" lets every reply go out.
  allowsAll = false;
  // Whether list_drafts names the conversation of each draft.
  listsThreads = true;
  // Runs before each call. A Response is the answer; a promise holds the call.
  intercept:
    | ((call: FakeCall) => Response | undefined | Promise<Response | void>)
    | null = null;
  // The calls that wait for an answer.
  open = 0;

  private seq = 0;
  private readonly codes = new Map<
    string,
    Grant & { redirect: string; challenge: string; lasting: boolean }
  >();
  private readonly access = new Map<string, Grant & { until: number }>();
  private readonly lasting = new Map<string, Grant>();
  private readonly agreed = new Set<string>();
  private readonly questions = new Map<
    string,
    { mailbox: string; args: string; answered: boolean }
  >();
  private readonly allowed = new Set<string>();
  private units: { at: number; n: number }[] = [];

  // now: Google's clock, epoch ms.
  constructor(readonly now: () => number) {
    this.boxes.set("sam", emptyMailbox());
  }

  get box(): Mailbox {
    return this.boxes.get("sam")!;
  }

  client(over: Partial<GoogleClient> = {}): GoogleClient {
    const project = over.project ?? "111";
    const client: GoogleClient = {
      id: `${project}-key${++this.seq}.apps.googleusercontent.com`,
      secret: `GOCSPX-secret-${this.seq}`,
      project,
      mailbox: "sam",
      redirects: [
        "https://office.example.com/api/gmail/callback",
        "http://127.0.0.1",
      ],
      ...over,
    };
    this.clients.set(client.id, client);
    return client;
  }

  // An email in the inbox's Primary tab, unless `over` says otherwise. Hex
  // ids, as Gmail's.
  mail(over: Partial<FakeMail> = {}, box = this.box): FakeMail {
    const id =
      over.id ?? (0x19b0000000000000n + BigInt(++this.seq)).toString(16);
    const mail: FakeMail = {
      id,
      threadId: id,
      at: this.now(),
      from: "ana@shop.example",
      subject: `Subject ${id}`,
      text: `Text ${id}`,
      labels: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
      ...over,
    };
    box.mails.push(mail);
    return mail;
  }

  // A draft in the mailbox: the member's own, unless it has args.
  draft(
    threadId: string,
    args?: Record<string, unknown>,
    box = this.box,
  ): FakeDraft {
    const messageId = (0x19d0000000000000n + BigInt(++this.seq)).toString(16);
    const draft: FakeDraft = {
      id: `r-${7_000_000_000 + this.seq}`,
      messageId,
      threadId,
      viewUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(box.address)}#all/${messageId}`,
      ...(args ? { args } : {}),
    };
    box.drafts.push(draft);
    return draft;
  }

  // The member sends or deletes the drafts of a conversation in Gmail.
  clearDrafts(threadId: string, box = this.box): void {
    box.drafts = box.drafts.filter((d) => d.threadId !== threadId);
  }

  // What the member does on Google's page: the query that Google sends their
  // browser back with. Throws on a sign-in address that Google would refuse.
  consent(
    address: string,
    opts: {
      deny?: boolean;
      withoutScope?: boolean;
      withoutSend?: boolean;
      withoutDraft?: boolean;
    } = {},
  ): URLSearchParams {
    const url = new URL(address);
    const q = url.searchParams;
    if (`${url.origin}${url.pathname}` !== AUTH_URL)
      throw new Error("not Google's sign-in page");
    const client = this.clients.get(q.get("client_id") ?? "");
    const redirect = q.get("redirect_uri") ?? "";
    if (!client || client.deleted) throw new Error("Google: deleted_client");
    // A Desktop key takes any port of 127.0.0.1.
    const registered = client.redirects.some(
      (r) =>
        r === redirect ||
        (r === "http://127.0.0.1" &&
          /^http:\/\/127\.0\.0\.1(:\d+)?(\/|$)/.test(redirect)),
    );
    if (!registered) throw new Error("Google: redirect_uri_mismatch");
    if (q.get("response_type") !== "code")
      throw new Error("Google: unsupported_response_type");
    if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge"))
      throw new Error("the sign-in has no PKCE challenge");
    const state = q.get("state") ?? "";
    if (opts.deny)
      return new URLSearchParams({ error: "access_denied", state });
    // The member can untick the box of a permission.
    const scope = opts.withoutScope
      ? ""
      : (q.get("scope") ?? "")
          .split(" ")
          .filter((one) => one !== SEND_SCOPE || !opts.withoutSend)
          .filter((one) => one !== DRAFT_SCOPE || !opts.withoutDraft)
          .join(" ");
    const code = `4/0Acode-${++this.seq}`;
    this.codes.set(code, {
      client,
      scope,
      redirect,
      challenge: q.get("code_challenge")!,
      lasting:
        q.get("access_type") === "offline" &&
        (q.get("prompt") === "consent" || !this.agreed.has(client.project)),
    });
    this.agreed.add(client.project);
    return new URLSearchParams({ state, code, scope });
  }

  // Google ends every sign-in of the project.
  revokeProject(project: string): void {
    this.revoked.push(project);
    for (const grants of [this.access, this.lasting])
      for (const [token, grant] of grants)
        if (grant.client.project === project) grants.delete(token);
    this.agreed.delete(project);
  }

  // The access tokens given so far stop working; the renewal still does.
  expireAccess(): void {
    this.access.clear();
  }

  // No question is known any more: its answer gets a new one.
  forgetQuestions(): void {
    this.questions.clear();
  }

  // Every open question took its one answer.
  useUpQuestions(): void {
    for (const question of this.questions.values()) question.answered = true;
  }

  count(name: string): number {
    return this.calls.filter((c) => c.name === name).length;
  }

  readonly fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    const body = await request.text();
    this.open++;
    try {
      const answer = await this.answer(request, body);
      answer.headers.set("date", new Date(this.now()).toUTCString());
      return answer;
    } finally {
      this.open--;
    }
  }) as typeof fetch;

  private async answer(request: Request, body: string): Promise<Response> {
    if (request.method !== "POST")
      throw new Error(`the Gmail stand-in takes no ${request.method}`);
    if (request.url === MCP_URL || request.url === MCP_ASKS_URL) {
      const answer = await this.mcp(request, body);
      const { params } = JSON.parse(body) as {
        params: { name: string; arguments?: Record<string, unknown> };
      };
      await this.after?.({ name: params.name, args: params.arguments ?? {} });
      return answer;
    }
    const form = new URLSearchParams(body);
    const args = Object.fromEntries(form);
    if (request.url === TOKEN_URL) {
      const renew = form.get("grant_type") === "refresh_token";
      return (
        (await this.seen(renew ? "renew" : "token", args)) ?? this.token(form)
      );
    }
    if (request.url === REVOKE_URL) {
      const early = await this.seen("revoke", args);
      if (early) return early;
      const token = form.get("token") ?? "";
      const grant = this.lasting.get(token) ?? this.access.get(token);
      if (!grant) return json(400, { error: "invalid_token" });
      this.revokeProject(grant.client.project);
      return json(200, {});
    }
    throw new Error(`the Gmail stand-in has no ${request.url}`);
  }

  private async seen(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Response | undefined> {
    const call = { name, args };
    this.calls.push(call);
    return (await this.intercept?.(call)) ?? undefined;
  }

  private token(form: URLSearchParams): Response {
    const client = this.clients.get(form.get("client_id") ?? "");
    if (client?.deleted) return json(401, { error: "deleted_client" });
    if (!client || client.secret !== form.get("client_secret"))
      return json(401, { error: "invalid_client" });
    let grant: Grant | undefined;
    let lasting = false;
    if (form.get("grant_type") === "refresh_token") {
      grant = this.lasting.get(form.get("refresh_token") ?? "");
      if (grant?.client !== client) grant = undefined;
    } else {
      const code = this.codes.get(form.get("code") ?? "");
      this.codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        code?.client === client &&
        code.redirect === form.get("redirect_uri") &&
        code.challenge === challenge
      ) {
        grant = { client, scope: code.scope };
        lasting = code.lasting;
      }
    }
    if (!grant)
      return json(400, {
        error: "invalid_grant",
        error_description: "Token has been expired or revoked.",
      });
    const access = `ya29.access-${++this.seq}`;
    this.access.set(access, { ...grant, until: this.now() + 3_599_000 });
    const refresh = lasting ? `1//0lasting-${++this.seq}` : null;
    if (refresh) this.lasting.set(refresh, grant);
    return json(200, {
      access_token: access,
      expires_in: 3599,
      ...(refresh ? { refresh_token: refresh } : {}),
      scope: grant.scope,
      token_type: "Bearer",
    });
  }

  private async mcp(request: Request, body: string): Promise<Response> {
    const call = JSON.parse(body) as {
      id: number;
      method: string;
      params?: {
        name?: string;
        arguments?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
        requestState?: unknown;
        inputResponses?: unknown;
      };
    };
    const asks = request.url === MCP_ASKS_URL;
    const name = call.params?.name ?? "";
    const args = call.params?.arguments ?? {};
    const cost = COSTS[name];
    if (call.method !== "tools/call" || !cost || asks !== (name === "reply"))
      throw new Error(`the Gmail stand-in has no ${call.method} ${name}`);
    const result = (
      status: number,
      value: Record<string, unknown>,
      headers?: Record<string, string>,
    ) => json(status, { id: call.id, jsonrpc: "2.0", result: value }, headers);
    const refuse = (
      status: number,
      text: string,
      headers?: Record<string, string>,
    ) =>
      result(
        status,
        { content: [{ type: "text", text }], isError: true },
        headers,
      );

    const early = await this.seen(name, args);
    this.requestsToday += cost.requests;
    if (early) return early;
    const bearer = /^Bearer (.+)$/.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    const grant = this.access.get(bearer ?? "");
    if (!grant || grant.until <= this.now())
      return refuse(401, "Request had invalid authentication credentials.", {
        "www-authenticate":
          'Bearer realm="https://accounts.google.com/", error="invalid_token"',
      });
    if (this.requestsToday > DAY_REQUESTS)
      return refuse(429, quotaText("Requests", "Requests per day"));
    this.units = this.units.filter((u) => u.at > this.now() - 60_000);
    if (this.units.reduce((n, u) => n + u.n, cost.units) > MINUTE_UNITS)
      return refuse(
        429,
        quotaText("Total Query Cost", "Units per minute per user"),
      );
    this.units.push({ at: this.now(), n: cost.units });
    if (asks) return this.reply(request, call, grant);
    if (name === "get_message" && args.messageFormat === "RAW")
      return this.raw(args, grant, result, refuse);

    if (
      name === "create_draft" &&
      !grant.scope.split(" ").includes(DRAFT_SCOPE)
    )
      return refuse(403, "Request had insufficient authentication scopes.", {
        "www-authenticate":
          'Bearer realm="https://accounts.google.com/", error="insufficient_scope"',
      });

    const box = this.boxes.get(grant.client.mailbox)!;
    const value = this.tool(name, args, box);
    return value === null
      ? refuse(200, "Requested entity was not found.")
      : result(200, {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
        });
  }

  private raw(
    args: Record<string, unknown>,
    grant: Grant,
    result: (status: number, value: Record<string, unknown>) => Response,
    refuse: (status: number, text: string) => Response,
  ): Response {
    const box = this.boxes.get(grant.client.mailbox)!;
    const mail = box.mails.find((m) => m.id === args.messageId);
    if (!mail) return refuse(200, "Requested entity was not found.");
    if (mail.attachments?.length)
      return refuse(200, "Message has attachments and cannot be given as RAW.");
    const text = [
      `Delivered-To: ${box.address}`,
      `From: ${mail.fromName ? `"${mail.fromName}" ` : ""}<${mail.from}>`,
      ...(mail.headers ?? []),
      `To: ${box.address}`,
      `Subject: ${mail.subject}`,
      `Message-ID: <${mail.id}@mail.example>`,
      "",
      mail.text,
    ].join("\r\n");
    const value = {
      ...messageView(mail, "hit"),
      raw: Buffer.from(text).toString("base64url"),
    };
    return result(200, {
      content: [{ type: "text", text: JSON.stringify(value) }],
      structuredContent: value,
    });
  }

  // The reply tool on /mcp/v1.
  private reply(
    request: Request,
    call: {
      id: number;
      params?: {
        arguments?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
        requestState?: unknown;
        inputResponses?: unknown;
      };
    },
    grant: Grant,
  ): Response {
    const { arguments: args = {}, _meta: meta = {} } = call.params ?? {};
    const { requestState: state, inputResponses } = call.params ?? {};
    const rpcError = (code: number, message: string) =>
      json(400, {
        error: { code, message },
        id: call.id,
        jsonrpc: "2.0",
      });
    const end = (value: Record<string, unknown>, status = 200, headers = {}) =>
      json(status, { id: call.id, jsonrpc: "2.0", result: value }, headers);
    const words = WORDS[request.headers.get("accept-language") ?? "en"];
    if (!words) throw new Error("the Gmail stand-in has no such language");
    const error = (text: string, status = 200, headers = {}) =>
      end(
        {
          content: [{ type: "text", text }],
          isError: true,
          resultType: "complete",
        },
        status,
        headers,
      );

    const version = meta["io.modelcontextprotocol/protocolVersion"];
    if (
      request.headers.get("mcp-protocol-version") !== PROTOCOL ||
      request.headers.get("mcp-method") !== "tools/call" ||
      request.headers.get("mcp-name") !== "reply"
    )
      return rpcError(-32020, "Header mismatch");
    const can = meta["io.modelcontextprotocol/clientCapabilities"];
    if (version !== PROTOCOL || typeof can !== "object" || can === null)
      return rpcError(
        -32602,
        "Missing or invalid io.modelcontextprotocol/protocolVersion or io.modelcontextprotocol/clientCapabilities in _meta",
      );
    if (!("elicitation" in can))
      return rpcError(-32021, "This action requires user confirmation.");
    if (!grant.scope.split(" ").includes(SEND_SCOPE))
      return error("Request had insufficient authentication scopes.", 403, {
        "www-authenticate":
          'Bearer realm="https://accounts.google.com/", error="insufficient_scope"',
      });

    const { mailbox } = grant.client;
    const box = this.boxes.get(mailbox)!;
    const mail = box.mails.find((m) => m.id === args.messageId);
    if (!mail) return error(words.gone);
    const to = Array.isArray(args.to) ? args.to.map(String) : [mail.from];
    if (!to.every((one) => /^[^\s<>@]+@[^\s<>@]+$/.test(one)))
      return error(words.badAddress);
    const bound = JSON.stringify(args);

    if (state !== undefined) {
      const question = this.questions.get(String(state));
      if (question?.mailbox === mailbox && question.args === bound) {
        if (question.answered) return error(words.usedUp);
        question.answered = true;
        const said = (
          inputResponses as {
            approval_choice?: {
              action?: string;
              content?: { approval_choice?: string };
            };
          }
        ).approval_choice;
        const choice =
          said?.action === "accept" ? said.content?.approval_choice : undefined;
        if (choice === "ALLOW_AUDIENCE_ALWAYS")
          for (const one of to) this.allowed.add(`${mailbox} ${one}`);
        if (choice === "ALLOW_TOOL_ALWAYS") this.allowsAll = true;
        return choice?.startsWith("ALLOW_")
          ? this.goesOut(call.id, mailbox, mail, args)
          : error(words.denied);
      }
    }
    if (
      this.allowsAll ||
      to.every(
        (one) => one === box.address || this.allowed.has(`${mailbox} ${one}`),
      )
    )
      return this.goesOut(call.id, mailbox, mail, args);

    const id = `{"elicitationId":"elicitations/${++this.seq}","requestBinding":"b${this.seq}"}`;
    this.questions.set(id, { mailbox, args: bound, answered: false });
    return end({
      _meta: { isConfirmation: true, title: "Confirmation Required" },
      content: [],
      inputRequests: {
        approval_choice: {
          method: "elicitation/create",
          params: {
            message: `${words.to}: ${to.map(shown).join(", ")}  \n\n${words.subject}: ${shown(reSubject(mail.subject))}  \n\n${words.body}:  \n${shown(htmlText(String(args.htmlBody ?? args.body)))}`,
            mode: "form",
            requestedSchema: {
              type: "object",
              required: ["approval_choice"],
              properties: {
                approval_choice: {
                  type: "string",
                  title: words.title,
                  enum: [
                    "ALLOW_ONCE",
                    "ALLOW_AUDIENCE_ALWAYS",
                    "ALLOW_TOOL_ALWAYS",
                    "DENY_ONCE",
                  ],
                  enumNames: words.choices,
                },
              },
            },
          },
        },
      },
      requestState: id,
      resultType: "input_required",
    });
  }

  private goesOut(
    callId: number,
    mailbox: string,
    mail: FakeMail,
    args: Record<string, unknown>,
  ): Response {
    const id = (0x19c0000000000000n + BigInt(++this.seq)).toString(16);
    this.sent.push({ id, mailbox, args });
    const box = this.boxes.get(mailbox)!;
    box.mails.push({
      id,
      threadId: mail.threadId,
      at: this.now(),
      from: box.address,
      subject: reSubject(mail.subject),
      text: String(args.body ?? ""),
      labels: ["SENT"],
    });
    const value = {
      id,
      threadId: mail.threadId,
      viewUrl: `https://mail.google.com/mail/#all/${id}`,
    };
    return json(200, {
      id: callId,
      jsonrpc: "2.0",
      result: {
        content: [{ type: "text", text: JSON.stringify(value) }],
        resultType: "complete",
        structuredContent: value,
      },
    });
  }

  // Null: not found.
  private tool(
    name: string,
    args: Record<string, unknown>,
    box: Mailbox,
  ): Record<string, unknown> | null {
    if (name === "list_labels")
      return {
        labels: [
          { labelId: "INBOX", name: "INBOX", labelType: "SYSTEM" },
          ...box.labels.map((l) => ({
            labelId: l.id,
            name: l.name,
            labelType: "USER",
          })),
        ],
      };
    if (name === "create_draft") {
      const mail = box.mails.find((m) => m.id === args.replyToMessageId);
      if (!mail) return null;
      const { id, messageId, threadId, viewUrl } = this.draft(
        mail.threadId,
        args,
        box,
      );
      return { id, messageId, threadId, viewUrl };
    }
    if (name === "list_drafts") {
      const size = Number(args.pageSize ?? 20);
      if (size > 50) throw new Error("Google: pageSize is at most 50");
      const from = Number(args.pageToken ?? 0);
      const all = box.drafts.toReversed();
      const page = all.slice(from, from + size);
      return {
        ...(page.length > 0
          ? {
              drafts: page.map(({ id, messageId, threadId, viewUrl }) => ({
                id,
                messageId,
                ...(this.listsThreads ? { threadId } : {}),
                labelIds: ["DRAFT"],
                viewUrl,
              })),
            }
          : {}),
        ...(from + size < all.length
          ? { nextPageToken: String(from + size) }
          : {}),
      };
    }
    if (name === "get_message") {
      const mail = box.mails.find((m) => m.id === args.messageId);
      return mail ? messageView(mail, "full") : null;
    }
    const threads = Map.groupBy(
      box.mails.toSorted((a, b) => a.at - b.at),
      (m) => m.threadId,
    );
    if (name === "get_thread") {
      const mails = threads.get(String(args.threadId));
      const view = args.messageFormat === "METADATA_ONLY" ? "metadata" : "hit";
      return mails
        ? {
            id: args.threadId,
            messages: mails.map((m) =>
              messageView(
                m,
                args.messageFormat === undefined ||
                  args.messageFormat === "PLAIN_TEXT"
                  ? "full"
                  : view,
              ),
            ),
          }
        : null;
    }

    const query = String(args.query ?? "");
    const size = Number(args.pageSize ?? 20);
    if (size > 50) throw new Error("Google: pageSize is at most 50");
    const test = fits(query);
    const found = [...threads.values()].filter((mails) =>
      mails.some((m) => (m.foundFrom ?? 0) <= this.now() && test(m, box)),
    );
    const place = (mails: FakeMail[]) =>
      (/\bafter:/.test(query) ? mails.at(-1)! : mails[0]).at;
    found.sort((a, b) => place(b) - place(a));
    const [from, of] = String(args.pageToken ?? `0|${query}`).split(/\|(.*)/s);
    if (of !== query) throw new Error("a page token of another search");
    const page = found.slice(Number(from), Number(from) + size);
    const next = Number(from) + size;
    const reasons = Object.entries(box.omitted);
    const view = String(args.view ?? "THREAD_VIEW_MINIMAL");
    return {
      ...(page.length > 0
        ? {
            resultCountEstimate: String(found.length),
            threads: page.map((mails) => ({
              id: mails[0].threadId,
              messageCount: mails.length,
              messages: mails
                .slice(view === "THREAD_VIEW_SUMMARY" ? -1 : -5)
                .map((m) =>
                  messageView(
                    m,
                    view === "THREAD_VIEW_METADATA_ONLY" ? "metadata" : "hit",
                  ),
                ),
            })),
          }
        : {}),
      ...(next < found.length ? { nextPageToken: `${next}|${query}` } : {}),
      ...(reasons.length > 0
        ? {
            omittedContent: {
              omittedReasonCounts: reasons.map(([reason, omittedCount]) => ({
                reason,
                omittedCount,
              })),
            },
          }
        : {}),
    };
  }
}

const quotaText = (metric: string, limit: string) =>
  `Quota exceeded for quota metric '${metric}' and limit '${limit}' of service 'gmailmcp.googleapis.com' for consumer 'project_number:111'.`;

// The answers that a test gives through FakeGoogle.intercept.
export const googleSays = {
  noEmail: () =>
    json(200, { id: 1, jsonrpc: "2.0", result: { structuredContent: {} } }),
  error: (status: number, error: string) => json(status, { error }),
  unavailable: () => new Response("<html>down</html>", { status: 503 }),
  minuteLimit: () =>
    json(429, {
      id: 1,
      jsonrpc: "2.0",
      result: {
        content: [
          {
            type: "text",
            text: quotaText("Total Query Cost", "Units per minute per user"),
          },
        ],
        isError: true,
      },
    }),
};
