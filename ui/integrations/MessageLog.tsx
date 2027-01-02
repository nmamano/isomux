// The Log tab of the Messages page (task eea114cc): what happened to each
// message, newest first, from GET /api/messages/log. A row opens the one place
// that helps with it, and names it: the draft in the Inbox, the message in its
// app, or the agent. After a messages_changed event the page reads the rows
// that it shows again.

import {
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { Reserved } from "../components/Reserved.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";
import { noTranslate } from "../no-translate.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import {
  MESSAGE_LOG_LIMIT_DEFAULT,
  MESSAGE_LOG_LIMIT_MAX,
  PROBLEM_RESULTS,
  type MessageAnswer,
  type MessageLogItem,
  type MessageLogPage,
  type MessageReason,
  type MessageResult,
} from "../../shared/message-log.ts";
import { messagingAppName } from "../../shared/messaging.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import { GMAIL_APP } from "../../shared/gmail.ts";
import { splitSender } from "./gmail-setup.ts";
import { useWhen } from "./message-parts.tsx";
import { useSoon } from "./messages-data.ts";
import {
  Btn,
  Choice,
  Empty,
  Logo,
  Placeholder,
  errorText,
  hintText,
  input,
} from "./kit.tsx";

export type LogFilter = "problems" | "all";

// The rows that a list holds while it loads, at most.
const HELD_ROWS = 6;

const RESULT: Record<MessageResult, PlainMessageKey> = {
  waiting: "integrations.messages.result.waiting",
  delivered: "integrations.messages.result.delivered",
  refused: "integrations.messages.result.refused",
  skipped: "integrations.messages.result.skipped",
  context: "integrations.messages.result.context",
  too_old: "integrations.messages.result.missed",
  unreadable: "integrations.messages.result.unreadable",
};
const REASON: Record<MessageReason, PlainMessageKey> = {
  no_mention: "integrations.messages.reason.noMention",
  bot: "integrations.messages.reason.bot",
  too_old: "integrations.messages.reason.tooOld",
  download_failed: "integrations.messages.reason.downloadFailed",
  too_large: "integrations.messages.reason.tooLarge",
  view_once: "integrations.messages.reason.viewOnce",
  unsupported: "integrations.messages.reason.unsupported",
  read_failed: "integrations.messages.reason.readFailed",
  age_limit: "integrations.messages.reason.ageLimit",
  page_limit: "integrations.messages.reason.pageLimit",
  queue_full: "integrations.messages.reason.queueFull",
  usage_cap: "integrations.messages.reason.usageCap",
  stopped: "integrations.messages.reason.stopped",
  agent_gone: "integrations.messages.reason.agentGone",
  removed: "integrations.messages.reason.removed",
  killed: "integrations.messages.reason.killed",
  route_gone: "integrations.messages.reason.routeGone",
  paused: "integrations.messages.reason.paused",
  turn_failed: "integrations.messages.reason.turnFailed",
  restart: "integrations.messages.reason.restart",
  error: "integrations.messages.reason.error",
  gathering: "integrations.messages.reason.gathering",
  busy: "integrations.messages.reason.busy",
  signed_out: "integrations.messages.reason.signedOut",
  usage_limit: "integrations.messages.reason.usageLimit",
  on_hold: "integrations.messages.reason.onHold",
  agent_error: "integrations.messages.reason.agentError",
};
// Gmail's own limit after a break is longer.
const reasonOf = (item: MessageLogItem, reason: MessageReason) =>
  item.app === GMAIL_APP && reason === "age_limit"
    ? "integrations.gmail.ageLimit"
    : REASON[reason];
const ANSWER: Record<MessageAnswer, PlainMessageKey> = {
  draft: "integrations.messages.answer.draft",
  sent: "integrations.messages.answer.sent",
  approved: "integrations.messages.answer.approved",
  unknown: "integrations.messages.answer.unknown",
  in_gmail: "integrations.messages.answer.inGmail",
  maybe_in_gmail: "integrations.messages.answer.maybeInGmail",
};
const TONE: Partial<Record<MessageResult, string>> = {
  refused: "var(--red-text)",
  unreadable: "var(--orange-text)",
  too_old: "var(--orange-text)",
  waiting: "var(--orange-text)",
};
const isProblem = (r: MessageLogItem) =>
  (PROBLEM_RESULTS as readonly MessageResult[]).includes(r.result);

