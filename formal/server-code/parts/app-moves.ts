// An agent's change of manager on one host, and what it made that moves with it, out of server/isomux-office.ts.
import { closure } from "../closure.ts";
import { functionText, read } from "../text.ts";

const file = "server/isomux-office.ts";
const NAMES = [
  "transferAgentManager",
  "transferOnOneHost",
  "madeRecordsMove",
  "moveAppsBetween",
];

export default () =>
  closure({
    name: "createAppMoves",
    from: [file],
    body: NAMES.map((name) => functionText(read(file), name)).join("\n"),
    returns: ["transferAgentManager", "moveAppsBetween"],
    // Moves between hosts, webhooks and the audit log are not in the model.
    given: [
      "agentHostMoving",
      "moveAgentHost",
      "leavesOfficeFolder",
      "cronjobMadeBy",
      "sameAgentHost",
      "withNoMemberSwitch",
      "moveAgentWebhooks",
      "noteAuditTarget",
    ],
  });
