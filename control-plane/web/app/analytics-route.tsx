"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { syncAnalyticsRoute } from "../lib/analytics";

/** Runs the analytics route sync at the first load and at each client
 * navigation: a page view on a funnel page, Google's opt-out flag on any other
 * page. See lib/analytics.ts. */
export function AnalyticsRoute(): null {
  const pathname = usePathname();
  useEffect(() => {
    syncAnalyticsRoute();
  }, [pathname]);
  return null;
}
