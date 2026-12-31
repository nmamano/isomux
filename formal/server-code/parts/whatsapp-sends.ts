// The sends of the WhatsApp bridge (server/whatsapp/bridge/bridge.ts), out of its own process.
import { constant, functionText, read } from "../text.ts";

export default () => {
  const text = read("server/whatsapp/bridge/bridge.ts");
  return `import { statSync } from "node:fs";
type Command = any;
type SendFile = { path: string; name: string; mediaType: string };
const IMAGE_MAX_BYTES = ${constant(text, "IMAGE_MAX_BYTES")};
const IMAGE_TYPES = ${constant(text, "IMAGE_TYPES")};
export const createBridgeSends = (sock: any, send: (event: unknown) => void, outside: { allow: Set<string> | null }) => {
  const open = true;
  const sends = new Map<string, { ids: string[]; run: Promise<void> | null }>();
  const sentIds = new Set<string>();
  ${functionText(text, "fileContent")}
  ${functionText(text, "sendReply").replace("allow?.has(cmd.chat)", "outside.allow?.has(cmd.chat)")}
  return sendReply;
};
`;
};
