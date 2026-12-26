// Agents, their asks' step and their chat files. See routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { WALK_GROUPS } from "./request-id-rows.ts";

walkRoutes((group) =>
  (WALK_GROUPS.agents as readonly string[]).includes(group),
);
