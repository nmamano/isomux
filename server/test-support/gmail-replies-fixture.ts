// An agent's answers to the email of its Gmail route, from its call to the
// email that leaves: the mailbox of gmail-fixture.ts, the real message log, an
// asks file and a history on disk, and the real handlers of a member's answer.
// The agent's queue is a list here. The office's own wiring is in
// routes-gmail-replies.test.ts.

import type { GmailMatch, GmailWriteMode } from "../../shared/gmail.ts";
import type { AskEntry } from "../../shared/types.ts";
import { createAskHistory } from "../ask-history.ts";
import { createAskFilePersistence } from "../ask-persistence.ts";
import { createAskStore } from "../asks.ts";
import { createGmailReplies } from "../gmail/replies.ts";
import { openGmailSentRing } from "../gmail/store.ts";
import type { Identity } from "../identity/index.ts";
import type { UserSendAcceptance } from "../internal-types.ts";
import { createMessagingDelivery } from "../messaging/delivery.ts";
import type { MessagingReplyBody } from "../messaging/replies.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { askHandlers } from "../routes/handlers/asks.ts";
import { member, rig } from "./ask-routes-fixture.ts";
import { fileIn } from "./ask-store-fixture.ts";
import type { FakeCall, FakeMail, GoogleClient } from "./gmail-fake-api.ts";
import { GmailBench, PRIMARY, SAM } from "./gmail-fixture.ts";
import { testMessageLog } from "./message-log-fixture.ts";

const sam: Identity = { ...member, userId: SAM };

// What a member's answer came to: "done", a refusal as "<status> <code>",
// "asked" when the ask stays with Google's question, or "in gmail <url>" when
// the answer is a draft there ("in gmail" alone with no url).
type Answered = string;

interface AnswerOpts {
  // The page's id of this press. Absent: a press of its own.
  tryId?: string;
  language?: string;
}

