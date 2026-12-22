// A new agent on the access slider (task e77304b1, merge B): a stop below
// Standard goes in the spawn itself, Privileged is one PUT /access after it,
// and a Codex agent takes one only on a proven model
// (EditAgentDialog.codex-below-standard.dom.test.tsx).
import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent } = await import("@testing-library/react");
const {
  BELOW,
  cleanup,
  NO_PROVEN_LIST,
  pick,
  renderSpawn,
  route,
  save,
  settle,
  shim,
  stopDisabled,
} = await import("../test-support/access-slider-fixture.tsx");
type AgentAccess = import("../../shared/agent-access.ts").AgentAccess;

describe("a new agent", () => {
  it("goes below Standard in the spawn itself, and to Privileged with one PUT /access after it", async () => {
    const cases: Array<[AgentAccess, Record<string, unknown>, string[]]> = [
      // The spawn carries the stop alone (task 82da687b: no pack).
      ["office", { access: "office" }, ["POST /api/agents"]],
      ["web", { access: "web" }, ["POST /api/agents"]],
      ["privileged", {}, ["POST /api/agents", "PUT :id/access"]],
    ];
    for (const [stop, fields, order] of cases) {
      const calls = shim();
      const view = renderSpawn();
      try {
        await settle();
        await pick(view.container, stop);
        await save(view.container);
        expect({ stop, order: calls.map(route) }).toEqual({ stop, order });
        const post = calls[0].body as Record<string, unknown>;
        expect({
          stop,
          access: post.access ?? "standard",
          pack: "pack" in post,
        }).toEqual({
          stop,
          access: (fields.access as string | undefined) ?? "standard",
          pack: false,
        });
        if (stop === "privileged")
          expect(calls[1].body).toEqual({ access: "privileged" });
      } finally {
        cleanup(view);
      }
    }
  });

  // Codex runs the stops below Standard on its proven models only
  // (engineRunsAccess).
  it("a new Codex agent on a default model that is not proven has the stops below Standard disabled; the Codex card stays open at every stop", async () => {
    shim({ models: NO_PROVEN_LIST });
    const view = renderSpawn();
    try {
      await settle();
      expect(stopDisabled(view.container, "office")).toBe(false);
      const codex = codexCard(view.container);
      expect(codex.disabled).toBe(false);
      for (const stop of ["office", "folder", "web"] as const) {
        await pick(view.container, stop);
        expect({ stop, disabled: codex.disabled }).toEqual({
          stop,
          disabled: false,
        });
      }
      await pick(view.container, "standard");
      expect(codex.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(codex);
      });
      await settle();
      for (const stop of BELOW)
        expect({
          stop,
          disabled: stopDisabled(view.container, stop),
        }).toEqual({
          stop,
          disabled: true,
        });
    } finally {
      cleanup(view);
    }
  });
});

function codexCard(container: HTMLElement): HTMLButtonElement {
  const card = container.querySelector<HTMLButtonElement>(
    '.engine-options button[data-engine="codex"]',
  );
  if (!card) throw new Error("no Codex card");
  return card;
}
