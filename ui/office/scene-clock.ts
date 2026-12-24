import { useEffect, useState } from "react";
import { useFeatures } from "../store.tsx";

/** The time on a scene's wall clock. The landing's hero draws a fixed time
 *  (features.clockAt), so its still picture and its live scene agree. */
export function useSceneClock(): Date {
  const { clockAt } = useFeatures();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (clockAt) return;
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, [clockAt]);
  return clockAt ?? now;
}
