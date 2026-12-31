// The Inbox cards for an OpenCode model that is gone, and for an
// OPENCODE_API_KEY that is missing or cannot pay (task 454d4d15, GitHub #130).
// One cause can stop many agents and schedules of one manager at once: the
// manager gets one card that lists them all, in place of a card for each.
//
// A record is a cause of one manager, never a list: who is down is read live
// each time. So the first failed turn gives the full card, also with agents
// that have not run yet.

import { errMessage } from "../shared/errors.ts";
import { OPENCODE_KEY_PROVIDERS } from "./backends/opencode/transport-failures.ts";
import type { OutageReason, TurnOutage } from "./backends/types.ts";

// The ask sources of the two cards, one card each per manager. The page key
// is the feature.
export const OPENCODE_KEY_OFFICE = {
  feature: "opencode-key",
  name: "OpenCode",
} as const;
export const OPENCODE_MODEL_OFFICE = {
  feature: "opencode-model",
  name: "OpenCode",
} as const;

// An OpenCode agent, or an enabled OpenCode schedule that runs a session.
export interface OutageAgent {
  id: string;
  name: string;
  roomName: string;
  userId: string | null;
  model: string;
  // On the free model that the office gave it: the office moves it itself.
  officeFree: boolean;
  // It faces visitors: a gone model has a page of its own (setGoneModel).
  lobby: boolean;
}
export interface OutageSchedule {
  id: string;
  name: string;
  userId: string | null;
  model: string;
}

// The OPENCODE_API_KEY of a member's agents, as fingerprints (keyFingerprint).
export interface OpenCodeKeys {
  // The key without the fallback to the office sign-in, so that the
  // fallback's daily retry is no change of key. Null: none is set.
  key: string | null;
  // The key is not the member's own.
  office: boolean;
  // The office key that the fallback can go to.
  fallback: string | null;
}

export interface OutageRecord {
  userId: string;
  reason: OutageReason;
  // model_gone: the model. key_cannot_pay: the provider ("opencode",
  // "opencode-go"). key_missing: "".
  subject: string;
  since: number;
  // key_missing and key_cannot_pay: the models that need no key.
  freeModels: string[];
  // The key reasons: OpenCodeKeys.key at the failure, so null for
  // key_missing.
  key: string | null;
  // A failed turn or run found it, not only the daily check.
  proved: boolean;
  // A card told it: open, or dismissed since.
  told: boolean;
  // The open card lists it. False after a dismissal.
  onCard: boolean;
}

// Who is down for one cause, for the text of a card.
export interface OutageGroup {
  reason: OutageReason;
  subject: string;
  agents: OutageAgent[];
  schedules: OutageSchedule[];
}

export interface OutagePager {
  // Throws when the asks cannot be read.
  isOpen(userId: string, key: string): boolean;
  // True does not say that the card is open: read isOpen after it.
  raise(userId: string, key: string, title: string, body: string): boolean;
  close(userId: string, key: string): void;
}

export interface OpenCodeOutagesDeps {
  // The agents, schedules and asks of the office are loaded.
  ready(): boolean;
  agents(): OutageAgent[];
  schedules(): OutageSchedule[];
  // Throws when the member's variables cannot be read.
  keys(userId: string): OpenCodeKeys;
  pagers: { key: OutagePager; model: OutagePager };
  // The title and the body of a card, for its member.
  text(
    userId: string,
    groups: OutageGroup[],
    officeKey: boolean,
  ): [title: string, body: string];
  now(): number;
  load(): OutageRecord[];
  // Throws when the disk refuses.
  save(records: OutageRecord[]): void;
}

export interface OutageFailure extends TurnOutage {
  userId: string | null | undefined;
  item: { kind: "agent" | "schedule"; id: string };
  model: string;
  // The fingerprint of the key that the turn ran on, null for none.
  key: string | null;
}

