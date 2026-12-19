import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import type { Translator } from "../../shared/i18n/translate.ts";
import {
  formatDecimal,
  formatMoneyUSD,
  formatNumber,
} from "../../shared/i18n/number.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import type {
  UsageBucketWire,
  UsageReportWire,
  UsageSplitWire,
} from "../../shared/contract-shapes.ts";
import {
  TURN_STARTER_ORDER,
  usageSplitShares,
} from "../../shared/usage-split-shares.ts";
import { noTranslate } from "../no-translate.ts";
import { useAppState } from "../store.tsx";
import { getUsageLayout, setUsageLayout } from "../device-settings.ts";

// Keeps a held cell at its height: an empty element collapses.
const BLANK = "\u00a0";

// Not components, so the language arrives as an argument (ruling 18). k and M
// are magnitude symbols and stay as they are (ruling 11); the number in front
// of each one is a number like any other, so it takes the reader's marks.
function tokenCount(language: SupportedLanguageCode, n: number): string {
  if (n === 0) return "-";
  if (n >= 999_500) return `${formatDecimal(language, n / 1_000_000, 1)}M`;
  if (n >= 1_000) return `${formatDecimal(language, n / 1_000, 0)}k`;
  return formatNumber(language, n);
}

function inputCount(
  language: SupportedLanguageCode,
  bucket: UsageBucketWire,
  t: Translator["t"],
): string {
  if (bucket.totalIn === 0) return "-";
  const cacheable = bucket.cacheRead + bucket.cacheCreation;
  if (cacheable === 0) return tokenCount(language, bucket.totalIn);
  const hit = Math.round((bucket.cacheRead / cacheable) * 100);
  return hit < 80
    ? t("settings.usage.cacheHit", {
        count: tokenCount(language, bucket.totalIn),
        hit,
      })
    : tokenCount(language, bucket.totalIn);
}

// Isomux reports its spend in US dollars whoever is reading, so the currency
// is fixed and only its rendering moves. A hard "$" in front of the number is
// English typography, not a symbol like k or M.
function dollars(language: SupportedLanguageCode, n: number): string {
  if (n === 0) return "-";
  return n >= 100
    ? formatMoneyUSD(language, n, 0)
    : formatMoneyUSD(language, n, 2);
}

