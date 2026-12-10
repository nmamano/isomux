import { protectedResourceMetadata } from "../../../../lib/oauth.server";

export const dynamic = "force-dynamic";

/** OAuth protected-resource metadata (RFC 9728) for the Isomux Cloud MCP
 * (task 9889a8f9), at the path-inserted form the 401 at /mcp names. */
export async function GET(): Promise<Response> {
  return protectedResourceMetadata();
}
