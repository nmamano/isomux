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
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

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
  // Gmail's search finds it from then on; absent: at once.
  foundFrom?: number;
}

export interface Mailbox {
  address: string;
  mails: FakeMail[];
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
};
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

  // What the member does on Google's page: the query that Google sends their
  // browser back with. Throws on a sign-in address that Google would refuse.
  consent(
    address: string,
    opts: { deny?: boolean; withoutScope?: boolean } = {},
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
    const scope = opts.withoutScope ? "" : (q.get("scope") ?? "");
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
    if (request.url === MCP_URL) return this.mcp(request, body);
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
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    const name = call.params?.name ?? "";
    const args = call.params?.arguments ?? {};
    const cost = COSTS[name];
    if (call.method !== "tools/call" || !cost)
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

    const box = this.boxes.get(grant.client.mailbox)!;
    const value = this.tool(name, args, box);
    return value === null
      ? refuse(200, "Requested entity was not found.")
      : result(200, {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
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