// Token and cost totals for the office. Read-only, so no guard and no
// footer: the sidebar is the way out.
export function UsagePane() {
  const { t } = useI18n();
  const { agents, rooms, cronjobs, sessionContext } = useAppState();
  const [usage, setUsage] = useState<UsageReportWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Until the report answers, the tables are drawn with blank rows, as many
  // as this device saw last, or as the reader sees in the office on a first
  // visit (task 3755fad4). The report lists schedules to an owner only
  // (task 69c5f413).
  const [held] = useState(() =>
    getUsageLayout({
      agents: agents.length,
      rooms: rooms.length,
      schedules: sessionContext?.role === "owner" ? cronjobs.length : 0,
    }),
  );
  // The server scopes the report for everyone but an owner.
  const scoped = usage ? usage.scoped : sessionContext?.role !== "owner";

  useEffect(() => {
    apiFetch<UsageReportWire>("GET", "/api/usage")
      .then((report) => {
        setUsageLayout({
          agents: report.agents.length,
          rooms: report.rooms.length,
          schedules: report.cronjobs?.length ?? 0,
        });
        setUsage(report);
      })
      .catch((e: unknown) =>
        setError(
          e instanceof ApiError ? e.message : t("settings.usage.loadFailed"),
        ),
      );
    // t follows the language; the report itself does not, so load once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const blankRows = (n: number, prefix: string): UsageRow[] =>
    Array.from({ length: n }, (_, i) => ({
      key: `${prefix}${i}`,
      // The first row says the report is loading; an empty table would read
      // as no usage.
      label: i === 0 ? t("common.loading") : BLANK,
      loading: i === 0,
      session: null,
      lifetime: null,
    }));

  const blankSplitRows = (n: number): SplitRow[] =>
    blankRows(n, "split").map(({ session: _s, lifetime: _l, ...row }) => ({
      ...row,
      split: null,
    }));

  return (
    <div style={{ marginTop: 24 }} aria-busy={(!usage && !error) || undefined}>
      <h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>
        {t("settings.usage.title")}
      </h3>
      <p
        style={{
          fontSize: 11,
          color: "var(--text-ghost)",
          lineHeight: 1.5,
        }}
      >
        {t("settings.usage.intro")}
      </p>
      {scoped && (
        <p style={{ fontSize: 11, color: "var(--text-muted)" }}>
          {t("settings.usage.scoped")}
        </p>
      )}
      {error ? (
        <p style={{ color: "var(--red-text)", fontSize: 11 }}>{error}</p>
      ) : (
        <>
          <UsageTable
            title={
              scoped
                ? t("settings.usage.total")
                : t("settings.usage.officeTotal")
            }
            firstHeader=""
            rows={[
              {
                key: "total",
                label: t("settings.usage.total"),
                session: usage ? usage.total.session : null,
                lifetime: usage ? usage.total.lifetime : null,
              },
            ]}
          />
          <UsageTable
            title={t("settings.usage.rooms")}
            note={t("settings.usage.roomsNote")}
            firstHeader={t("settings.usage.roomColumn")}
            rows={
              !usage
                ? blankRows(held.rooms, "room")
                : usage.rooms.map((row) => ({
                    key: row.id,
                    label: row.name,
                    detail: row.deleted
                      ? t("settings.usage.deleted")
                      : undefined,
                    session: row.session,
                    lifetime: row.lifetime,
                    identityData: true,
                  }))
            }
          />
          {(usage ? (usage.cronjobs?.length ?? 0) : held.schedules) > 0 && (
            <LifetimeTable
              title={t("settings.usage.schedules")}
              rows={
                !usage
                  ? blankRows(held.schedules, "schedule")
                  : (usage.cronjobs ?? []).map((row) => ({
                      key: row.id,
                      label: row.name,
                      detail: row.deleted
                        ? t("settings.usage.deleted")
                        : undefined,
                      lifetime: row.lifetime,
                    }))
              }
            />
          )}
          <UsageTable
            title={t("settings.usage.agents")}
            firstHeader={t("common.agent")}
            rows={
              !usage
                ? blankRows(held.agents, "agent")
                : usage.agents.map((row) => ({
                    key: row.id,
                    label: row.name,
                    detail: row.roomName,
                    session: row.session,
                    lifetime: row.lifetime,
                    identityData: true,
                  }))
            }
          />
          <SplitTables
            rows={
              !usage
                ? blankSplitRows(held.agents)
                : usage.agents.map((row) => ({
                    key: row.id,
                    label: row.name,
                    detail: row.roomName,
                    split: row.split ?? "none",
                    identityData: true,
                  }))
            }
            total={{
              key: "total",
              label: t("settings.usage.total"),
              split: usage ? (usage.total.split ?? "none") : null,
            }}
          />
        </>
      )}
    </div>
  );
}

type UsageRow = {
  key: string;
  label: string;
  detail?: string;
  // The loading cue in a held table, in place of a name.
  loading?: boolean;
  // null while the report loads: the cells are blank.
  session: UsageBucketWire | null;
  lifetime: UsageBucketWire | null;
  identityData?: boolean;
};

function UsageTable({
  title,
  note,
  firstHeader,
  rows,
}: {
  title: string;
  note?: string;
  firstHeader: string;
  rows: UsageRow[];
}) {
  const { t } = useI18n();
  return (
    <section style={{ marginTop: 22 }}>
      <h4 style={heading}>{title}</h4>
      {note && <p style={noteStyle}>{note}</p>}
      <div style={{ overflowX: "auto" }}>
        <table style={tableStyle}>
          <NumberColumns widths={BUCKET_WIDTHS} />
          <thead>
            <tr>
              <th style={leftHead}>{firstHeader}</th>
              <th style={head}>{t("settings.usage.inSession")}</th>
              <th style={head}>{t("settings.usage.outSession")}</th>
              <th style={head}>{t("settings.usage.costSession")}</th>
              <th style={head}>{t("settings.usage.inLifetime")}</th>
              <th style={head}>{t("settings.usage.outLifetime")}</th>
              <th style={head}>{t("settings.usage.costLifetime")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td
                  {...(row.identityData ? noTranslate() : {})}
                  style={leftCell}
                  title={rowTitle(row)}
                >
                  <RowLabel row={row} />
                </td>
                <BucketCells bucket={row.session} />
                <BucketCells bucket={row.lifetime} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function LifetimeTable({
  title,
  rows,
}: {
  title: string;
  rows: Omit<UsageRow, "session">[];
}) {
  const { t } = useI18n();
  return (
    <section style={{ marginTop: 22 }}>
      <h4 style={heading}>{title}</h4>
      <div style={{ overflowX: "auto" }}>
        <table style={tableStyle}>
          <NumberColumns widths={BUCKET_WIDTHS.slice(3)} />
          <thead>
            <tr>
              <th style={leftHead}>{t("common.schedule")}</th>
              <th style={head}>{t("settings.usage.inLifetime")}</th>
              <th style={head}>{t("settings.usage.outLifetime")}</th>
              <th style={head}>{t("settings.usage.costLifetime")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td style={leftCell} title={rowTitle(row)}>
                  <RowLabel row={row} />
                </td>
                <BucketCells bucket={row.lifetime} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type SplitRow = Omit<UsageRow, "session" | "lifetime"> & {
  // null while the report loads: the cells are blank. "none": no turn of
  // the agent was split (it ran before the split existed, or not at all).
  split: UsageSplitWire | "none" | null;
};

// The lifetime usage split (server/usage-split.ts): what went to the office,
// and who started the turns. A row per agent of the agents table, so the
// tables hold their rows while the report loads as that table does, and the
// total.
function SplitTables({ rows, total }: { rows: SplitRow[]; total: SplitRow }) {
  const { t, language } = useI18n();
  const all = [...rows, total];
  const percent = (n: number | null) =>
    n === null
      ? "-"
      : t("settings.usage.percent", { value: formatNumber(language, n) });
  const callHeads = [
    t("settings.usage.calls"),
    t("settings.usage.messages"),
    t("settings.usage.officeIn"),
    t("settings.usage.officeOut"),
    t("settings.usage.messagesIn"),
    t("settings.usage.messagesOut"),
  ];
  const starterHeads = TURN_STARTER_ORDER.map((s) =>
    t(`settings.usage.starter.${s}`),
  );
  const callCells = (split: UsageSplitWire) => {
    const p = usageSplitShares(split);
    return [
      formatNumber(language, split.officeCalls),
      formatNumber(language, split.agentMessageCalls),
      percent(p.officeIn),
      percent(p.officeOut),
      percent(p.messagesIn),
      percent(p.messagesOut),
    ];
  };
  const starterCells = (split: UsageSplitWire) => {
    const p = usageSplitShares(split);
    return TURN_STARTER_ORDER.map((s) => percent(p.startedBy[s]));
  };
  return (
    <>
      <SplitTable
        title={t("settings.usage.officeCalls")}
        note={t("settings.usage.officeCallsNote")}
        heads={callHeads}
        widths={[
          NUMBER_COLUMN_WIDTH,
          NUMBER_COLUMN_WIDTH,
          NUMBER_COLUMN_WIDTH,
          NUMBER_COLUMN_WIDTH,
          WIDE_COLUMN_WIDTH,
          WIDE_COLUMN_WIDTH,
        ]}
        rows={all}
        cells={callCells}
      />
      <SplitTable
        title={t("settings.usage.startedBy")}
        note={t("settings.usage.startedByNote")}
        heads={starterHeads}
        widths={starterHeads.map(() => NUMBER_COLUMN_WIDTH)}
        rows={all}
        cells={starterCells}
      />
    </>
  );
}

function SplitTable({
  title,
  note,
  heads,
  widths,
  rows,
  cells,
}: {
  title: string;
  note: string;
  heads: string[];
  widths: number[];
  rows: SplitRow[];
  cells: (split: UsageSplitWire) => string[];
}) {
  const { t } = useI18n();
  return (
    <section style={{ marginTop: 22 }}>
      <h4 style={heading}>{title}</h4>
      <p style={noteStyle}>{note}</p>
      <div style={{ overflowX: "auto" }}>
        <table style={tableStyle}>
          <NumberColumns widths={widths} />
          <thead>
            <tr>
              <th style={leftHead}>{t("common.agent")}</th>
              {heads.map((h) => (
                <th key={h} style={head}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td
                  {...(row.identityData ? noTranslate() : {})}
                  style={leftCell}
                  title={rowTitle(row)}
                >
                  <RowLabel row={row} />
                </td>
                {(row.split === null
                  ? heads.map(() => BLANK)
                  : row.split === "none"
                    ? heads.map(() => "-")
                    : cells(row.split)
                ).map((value, i) => (
                  <td key={i} style={cell}>
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// Fixed widths (tableStyle is a fixed layout), so no column moves when the
// names and numbers arrive (tasks 69c5f413, daa9e1c2): the name column takes
// the rest of the table, and a long name ends in an ellipsis.
function NumberColumns({ widths }: { widths: number[] }) {
  return (
    <colgroup>
      <col />
      {widths.map((width, i) => (
        <col key={i} style={{ width }} />
      ))}
    </colgroup>
  );
}

// A wide column holds a cache hit after an input count, or a long English
// header; a header still too long in another language wraps.
const NUMBER_COLUMN_WIDTH = 72;
const WIDE_COLUMN_WIDTH = 96;
// In, out and cost for the session, then for the lifetime.
const BUCKET_WIDTHS = [
  WIDE_COLUMN_WIDTH,
  NUMBER_COLUMN_WIDTH,
  NUMBER_COLUMN_WIDTH,
  WIDE_COLUMN_WIDTH,
  NUMBER_COLUMN_WIDTH,
  NUMBER_COLUMN_WIDTH,
];

// The full name on hover, for a name the ellipsis cuts.
function rowTitle(row: Pick<UsageRow, "label" | "detail" | "loading">) {
  if (row.loading || row.label === BLANK) return undefined;
  return row.detail ? `${row.label} ${row.detail}` : row.label;
}

function RowLabel({
  row,
}: {
  row: Pick<UsageRow, "label" | "detail" | "loading">;
}) {
  if (row.loading) return <span style={detailStyle}>{row.label}</span>;
  return (
    <>
      <strong>{row.label}</strong>
      {row.detail && <span style={detailStyle}> {row.detail}</span>}
    </>
  );
}

function BucketCells({ bucket }: { bucket: UsageBucketWire | null }) {
  const { t, language } = useI18n();
  if (!bucket)
    return (
      <>
        <td style={cell}>{BLANK}</td>
        <td style={cell}>{BLANK}</td>
        <td style={cell}>{BLANK}</td>
      </>
    );
  return (
    <>
      <td style={cell}>{inputCount(language, bucket, t)}</td>
      <td style={cell}>{tokenCount(language, bucket.totalOut)}</td>
      <td style={cell}>{dollars(language, bucket.costUSD)}</td>
    </>
  );
}

const heading = {
  margin: "0 0 8px",
  fontSize: 12,
  color: "var(--text-secondary)",
};
const noteStyle = {
  margin: "-3px 0 8px",
  fontSize: 10,
  color: "var(--text-ghost)",
};
const tableStyle = {
  width: "100%",
  minWidth: 650,
  tableLayout: "fixed" as const,
  borderCollapse: "collapse" as const,
  fontSize: 10,
};
const leftHead = {
  padding: "7px 8px",
  textAlign: "left" as const,
  color: "var(--text-ghost)",
  borderBottom: "1px solid var(--border)",
};
// A header wider than its column wraps; it never runs into the next column.
const head = { ...leftHead, textAlign: "right" as const };
const leftCell = {
  padding: "7px 8px",
  color: "var(--text-secondary)",
  borderBottom: "1px solid var(--border-subtle)",
  whiteSpace: "nowrap" as const,
  overflow: "hidden",
  textOverflow: "ellipsis",
};
// A value wider than its column (a cache hit in a longer language) wraps.
const cell = {
  ...leftCell,
  textAlign: "right" as const,
  whiteSpace: "normal" as const,
  overflow: "visible",
};
const detailStyle = { color: "var(--text-ghost)", fontWeight: 400 };
