// Settings > You > Notifications: the member's devices, and what rings on
// them. Design and rules: internal-docs/notifications-design.md. Every control
// saves at the tap; the Discord form has its own Save.
//
// An owner sees the pages and the asks of another member here (task 7a3b4114).
// The devices, the 1:1 messages and the rooms are the member's own.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useSelfUser } from "../hooks/useSelfUser.ts";
import { usePushRooms } from "../hooks/usePushRooms.ts";
import { noTranslate } from "../no-translate.ts";
import type {
  PagerSettingsReq,
  PagerSettingsRes,
} from "../../shared/contract-shapes.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  cardActionBtn,
  dialogHint,
  dialogInput,
  disabledFieldLook,
  settingsSectionTitle,
} from "./dialog-styles.ts";
import { card } from "../integrations/kit.tsx";
import {
  ChangedForYou,
  useIntegrationChanges,
} from "../integrations/ChangedForYou.tsx";
import { RequestSupport } from "../integrations/RequestSupport.tsx";
import { getPagerLayout, setPagerLayout } from "../device-settings.ts";
import { Data } from "./Data.tsx";
import { DiscordPagesForm } from "./DiscordPagesForm.tsx";
import { PushDevicesBlock } from "./PushDevicesBlock.tsx";
import { SavedMark, useSavedMark } from "./SavedMark.tsx";
import { Switch } from "./Switch.tsx";

const REPEAT_CHOICES = [1, 5, 15, 30, 60, 480, 1440];
const NEVER = "never";
const OFF = "off";

type Option = readonly [value: string, label: string];

