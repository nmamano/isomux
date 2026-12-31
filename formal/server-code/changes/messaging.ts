// The messaging apps. A temporary file and its rename are one step.
import { Stale, type Changes } from "../code.ts";

const TEMPORARY =
  /const tmp = [^\n]*;\n\s*writeSyncedFileSync\(\s*tmp,\s*([^;]*?),\s*0o600,?\s*\);\n\s*renameSync\(tmp, ([^;]*)\);\n/g;
const wholeWrites = (text: string) => {
  const changed = text.replace(
    TEMPORARY,
    (_all, data, path) => `writeSyncedFileSync(${path}, ${data});\n`,
  );
  if (changed === text || /renameSync\(tmp/.test(changed))
    throw new Stale(
      "a temporary file of a messaging app is written in another way",
    );
  return changed;
};

export const messaging: Changes = {
  files: Object.fromEntries(
    [
      "telegram/store",
      "whatsapp/store",
      "whatsapp/routes-store",
      "whatsapp/chat-log",
      "discord/store",
      "messaging/posted",
    ].map((name) => [`server/${name}.ts`, wholeWrites]),
  ),
};
