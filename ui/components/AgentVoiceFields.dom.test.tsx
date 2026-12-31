// An agent's own voice in Looks (task 0aa92b5d): one pick, for the service that
// reads aloud for the viewer (Google for one on the browser's voices, because
// calls use it), "" for none, with a button that plays a sample with the
// viewer's own key. What the office does with a pick is
// server/test-support/routes-agents-voice.test.ts; who hears it is
// ui/voice-call/active-call.dom.test.tsx.
//
// DOM contract: select[data-agent-voice="<provider>"] and
// button[data-voice-sample="<provider>"], at most one of each.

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
const { DEFAULT_VOICE_NAMES, VOICE_NAMES } =
  await import("../../shared/voice.ts");

type AgentVoiceNames = import("../../shared/voice.ts").AgentVoiceNames;
type VoiceChoice = import("../../shared/voice.ts").VoiceChoice;
type VoiceName = import("../../shared/voice.ts").VoiceName;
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

function state(
  voiceNames?: AgentVoiceNames,
  me: Partial<UserRecord> = {},
  officeVoice?: VoiceChoice,
) {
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
    sessionContext: { ...sessionContext!, role: self.role, officeVoice },
  };
}

async function openLooks(
  voiceNames?: AgentVoiceNames,
  me: Partial<UserRecord> = {},
) {
  const element = (names = voiceNames, self = me, officeVoice?: VoiceChoice) =>
    onLanguage(
      "en",
      settingsAt({ kind: "agent", agentId: "a1", part: "looks" }),
      state(names, self, officeVoice),
    );
  const view = render(element());
  await settle();
  return {
    root: view.container,
    // The office tells the page the agent's voices now, or what the viewer and
    // the office picked.
    told: async (
      names: AgentVoiceNames,
      self?: Partial<UserRecord>,
      officeVoice?: VoiceChoice,
    ) => {
      view.rerender(element(names, self, officeVoice));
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
// Each pick on the page, by its service.
const picks = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLSelectElement>("select[data-agent-voice]")].map(
    (select) => [select.dataset.agentVoice, select.value],
  );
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

it("one pick, for the service that reads aloud for the viewer; its first choice names the voice the viewer hears from an agent without one", async () => {
  const every = Object.values(VOICE_NAMES).flat();
  // The agent has a name for each service, so the first choice is not in use.
  const own: AgentVoiceNames = { openai: "sage", google: "Puck" };
  const rows: [
    Partial<UserRecord>,
    VoiceChoice | undefined,
    VoiceProvider,
    VoiceName,
  ][] = [
    [{}, undefined, "google", DEFAULT_VOICE_NAMES.google],
    [
      { voiceOutput: "browser", voiceName: "Leda" },
      { voiceOutput: "openai", voiceName: "cedar" },
      "google",
      "Leda",
    ],
    [
      { voiceOutput: "google", voiceName: "Leda" },
      { voiceName: "Kore" },
      "google",
      "Leda",
    ],
    [{}, { voiceOutput: "openai", voiceName: "cedar" }, "openai", "cedar"],
    // A name of the other service does not count.
    [
      { voiceOutput: "google", voiceName: "cedar" },
      { voiceOutput: "openai", voiceName: "Kore" },
      "google",
      "Kore",
    ],
    [
      { voiceOutput: "openai", voiceName: "Leda" },
      undefined,
      "openai",
      DEFAULT_VOICE_NAMES.openai,
    ],
  ];
  const { root, told, unmount } = await openLooks(own);
  for (const [me, office, provider, heard] of rows) {
    await told(own, me, office);
    expect({ me, office, picks: picks(root) }).toEqual({
      me,
      office,
      picks: [[provider, own[provider]]],
    });
    const select = picker(root, provider);
    const first = select.options[0].textContent;
    expect({
      me,
      office,
      heard: every.filter((name) => first.includes(name)),
      choices: [...select.options].map((option) => option.value),
    }).toEqual({
      me,
      office,
      heard: [heard],
      // The voice that the viewer hears too: an agent can keep it for all.
      choices: ["", ...VOICE_NAMES[provider]],
    });
    // The part's title is its name for a screen reader.
    const title = document.getElementById(
      select.getAttribute("aria-labelledby") ?? "",
    );
    expect(title?.tagName).toBe("LEGEND");
  }
  unmount();
});

it("a pick marks Looks until it is taken back, and a save sends only the service on the page, not the agent's name for the other one", async () => {
  // The names in another order than the page's own.
  const { root, unmount } = await openLooks(
    { openai: "cedar", google: "Puck" },
    { voiceOutput: "openai" },
  );
  expect(looksDirty(root)).toBe(false);
  await pick(root, "openai", "sage");
  expect(looksDirty(root)).toBe(true);
  await pick(root, "openai", "cedar");
  expect(looksDirty(root)).toBe(false);
  await pick(root, "openai", "");
  expect(picks(root)).toEqual([["openai", ""]]);
  expect(looksDirty(root)).toBe(true);
  await press(saveButton(root));
  expect(writes.map((w) => w.body)).toEqual([{ voiceNames: { openai: null } }]);
  expect(looksDirty(root)).toBe(false);
  unmount();
});

// The form was open when another member picked: this save did not see it.
it("a save leaves alone the provider that another member picked meanwhile, and the next save starts from this one", async () => {
  const { root, told, unmount } = await openLooks();
  expect(picks(root)).toEqual([["google", ""]]);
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
      { ...state(undefined, { voiceOutput: "openai" }), agents: [] },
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
  const { root, told, unmount } = await openLooks(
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
  // The viewer moves to OpenAI on another device, and has no name of it.
  await told({ google: "Puck" }, { voiceOutput: "openai", voiceName: "Leda" });
  expect(asked()).toEqual([3, "google", "Leda", true]);
  expect(sampleButton(root, "google")).toBeNull();
  await press(sampleButton(root, "openai"));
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
    ["write", 1],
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
    }).toEqual({ voice, picks: 1, samples: shown });
    unmount();
  }
});
