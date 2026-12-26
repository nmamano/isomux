// Agents, their asks' step and their chat files. See routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { AGENT_GROUPS } from "./request-id-rows.ts";

walkRoutes((group) => AGENT_GROUPS.includes(group));