// The rows of one filter and source, which stay the same: LogList has a key of
// both.
function useLog(filter: LogFilter, source: string) {
  const { messagesChanged, hydrationEpoch } = useAppState();
  const [page, setPage] = useState<MessageLogPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only the newest read counts: each one starts from the rows that the page
  // shows then.
  const asked = useRef(0);
  const shown = useRef<MessageLogPage | null>(null);

  const get = (limit: number, before?: string) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (filter === "problems") q.set("problems", "1");
    if (source) q.set("source", source);
    if (before) q.set("before", before);
    return apiFetch<MessageLogPage>("GET", `/api/messages/log?${q}`);
  };
  async function read(work: () => Promise<MessageLogPage>) {
    const n = ++asked.current;
    setBusy(true);
    try {
      const next = await work();
      if (n !== asked.current) return;
      shown.current = next;
      setPage(next);
      setFailed(false);
    } catch {
      if (n === asked.current) setFailed(true);
    } finally {
      if (n === asked.current) setBusy(false);
    }
  }

  // The rows shown now, as they are now. Past the most that one read gives,
  // the older ones stay as they were.
  const refresh = () =>
    read(async () => {
      const old = shown.current;
      const count = Math.max(old?.items.length ?? 0, MESSAGE_LOG_LIMIT_DEFAULT);
      const fresh = await get(Math.min(count, MESSAGE_LOG_LIMIT_MAX));
      const last = fresh.items.at(-1);
      if (!old || !last || count <= MESSAGE_LOG_LIMIT_MAX) return fresh;
      // So many new ones that rows between them and the old ones are missing:
      // Show more goes on from the new ones.
      const known = new Set(old.items.map((r) => r.id));
      if (!fresh.items.some((r) => known.has(r.id))) return fresh;
      return {
        items: [
          ...fresh.items,
          ...old.items.filter(
            (r) => r.at < last.at || (r.at === last.at && r.id < last.id),
          ),
        ],
        nextBefore: old.nextBefore,
      };
    });
  const more = () =>
    read(async () => {
      const old = shown.current;
      const next = await get(
        MESSAGE_LOG_LIMIT_DEFAULT,
        old?.nextBefore ?? undefined,
      );
      return {
        items: [...(old?.items ?? []), ...next.items],
        nextBefore: next.nextBefore,
      };
    });

  useEffect(() => {
    void refresh();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A read that runs goes first: a refresh would end a Show more.
  const refreshSoon = useSoon(() => {
    if (busy) return false;
    void refresh();
    return true;
  });
  // A new connection to the office is news too: its events before are gone.
  const news = `${messagesChanged} ${hydrationEpoch}`;
  const seen = useRef(news);
  useEffect(() => {
    if (news === seen.current) return;
    seen.current = news;
    refreshSoon();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [news]);

  return { page, failed, busy, more };
}

export function MessageLog({
  filter,
  setFilter,
  lost,
  sources,
}: {
  filter: LogFilter;
  setFilter: (next: LogFilter) => void;
  // How many messages got lost in the last day: the rows that Problems holds.
  lost: number;
  // The connections of the member, for the filter.
  sources: { id: string; label: string }[];
}) {
  const { t } = useI18n();
  const [source, setSource] = useState("");
  return (
    <div data-message-log="">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
          marginBottom: 6,
        }}
      >
        <Choice
          label={t("integrations.messages.log.show")}
          value={filter}
          onChange={setFilter}
          hook="data-message-log-filter"
          options={[
            {
              value: "problems",
              label: t("integrations.messages.log.problems"),
            },
            { value: "all", label: t("integrations.messages.log.all") },
          ]}
        />
        <select
          name="messageLogSource"
          aria-label={t("integrations.messages.log.source")}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          style={{ ...input, width: "auto", maxWidth: "100%" }}
        >
          <option value="">{t("integrations.messages.log.allSources")}</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <LogList
        key={`${filter} ${source}`}
        filter={filter}
        source={source}
        lost={lost}
      />
      <p style={{ ...hintText, margin: "12px 0 0" }}>
        {t("integrations.messages.log.foot")}
      </p>
    </div>
  );
}

