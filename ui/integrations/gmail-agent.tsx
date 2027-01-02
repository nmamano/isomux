// Who reads a member's email (task 1afcdfba): the picker of step 3 and of a
// route's form, with the new agent that it offers, and who can open the
// agent's chat.

import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useCan } from "../hooks/useCan.ts";
import { useAppState } from "../store.tsx";
import { AgentOptions } from "../components/AgentOptions.tsx";
import { Data, dataList } from "../components/Data.tsx";
import { noTranslate } from "../no-translate.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import type { SpawnReq } from "../../shared/contract-shapes.ts";
import {
  GMAIL_AGENT_INSTRUCTIONS,
  type GmailRoute,
  type GmailRouteCreateReq,
  type GmailSetup,
} from "../../shared/gmail.ts";
import type { AgentInfo } from "../../shared/types.ts";
import {
  engineForNewAgent,
  freeFrontDesk,
  newAgentName,
  roomForNewAgent,
  type AgentPick,
  type SaveCalls,
  type SaveFailure,
} from "./gmail-setup.ts";
import { Field, Placeholder, errorText, hintText, input } from "./kit.tsx";
import { useRouteAgents } from "./message-parts.tsx";

// The value of the agent picker for the new agent.
export const NEW_AGENT = "new";

type NewPick = Extract<AgentPick, { kind: "new" }>;

// An agent that the page just made: the store can hear of it later.
export type MadeAgent = Pick<AgentInfo, "id" | "name" | "roomId">;

const ENGINE_NAME = { claude: "Claude", codex: "Codex" } as const;

// What the forms read when they open; null until the answer.
export interface SetupAnswer {
  setup: GmailSetup | null;
  failed: boolean;
}

export function useGmailSetup(): SetupAnswer {
  const [answer, setAnswer] = useState<SetupAnswer>({
    setup: null,
    failed: false,
  });
  useEffect(() => {
    apiFetch<GmailSetup>("GET", "/api/gmail/setup")
      .then((setup) => setAnswer({ setup, failed: false }))
      .catch(() => setAnswer({ setup: null, failed: true }));
    // Once, when the form opens.
  }, []);
  return answer;
}

// Google has not let Isomux send, which the page did not know.
export const isNoPermission = (caught: unknown): boolean =>
  caught instanceof ApiError && caught.code === "gmail_no_permission";

const FAILURE_TEXT = {
  failed: "integrations.whatsapp.error.failed",
  no_model: "dialogs.agent.access.codexNoModel",
  no_permission: "integrations.gmail.replies.cannotSend",
} as const satisfies Record<SaveFailure, string>;

// The calls of the last step. `onMade` gets the agent that it made.
export function useSaveCalls(onMade: (made: MadeAgent) => void): SaveCalls {
  const { agents } = useAppState();
  return {
    async makeAgent(name, { roomId, engine }) {
      const desk = freeFrontDesk(agents, roomId);
      const req: SpawnReq = {
        name,
        roomId,
        // With no front desk free, the back room.
        ...(desk === null ? {} : { desk }),
        agentType: engine,
        access: "office",
        instructions: GMAIL_AGENT_INSTRUCTIONS,
      };
      try {
        const { agent } = await apiFetch<{ agent: AgentInfo }>(
          "POST",
          "/api/agents",
          req,
        );
        onMade({ id: agent.id, name: agent.name, roomId: agent.roomId });
        return { id: agent.id };
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === "name_taken")
          return "name_taken";
        if (
          caught instanceof ApiError &&
          caught.code === "engine_below_standard"
        )
          return "no_model";
        throw caught;
      }
    },
    async makeRoute(route) {
      const req: GmailRouteCreateReq = route;
      try {
        return await apiFetch<GmailRoute>("POST", "/api/gmail/routes", req);
      } catch (caught) {
        if (isNoPermission(caught)) return "no_permission";
        throw caught;
      }
    },
  };
}

// Under step 3 and the route form: why the save did not work.
export function SaveFailureLine({ failure }: { failure: SaveFailure }) {
  const { t } = useI18n();
  return (
    <p
      role="alert"
      {...(failure === "no_model" ? { "data-gmail-no-model": "" } : {})}
      style={{ ...errorText, margin: "10px 0 0" }}
    >
      {t(FAILURE_TEXT[failure])}
    </p>
  );
}

export interface AgentChoice {
  // Null while there is none to pick.
  pick: AgentPick | null;
  value: string;
  setValue(value: string): void;
  offered: NewPick | null;
  made: MadeAgent | null;
  // The setup is still out, and the first choice depends on it. `expectsNew`:
  // most likely the offered agent.
  waiting: boolean;
  expectsNew: boolean;
}

