// API tokens: their part of server/isomux-office.ts (who may send to an inbox, which sockets get its events, the two sends) and the end of a
// token's sockets in server/office-event-fanout.ts.
import ts from "typescript";
import { closure } from "../closure.ts";
import { constant, find, functionText, member, read } from "../text.ts";

export default () => {
  const office = read("server/isomux-office.ts");
  const target = find(
    office,
    "apiTokenInboxTargetAvailable",
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText() === "preconditions.set" &&
      node.arguments[0].getText() === '"apiTokenInboxTargetAvailable"' &&
      node,
  ).getText();
  return closure({
    name: "createTokenOffice",
    from: [
      "server/isomux-office.ts",
      "server/office-event-fanout.ts",
      "server/api-token-connections.ts",
    ],
    body: `${functionText(office, "apiTokenInboxSender")}
${functionText(office, "apiTokenInboxAgent")}
${functionText(office, "apiTokenUnavailable")}
const REFUSED_IN_LOCK = ${constant(office, "REFUSED_IN_LOCK")};
const sockets: any = { ${member(office, "sessionsForApiToken", "liveEmitDeps")} };
const routes: any = { ${member(office, "sendAsApi")}, ${member(office, "sendToInbox")} };
const preconditions = new Map<string, any>();
${target};
const onRevoked = { ${member(read("server/office-event-fanout.ts"), "revoked", "setApiTokenStreamSinks(")} }.revoked;`,
    returns: ["sockets", "routes", "preconditions", "onRevoked"],
  });
};
