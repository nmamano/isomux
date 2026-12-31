// The companion's main() from its grants to the end, without the updater, and the functions that it reads around it, out of companion/main.ts.
import { closure } from "../closure.ts";
import {
  argument,
  between,
  constant,
  edit,
  functionText,
  read,
} from "../text.ts";

const file = "companion/main.ts";

export default () => {
  const text = read(file);
  const main = functionText(text, "main");
  const start = between(
    main,
    "  const grants = new GrantStore(grantsPath);\n",
    "  const target = TARGETS[process.platform];",
  ).replace("  const target = TARGETS[process.platform];", "");
  const end = main.slice(main.indexOf("  live.connection = connection;"), -1);
  return closure({
    name: "createCompanion",
    from: [file],
    body: `
  let stopping = () => false;
  let stopWith: any;
  let config: any;
  ${["crashed", "readConfig", "writeConfig", "uninstall"].map((name) => functionText(text, name)).join("\n")}
  const forget = ${constant(text, "forget")};
  const failed = ${argument(text, "main().catch")};
  // process.on("unhandledRejection", crashed)
  const watched = (work: Promise<unknown>) => {
    void work.catch(crashed);
    return work;
  };
  const run = async (origin: string, auth: any): Promise<void> => {
  config = readConfig();
${edit(["sd.shutdown(after);", "watched(sd.shutdown(after));"])(start)}
${end}
  };`,
    returns: ["run", "failed", "readConfig"],
    // The windows, the icon, the driver and the computer are the model's.
    given: [
      "windows",
      "mac",
      "createTray",
      "createPrompt",
      "createResolver",
      "createDriver",
      "driverSupervisor",
      "ensureDriver",
      "loadDesktop",
      "showLog",
      "hostname",
      "release",
    ],
  });
};
