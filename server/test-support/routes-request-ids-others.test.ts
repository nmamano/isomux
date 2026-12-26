// Every group of routes that no other routes-request-ids file names. See
// routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { AGENT_GROUPS, APP_GROUPS } from "./request-id-rows.ts";

const elsewhere = [...AGENT_GROUPS, ...APP_GROUPS];
walkRoutes((group) => !elsewhere.includes(group));
