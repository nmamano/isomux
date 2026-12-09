import type { CSSProperties, ReactNode } from "react";
import { demoAppMockContent, type DemoAppContent } from "./demo-app.ts";

const panel: CSSProperties = {
  border: "1px solid var(--border-subtle)",
  borderRadius: 8,
  background: "var(--bg-subtle)",
};

const label: CSSProperties = {
  color: "var(--text-muted)",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
};

const STATUS_COLOR: Record<string, string> = {
  Merged: "var(--green-text)",
  "In review": "var(--purple-text)",
  Building: "var(--orange-text)",
  Ready: "var(--accent-text)",
};

function Tiles({ tiles }: { tiles: [string, string][] }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
        gap: 12,
      }}
    >
      {tiles.map(([name, value]) => (
        <div key={name} style={{ ...panel, minHeight: 90, padding: 14 }}>
          <div style={{ ...label, marginBottom: 10 }}>{name}</div>
          <div style={{ fontSize: 15 }}>{value}</div>
        </div>
      ))}
    </div>
  );
}

function Cards({
  cards,
}: {
  cards: { title: string; lines: [string, string][] }[];
}) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
        gap: 12,
      }}
    >
      {cards.map((card) => (
        <div key={card.title} style={{ ...panel, padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 12 }}>{card.title}</div>
          {card.lines.map(([name, value]) => (
            <div key={name} style={{ marginBottom: 10 }}>
              <div style={label}>{name}</div>
              <div style={{ fontSize: 13, marginTop: 2 }}>{value}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Table({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const cell: CSSProperties = {
    padding: "10px 12px",
    borderBottom: "1px solid var(--border-subtle)",
    textAlign: "left",
    fontSize: 13,
  };
  return (
    <table style={{ ...panel, width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c} style={{ ...cell, ...label, fontWeight: 500 }}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row[0]}>
            {row.map((value, i) =>
              i === row.length - 1 ? (
                <td key={i} style={cell}>
                  <span
                    style={{
                      padding: "2px 8px",
                      borderRadius: 999,
                      fontSize: 12,
                      color: STATUS_COLOR[value] ?? "var(--text-muted)",
                      border: "1px solid currentColor",
                    }}
                  >
                    {value}
                  </span>
                </td>
              ) : (
                <td key={i} style={cell}>
                  {value}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Bars({
  totals,
  bars,
  unit,
}: {
  totals: [string, string][];
  bars: [string, number][];
  unit: string;
}) {
  const most = Math.max(...bars.map(([, v]) => v));
  return (
    <>
      <Tiles tiles={totals} />
      <div style={{ ...panel, padding: 16, marginTop: 12 }}>
        {bars.map(([name, value]) => (
          <div
            key={name}
            style={{
              display: "grid",
              gridTemplateColumns: "130px 1fr 60px",
              alignItems: "center",
              gap: 10,
              margin: "8px 0",
              fontSize: 13,
            }}
          >
            <span>{name}</span>
            <span
              style={{
                height: 12,
                borderRadius: 6,
                width: `${Math.max(2, (value / most) * 100)}%`,
                background: "var(--accent)",
              }}
            />
            <span style={{ textAlign: "right", color: "var(--text-muted)" }}>
              {unit}
              {value.toLocaleString("en-US")}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Month({
  month,
  days,
  firstWeekday,
  today,
  events,
}: {
  month: string;
  days: number;
  firstWeekday: number;
  today: number;
  events: [number, string][];
}) {
  const slots: (number | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: days }, (_, i) => i + 1),
  ];
  return (
    <div style={panel}>
      <div style={{ padding: "12px 14px", fontWeight: 600 }}>{month}</div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
          borderTop: "1px solid var(--border-subtle)",
        }}
      >
        {WEEKDAYS.map((d) => (
          <div key={d} style={{ ...label, padding: "6px 8px" }}>
            {d}
          </div>
        ))}
        {slots.map((day, i) => (
          <div
            key={i}
            style={{
              minHeight: 64,
              padding: 6,
              borderTop: "1px solid var(--border-subtle)",
              background: day === today ? "var(--accent-bg)" : undefined,
            }}
          >
            {day !== null && (
              <>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: day === today ? 700 : 400,
                    color:
                      day === today ? "var(--accent)" : "var(--text-muted)",
                  }}
                >
                  {day}
                </div>
                {events
                  .filter(([d]) => d === day)
                  .map(([, text]) => (
                    <div
                      key={text}
                      style={{
                        marginTop: 3,
                        padding: "2px 4px",
                        borderRadius: 4,
                        fontSize: 11,
                        lineHeight: 1.3,
                        background: "var(--accent-bg)",
                        borderLeft: "3px solid var(--accent)",
                      }}
                    >
                      {text}
                    </div>
                  ))}
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Body({ content }: { content: DemoAppContent }): ReactNode {
  switch (content.kind) {
    case "tiles":
      return <Tiles tiles={content.tiles} />;
    case "cards":
      return <Cards cards={content.cards} />;
    case "table":
      return <Table columns={content.columns} rows={content.rows} />;
    case "bars":
      return (
        <Bars totals={content.totals} bars={content.bars} unit={content.unit} />
      );
    case "month":
      return (
        <Month
          month={content.month}
          days={content.days}
          firstWeekday={content.firstWeekday}
          today={content.today}
          events={content.events}
        />
      );
  }
}

export function DemoAppView({ name }: { name: string }) {
  const content = demoAppMockContent(name);
  return (
    <main
      style={{
        minHeight: "100dvh",
        color: "var(--text-primary)",
        background: "var(--bg-base)",
      }}
    >
      <div
        role="note"
        style={{
          padding: "10px 16px",
          textAlign: "center",
          fontSize: 13,
          color: "var(--text-muted)",
          background: "var(--bg-subtle)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        This is a mock app for the demo. Isomux apps can be anything your agents
        build.
      </div>
      <section
        aria-label={content.heading}
        style={{ width: "min(900px, 100%)", margin: "0 auto", padding: 24 }}
      >
        <h1 style={{ margin: "8px 0 20px", fontSize: 24 }}>
          {content.heading}
        </h1>
        <Body content={content} />
      </section>
    </main>
  );
}
