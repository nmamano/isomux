// Apps, webhooks, schedules and memory. See routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { APP_GROUPS } from "./request-id-rows.ts";

walkRoutes((group) => APP_GROUPS.includes(group));
