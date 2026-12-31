// Who may open an app, and what a change of the audience does, out of server/office-access-policy.ts.
import { closure } from "../closure.ts";
import { functionText, read } from "../text.ts";

const file = "server/office-access-policy.ts";
const returns = [
  "appVisibilityFacts",
  "canUserAccessApp",
  "announceAppAudienceChanges",
];

export default () =>
  closure({
    name: "createAppAccess",
    from: [file],
    body: [...returns, "packHasNoApps"]
      .map((name) => functionText(read(file), name))
      .join("\n"),
    returns,
  });
