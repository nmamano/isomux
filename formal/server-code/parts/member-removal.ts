// The removal of a member: users.delete of server/office-users-routes.ts with what it calls there.
import { closure } from "../closure.ts";
import { constant, functionText, member, read } from "../text.ts";

const file = "server/office-users-routes.ts";
const NAMES = [
  "closedForRemoval",
  "heirOwnerFor",
  "passMemberAppsToHeir",
  "leaveTakenFolder",
];

export default () => {
  const text = read(file);
  return closure({
    name: "createRemoval",
    from: [file],
    body: `${functionText(read("server/agent-host-move.ts"), "isHostMoveRefusal").replace("export ", "")}\nconst lastOwnerRecord = ${constant(text, "lastOwnerRecord")};\n${NAMES.map((name) => functionText(text, name)).join("\n")}\nconst removal: any = { ${member(text, "delete")} };`,
    returns: ["removal"],
    // What else a member has (chat bots, sign-ins, mail, tokens, devices, an office move) and the archive: no rule reads it. No member has an OS user of their own.
    given: [
      "archiveRemovedMember",
      "cancelOfficeMoveOf",
      "dropRemovedMember",
      "dropCompanyToken",
      "dropOAuthTokensOfScope",
      "revokeInvitesForUser",
      "noteStandings",
      "personalProviderHome",
      "removeManagedUserEnv",
      "removeMemberEmail",
      "removeMemberSkillFolders",
      "revokeApiTokensOfUser",
      "webhookRegistry",
      "hasMemberOsUser",
      "memberUserCallRunning",
      "withNoMemberSwitch",
      "officeFolderTaken",
    ],
  });
};
