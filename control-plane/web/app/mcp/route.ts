import { handleCloudMcp, methodNotAllowed } from "../../lib/cloud-mcp.server";

export const dynamic = "force-dynamic";

/** The Isomux Cloud MCP (task 9889a8f9): Streamable HTTP, stateless, Bearer
 * only (lib/cloud-mcp.server.ts). GET and DELETE answer 405. */
export async function POST(request: Request): Promise<Response> {
  return handleCloudMcp(request);
}

export async function GET(): Promise<Response> {
  return methodNotAllowed();
}

export async function DELETE(): Promise<Response> {
  return methodNotAllowed();
}
