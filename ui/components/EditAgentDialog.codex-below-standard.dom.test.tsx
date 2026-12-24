// A Codex agent below Standard in the dialog, and the models its login lists
// (task 3a33f602): the member reads why a stop does not work, and what does,
// before the agent is made. The same rule at the server is
// server/test-support/routes-codex-below-standard.test.ts.
import { describe, expect, it } from "bun:test";
import { act } from "@testing-library/react";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const {
  API_KEY_LIST,
  BELOW,
  CHATGPT_LIST,
  agentAt,
  change,
  cleanup,
  codexReason,
  NO_PROVEN_LIST,
  pick,
  renderEdit,
  renderSpawn,
  route,
  save,
  saveButton,
  settle,
  shim,
  stopChecked,
  stopDisabled,
  UNPROVEN_DEFAULT_LIST,
  UNPROVEN_LABEL,
} = await import("../test-support/access-slider-fixture.tsx");
const { pickEngine } = await import("../test-support/engine-tiles.ts");

describe("a new Codex agent", () => {
  for (const [login, models, want] of [
    ["an API key", API_KEY_LIST, "gpt-5.5"],
    ["a ChatGPT sign-in", CHATGPT_LIST, "gpt-6-luna"],
  ] as const) {
    it(`Codex picked at office lands on the first proven model of ${login} and keeps every stop below Standard`, async () => {
      const calls = shim({ models: [...models] });
      const view = renderSpawn();
      try {
        await settle();
        await pick(view.container, "office");
        await pickCodex(view.container);
        expect(codexReason(view.container)).toBeNull();
        expect(stopChecked(view.container, "office")).toBe(true);
        expect(
          Object.fromEntries(
            BELOW.map((stop) => [stop, stopDisabled(view.container, stop)]),
          ),
        ).toEqual({ chat: false, office: false, folder: false, web: false });
        await save(view.container);
        const spawn = calls.find(
          (c) => c.method === "POST" && c.path === "/api/agents",
        );
        expect(spawn?.body).toMatchObject({
          agentType: "codex",
          modelFamily: want,
          access: "office",
        });
      } finally {
        cleanup(view);
      }
    });
  }

  // Task 3a33f602: the member reads why before the agent is made.
  it("Codex at office on a login with no proven model says what works and cannot be saved; another engine or Standard can", async () => {
    const calls = shim({ models: NO_PROVEN_LIST });
    const view = renderSpawn();
    try {
      await settle();
      await pick(view.container, "office");
      await pickCodex(view.container);
      const reason = codexReason(view.container);
      for (const works of [/API key/i, /Claude/, /OpenCode/])
        expect(reason).toMatch(works);
      expect(saveButton(view.container).disabled).toBe(true);
      await save(view.container);
      expect(calls.map(route)).toEqual([]);
      await pick(view.container, "standard");
      expect(saveButton(view.container).disabled).toBe(false);
      await pick(view.container, "office");
      await pickEngine(view.container, "claude");
      expect(codexReason(view.container)).toBeNull();
      expect(saveButton(view.container).disabled).toBe(false);
    } finally {
      cleanup(view);
    }
  });

  it("Codex at Standard on a model that runs no stop below it names that model, and no other", async () => {
    shim({ models: UNPROVEN_DEFAULT_LIST });
    const view = renderSpawn();
    try {
      await settle();
      await pick(view.container, "standard");
      expect(codexReason(view.container)).toBeNull();
      await pickCodex(view.container);
      expect(stopDisabled(view.container, "office")).toBe(true);
      const reason = codexReason(view.container);
      expect(reason).toContain(UNPROVEN_LABEL);
      expect(reason).not.toMatch(/luna|gpt-/i);
      // At Standard it is a hint: the agent can be made.
      expect(saveButton(view.container).disabled).toBe(false);
    } finally {
      cleanup(view);
    }
  });

  // A template takes the login's default when the login lists none of its own
  // models, also below Standard.
  it("a template at office that lands on a model that cannot run there names it and blocks the save until another is picked", async () => {
    const calls = shim({ models: UNPROVEN_DEFAULT_LIST });
    const view = renderSpawn();
    try {
      await settle();
      await pick(view.container, "office");
      await pickTemplate(view.container);
      await pickCodex(view.container);
      expect(modelSelect(view.container).value).toBe("gpt-5.6-sol");
      const reason = codexReason(view.container);
      expect(reason).toContain(UNPROVEN_LABEL);
      expect(reason).not.toMatch(/luna|gpt-/i);
      expect(saveButton(view.container).disabled).toBe(true);
      await save(view.container);
      expect(calls.map(route)).toEqual([]);
      await change(modelSelect(view.container), "gpt-6-luna");
      expect(codexReason(view.container)).toBeNull();
      expect(saveButton(view.container).disabled).toBe(false);
    } finally {
      cleanup(view);
    }
  });

  // The picker leaves a hidden model out, so there is no other to pick.
  it("a login that lists its only proven model as hidden says what else works", async () => {
    shim({
      models: UNPROVEN_DEFAULT_LIST.filter((m) => m.id !== "gpt-5.6-luna").map(
        (m) => (m.id === "gpt-6-luna" ? { ...m, hidden: true } : m),
      ),
    });
    const view = renderSpawn();
    try {
      await settle();
      await pick(view.container, "standard");
      await pickCodex(view.container);
      const reason = codexReason(view.container);
      expect(reason).toMatch(/API key/i);
      expect(reason).not.toContain(UNPROVEN_LABEL);
    } finally {
      cleanup(view);
    }
  });

  // An empty list says nothing about the login: the picker then shows its
  // built-in models.
  for (const [label, models] of [
    ["is still loading", "never"],
    ["cannot be read", "fail"],
    ["is empty", []],
  ] as const)
    it(`a list that ${label} blocks no save at office`, async () => {
      shim({ models: typeof models === "string" ? models : [] });
      const view = renderSpawn();
      try {
        await settle();
        await pick(view.container, "office");
        await pickCodex(view.container);
        expect(stopChecked(view.container, "office")).toBe(true);
        expect(codexReason(view.container)).toBeNull();
        expect(saveButton(view.container).disabled).toBe(false);
      } finally {
        cleanup(view);
      }
    });
});

