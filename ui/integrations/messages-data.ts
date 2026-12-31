// What the Messages page reads (task eea114cc): the state of each messaging
// app, the member's routes in each, and GET /api/messages/sources. The states
// go to the store, where their events keep them current. The rest is read
// again after a messages_changed event, a state's event, and a change of an
// app or of an agent that has a chat.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../api.ts";
import { useAppState, useDispatch } from "../store.tsx";
import { agentAccessOf } from "../../shared/agent-access.ts";
import type { DiscordBot, DiscordRoute } from "../../shared/discord.ts";
import type {
  AppSource,
  MessageSourcesResult,
} from "../../shared/message-log.ts";
import type { TelegramBot, TelegramRoute } from "../../shared/telegram.ts";
import type { WhatsAppRoute, WhatsAppStatus } from "../../shared/whatsapp.ts";

// The least time between two rounds of reads: a busy chat sends an event a
// second.
export const MESSAGES_REFRESH_MS = 2_000;

// While the page shows an app that reports, it reads the sources this often:
// no event says that the app's service crashed.
export const APP_SOURCES_REFRESH_MS = 60_000;

// Runs `run` soon, and at most once each MESSAGES_REFRESH_MS: a call while one
// waits asks for nothing more. A run that gives false could not start now, and
// is tried again.
export function useSoon(run: () => boolean): () => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ranAt = useRef(0);
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    // The page read everything just now.
    ranAt.current = Date.now();
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);
  function soon() {
    if (timer.current !== null) return;
    timer.current = setTimeout(
      () => {
        timer.current = null;
        ranAt.current = Date.now();
        if (!latest.current()) soon();
      },
      Math.max(0, ranAt.current + MESSAGES_REFRESH_MS - Date.now()),
    );
  }
  return soon;
}

export interface Answer<T> {
  // Null until the first answer.
  value: T | null;
  // The newest read failed.
  failed: boolean;
  read: () => Promise<void>;
}

// A read that runs again and again: an older answer never replaces a newer
// one.
function useAnswer<T>(path: string): Answer<T> {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const shown = useRef(0);
  const read = useCallback(async () => {
    const n = ++asked.current;
    try {
      const next = await apiFetch<T>("GET", path);
      if (n < shown.current) return;
      shown.current = n;
      setValue(next);
      setFailed(false);
    } catch {
      if (n === asked.current) setFailed(true);
    }
  }, [path]);
  return { value, failed, read };
}

export interface MessagesData {
  whatsapp: Answer<WhatsAppRoute[]>;
  discord: Answer<DiscordRoute[]>;
  telegram: Answer<TelegramRoute[]>;
  sources: Answer<MessageSourcesResult>;
  // The first read of an app's state failed.
  stateFailed: { whatsapp: boolean; discord: boolean; telegram: boolean };
}

