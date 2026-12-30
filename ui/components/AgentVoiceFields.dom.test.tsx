// An agent's own voice in Looks (task 0aa92b5d): one pick for Google and one
// for OpenAI, "" for none, each with a button that plays a sample with the
// viewer's own key. What the office does with a pick is
// server/test-support/routes-agents-voice.test.ts; who hears it is
// ui/voice-call/active-call.dom.test.tsx.
//
// DOM contract: select[data-agent-voice="<provider>"] and
// button[data-voice-sample="<provider>"].

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();
const { act, fireEvent, render } = await import("@testing-library/react");
const { EditAgentDialog } = await import("./EditAgentDialog.tsx");
const { claudeAgent, room } =
  await import("../test-support/claude-limits-fixture.tsx");
const { onLanguage, selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { partRow, saveButton, settingsAt } =
  await import("../test-support/settings-item.tsx");
const { setApiShim } = await import("../api.ts");
const { DEFAULT_VOICE_NAMES } = await import("../../shared/voice.ts");

type AgentVoiceNames = import("../../shared/voice.ts").AgentVoiceNames;
type VoiceProvider = import("../../shared/voice.ts").VoiceProvider;
type UserRecord = import("../../shared/types.ts").UserRecord;

let writes: { method: string; path: string; body: unknown }[] = [];
// voice.speak: what was asked, and whether the page still wants it.
let samples: { provider: unknown; voice: unknown; signal: AbortSignal }[] = [];
// How the office answers a sample; null: not yet, so the sample goes on.
let refusal: Response | null = null;

beforeEach(() => {
  writes = [];
  samples = [];
  refusal = null;
  setApiShim(async (method, path, body) => {
    if (path === "/api/validate/cwd") return { ok: true };
    if (path.startsWith("/api/memory"))
      return { text: "", version: "v1", size: 0, cap: 5000 };
    if (path.includes("/sessions"))
      return { sessions: [], currentSessionId: null };
    if (path.startsWith("/api/backends/")) return { models: [] };
    if (method === "GET" || path === "/api/agents/system-prompt-preview")
      return {};
    writes.push({ method, path, body });
    return path === "/api/agents" ? { agent: { id: "new" } } : {};
  });
  stubGlobal(
    "AudioContext",
    class {
      state = "running";
      currentTime = 0;
      onstatechange = null;
      resume = async () => {};
      close = async () => {};
    },
  );
  stubGlobal("fetch", (input: unknown, init?: RequestInit) => {
    if (!String(input).includes("/api/voice/speak"))
      return Promise.resolve(Response.json({}));
    const { provider, voice } = JSON.parse(String(init?.body)) as Record<
      string,
      unknown
    >;
    const signal = init!.signal!;
    samples.push({ provider, voice, signal });
    if (refusal) return Promise.resolve(refusal);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    );
  });
});
afterEach(() => setApiShim(null));

const settle = () =>
  act(async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  });

function state(voiceNames?: AgentVoiceNames, me: Partial<UserRecord> = {}) {
  const self = { ...selfUserRecord("en"), ...me };
  const { sessionContext } = stateWithSelfUser("en");
  return {
    rooms: [room],
    agents: [
      {
        ...claudeAgent("opus", "default", []),
        userId: self.id,
        ...(voiceNames ? { voiceNames } : {}),
      },
    ],
    users: new Map([[self.name.toLowerCase(), self]]),
    hasReceivedInitialState: true,
    sessionContext: { ...sessionContext!, role: self.role },
  };
}

async function openLooks(
  voiceNames?: AgentVoiceNames,
  me: Partial<UserRecord> = {},
) {
  const element = (names?: AgentVoiceNames) =>
    onLanguage(
      "en",
      settingsAt({ kind: "agent", agentId: "a1", part: "looks" }),
      state(names, me),
    );
  const view = render(element(voiceNames));
  await settle();
  return {
    root: view.container,
    // The office tells the page the agent's voices now.
    told: async (names: AgentVoiceNames) => {
      view.rerender(element(names));
      await settle();
    },
    unmount: () => view.unmount(),
  };
}

function picker(root: HTMLElement, provider: VoiceProvider) {
  const select = root.querySelector<HTMLSelectElement>(
    `select[data-agent-voice="${provider}"]`,
  );
  if (!select) throw new Error(`no ${provider} pick`);
  return select;
}
const picks = (root: HTMLElement) => [
  picker(root, "google").value,
  picker(root, "openai").value,
];
async function pick(root: HTMLElement, provider: VoiceProvider, value: string) {
  fireEvent.change(picker(root, provider), { target: { value } });
  await settle();
}
const sampleButton = (root: HTMLElement, provider: VoiceProvider) =>
  root.querySelector<HTMLButtonElement>(
    `button[data-voice-sample="${provider}"]`,
  );
async function press(button: HTMLElement | null) {
  if (!button) throw new Error("nothing to press");
  fireEvent.click(button);
  await settle();
}
const looksDirty = (root: HTMLElement) =>
  partRow(root, "looks")!.hasAttribute("data-settings-part-dirty");

