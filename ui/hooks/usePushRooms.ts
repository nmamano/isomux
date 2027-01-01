// The member's rooms at Push, and a change of them that shows at once. The
// write sends the whole list, so changes go one after the other, each on the
// list that the one before it left: two fast taps both count.

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api.ts";
import { useSelfUser } from "./useSelfUser.ts";
import type { PushRoomsReq } from "../../shared/contract-shapes.ts";

const NONE: readonly string[] = [];

type Change = (rooms: readonly string[]) => string[];

const sameRooms = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

export function usePushRooms(): {
  rooms: readonly string[];
  // Rejects when it is not saved.
  change: (by: Change) => Promise<void>;
} {
  const recorded = useSelfUser()?.pushRooms ?? NONE;
  // What the page shows before the member's record says it.
  const [ahead, setAhead] = useState<readonly string[] | null>(null);
  const [seen, setSeen] = useState(recorded);
  const [waiting, setWaiting] = useState(0);
  if (seen !== recorded) {
    setSeen(recorded);
    if (waiting === 0) setAhead(null);
  }

  // The list that the office has, as far as this page knows.
  const stored = useRef(recorded);
  const count = useRef(0);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (count.current === 0) stored.current = recorded;
  }, [recorded]);

  const change = (by: Change): Promise<void> => {
    setAhead((now) => by(now ?? recorded));
    count.current++;
    setWaiting(count.current);
    const done = last.current.then(async () => {
      try {
        const pushRooms = by(stored.current);
        const body: PushRoomsReq = { pushRooms };
        await apiFetch<void>("PUT", "/api/me/view/push-rooms", body);
        stored.current = pushRooms;
      } finally {
        count.current--;
        setWaiting(count.current);
        if (count.current === 0) {
          const now = stored.current;
          setAhead(now);
        }
      }
    });
    last.current = done.catch(() => {});
    return done;
  };

  const rooms = ahead && !sameRooms(ahead, recorded) ? ahead : recorded;
  return { rooms, change };
}
