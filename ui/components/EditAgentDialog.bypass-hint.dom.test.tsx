// Bypass keeps Claude's name (Nil, 2026-11-28), so the permission mode select
// says under it that Isomux's safety checks stay on, only while Bypass is the
// selected mode: Claude's and OpenCode's bypassPermissions. Codex "Never ask"
// is not Bypass and shows no hint (task 0dbad585).
import { describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent } = await import("@testing-library/react");
const { claudeAgent, renderEdit, settle } =
  await import("../test-support/claude-limits-fixture.tsx");
const { cleanup, renderSpawn, shim } =
  await import("../test-support/access-slider-fixture.tsx");
const { pickEngine } = await import("../test-support/engine-tiles.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { CODEX_MODELS } = await import("../../shared/types.ts");
type AgentInfo = import("../../shared/types.ts").AgentInfo;

const HINT = translatorFor("en").t("dialogs.agent.permission.bypassHint");

// The permission mode select: the one that offers bypassPermissions (Claude,
// OpenCode) or never (Codex).
function modeSelect(container: HTMLElement): HTMLSelectElement {
  const select = [...container.querySelectorAll("select")].find((candidate) =>
    [...candidate.options].some(
      (o) => o.value === "bypassPermissions" || o.value === "never",
    ),
  );
  if (!select) throw new Error("no permission mode select");
  return select;
}

// Whether the hint sits with the select: the nearest ancestor of the select
// that holds the hint holds no other control.
function hintWithSelect(select: HTMLSelectElement): boolean {
  for (let node = select.parentElement; node; node = node.parentElement) {
    if ((node.textContent ?? "").includes(HINT))
      return node.querySelectorAll("select, input, textarea").length === 1;
  }
  return false;
}

// What the dialog shows for the mode: the selected value, whether the hint is
// anywhere in the dialog, and whether it sits with the select.
function shown(container: HTMLElement) {
  const select = modeSelect(container);
  return {
    mode: select.value,
    hint: (container.textContent ?? "").includes(HINT),
    withSelect: hintWithSelect(select),
  };
}

async function choose(container: HTMLElement, mode: string) {
  await act(async () => {
    fireEvent.change(modeSelect(container), { target: { value: mode } });
  });
}

function agentOn(
  agentType: AgentInfo["agentType"],
  permissionMode: AgentInfo["permissionMode"],
): AgentInfo {
  const modelFamily =
    agentType === "codex"
      ? CODEX_MODELS[0].value
      : agentType === "opencode"
        ? "opencode/some-model"
        : "sonnet";
  return { ...claudeAgent(modelFamily, permissionMode, []), agentType };
}

describe("agent settings: the Bypass hint under the permission mode", () => {
  it("Claude: shows only while Bypass is selected", async () => {
    shim();
    const { view } = renderEdit(agentOn("claude", "bypassPermissions"), []);
    try {
      await settle();
      expect(HINT).not.toBe("dialogs.agent.permission.bypassHint");
      expect(shown(view.container)).toEqual({
        mode: "bypassPermissions",
        hint: true,
        withSelect: true,
      });
      for (const mode of ["default", "acceptEdits"]) {
        await choose(view.container, mode);
        expect(shown(view.container)).toEqual({
          mode,
          hint: false,
          withSelect: false,
        });
      }
      await choose(view.container, "bypassPermissions");
      expect(shown(view.container)).toEqual({
        mode: "bypassPermissions",
        hint: true,
        withSelect: true,
      });
    } finally {
      view.unmount();
    }
  });

  it("Claude: no hint for an agent saved in another mode", async () => {
    shim();
    const { view } = renderEdit(agentOn("claude", "acceptEdits"), []);
    try {
      await settle();
      expect(shown(view.container)).toEqual({
        mode: "acceptEdits",
        hint: false,
        withSelect: false,
      });
    } finally {
      view.unmount();
    }
  });

  it("OpenCode: shows for Bypass all permissions, not for Ask", async () => {
    shim();
    const { view } = renderEdit(agentOn("opencode", "bypassPermissions"), []);
    try {
      await settle();
      expect(shown(view.container)).toEqual({
        mode: "bypassPermissions",
        hint: true,
        withSelect: true,
      });
      await choose(view.container, "default");
      expect(shown(view.container)).toEqual({
        mode: "default",
        hint: false,
        withSelect: false,
      });
    } finally {
      view.unmount();
    }
  });

  it("Codex: no hint in any approval policy, Never ask included", async () => {
    shim();
    const { view } = renderEdit(agentOn("codex", "never"), []);
    try {
      await settle();
      for (const mode of ["never", "untrusted", "on-request"]) {
        await choose(view.container, mode);
        expect(shown(view.container)).toEqual({
          mode,
          hint: false,
          withSelect: false,
        });
      }
    } finally {
      view.unmount();
    }
  });
});

describe("new agent dialog: the Bypass hint follows the engine's mode", () => {
  it("shows for a new Claude agent (Bypass by default), goes on Codex, comes back on OpenCode", async () => {
    shim();
    const view = renderSpawn();
    try {
      await settle();
      expect(shown(view.container)).toEqual({
        mode: "bypassPermissions",
        hint: true,
        withSelect: true,
      });
      await pickEngine(view.container, "codex");
      await settle();
      expect(shown(view.container)).toEqual({
        mode: "never",
        hint: false,
        withSelect: false,
      });
      await pickEngine(view.container, "opencode");
      await settle();
      expect(shown(view.container)).toEqual({
        mode: "bypassPermissions",
        hint: true,
        withSelect: true,
      });
      await choose(view.container, "default");
      expect(shown(view.container)).toEqual({
        mode: "default",
        hint: false,
        withSelect: false,
      });
    } finally {
      cleanup(view);
    }
  });
});