function LogList({
  filter,
  source,
  lost,
}: {
  filter: LogFilter;
  source: string;
  lost: number;
}) {
  const { t } = useI18n();
  const { page, failed, busy, more } = useLog(filter, source);
  const dayOf = useDay();
  let day = "";
  return (
    <>
      {page === null
        ? !failed && (
            <Reserved dim>
              <DayHead>
                <Placeholder width="4em" />
              </DayHead>
              {Array.from(
                {
                  length:
                    filter === "problems"
                      ? Math.min(Math.max(lost, 1), HELD_ROWS)
                      : HELD_ROWS,
                },
                (_, i) => (
                  <LogRow key={i} item={null} />
                ),
              )}
            </Reserved>
          )
        : page.items.map((item) => {
            const name = dayOf(item.at);
            const head = name !== day;
            day = name;
            return (
              <div key={item.id}>
                {head && <DayHead>{name}</DayHead>}
                <LogRow item={item} />
              </div>
            );
          })}
      {page?.items.length === 0 && (
        <Empty>
          {t(
            filter === "problems"
              ? "integrations.messages.log.noProblems"
              : "integrations.messages.log.empty",
          )}
        </Empty>
      )}
      {failed && (
        <p role="alert" style={errorText}>
          {t("integrations.whatsapp.error.failed")}
        </p>
      )}
      {page?.nextBefore && (
        <div style={{ paddingTop: 10 }}>
          <Btn
            small
            disabled={busy}
            onClick={() => void more()}
            data-message-log-more=""
          >
            {t("integrations.messages.log.more")}
          </Btn>
        </div>
      )}
    </>
  );
}

function DayHead({ children }: { children: ReactNode }) {
  return (
    <div
      data-message-log-day=""
      style={{
        ...hintText,
        fontSize: 11,
        fontWeight: 600,
        padding: "12px 2px 6px",
      }}
    >
      {children}
    </div>
  );
}

// "Today", "Yesterday", else the date.
function useDay(): (at: number) => string {
  const { t, language } = useI18n();
  const today = new Date().toDateString();
  const before = new Date();
  before.setDate(before.getDate() - 1);
  const yesterday = before.toDateString();
  return (at) => {
    const day = new Date(at).toDateString();
    return day === today
      ? t("integrations.messages.log.today")
      : day === yesterday
        ? t("integrations.messages.log.yesterday")
        : formatDateTime(language, at, "fullDate");
  };
}

// What happened, and why. An answer says more than the delivery before it.
function useOutcome(): (item: MessageLogItem) => {
  result: string;
  reason: string | null;
} {
  const { t } = useI18n();
  const when = useWhen();
  return (item) => {
    if (item.answer !== undefined)
      return {
        result: t(ANSWER[item.answer]),
        reason: null,
      };
    return {
      result: t(RESULT[item.result]),
      reason:
        item.reason === undefined
          ? null
          : item.until === undefined
            ? t(reasonOf(item, item.reason))
            : t("integrations.messages.reasonUntil", {
                reason: t(reasonOf(item, item.reason)),
                time: when(item.until),
              }),
    };
  };
}

function LogRow({ item }: { item: MessageLogItem | null }) {
  const { t, rich, language } = useI18n();
  const { agents, isMobile } = useAppState();
  const openLink = useContext(OfficeLinkOpener);
  const outcomeOf = useOutcome();
  if (!item)
    return (
      <div style={rowStyle(isMobile)}>
        <Cells
          mobile={isMobile}
          time={<Placeholder width="3em" />}
          logo={<Placeholder width="18px" />}
          chat={<Placeholder />}
          agent={<Placeholder />}
          outcome={<Placeholder width="10em" />}
          go={null}
        />
      </div>
    );

  const { result, reason } = outcomeOf(item);
  const app = messagingAppName(item.app) ?? item.app;
  // The app opens a message that did not get through, or that a rule left
  // out; the agent, one that it has. Gmail opens every email: the member
  // reads and answers it there.
  const inApp =
    isProblem(item) || item.result === "skipped" || item.app === GMAIL_APP;
  const sender = item.sender === undefined ? null : splitSender(item.sender);
  const agentHere = agents.some((a) => a.id === item.agentId);
  const go: "inbox" | "app" | "agent" | null =
    item.askId !== undefined && openLink
      ? "inbox"
      : inApp && item.url !== undefined
        ? "app"
        : agentHere && openLink
          ? "agent"
          : null;
  const cells = (
    <Cells
      mobile={isMobile}
      time={formatDateTime(language, item.at, "clock")}
      logo={<Logo label={app} size={18} />}
      chat={
        sender ? (
          <span
            {...noTranslate()}
            data-message-log-sender=""
            title={sender.address}
            style={{
              fontWeight: 600,
              // On a phone an address alone shows whole: no title has it.
              ...(isMobile && !sender.name ? {} : TWO_LINES),
            }}
          >
            {sender.name || sender.address}
          </span>
        ) : (
          <span {...noTranslate()}>{item.chat}</span>
        )
      }
      sub={
        (item.subject !== undefined || (isMobile && sender?.name)) && (
          <span {...noTranslate()}>
            {/* A phone shows no title, and a name alone is easy to forge. */}
            {isMobile && sender && sender.name !== "" && (
              <span style={{ display: "block", fontSize: 11 }}>
                {sender.address}
              </span>
            )}
            {item.subject !== undefined && (
              <span data-message-log-subject="" style={TWO_LINES}>
                {item.subject}
              </span>
            )}
          </span>
        )
      }
      agent={<span {...noTranslate()}>→ {item.agentName}</span>}
      outcome={
        <>
          <span
            data-message-log-result={item.result}
            style={{
              color: TONE[item.result] ?? "var(--text-secondary)",
              fontWeight: TONE[item.result] ? 600 : 400,
            }}
          >
            {result}
          </span>
          {reason !== null && ` · ${reason}`}
          {item.passedBy !== undefined && (
            <span data-message-log-passed-by={item.passedBy}>
              {" · "}
              {rich("integrations.gmail.passedBy", {
                agent: <span {...noTranslate()}>{item.passedBy}</span>,
              })}
            </span>
          )}
        </>
      }
      go={
        go === null
          ? null
          : go === "inbox"
            ? t("integrations.messages.go.inbox")
            : go === "agent"
              ? t("integrations.messages.go.agent")
              : t("integrations.messages.go.app", { app })
      }
    />
  );
  const hooks = {
    "data-message-log-row": String(item.id),
    ...(go === null ? {} : { "data-message-log-go": go }),
  };
  if (go === null)
    return (
      <div {...hooks} style={rowStyle(isMobile)}>
        {cells}
      </div>
    );
  if (go === "app")
    return (
      <a
        {...hooks}
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className="message-log-row"
        style={rowStyle(isMobile)}
      >
        {cells}
      </a>
    );
  return (
    <button
      type="button"
      {...hooks}
      className="message-log-row"
      onClick={() =>
        openLink?.(
          go === "inbox"
            ? { page: "asks", askId: item.askId }
            : { agentId: item.agentId },
        )
      }
      style={rowStyle(isMobile)}
    >
      {cells}
    </button>
  );
}

