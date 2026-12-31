// The chats: access, audience and wiring of server/isomux-office.ts, and the read marks of server/office-session-projection.ts.
import { closure } from "../closure.ts";
import { argument, constant, functionText, member, read } from "../text.ts";

export default () => {
  const office = read("server/isomux-office.ts");
  const projection = read("server/office-session-projection.ts");
  return closure({
    name: "createChatOffice",
    from: ["server/isomux-office.ts", "server/office-session-projection.ts"],
    given: [
      "agentManager",
      "httpContentTypeForFilename",
      "isLobbyRoomId",
      "memberDms",
      "roomChats",
      "untrustedFileHeaders",
      "webPushDelivery",
    ],
    body: `${["canAccess", "roomAllowedForSession", "memberPushAllowed", "wsPushAllowed"].map((name) => functionText(office, name)).join("\n")}
${["roomChatIdsOfRecord", "openNewRoomChatsRead"].map((name) => functionText(projection, name)).join("\n")}
const membersChatAuthorFor: any = ${constant(office, "membersChatAuthorFor")};
const audience: any = { ${member(office, "sessionsForUser", "liveEmitDeps")}, ${member(office, "sessionsForRoomAccess", "liveEmitDeps")} };
const roomDeps: any = ${argument(office, "roomChatHandlers")};
const dmDeps: any = ${argument(office, "memberDmHandlers")};`,
    returns: [
      "audience",
      "dmDeps",
      "openNewRoomChatsRead",
      "roomDeps",
      "wsPushAllowed",
    ],
  });
};
