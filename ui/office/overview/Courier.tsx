// One message in the air between two rooms of the office overview (task
// 6edb6b07). It moves along `d` once, eased, fades in and out at the ends,
// and calls onDone when it lands.
import { useEffect, useRef, type ReactNode } from "react";

export function Courier({
  d,
  ms,
  onDone,
  children,
}: {
  d: string;
  ms: number;
  onDone: () => void;
  children: ReactNode;
}) {
  const pathRef = useRef<SVGPathElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const p = pathRef.current;
    const g = gRef.current;
    if (!p || !g) return;
    // happy-dom has no path geometry: the envelope waits at the start.
    const len = typeof p.getTotalLength === "function" ? p.getTotalLength() : 0;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      if (len > 0) {
        const pt = p.getPointAtLength(e * len);
        g.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
      }
      g.style.opacity = String(Math.max(0, Math.min(1, k * 10, (1 - k) * 10)));
      if (k < 1) raf = requestAnimationFrame(tick);
      else done.current();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [d, ms]);
  return (
    <g data-overview-flight="">
      <path ref={pathRef} d={d} fill="none" stroke="none" />
      <g ref={gRef} style={{ opacity: 0 }} pointerEvents="none">
        {children}
      </g>
    </g>
  );
}