// A stranger writes the sender and the subject, as long as they like.
const TWO_LINES: CSSProperties = {
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
};

const rowStyle = (mobile: boolean): CSSProperties => ({
  display: "grid",
  gridTemplateColumns: mobile
    ? "18px minmax(0, 1fr) auto"
    : "58px 18px minmax(0, 1fr) minmax(0, 0.9fr) minmax(0, 2.2fr) 104px",
  gap: mobile ? "3px 10px" : "0 10px",
  alignItems: "center",
  width: "100%",
  boxSizing: "border-box",
  textAlign: "left",
  border: "none",
  borderTop: "1px solid var(--border-subtle)",
  padding: mobile ? "10px 2px" : "7px 2px",
  fontFamily: "inherit",
  fontSize: 12,
  lineHeight: 1.45,
  color: "var(--text-muted)",
  textDecoration: "none",
});

// One line on a wide screen; on a phone the chat, what happened, the agent.
// `sub`: a line of its own under the chat, for an email's subject.
function Cells({
  mobile,
  time,
  logo,
  chat,
  sub,
  agent,
  outcome,
  go,
}: {
  mobile: boolean;
  time: ReactNode;
  logo: ReactNode;
  chat: ReactNode;
  sub?: ReactNode;
  agent: ReactNode;
  outcome: ReactNode;
  go: ReactNode;
}) {
  const down = sub ? 1 : 0;
  const at = (area: string): CSSProperties =>
    mobile ? { gridArea: area } : {};
  const wrap: CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };
  return (
    <>
      <span style={{ ...at("1 / 3"), textAlign: mobile ? "right" : undefined }}>
        {time}
      </span>
      <span style={{ ...at("1 / 1"), display: "inline-flex" }}>{logo}</span>
      <span style={{ ...at("1 / 2"), ...wrap, color: "var(--text-primary)" }}>
        {chat}
      </span>
      <span style={{ ...at(`${3 + down} / 2`), ...wrap }}>{agent}</span>
      <span style={{ ...at(`${2 + down} / 2 / ${3 + down} / 4`), ...wrap }}>
        {outcome}
      </span>
      <span
        style={{
          ...at(`${3 + down} / 3`),
          color: "var(--accent-text)",
          fontSize: 11.5,
          textAlign: "right",
        }}
      >
        {go}
      </span>
      {sub && (
        <span
          style={{
            gridArea: mobile ? "2 / 2 / 3 / 4" : "2 / 3 / 3 / 7",
            ...wrap,
          }}
        >
          {sub}
        </span>
      )}
    </>
  );
}