export interface OpenCodeOutages {
  // A turn or run failed for good. True: the manager's card covers this
  // agent or schedule (it lists it, or did until a dismissal), so it needs no
  // card of its own. Never throws, as all of these.
  failed(failure: OutageFailure): boolean;
  // A turn or run completed. startedAt: its own start, not that of the run
  // it follows up.
  works(turn: {
    userId: string | null | undefined;
    model: string;
    startedAt: number;
  }): void;
  // What the daily check found on a model of a member's agent or schedule.
  checked(found: {
    userId: string | null;
    model: string;
    status: "listed" | "gone";
  }): void;
  // The free models of a list that the daily check loaded for a member.
  freeModelsListed(userId: string | null, freeModels: string[]): void;
  // Reads who is down, and moves or closes the cards.
  check(): void;
  // The agent is on a card's list, so it cannot take a message now.
  isDown(agentId: string): boolean;
}

type Card = keyof OpenCodeOutagesDeps["pagers"];
const CARDS: Record<Card, string> = {
  key: OPENCODE_KEY_OFFICE.feature,
  model: OPENCODE_MODEL_OFFICE.feature,
};
const cardOf = ({ reason }: { reason: OutageReason }): Card =>
  reason === "model_gone" ? "model" : "key";

const providerOf = (model: string) => model.slice(0, model.indexOf("/"));

// Whether every turn on `model` fails for this cause.
function stops(
  { reason, subject, freeModels }: OutageRecord,
  model: string,
): boolean {
  if (reason === "model_gone") return model === subject;
  if (freeModels.includes(model)) return false;
  const provider = providerOf(model);
  return reason === "key_missing"
    ? OPENCODE_KEY_PROVIDERS.has(provider)
    : provider === subject;
}