// Sam's mailbox, with a route of Primary to the agent "mail" that may answer in
// this mode.
export async function answering(
  mode: GmailWriteMode = "ask",
  match: GmailMatch = PRIMARY,
) {
  const bench = new GmailBench();
  const { log, db } = testMessageLog();
  const { google } = bench;

  const refs: string[] = [];
  const { deliverMessages } = createMessagingDelivery({
    log,
    agentName: (id) => `name of ${id}`,
    enqueue: (_agentId, { logRef }) => {
      refs.push(logRef);
      return { ok: true, queued: true };
    },
  });
  bench.hand = (route, text, notes) =>
    deliverMessages("gmail", "gmail", { userId: SAM, route, text, notes });

  // Each write has a time of its own, so a version never repeats.
  let clock = 1_000_000;
  const history = createAskHistory(db);
  const { path } = fileIn();
  const storeDeps = {
    persistence: createAskFilePersistence(path),
    history,
    now: () => ++clock,
    audienceIds: () => [SAM],
  };
  // What the agent was told of its drafts, and its queue's answers: absent,
  // each one is taken; an Error is thrown.
  const told: string[] = [];
  const queue: (UserSendAcceptance | Error)[] = [];
  const agents = new Map<string, string>([
    ["mail", SAM],
    ["trips", SAM],
  ]);

  // The member's zone, which a test can set.
  const zone: { of: string | null } = { of: "America/Los_Angeles" };

  const office = (store: ReturnType<typeof createAskStore>) =>
    createGmailReplies({
      routes: bench.routes,
      agent: (id) => {
        const userId = agents.get(id);
        return userId === undefined ? null : { userId, name: `name of ${id}` };
      },
      timeZoneOf: () => zone.of,
      supervisor: {
        email: (...a) => bench.supervisor.email(...a),
        replyToOf: (...a) => bench.supervisor.replyToOf(...a),
        draftIn: (...a) => bench.supervisor.draftIn(...a),
        sender: (...a) => bench.supervisor.sender(...a),
        status: (...a) => bench.supervisor.status(...a),
        connectedAt: (...a) => bench.supervisor.connectedAt(...a),
      },
      log,
      asks: store,
      sent: createSentIds("gmail", (userId) =>
        openGmailSentRing(bench.stateRoot, userId),
      ),
    });

  const first = createAskStore(storeDeps);
  const t = rig(
    {
      store: first,
      history,
      agent: () => ({ roomId: "r1", managerUserId: SAM }),
      canReadAgentLogs: () => true,
      deliver: async (_identity, _entry, text) => {
        told.push(text);
        const taken = queue.shift() ?? { ok: true };
        if (taken instanceof Error) throw taken;
        return taken;
      },
    },
    { history },
  );
  // The office as it runs now; `restart` replaces it.
  const now = { store: first, replies: office(first) };
  const handlersOf = () =>
    askHandlers({ ...t.deps, store: now.store, messaging: now.replies });
  let handlers = handlersOf();

  // A whole sign-in, for this mode or for what the routes need. withoutSend and
  // withoutDraft: the member leaves that box empty.
  const signIn = async (
    opts: {
      key?: GoogleClient;
      mode?: GmailWriteMode;
      routeId?: string;
      withoutSend?: boolean;
      withoutDraft?: boolean;
    } = {},
  ) => {
    const { key, routeId } = opts;
    const started = bench.supervisor.signIn(SAM, {
      ...(key
        ? { clientId: key.id, clientSecret: key.secret, keyType: "web" }
        : {}),
      ...(opts.mode ? { replies: { mode: opts.mode, routeId } } : {}),
    });
    if (!started.ok) throw new Error(started.error);
    const result = await bench.supervisor.finish(
      SAM,
      google.consent(started.res.url, opts),
    );
    await bench.settle();
    return result;
  };

  const key = google.client();
  const connected = await signIn({ key, mode });
  if (!connected.ok) throw new Error(connected.error);
  const made = bench.routes.create(SAM, {
    name: "Primary",
    agentId: "mail",
    match,
    replyMode: mode,
  });
  if (!made.ok) throw new Error(made.error);
  await bench.check();

  // A new email that the next check gives its agent.
  const email = async (over: Partial<FakeMail> = {}) => {
    const mail = google.mail({
      fromName: "Ana",
      subject: "Your bill",
      text: "Pay by Friday.\nAna",
      ...over,
    });
    await bench.check();
    log.settle(refs, { to: "delivered" });
    return mail;
  };
  // The agent's call: "drafted", or "<status> <code>".
  const reply = async (
    body: MessagingReplyBody,
    as = "mail",
    routeId = made.route.id,
  ) => {
    const res = await now.replies.reply(as, routeId, body);
    if (!res.ok) return `${res.status} ${res.code}`;
    return "askId" in res ? "drafted" : "sent";
  };
  const drafts = (): AskEntry[] =>
    now.store.listForAgent("mail").filter((e) => e.messaging !== undefined);
  // A draft that waits for Sam, and its email.
  const draft = async (text = "I paid it.", over: Partial<FakeMail> = {}) => {
    const mail = await email(over);
    const before = new Set(drafts().map((d) => d.id));
    const res = await reply({ replyTo: mail.id, text });
    const entry = drafts().find((d) => !before.has(d.id));
    if (res !== "drafted" || !entry) throw new Error(`no draft: ${res}`);
    return { mail, id: entry.id, entry };
  };

  let presses = 0;
  const call = async (
    op: string,
    id: string,
    body: Record<string, unknown>,
    opts: AnswerOpts = {},
  ) =>
    handlers[op]({
      identity: sam,
      params: { askId: id, id: "mail" },
      body: { clientMessageId: opts.tryId ?? `press-${++presses}`, ...body },
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/", {
        headers: opts.language ? { "Accept-Language": opts.language } : {},
      }),
    });
  const act = async (
    op: string,
    id: string,
    text?: string,
    opts?: AnswerOpts,
  ): Promise<Answered> => {
    const r = await call(op, id, text === undefined ? {} : { text }, opts);
    if (r.kind === "error") return `${r.status} ${r.code}`;
    if (r.kind !== "json") return r.kind === "noContent" ? "done" : r.kind;
    const { status, url } = r.body as { status?: string; url?: string };
    if ((r.status ?? 200) === 200 && status === "question") return "asked";
    if ((r.status ?? 200) === 200 && status === "drafted")
      return url === undefined ? "in gmail" : `in gmail ${url}`;
    return `json ${r.status} ${JSON.stringify(r.body)}`;
  };
  const press = (id: string, text: string, opts?: AnswerOpts) =>
    act("asks.reply", id, text, opts);
  // The ask as Sam's page gets it, or null when it is closed.
  const card = async (id: string) => {
    if (!now.store.get(id)) return null;
    const r = await handlers["asks.get"]({
      identity: sam,
      params: { askId: id },
      body: {},
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    });
    if (r.kind !== "json") throw new Error(`asks.get: ${r.kind}`);
    return r.body as AskEntry;
  };

  return {
    bench,
    google,
    key,
    log,
    db,
    history,
    agents,
    told,
    queue,
    zone,
    route: made.route.id,
    signIn,
    email,
    reply,
    drafts,
    draft,
    act,
    press,
    card,
    get store() {
      return now.store;
    },
    asksFile: path,
    // The calls of the reply tool so far.
    calls: () => google.count("reply"),
    // The office stops and starts again on its files.
    async restart() {
      await bench.restart();
      now.store = createAskStore(storeDeps);
      now.store.settleAtBoot(() => false);
      now.replies = office(now.store);
      handlers = handlersOf();
    },
  };
}
export type Answering = Awaited<ReturnType<typeof answering>>;

// Holds the next call of this name that `fits`, before Google sees it or, with
// `after`, once Google did it. `go` lets it end.
export function holdCall(
  { bench }: Pick<Answering, "bench">,
  name: string,
  opts: { after?: boolean; fits?: (call: FakeCall) => boolean } = {},
) {
  let go!: () => void;
  const waits = new Promise<void>((resolve) => (go = resolve));
  let reached!: () => void;
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  let used = false;
  const hook = (call: FakeCall) => {
    if (used || call.name !== name || opts.fits?.(call) === false)
      return undefined;
    used = true;
    reached();
    return waits;
  };
  if (opts.after) bench.google.after = hook;
  else bench.google.intercept = hook;
  return { reached: arrived, go };
}
