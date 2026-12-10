// The client address of the request a server component renders, as the
// rate limiters key it (lib/rate-limit.server.ts clientKey). Route handlers
// get the Request and call clientKey themselves.

import { headers } from "next/headers";
import { clientKey } from "./rate-limit.server";

export async function requestClientKey(): Promise<string> {
  return clientKey(await headers());
}
