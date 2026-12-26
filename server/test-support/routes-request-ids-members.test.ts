// Members, tasks, pages, the office, and each group that no other
// routes-request-ids file names. See routes-request-ids.test.ts.

import { walkRoutes } from "./request-id-walk.ts";
import { WALK_GROUPS } from "./request-id-rows.ts";

const elsewhere: readonly string[] = Object.values(WALK_GROUPS).flat();
walkRoutes((group) => !elsewhere.includes(group));