it("shows the agent's own names; a pick marks Looks until it is taken back, and a save sends only what changed", async () => {
  // The names in another order than the page's own.
  const { root, unmount } = await openLooks({
    openai: "cedar",
    google: "Puck",
  });
  expect(picks(root)).toEqual(["Puck", "cedar"]);
  expect(looksDirty(root)).toBe(false);
  await pick(root, "google", "Leda");
  expect(looksDirty(root)).toBe(true);
  await pick(root, "google", "Puck");
  expect(looksDirty(root)).toBe(false);
  await pick(root, "openai", "");
  expect(picks(root)).toEqual(["Puck", ""]);
  expect(looksDirty(root)).toBe(true);
  await press(saveButton(root));
  expect(writes.map((w) => w.body)).toEqual([{ voiceNames: { openai: null } }]);
  expect(looksDirty(root)).toBe(false);
  unmount();
});

// The form was open when another member picked: this save did not see it.
it("a save leaves alone the provider that another member picked meanwhile, and the next save starts from this one", async () => {
  const { root, told, unmount } = await openLooks();
  expect(picks(root)).toEqual(["", ""]);
  await told({ openai: "cedar" });
  await pick(root, "google", "Puck");
  await press(saveButton(root));
  await told({ google: "Puck", openai: "cedar" });
  await pick(root, "google", "");
  await press(saveButton(root));
  expect(writes.map((w) => w.body)).toEqual([
    { voiceNames: { google: "Puck" } },
    { voiceNames: { google: null } },
  ]);
  unmount();
});

it("a new agent gets its voice with the edit after the spawn", async () => {
  const view = render(
    onLanguage(
      "en",
      <EditAgentDialog
        onClose={() => {}}
        deskIndex={0}
        roomId={room.id}
        defaultCwd="~"
        spawnAgentType="claude"
      />,
      { ...state(), agents: [] },
    ),
  );
  await settle();
  await pick(view.container, "openai", "cedar");
  await press([...view.container.querySelectorAll("button")].at(-1)!);
  // An owner's new agent is privileged, which is a write of its own.
  const edits = writes.filter((w) => !w.path.endsWith("/access"));
  expect(edits.map((w) => [w.method, w.path])).toEqual([
    ["POST", "/api/agents"],
    ["PATCH", "/api/agents/new"],
  ]);
  expect(edits[0].body).not.toHaveProperty("voiceNames");
  expect(edits[1].body).toEqual({ voiceNames: { openai: "cedar" } });
  view.unmount();
});

it("a sample plays the pick, saved or not, or else the voice this viewer hears; a new pick or a second press ends it", async () => {
  const { root, unmount } = await openLooks(
    { google: "Puck" },
    { voiceOutput: "browser", voiceName: "Leda" },
  );
  const asked = () => {
    const last = samples.at(-1);
    return [samples.length, last?.provider, last?.voice, last?.signal.aborted];
  };
  await press(sampleButton(root, "google"));
  expect(asked()).toEqual([1, "google", "Puck", false]);
  await pick(root, "google", "Zephyr");
  expect(asked()).toEqual([1, "google", "Puck", true]);
  await press(sampleButton(root, "google"));
  expect(asked()).toEqual([2, "google", "Zephyr", false]);
  await press(sampleButton(root, "google"));
  expect(asked()).toEqual([2, "google", "Zephyr", true]);
  await pick(root, "google", "");
  await press(sampleButton(root, "google"));
  expect(asked()).toEqual([3, "google", "Leda", false]);
  // The viewer has no OpenAI name. One sample plays at a time.
  await press(sampleButton(root, "openai"));
  expect(samples[2].signal.aborted).toBe(true);
  expect(asked()).toEqual([4, "openai", DEFAULT_VOICE_NAMES.openai, false]);
  expect(writes).toEqual([]);
  unmount();
});

// In the chat this line offers the browser's voices, which changes the
// member's own setting.
it("a sample that fails says so, and offers no change of the viewer's own setting", async () => {
  refusal = Response.json(
    { error: { code: "voice_key_missing", message: "x" } },
    { status: 409 },
  );
  const { root, unmount } = await openLooks();
  await press(sampleButton(root, "google"));
  expect(samples.length).toBe(1);
  expect(root.querySelectorAll('[role="alert"]').length).toBe(1);
  expect(root.querySelectorAll("[data-voice-action]").length).toBe(0);
  unmount();
});

it("a viewer whose pack does not give voice at write can pick a voice, and gets no sample that the office would refuse", async () => {
  for (const [voice, shown] of [
    ["write", 2],
    ["read", 0],
    [undefined, 0],
  ] as const) {
    const { root, unmount } = await openLooks(undefined, {
      role: "member",
      pack: {
        areas: { agents: "write", ...(voice ? { voice } : {}) },
        agentCeiling: "office",
      },
    });
    expect({
      voice,
      picks: root.querySelectorAll("select[data-agent-voice]").length,
      samples: root.querySelectorAll("button[data-voice-sample]").length,
    }).toEqual({ voice, picks: 2, samples: shown });
    unmount();
  }
});
