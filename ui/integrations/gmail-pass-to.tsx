// The agents that a Gmail route's agent may pass an email to (task 1afcdfba,
// part 3), in the route's form: the list, who else reads the emails then, and
// the warning for the ones with a shell.

import { useId, useState } from "react";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { AgentOptions } from "../components/AgentOptions.tsx";
import { dataList } from "../components/Data.tsx";
import { noTranslate } from "../no-translate.ts";
import { agentAccessOf, belowStandard } from "../../shared/agent-access.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  GMAIL_PASS_TO_MAX,
  type GmailAgentProblem,
  type GmailRouteListed,
} from "../../shared/gmail.ts";
import { newAgentName } from "./gmail-setup.ts";
import {
  othersWhoRead,
  type AgentChoice,
  type SetupAnswer,
} from "./gmail-agent.tsx";
import { Btn, Field, Placeholder, hintText, input } from "./kit.tsx";
import { DEAD_TEXT, useRouteAgents } from "./message-parts.tsx";

// A listed agent gets email again by itself when the problem ends.
const PROBLEM_TEXT: Record<GmailAgentProblem, PlainMessageKey> = {
  ...DEAD_TEXT,
  agent_out_of_rooms: "integrations.gmail.passTo.outOfRooms",
};

export interface PassToChoice {
  ids: string[];
  add(id: string): void;
  remove(id: string): void;
  problems: NonNullable<GmailRouteListed["passToProblems"]>;
}

// `agentId`: the route's own agent as the form has it now, which is never on
// its list.
export function usePassTo(
  route: GmailRouteListed | null,
  agentId: string,
): PassToChoice {
  const [ids, setIds] = useState(route?.passTo ?? []);
  return {
    ids: ids.filter((id) => id !== agentId),
    add: (id) => setIds([...ids, id]),
    remove: (id) => setIds(ids.filter((one) => one !== id)),
    problems: route?.passToProblems ?? {},
  };
}

export function PassToField({
  choice,
  agent,
  answer: { setup, failed },
}: {
  choice: PassToChoice;
  agent: AgentChoice;
  answer: SetupAnswer;
}) {
  const { t, rich } = useI18n();
  const { agents, rooms, users, sessionContext } = useAppState();
  const { mine } = useRouteAgents();
  const labelId = useId();
  const { ids, problems } = choice;
  const free = mine.filter((a) => a.id !== agent.value && !ids.includes(a.id));
  if (free.length === 0 && ids.length === 0) return null;

  const listed = agents.filter((a) => ids.includes(a.id));
  // An agent that the page does not know sits in a room of others, so "only
  // you" holds only without one.
  const allKnown = listed.length === ids.length;
  const others = othersWhoRead(
    setup,
    listed.map((a) => a.roomId),
    users,
    sessionContext?.userId,
  );
  const shells = listed
    .filter((a) => !problems[a.id] && !belowStandard(agentAccessOf(a)))
    .map((a) => a.name);
  const { pick, made } = agent;
  const reader =
    pick?.kind === "agent"
      ? (agents.find((a) => a.id === pick.agentId)?.name ?? made?.name ?? "")
      : newAgentName(agents.map((a) => a.name));
  const line = { ...hintText, margin: "10px 0 0" };
  return (
    <>
      <Field
        label={t("integrations.gmail.passTo")}
        labelId={labelId}
        hint={t("integrations.gmail.passTo.hint")}
      >
        {ids.map((id) => {
          const name = agents.find((a) => a.id === id)?.name;
          const problem = problems[id];
          return (
            <div
              key={id}
              data-gmail-pass-to={id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                paddingBottom: 6,
              }}
            >
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflowWrap: "anywhere",
                  fontSize: 12.5,
                }}
              >
                {(name !== undefined || !problem) && (
                  <span {...noTranslate()}>{name ?? id}</span>
                )}
                {problem && (
                  <span
                    data-gmail-pass-to-problem={id}
                    style={{ color: "var(--orange-text)" }}
                  >
                    {name !== undefined && " · "}
                    {t(PROBLEM_TEXT[problem])}
                  </span>
                )}
              </span>
              <Btn
                small
                onClick={() => choice.remove(id)}
                data-gmail-pass-to-remove={id}
              >
                {t("integrations.remove")}
              </Btn>
            </div>
          );
        })}
        <select
          name="gmailPassTo"
          aria-labelledby={labelId}
          value=""
          disabled={free.length === 0 || ids.length >= GMAIL_PASS_TO_MAX}
          onChange={(e) => choice.add(e.target.value)}
          style={{
            ...input,
            opacity:
              free.length === 0 || ids.length >= GMAIL_PASS_TO_MAX ? 0.45 : 1,
          }}
        >
          <option value="" disabled hidden>
            {t("integrations.gmail.passTo.add")}
          </option>
          <AgentOptions agents={free} rooms={rooms} />
        </select>
      </Field>
      {listed.length > 0 && !setup && !failed && (
        <p style={line}>
          <Placeholder width="24em" />
        </p>
      )}
      {listed.length > 0 && setup && (others.length > 0 || allKnown) && (
        <p data-gmail-pass-to-readers="" style={line}>
          {others.length === 0
            ? t("integrations.gmail.passTo.readersOnlyYou")
            : rich("integrations.gmail.passTo.readers", {
                names: dataList(others),
              })}
        </p>
      )}
      {shells.length > 0 && (
        <p
          data-gmail-pass-to-shell=""
          style={{ ...line, color: "var(--orange-text)" }}
        >
          {rich("integrations.gmail.passTo.shellWarning", {
            agents: dataList(shells),
            agent: <span {...noTranslate()}>{reader}</span>,
          })}
        </p>
      )}
    </>
  );
}
