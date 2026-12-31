// The check mayOpenFile of a watch, out of server/isomux-office.ts.
import { member, read } from "../text.ts";

export default () => `import { withMemberPack } from "../../../server/identity/member-pack.ts";
import { authorizeRoute } from "../../../server/routes/executor.ts";
import { getUserById } from "../../../server/users.ts";
export const createMayOpenFile = (office: any): any => {
  const { buildLiveGuardDeps, identityFromSession, isSessionHashLive, openFileRoute } = office;
  return { ${member(read("server/isomux-office.ts"), "mayOpenFile")} }.mayOpenFile;
};
`;
