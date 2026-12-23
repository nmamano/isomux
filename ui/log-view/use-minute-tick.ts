import { useEffect, useState } from "react";

// Re-renders each minute while `on`: for what a component words or draws
// against the clock ("in 3 hours", the elapsed share of a period).
export function useMinuteTick(on: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [on]);
}