// `username` is empty until the session names the viewer: the page then draws
// its held form and reads nothing.
// `member`: the member's name when an owner sets another member's.
export function NotificationsPane({
  username,
  member,
}: {
  username: string;
  member?: string;
}): React.ReactElement {
  const { t, rich } = useI18n();
  const { sessionContext } = useAppState();
  const own = member === undefined;
  // What rings is the member's own. The Discord address sends office content to
  // another service, so it needs write.
  const setsDiscord = useCan("pager", "write");
  const readsMessages = useCan("directMessages", "read");
  const readsChanges = useCan("environment", "read");
  const changes = useIntegrationChanges(
    own && !!sessionContext && username !== "" && readsChanges,
  );
  const path = `/api/users/${encodeURIComponent(username)}/pager-settings`;
  const [saved, setSaved] = useState<PagerSettingsRes | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [discordOpen, setDiscordOpen] = useState(false);
  const [held] = useState(getPagerLayout);
  const mounted = useRef(true);

  const adopt = (next: PagerSettingsRes) => {
    if (own) setPagerLayout({ webhook: !!next.webhookUrlMasked });
    if (mounted.current) setSaved(next);
  };

  useEffect(() => {
    mounted.current = true;
    if (username)
      apiFetch<PagerSettingsRes>("GET", path)
        .then(adopt)
        .catch(() => {
          if (mounted.current) setLoadFailed(true);
        });
    return () => {
      mounted.current = false;
    };
    // adopt reads only setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, path]);

  const save = async (body: PagerSettingsReq) =>
    adopt(await apiFetch<PagerSettingsRes>("PATCH", path, body));

  const repeats = [...REPEAT_CHOICES];
  const repeat = saved?.repeatMinutes ?? null;
  if (repeat !== null && !repeats.includes(repeat)) {
    repeats.push(repeat);
    repeats.sort((a, b) => a - b);
  }
  const off: Option = [OFF, t("notifications.off")];
  const first: Option = [
    "once",
    t(own ? "notifications.once" : "notifications.onceTheirs"),
  ];
  const webhook = saved ? saved.webhookUrlMasked !== null : held.webhook;

  return (
    <div data-testid="notifications-page">
      <h4 className="agent-settings-group-title">
        {t("settings.part.notifications")}
      </h4>

      {own && (
        <>
          <h5 style={settingsSectionTitle}>{t("notifications.devices")}</h5>
          <PushDevicesBlock username={username} />
        </>
      )}

      <h5 style={settingsSectionTitle}>
        {own
          ? t("notifications.whatRings")
          : rich("notifications.whatRingsTheirs", {
              member: <Data>{member}</Data>,
            })}
      </h5>
      {loadFailed && (
        <p role="alert" style={{ ...dialogHint, margin: "10px 0 0" }}>
          {t("pager.settings.loadFailed")}
        </p>
      )}

      <Kind
        title={t("notifications.pages")}
        hint={t(
          own ? "notifications.pagesHint" : "notifications.pagesHintTheirs",
        )}
        id="rings-pages"
        value={
          saved &&
          (!saved.pagesRing ? OFF : repeat === null ? NEVER : String(repeat))
        }
        options={[
          ...repeats.map((m): Option => [
            String(m),
            m === 60
              ? t("notifications.repeatHourly")
              : m % 60 === 0
                ? t("notifications.repeatEveryHours", { count: m / 60 })
                : t("notifications.repeatEvery", { count: m }),
          ]),
          [NEVER, t("notifications.repeatNever")],
          off,
        ]}
        onChange={(value) =>
          save(
            value === OFF
              ? { pagesRing: false }
              : {
                  ...(saved?.pagesRing ? {} : { pagesRing: true }),
                  repeatMinutes: value === NEVER ? null : Number(value),
                },
          )
        }
      >
        <div data-testid="pager-discord" style={discordRow}>
          <span style={rowName}>
            {t("notifications.discord")}
            {!setsDiscord && (
              <span data-testid="pager-discord-locked" style={lockedLine}>
                {t(
                  webhook
                    ? "notifications.discordLockedOn"
                    : "notifications.discordLocked",
                )}
              </span>
            )}
          </span>
          {setsDiscord && (
            <button
              type="button"
              data-testid="pager-discord-open"
              aria-expanded={discordOpen}
              disabled={!saved}
              onClick={() => setDiscordOpen(!discordOpen)}
              style={cardActionBtn}
            >
              {t(
                discordOpen
                  ? "common.close"
                  : webhook
                    ? "notifications.discordChange"
                    : "notifications.discordSetUp",
              )}
            </button>
          )}
        </div>
        {setsDiscord && discordOpen && saved && (
          <DiscordPagesForm
            path={path}
            saved={saved}
            onSaved={adopt}
            member={member}
          />
        )}
      </Kind>

      <Kind
        title={t("notifications.asks")}
        hint={t(
          own ? "notifications.asksHint" : "notifications.asksHintTheirs",
        )}
        id="rings-asks"
        value={saved && saved.askRings}
        options={[
          ["every", t("notifications.asksEvery")],
          first,
          ["urgent", t("notifications.asksUrgent")],
          off,
        ]}
        onceNote={t(
          own ? "notifications.asksThen" : "notifications.asksThenTheirs",
        )}
        onChange={(value) =>
          save({ askRings: value as PagerSettingsRes["askRings"] })
        }
      />

      {own && readsMessages && (
        <Kind
          title={t("notifications.messages")}
          hint={t("notifications.messagesHint")}
          id="rings-messages"
          value={saved && saved.messageRings}
          options={[["every", t("notifications.messagesEvery")], first, off]}
          onceNote={t("notifications.messagesThen")}
          onChange={(value) =>
            save({ messageRings: value as PagerSettingsRes["messageRings"] })
          }
        />
      )}

      {own && (
        <Answers
          saved={saved}
          options={[["every", t("notifications.answersEvery")], first, off]}
          onSave={(answerRings) => save({ answerRings })}
        />
      )}

      {own && (
        <div style={{ marginTop: 20 }}>
          <ChangedForYou tab="notifications" items={changes} />
          <RequestSupport tab="pager" />
        </div>
      )}
    </div>
  );
}

// "Off" here is no room at Push, so the menu and the room switches are one
// setting.
function Answers({
  saved,
  options,
  onSave,
}: {
  saved: PagerSettingsRes | null;
  options: readonly Option[];
  onSave: (value: PagerSettingsRes["answerRings"]) => Promise<void>;
}) {
  const { t } = useI18n();
  const self = useSelfUser();
  const { rooms } = useAppState();
  const mark = useSavedMark();
  const push = usePushRooms();
  const tucked = self?.tucked ?? [];
  const tabs = rooms.filter(
    (room) => room.type !== "lobby" && !tucked.includes(room.id),
  );
  const isOff =
    tabs.length > 0 && !tabs.some((room) => push.rooms.includes(room.id));

  const choose = async (value: string) => {
    if (value === OFF) {
      await push.change(() => []);
      return;
    }
    await onSave(value as PagerSettingsRes["answerRings"]);
    if (isOff)
      await push.change((list) => [
        ...new Set([...list, ...tabs.map((room) => room.id)]),
      ]);
  };
  const toggle = async (roomId: string, on: boolean) => {
    mark.clear();
    try {
      await push.change((list) => [
        ...list.filter((id) => id !== roomId),
        ...(on ? [roomId] : []),
      ]);
      mark.saved();
    } catch (e) {
      mark.failed(e instanceof ApiError ? e.message : t("common.saveFailed"));
    }
  };

  return (
    <Kind
      title={t("notifications.answers")}
      hint={t("notifications.answersHint")}
      id="rings-answers"
      value={saved && (isOff ? OFF : saved.answerRings)}
      options={options}
      onceNote={t("notifications.answersThen")}
      onChange={choose}
    >
      {tabs.map((room) => {
        const on = push.rooms.includes(room.id);
        return (
          <div key={room.id} style={ruledRow}>
            <span {...noTranslate()} style={rowName}>
              {room.name}
            </span>
            <Switch
              data-testid="rings-room"
              data-room-id={room.id}
              on={on}
              label={room.name}
              disabled={!self}
              onChange={() => void toggle(room.id, !on)}
            />
          </div>
        );
      })}
      {tabs.length > 0 && (
        <div style={ruledRow}>
          <span style={{ ...dialogHint, margin: 0 }}>
            {t("notifications.answersRooms")}
          </span>
          <SavedMark state={mark.state} />
        </div>
      )}
    </Kind>
  );
}

// One kind of notification: what it is, its menu, and what belongs to it.
// `value` null: still loading. The line under the menu keeps its place while it
// is hidden, so nothing below it moves.
function Kind({
  id,
  title,
  hint,
  value,
  options,
  onceNote,
  onChange,
  children,
}: {
  id: string;
  title: string;
  hint: string;
  value: string | null;
  options: readonly Option[];
  // What "once" does, while it is chosen.
  onceNote?: string;
  onChange: (value: string) => Promise<void>;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const mark = useSavedMark();
  // The choice that is on its way.
  const [chosen, setChosen] = useState<string | null>(null);
  const loading = value === null;
  const shown = chosen ?? value ?? "";

  const choose = async (next: string) => {
    setChosen(next);
    mark.clear();
    try {
      await onChange(next);
      mark.saved();
    } catch (e) {
      mark.failed(e instanceof ApiError ? e.message : t("common.saveFailed"));
    } finally {
      setChosen(null);
    }
  };

  return (
    <section style={{ ...card, marginTop: 12 }}>
      <div style={titleRow}>
        <h6 style={kindTitle}>{title}</h6>
        <SavedMark state={mark.state} />
      </div>
      <p style={{ ...dialogHint, margin: "2px 0 10px" }}>{hint}</p>
      <select
        data-testid={id}
        aria-label={title}
        aria-busy={loading}
        value={shown}
        disabled={loading || chosen !== null}
        onChange={(e) => void choose(e.target.value)}
        style={{
          ...dialogInput,
          fontSize: 13,
          cursor: "pointer",
          ...(loading ? disabledFieldLook : null),
        }}
      >
        {/* Nothing chosen until the settings arrive. */}
        {loading && <option value="" />}
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
      {onceNote !== undefined && (
        <p
          style={{
            ...dialogHint,
            margin: "6px 0 0",
            opacity: loading ? 0.45 : undefined,
            visibility: loading || shown === "once" ? undefined : "hidden",
          }}
        >
          {onceNote}
        </p>
      )}
      {children}
    </section>
  );
}

// The button to this page beside the setting of a room's level.
export function NotificationsDoor({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  const key: PlainMessageKey = "settings.part.notifications";
  return (
    <button
      type="button"
      data-testid="open-notifications"
      onClick={onOpen}
      style={{ ...cardActionBtn, marginTop: 14 }}
    >
      {t(key)}
    </button>
  );
}

const kindTitle: React.CSSProperties = {
  margin: 0,
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text-primary)",
};

const titleRow: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "baseline",
  flexWrap: "wrap",
  gap: "0 10px",
};

const ruledRow: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 10,
  minHeight: 32,
  marginTop: 8,
  paddingTop: 8,
  borderTop: "1px solid var(--border-subtle)",
};

// One height for the button and for the two lines in its place: the page learns
// the member's pack after it draws.
const discordRow: React.CSSProperties = { ...ruledRow, minHeight: 42 };

const rowName: React.CSSProperties = {
  minWidth: 0,
  overflowWrap: "anywhere",
  fontSize: 13,
  color: "var(--text-primary)",
};

const lockedLine: React.CSSProperties = {
  ...dialogHint,
  display: "block",
};
