// The cards for OpenCode causes that stop many agents at once
// (opencode-outages.ts) on the real office: its records in
// <STATE_ROOT>/opencode-outages.json.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Translator } from "../shared/i18n/translate.ts";
import type { AgentInfo, Cronjob } from "../shared/types.ts";
import { ASK_PROMPT_MAX } from "./asks.ts";
import type { OutageReason } from "./backends/types.ts";
import { STATE_ROOT } from "./config.ts";
import { translatorForUserId } from "./i18n.ts";
import {
  createOpenCodeOutages,
  type OpenCodeOutages,
  type OpenCodeOutagesDeps,
  type OutageGroup,
  type OutageRecord,
} from "./opencode-outages.ts";
import { atomicWriteFileSync } from "./persistence.ts";

export const OPENCODE_OUTAGES_FILE = join(STATE_ROOT, "opencode-outages.json");

const REASONS: ReadonlySet<unknown> = new Set<OutageReason>([
  "model_gone",
  "key_missing",
  "key_cannot_pay",
]);

function isRecord(value: unknown): value is OutageRecord {
  const r = value as Partial<OutageRecord> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.userId === "string" &&
    REASONS.has(r.reason) &&
    typeof r.subject === "string" &&
    typeof r.since === "number" &&
    Array.isArray(r.freeModels) &&
    r.freeModels.every((id) => typeof id === "string") &&
    (r.key === null || typeof r.key === "string") &&
    typeof r.proved === "boolean" &&
    typeof r.told === "boolean" &&
    typeof r.onCard === "boolean"
  );
}

// A missing or broken file, or a broken record in it, is no record.
function load(): OutageRecord[] {
  try {
    const value: unknown = JSON.parse(
      readFileSync(OPENCODE_OUTAGES_FILE, "utf8"),
    );
    return Array.isArray(value) ? value.filter(isRecord) : [];
  } catch {
    return [];
  }
}

// The card draws its prompt as inline Markdown: a name stays as it is written.
const literal = (name: string) =>
  name.replace(/\s+/g, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&");

// The names of the products behind the two providers of the key.
const PROVIDER_NAMES: Record<string, string> = {
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
};

// One group of a card: its agents by room, and its schedules. max: the most
// names of each list, the rest is a number.
function groupText(
  { t, tn, language }: Translator,
  { reason, subject, agents, schedules }: OutageGroup,
  max: number,
): string {
  const join = (names: string[]) =>
    new Intl.ListFormat(language).format(names.map(literal));
  const rooms = Map.groupBy(agents, (agent) => agent.roomName);
  const named = [...rooms.values()].flat().slice(0, max);
  const lines = [...Map.groupBy(named, (agent) => agent.roomName)].map(
    ([room, list]) => {
      const names = join(list.map((agent) => agent.name));
      return room
        ? t("openCodeOutageAsk.room", { room: literal(room), names })
        : names;
    },
  );
  if (agents.length > max)
    lines.push(tn("openCodeOutageAsk.moreAgents", agents.length - max));
  if (schedules.length > 0) {
    const names = join(schedules.slice(0, max).map((job) => job.name));
    lines.push(t("openCodeOutageAsk.schedules", { names }));
  }
  if (schedules.length > max)
    lines.push(tn("openCodeOutageAsk.moreSchedules", schedules.length - max));
  const heading =
    reason === "key_missing"
      ? []
      : [
          `**${literal(reason === "model_gone" ? subject : (PROVIDER_NAMES[subject] ?? subject))}**`,
        ];
  return [...heading, ...lines].join("\n");
}

// The title and body of a card. One card has one kind of reason: the gone
// models, or the key. officeKey: the key that cannot pay is not the member's.
export function outageCardText(
  translator: Translator,
  groups: OutageGroup[],
  officeKey: boolean,
): [title: string, body: string] {
  const { t, tn } = translator;
  const [title, advice] =
    groups[0].reason === "model_gone"
      ? [
          tn("openCodeOutageAsk.gone.title", groups.length),
          t("openCodeOutageAsk.gone.body"),
        ]
      : groups[0].reason === "key_missing"
        ? [
            t("openCodeOutageAsk.keyMissing.title"),
            t("openCodeOutageAsk.keyMissing.body"),
          ]
        : officeKey
          ? [
              t("openCodeOutageAsk.cannotPayOffice.title"),
              t("openCodeOutageAsk.cannotPayOffice.body"),
            ]
          : [
              t("openCodeOutageAsk.cannotPay.title"),
              t("openCodeOutageAsk.cannotPay.body"),
            ];
  const bodyWith = (max: number) =>
    [advice, ...groups.map((group) => groupText(translator, group, max))].join(
      "\n\n",
    );
  // The pager puts a blank line between the two.
  const room = ASK_PROMPT_MAX - title.length - 2;
  // The most names of each list that fit.
  let fits = 1;
  let over =
    1 +
    Math.max(...groups.flatMap((g) => [g.agents.length, g.schedules.length]));
  if (bodyWith(over).length <= room) fits = over;
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2);
    if (bodyWith(middle).length <= room) fits = middle;
    else over = middle;
  }
  // With a great many models one name of each can be too much: an ask over
  // the limit does not open.
  return [title, bodyWith(fits).slice(0, room)];
}

export interface OfficeOpenCodeOutagesDeps extends Pick<
  OpenCodeOutagesDeps,
  "ready" | "keys" | "pagers"
> {
  agents(): readonly AgentInfo[];
  schedules(): readonly Cronjob[];
  roomName(roomId: string): string | null;
  isLobbyRoom(roomId: string): boolean;
}

export interface OfficeOpenCodeOutages extends OpenCodeOutages {
  // No change after it: the office ends.
  stop(): void;
}

export function createOfficeOpenCodeOutages(
  deps: OfficeOpenCodeOutagesDeps,
): OfficeOpenCodeOutages {
  let stopped = false;
  const outages = createOpenCodeOutages({
    ready: () => !stopped && deps.ready(),
    keys: deps.keys,
    pagers: deps.pagers,
    agents: () =>
      deps
        .agents()
        .filter((agent) => agent.agentType === "opencode")
        .map((agent) => ({
          id: agent.id,
          name: agent.name,
          roomName: deps.roomName(agent.roomId) ?? "",
          userId: agent.userId,
          model: agent.modelFamily,
          officeFree: agent.officeFreeModel === agent.modelFamily,
          lobby: deps.isLobbyRoom(agent.roomId),
        })),
    schedules: () =>
      deps
        .schedules()
        .filter(
          (job) => job.agentType === "opencode" && job.enabled && !job.target,
        )
        .map((job) => ({
          id: job.id,
          name: job.name,
          userId: job.userId ?? null,
          model: job.modelFamily,
        })),
    text: (userId, groups, officeKey) =>
      outageCardText(translatorForUserId(userId), groups, officeKey),
    now: () => Date.now(),
    load,
    save: (records) =>
      atomicWriteFileSync(
        OPENCODE_OUTAGES_FILE,
        JSON.stringify(records, null, 2),
        0o600,
      ),
  });
  return {
    ...outages,
    stop() {
      stopped = true;
    },
  };
}