// `start`: what the form opens on; null opens it on the offered agent. An
// offer that the member saw before the sign-in stays as it was.
export function useAgentChoice(
  { setup, failed }: SetupAnswer,
  start: AgentPick | null,
  made: MadeAgent | null,
): AgentChoice {
  const { rooms, providerAccounts, unavailableEngines } = useAppState();
  const { mine, start: first } = useRouteAgents();
  const mayMake = useCan("agentManagement", "write");
  const [value, setValue] = useState<string | null>(null);

  const engine = engineForNewAgent(providerAccounts, unavailableEngines);
  const roomId = setup && roomForNewAgent(rooms, setup.rooms);
  const seen =
    start?.kind === "new" && rooms.some((r) => r.id === start.roomId)
      ? start
      : null;
  const offered: NewPick | null = !mayMake
    ? null
    : (seen ?? (engine && roomId ? { kind: "new", roomId, engine } : null));

  const known = (id: string) =>
    made?.id === id || mine.some((agent) => agent.id === id);
  const given =
    start?.kind === "agent" && known(start.agentId) ? start.agentId : null;
  const now =
    value !== null && (value === NEW_AGENT ? offered !== null : known(value))
      ? value
      : (given ?? (offered ? NEW_AGENT : first()));
  return {
    value: now,
    setValue,
    offered,
    made,
    pick:
      now === NEW_AGENT
        ? offered
        : now === ""
          ? null
          : { kind: "agent", agentId: now },
    expectsNew: mayMake && !!engine,
    waiting: setup === null && !failed && given === null && seen === null,
  };
}

export function AgentField({
  choice,
  answer,
}: {
  choice: AgentChoice;
  answer: SetupAnswer;
}) {
  const { t } = useI18n();
  const { agents, rooms } = useAppState();
  const { mine } = useRouteAgents();
  const { value, offered, made, waiting } = choice;
  // The picker of an office with no agent and no offer says what to do.
  const none = !waiting && !offered && !made && mine.length === 0;
  return (
    <Field label={t("integrations.whatsapp.rows.agent")}>
      {none ? (
        <span style={hintText}>{t("integrations.gmail.noAgents")}</span>
      ) : (
        <select
          name="gmailAgent"
          value={waiting ? "" : value}
          disabled={waiting}
          onChange={(e) => choice.setValue(e.target.value)}
          style={{ ...input, ...(waiting ? { opacity: 0.45 } : {}) }}
        >
          {waiting && <option value="" />}
          {offered && (
            <option value={NEW_AGENT}>
              {t("integrations.gmail.newAgent", {
                name: newAgentName(agents.map((a) => a.name)),
              })}
            </option>
          )}
          {made && !mine.some((a) => a.id === made.id) && (
            <option value={made.id} {...noTranslate()}>
              {made.name}
            </option>
          )}
          <AgentOptions agents={mine} rooms={rooms} />
        </select>
      )}
      {answer.failed && (
        <span style={{ ...hintText, display: "block", marginTop: 4 }}>
          {t("integrations.gmail.readersFailed")}
        </span>
      )}
    </Field>
  );
}

// Under the picker: where the new agent starts, who reads the emails in the
// agent's chat, and the warning for an agent with a shell.
export function AgentNotes({
  choice,
  answer: { setup, failed },
}: {
  choice: AgentChoice;
  answer: SetupAnswer;
}) {
  const { t, rich } = useI18n();
  const { agents, rooms, users, sessionContext, isMobile } = useAppState();
  const { pick, made, waiting } = choice;
  const line = { ...hintText, margin: "10px 0 0" };
  const held = (
    <p style={line}>
      <Placeholder width={isMobile ? "90%" : "24em"} />
      {/* These lines wrap on a phone. */}
      {isMobile && (
        <>
          <br />
          <Placeholder width="5em" />
        </>
      )}
    </p>
  );
  if (waiting)
    return (
      <>
        {choice.expectsNew && held}
        {held}
      </>
    );
  if (!pick) return null;
  const agent =
    pick.kind === "agent" ? agents.find((a) => a.id === pick.agentId) : null;
  const roomId =
    pick.kind === "new" ? pick.roomId : (agent?.roomId ?? made?.roomId);
  const readers = roomId === undefined ? undefined : setup?.rooms[roomId];
  const others = [...users.values()]
    .filter((u) => u.id !== sessionContext?.userId && readers?.includes(u.id))
    .map((u) => u.name);
  return (
    <>
      {pick.kind === "new" && (
        <p style={line}>
          {rich("integrations.gmail.newAgentWhere", {
            room: (
              <Data>{rooms.find((r) => r.id === pick.roomId)?.name ?? ""}</Data>
            ),
            engine: ENGINE_NAME[pick.engine],
          })}
        </p>
      )}
      {!setup && !failed && held}
      {readers && (
        <p data-gmail-readers="" style={line}>
          {others.length === 0
            ? t("integrations.gmail.readersOnlyYou")
            : rich("integrations.gmail.readers", { names: dataList(others) })}
        </p>
      )}
      {agent && !belowStandard(agentAccessOf(agent)) && (
        <p
          data-gmail-shell-warning=""
          style={{ ...line, color: "var(--orange-text)" }}
        >
          {t("integrations.gmail.shellWarning")}
        </p>
      )}
    </>
  );
}
