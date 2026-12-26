// Messaging apps, secrets, variables and accounts. See routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { WALK_GROUPS } from "./request-id-rows.ts";

walkRoutes((group) =>
  (WALK_GROUPS.connections as readonly string[]).includes(group),
);
