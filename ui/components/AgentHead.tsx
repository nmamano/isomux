// An agent's face in a round frame, before its name in a list.

import type { AgentInfo } from "../../shared/types.ts";
import { Character } from "../office/Character.tsx";

export function AgentHead({
  outfit,
  size,
}: {
  outfit: AgentInfo["outfit"];
  size: number;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: "50%",
        overflow: "hidden",
        background: "var(--bg-code)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <Character state="idle" outfit={outfit} portrait headCrop={size} />
    </span>
  );
}