describe("an agent below Standard that switches to Codex", () => {
  it("cannot save on a login with no proven model, and can on one with a proven model", async () => {
    const calls = shim({ models: NO_PROVEN_LIST });
    const view = renderEdit(
      agentAt("office", "claude"),
      undefined,
      undefined,
      "engine",
    );
    try {
      await settle();
      await pickCodex(view.container);
      expect(codexReason(view.container)).toMatch(/API key/i);
      expect(saveButton(view.container).disabled).toBe(true);
      await save(view.container);
      expect(calls.map(route)).toEqual([]);
    } finally {
      cleanup(view);
    }
    // The control: the same switch on a login that lists one.
    const listed = shim({ models: CHATGPT_LIST });
    const other = renderEdit(
      agentAt("office", "claude"),
      undefined,
      undefined,
      "engine",
    );
    try {
      await settle();
      await pickCodex(other.container);
      expect(codexReason(other.container)).toBeNull();
      await save(other.container);
      expect(listed.map((c) => c.body)).toEqual([
        expect.objectContaining({
          agentType: "codex",
          modelFamily: "gpt-6-luna",
        }),
      ]);
    } finally {
      cleanup(other);
    }
  });
});

describe("a Codex agent whose login no longer lists its model", () => {
  // The server refuses only a new model or engine, so the rest stays
  // editable.
  it("at office can still move", async () => {
    const calls = shim({ models: NO_PROVEN_LIST });
    const view = renderEdit({
      ...agentAt("office", "codex"),
      modelFamily: "gpt-5.5",
    });
    try {
      await settle();
      await pick(view.container, "chat");
      expect(saveButton(view.container).disabled).toBe(false);
      await save(view.container);
      expect(calls.map(route)).toEqual(["PUT :id/access"]);
      expect(calls[0].body).toEqual({ access: "chat" });
    } finally {
      cleanup(view);
    }
  });
});

describe("a Codex agent at Standard on a model that runs no stop below it", () => {
  // A list that was not read does not say that the login has no proven model.
  it("names the model when the list cannot be read", async () => {
    shim({ models: "fail" });
    const view = renderEdit({
      ...agentAt("standard", "codex"),
      modelFamily: "gpt-5.6-sol",
    });
    try {
      await settle();
      const reason = codexReason(view.container);
      expect(reason).toMatch(/5\.6.sol/i);
      expect(reason).not.toMatch(/luna|API key/i);
    } finally {
      cleanup(view);
    }
  });
});

function modelSelect(container: HTMLElement): HTMLSelectElement {
  const select = [...container.querySelectorAll("select")].find((s) =>
    [...s.options].some((o) => o.value === "gpt-5.6-sol"),
  );
  if (!select) throw new Error("no Codex model select");
  return select;
}

// The first template after Blank.
async function pickTemplate(container: HTMLElement) {
  const click = (selector: string, index: number) =>
    act(async () => {
      container.querySelectorAll<HTMLElement>(selector)[index].click();
    });
  await click("[data-profile-trigger]", 0);
  await click("[data-profile-option]", 1);
}

async function pickCodex(container: HTMLElement) {
  await pickEngine(container, "codex");
  await settle();
}
