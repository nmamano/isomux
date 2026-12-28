// Reads the agents' tokens again into logins.json: a restart of the office
// ends the old ones. It also starts the stand-in mail server again.
//
//   bun scripts/closed-office/tokens-command.ts NAME OUT_DIR
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asCookie, containers, Office, officeClient } from "./docker.ts";
import { startMail } from "./doors.ts";
import { agentToken, type Keep } from "./keep.ts";

const [name, out] = process.argv.slice(2);
if (!name || !out) throw new Error("usage: tokens-command.ts NAME OUT_DIR");
const read = (file: string) =>
  JSON.parse(readFileSync(join(out, file), "utf8"));
const keep = read("keep.json") as Keep;
const logins = read("logins.json") as Record<string, unknown>;
const { office: box } = containers(name);
await startMail(containers(name));
const client = officeClient(box);
const office = new Office(client);
for (const [role, { id, label }] of Object.entries(keep.agents))
  logins[role] = {
    kind: "token",
    token: await agentToken(office, box, asCookie(keep.owner), id, label),
    onBoxOnly: true,
  };
client.close();
writeFileSync(
  join(out, "logins.json"),
  `${JSON.stringify(logins, null, 2)}\n`,
  {
    mode: 0o600,
  },
);
console.log(`${Object.keys(keep.agents).length} tokens read again`);
