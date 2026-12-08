import { useEffect, useRef, useState } from "react";
import { useAppState } from "../store.tsx";
import { FLIGHT_MS, flightPoint, type ScenePoint } from "./message-flight.ts";

// The pitch video's envelope, with its glow.
const ENVELOPE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 28'%3E%3Crect x='1.5' y='1.5' width='37' height='25' rx='3' fill='%23ffd166' stroke='%23b7791f' stroke-width='2'/%3E%3Cpath d='M2.5 3 L20 16 L37.5 3' fill='none' stroke='%23b7791f' stroke-width='2.4' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat`;
const W = 26,
  H = 18;
// Keyframes per flight: enough that the eased arc reads as a curve.
const STEPS = 24;

interface Active {
  id: number;
  from: string;
  to: string;
  a: ScenePoint;
  b: ScenePoint;
}

function reducedMotion(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// The envelopes of agent-to-agent sends, flown over the scene between the
// desks of the agents this view draws (anchors: scene points by agent id).
// scale sizes the envelope to the view's figures (the back room's are smaller).
// The sends already in the store at mount, the ones that arrive while the tab
// is hidden, and the ones with an end this view does not draw are skipped.
export function MessageFlights({
  anchors,
  zIndex,
  scale = 1,
}: {
  anchors: ReadonlyMap<string, ScenePoint>;
  zIndex: number;
  scale?: number;
}) {
  const w = W * scale,
    h = H * scale;
  const { flights } = useAppState();
  // The newest send this view has handled.
  const seen = useRef(flights.at(-1)?.id ?? 0);
  const [active, setActive] = useState<Active[]>([]);
  const started = useRef(new Set<number>());

  useEffect(() => {
    const fresh = flights.filter((f) => f.id > seen.current);
    if (fresh.length === 0) return;
    seen.current = fresh[fresh.length - 1].id;
    if (document.hidden || reducedMotion()) return;
    const add: Active[] = [];
    for (const f of fresh) {
      const a = anchors.get(f.from);
      const b = anchors.get(f.to);
      if (a && b) add.push({ ...f, a, b });
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a store change starts a flight
    if (add.length > 0) setActive((cur) => [...cur, ...add]);
  }, [flights, anchors]);

  return (
    <>
      {active.map((f) => (
        <div
          key={f.id}
          data-message-flight={`${f.from}->${f.to}`}
          aria-hidden="true"
          ref={(el) => {
            if (!el || started.current.has(f.id)) return;
            started.current.add(f.id);
            const frames = Array.from({ length: STEPS + 1 }, (_, i) => {
              const p = flightPoint(f.a, f.b, i / STEPS);
              return {
                transform: `translate(${p.x - w / 2}px, ${p.y - h / 2}px)`,
                opacity: p.opacity,
              };
            });
            const anim = el.animate(frames, {
              duration: FLIGHT_MS,
              easing: "linear",
              fill: "forwards",
            });
            anim.onfinish = () => {
              started.current.delete(f.id);
              setActive((cur) => cur.filter((x) => x.id !== f.id));
            };
          }}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: w,
            height: h,
            opacity: 0,
            background: ENVELOPE,
            filter: `drop-shadow(0 0 ${5 * scale}px #ffd166aa)`,
            pointerEvents: "none",
            zIndex,
          }}
        />
      ))}
    </>
  );
}
