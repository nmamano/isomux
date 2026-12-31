// Which agent an app may name as its maker, out of the deps of the apps routes (server/isomux-office.ts).
import { closure } from "../closure.ts";
import { member, read } from "../text.ts";

const file = "server/isomux-office.ts";

export default () =>
  closure({
    name: "createAppDeps",
    from: [file],
    body: `const deps: any = { ${member(read(file), "resolveCreator")} };`,
    returns: ["deps"],
  });