export function createOpenCodeOutages(
  deps: OpenCodeOutagesDeps,
): OpenCodeOutages {
  let records = deps.load();
  let saved = JSON.stringify(records);
  // The text of each open card, by member and card. One that could not be
  // saved is not in it, so the next check tries again.
  const shown = new Map<string, string>();
  // The last pass failed, and the log has it.
  let failedPass = false;

  const same =
    (a: Pick<OutageRecord, "userId" | "reason" | "subject">) =>
    (b: OutageRecord) =>
      a.userId === b.userId && a.reason === b.reason && a.subject === b.subject;

  function groupOf(record: OutageRecord): OutageGroup {
    const { userId, reason, subject } = record;
    return {
      reason,
      subject,
      agents: deps
        .agents()
        .filter(
          (agent) =>
            agent.userId === userId &&
            !agent.officeFree &&
            !(agent.lobby && reason === "model_gone") &&
            stops(record, agent.model),
        ),
      schedules: deps
        .schedules()
        .filter((job) => job.userId === userId && stops(record, job.model)),
    };
  }

  // Whether the member's key changed since. "keys" null: not readable now.
  const keyMoved = (record: OutageRecord, keys: OpenCodeKeys | null) =>
    keys !== null && record.reason !== "model_gone" && keys.key !== record.key;

  // Drops the causes that are over, and moves the cards to the rest.
  function move(): void {
    if (!deps.ready()) return;
    // Every read of the asks comes first: one that throws changes nothing.
    const users = new Set(
      [...records, ...deps.agents(), ...deps.schedules()].flatMap(
        ({ userId }) => userId ?? [],
      ),
    );
    const cards = [...users].flatMap((userId) =>
      (["key", "model"] as const).map((card) => ({
        userId,
        card,
        open: deps.pagers[card].isOpen(userId, CARDS[card]),
      })),
    );
    for (const { userId, card, open } of cards) {
      const mine = records.filter(
        (record) => record.userId === userId && cardOf(record) === card,
      );
      const pager = deps.pagers[card];
      const id = `${userId}\n${card}`;
      if (!open) shown.delete(id);
      if (mine.length === 0) {
        if (open) pager.close(userId, CARDS[card]);
        shown.delete(id);
        continue;
      }
      let keys: OpenCodeKeys | null = null;
      if (card === "key")
        try {
          keys = deps.keys(userId);
        } catch {
          // Unknown: the card stays as it is.
        }
      const groups = new Map(
        mine.map((record) => [record, groupOf(record)] as const),
      );
      const over = new Set(
        mine.filter((record) => {
          const { agents, schedules } = groups.get(record)!;
          return (
            agents.length + schedules.length === 0 || keyMoved(record, keys)
          );
        }),
      );
      records = records.filter((record) => !over.has(record));
      // The card is not open: the member dismissed what it listed.
      if (!open) for (const record of mine) record.onCard = false;
      const listed = mine.filter(
        (record) => !over.has(record) && (record.onCard || !record.told),
      );
      if (listed.length === 0) {
        if (open) pager.close(userId, CARDS[card]);
        shown.delete(id);
        continue;
      }
      if (card === "key" && keys === null) continue;
      const [title, body] = deps.text(
        userId,
        listed.map((record) => groups.get(record)!),
        listed[0].reason === "key_cannot_pay" && keys!.office,
      );
      const text = `${title}\n${body}`;
      if (shown.get(id) === text && listed.every((record) => record.told))
        continue;
      if (
        !pager.raise(userId, CARDS[card], title, body) ||
        !pager.isOpen(userId, CARDS[card])
      ) {
        shown.delete(id);
        continue;
      }
      shown.set(id, text);
      for (const record of listed) record.told = record.onCard = true;
    }
    const next = JSON.stringify(records);
    if (next === saved) return;
    deps.save(records);
    saved = next;
  }

  // Logged once until a pass works again.
  function tryMove(): void {
    try {
      move();
      failedPass = false;
    } catch (err) {
      if (!failedPass)
        console.error(
          `[opencode] the cards for a gone model or key failed to move and are tried again: ${errMessage(err)}`,
        );
      failedPass = true;
    }
  }

  function covers({
    userId,
    reason,
    model,
    freeModels,
    key,
    item,
  }: {
    userId: string;
  } & Omit<OutageFailure, "userId">): boolean {
    let recordKey: string | null = null;
    if (reason !== "model_gone") {
      if (!freeModels?.length || !OPENCODE_KEY_PROVIDERS.has(providerOf(model)))
        return false;
      const keys = deps.keys(userId);
      // The turn ran on a server from before the member changed the key.
      const current =
        reason === "key_missing"
          ? keys.key === null
          : key !== null && (key === keys.key || key === keys.fallback);
      if (!current) return false;
      recordKey = keys.key;
    }
    const subject =
      reason === "model_gone"
        ? model
        : reason === "key_missing"
          ? ""
          : providerOf(model);
    const isIt = same({ userId, reason, subject });
    let record = records.find(isIt);
    if (!record || record.key !== recordKey) {
      record = {
        userId,
        reason,
        subject,
        since: deps.now(),
        freeModels: [],
        key: recordKey,
        proved: true,
        told: false,
        onCard: false,
      };
      records = [...records.filter((other) => !isIt(other)), record];
    }
    record.proved = true;
    if (freeModels) record.freeModels = freeModels;
    tryMove();
    if (!record.told || !records.includes(record)) return false;
    const { agents, schedules } = groupOf(record);
    return (item.kind === "agent" ? agents : schedules).some(
      ({ id }) => id === item.id,
    );
  }

  return {
    failed(failure) {
      const { userId } = failure;
      try {
        if (!userId || !deps.ready()) return false;
        return covers({ ...failure, userId });
      } catch (err) {
        console.error(
          `[opencode] a failed turn moved no card: ${errMessage(err)}`,
        );
        return false;
      }
    },
    works({ userId, model, startedAt }) {
      const left = records.filter(
        (record) =>
          record.userId !== userId ||
          startedAt <= record.since ||
          !stops(record, model),
      );
      if (left.length === records.length) return;
      records = left;
      tryMove();
    },
    checked({ userId, model, status }) {
      if (userId === null) return;
      const isIt = same({ userId, reason: "model_gone", subject: model });
      const record = records.find(isIt);
      if (status === "gone") {
        if (record) return;
        records = [
          ...records,
          {
            userId,
            reason: "model_gone",
            subject: model,
            since: deps.now(),
            freeModels: [],
            key: null,
            proved: false,
            told: false,
            onCard: false,
          },
        ];
      } else {
        // The list can be from before a failed turn's: only a turn disproves
        // that.
        if (!record || record.proved) return;
        records = records.filter((other) => other !== record);
      }
      tryMove();
    },
    freeModelsListed(userId, freeModels) {
      if (freeModels.length === 0) return;
      const mine = records.filter(
        (record) => record.userId === userId && record.reason !== "model_gone",
      );
      if (mine.length === 0) return;
      for (const record of mine) record.freeModels = freeModels;
      tryMove();
    },
    check: tryMove,
    isDown: (agentId) =>
      records.some((record) =>
        groupOf(record).agents.some(({ id }) => id === agentId),
      ),
  };
}