export function useMessagesData(): MessagesData {
  const {
    agents,
    appsRevision,
    messagesChanged,
    whatsappStatus,
    discordBots,
    telegramBot,
    providerAccounts,
    hydrationEpoch,
  } = useAppState();
  const dispatch = useDispatch();
  const whatsapp = useAnswer<WhatsAppRoute[]>("/api/whatsapp/routes");
  const discord = useAnswer<DiscordRoute[]>("/api/discord/routes");
  const telegram = useAnswer<TelegramRoute[]>("/api/telegram/routes");
  const sources = useAnswer<MessageSourcesResult>("/api/messages/sources");
  const [stateFailed, setStateFailed] = useState({
    whatsapp: false,
    discord: false,
    telegram: false,
  });
  // The states that this page read itself and has not seen in the store yet:
  // no news for the other reads.
  const own = useRef(new Set<unknown>());

  const refresh = async () => {
    await Promise.all([
      whatsapp.read(),
      discord.read(),
      telegram.read(),
      sources.read(),
    ]);
  };
  const refreshSoon = useSoon(() => {
    void refresh();
    return true;
  });

  useEffect(() => {
    const fail = (app: keyof typeof stateFailed) => () =>
      setStateFailed((f) => ({ ...f, [app]: true }));
    apiFetch<WhatsAppStatus>("GET", "/api/whatsapp")
      .then((status) => {
        own.current.add(status);
        dispatch({ type: "whatsapp_status", status });
      })
      .catch(fail("whatsapp"));
    apiFetch<DiscordBot[]>("GET", "/api/discord")
      .then((bots) => {
        own.current.add(bots);
        dispatch({ type: "discord_status", bots });
      })
      .catch(fail("discord"));
    apiFetch<TelegramBot | null>("GET", "/api/telegram")
      .then((bot) => {
        own.current.add(bot);
        dispatch({ type: "telegram_status", bot });
      })
      .catch(fail("telegram"));
    void refresh();
    // On mount, and when the connection to the office comes back: the events
    // of the time between are gone. The events keep it current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrationEpoch]);

  const appSources = (sources.value?.sources ?? []).flatMap((s) => s.app ?? []);
  const hasApps = appSources.length > 0;
  const readSources = sources.read;
  useEffect(() => {
    if (!hasApps) return;
    const timer = setInterval(() => void readSources(), APP_SOURCES_REFRESH_MS);
    return () => clearInterval(timer);
  }, [hasApps, readSources]);

  // The agents that have a route or a chat of an app: whether each one runs
  // decides what the page says of its messages.
  const routed = [
    ...new Set([
      ...[whatsapp.value, discord.value, telegram.value].flatMap((routes) =>
        (routes ?? []).map((r) => r.agentId),
      ),
      ...appSources.flatMap((app) => app.chats.flatMap((c) => c.agentId ?? [])),
    ]),
  ].sort();
  const agentStates = routed.map((id) => {
    const a = agents.find((x) => x.id === id);
    return a ? `${a.state} ${a.userId ?? ""} ${agentAccessOf(a)}` : "gone";
  });
  const news = [
    messagesChanged,
    appsRevision,
    whatsappStatus,
    discordBots,
    telegramBot,
    providerAccounts,
    agentStates.join("\n"),
  ];
  const seen = useRef({ news, routed: routed.join() });
  useEffect(() => {
    const before = seen.current;
    seen.current = { news, routed: routed.join() };
    const changed = news.filter(
      (value, i) =>
        value !== before.news[i] &&
        !own.current.has(value) &&
        // Other routes bring other agents: no agent changed.
        (i < news.length - 1 || before.routed === seen.current.routed),
    );
    own.current.clear();
    if (changed.length > 0) refreshSoon();
    // The values that are news, not the functions of this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, news);

  return { whatsapp, discord, telegram, sources, stateFailed };
}

// How a connection stands, in the words of the page. lost: it was there in
// this run of the server and is not now. connecting: no contact yet.
export type SourceState =
  "connected" | "connecting" | "lost" | "dead" | "paused";

export function sourceState(
  now: { connected: boolean; dead: boolean; since?: number },
  paused: boolean,
): SourceState {
  if (paused) return "paused";
  if (now.connected) return "connected";
  if (now.dead) return "dead";
  return now.since === undefined ? "connecting" : "lost";
}

export const whatsappSource = (
  status: Extract<WhatsAppStatus, { state: "linked" | "dead" }>,
) => ({
  connected: status.state === "linked" && status.connected,
  dead: status.state === "dead",
  since: status.since,
});

export const botSource = ({ status }: DiscordBot | TelegramBot) => ({
  connected: status.state === "connected",
  dead: status.state === "dead",
  since: status.state === "connected" ? undefined : status.since,
});

// How an app that reports stands: the first that holds. A stopped app is as a
// person left it, so nothing else is said of it.
export type AppSourceState =
  "stopped" | "down" | "problem" | "late" | "connected";

export function appSourceState(app: AppSource, now: number): AppSourceState {
  if (app.service) return app.service;
  if (app.problem !== undefined) return "problem";
  return app.lateAt !== undefined && now >= app.lateAt ? "late" : "connected";
}
