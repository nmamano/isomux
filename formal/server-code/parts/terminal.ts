// An agent's terminal: its functions of server/agent-manager.ts; its frames, its audience and its push filter of server/isomux-office.ts; its
// events of server/office-event-fanout.ts; and the proposal of a command of server/agent-affordances.ts.
import ts from "typescript";
import { closure } from "../closure.ts";
import { constant, find, functionText, member, read } from "../text.ts";

const MANAGER = [
  "setManager",
  "openTerminal",
  "getTerminalBuffer",
  "readTerminal",
  "terminalInput",
  "terminalResize",
  "closeTerminal",
  "restartTerminal",
  "terminalStatus",
];
const FRAMES = [
  "terminal_open",
  "terminal_input",
  "terminal_close",
  "terminal_restart",
];

export default () => {
  const manager = read("server/agent-manager.ts");
  const office = read("server/isomux-office.ts");
  const affordances = read("server/agent-affordances.ts");
  const frame = (kind: string) =>
    find(
      office,
      `the frame ${kind}`,
      (node) =>
        ts.isCaseClause(node) &&
        node.expression.getText() === `"${kind}"` &&
        node,
    ).getText();
  return [
    closure({
      name: "createManagerPart",
      from: ["server/agent-manager.ts"],
      body: MANAGER.map((name) => functionText(manager, name)).join("\n"),
      returns: MANAGER,
      given: ["emit", "sameAgentHost"],
    }),
    closure({
      name: "createOfficePart",
      from: ["server/isomux-office.ts", "server/office-event-fanout.ts"],
      body: `${["canAccess", "roomAllowedForSession", "memberPushAllowed", "wsPushAllowed", "terminalAllowed"].map((name) => functionText(office, name)).join("\n")}
${functionText(read("server/office-event-fanout.ts"), "emitAgentEvent")}
const audience: any = { ${["sessionsForUser", "sessionsForRoomAccess", "roomIdForAgent"].map((name) => member(office, name, "liveEmitDeps")).join(", ")} };
function handleFrame(cmd: any, ws: any) {
  const session = ws.data.session;
  switch (cmd.type) {
${FRAMES.map(frame).join("\n")}
  }
}`,
      returns: ["audience", "emitAgentEvent", "handleFrame", "wsPushAllowed"],
      given: ["agentManager", "extensionService", "askStore"],
    }),
    closure({
      name: "createProposalPart",
      from: ["server/agent-affordances.ts"],
      body: `const TERMINAL_COMMAND_ERRORS: any = ${constant(affordances, "TERMINAL_COMMAND_ERRORS")};\n${functionText(affordances, "emitAgentTerminalCommand")}`,
      returns: ["emitAgentTerminalCommand"],
    }),
  ].join("\n");
};
