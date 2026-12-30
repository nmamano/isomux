// Which engine and voice a member gets (task d1333d7b): their own pick, else
// the office default that a key can run for them, else the browser. Who sets
// the default, and how it reaches a page, is
// server/test-support/routes-office-voice.test.ts.

import { describe, expect, it } from "bun:test";
import {
  agentVoiceNamesOf,
  changedAgentVoices,
  DEFAULT_VOICE_NAMES,
  officeVoiceFor,
  resolveVoice,
  voiceNameFor,
  type AgentVoiceChange,
  type AgentVoiceNames,
  type VoiceChoice,
  type VoiceInput,
  type VoiceName,
  type VoiceOutput,
} from "./voice.ts";

const GOOGLE = DEFAULT_VOICE_NAMES.google;
const MARIN = DEFAULT_VOICE_NAMES.openai;

describe("resolveVoice", () => {
  it("takes each engine from the member's own pick, then the office, then the browser", () => {
    const office: VoiceChoice = { voiceInput: "google", voiceOutput: "openai" };
    type Engines = [VoiceInput, VoiceOutput];
    const rows: [VoiceChoice, VoiceChoice | undefined, Engines][] = [
      [{}, undefined, ["browser", "browser"]],
      [{}, {}, ["browser", "browser"]],
      [{}, office, ["google", "openai"]],
      // A pick of the browser is a pick.
      [{ voiceInput: "browser" }, office, ["browser", "openai"]],
      [{ voiceOutput: "browser" }, office, ["google", "browser"]],
      [{ voiceInput: "openai" }, office, ["openai", "openai"]],
      [{ voiceOutput: "google" }, undefined, ["browser", "google"]],
    ];
    for (const [own, from, engines] of rows) {
      const r = resolveVoice(own, from);
      expect({ own, from, engines: [r.voiceInput, r.voiceOutput] }).toEqual({
        own,
        from,
        engines,
      });
    }
  });

  // One name is stored, of either engine, so the first name of the engine in
  // use counts, and not the first name.
  it("names the voice that is heard: the first of the member's and the office's that the engine has", () => {
    const rows: [VoiceChoice, VoiceChoice | undefined, VoiceName][] = [
      // The member's old Google voice does not hide the office's OpenAI one.
      [
        { voiceName: "Puck" },
        { voiceOutput: "openai", voiceName: "cedar" },
        "cedar",
      ],
      [
        { voiceName: "ash" },
        { voiceOutput: "openai", voiceName: "cedar" },
        "ash",
      ],
      [{ voiceName: "Puck" }, { voiceOutput: "openai" }, MARIN],
      [{}, { voiceOutput: "openai", voiceName: "Puck" }, MARIN],
      // The member picked the engine and no voice.
      [{ voiceOutput: "google" }, { voiceName: "Leda" }, "Leda"],
      [{ voiceOutput: "google", voiceName: "marin" }, undefined, GOOGLE],
      // On the browser no engine speaks: the name that is kept for later.
      [{ voiceName: "marin" }, { voiceName: "Leda" }, "marin"],
      [{}, { voiceName: "cedar" }, "cedar"],
      [{}, undefined, GOOGLE],
    ];
    for (const [own, office, voiceName] of rows)
      expect({
        own,
        office,
        voiceName: resolveVoice(own, office).voiceName,
      }).toEqual({ own, office, voiceName });
  });
});

// A call is on Google whatever reads aloud. The names come in the order agent,
// member, office (task 0aa92b5d).
it("voiceNameFor takes the first name that the provider has", () => {
  expect([
    voiceNameFor("google", "marin", "Puck"),
    voiceNameFor("google", "Leda", "Puck"),
    voiceNameFor("google", undefined, "cedar"),
    voiceNameFor("openai", "Leda", "cedar"),
    voiceNameFor("google", "Zephyr", "Leda", "Puck"),
    voiceNameFor("google", undefined, "marin", "Puck"),
    voiceNameFor("google", undefined, "marin", "cedar"),
  ]).toEqual(["Puck", "Leda", GOOGLE, "cedar", "Zephyr", "Puck", GOOGLE]);
});

it("officeVoiceFor leaves out an engine with no usable key and the browser, and keeps the voice", () => {
  const office: VoiceChoice = {
    voiceInput: "google",
    voiceOutput: "openai",
    voiceName: "Puck",
  };
  const at = (google: boolean, openai: boolean) =>
    officeVoiceFor(office, { google, openai });
  expect([
    at(true, true),
    at(true, false),
    at(false, true),
    at(false, false),
  ]).toStrictEqual([
    office,
    { voiceInput: "google", voiceName: "Puck" },
    { voiceOutput: "openai", voiceName: "Puck" },
    { voiceName: "Puck" },
  ]);
  expect(
    officeVoiceFor(
      { voiceInput: "browser", voiceOutput: "browser" },
      { google: true, openai: true },
    ),
  ).toStrictEqual({});
});

// An agent's own voice (task 0aa92b5d): a name for each provider.
it("agentVoiceNamesOf keeps a provider's own names of what is stored, and nothing else", () => {
  const rows: [unknown, AgentVoiceNames][] = [
    [
      { google: "Puck", openai: "cedar" },
      { google: "Puck", openai: "cedar" },
    ],
    // A name that the provider dropped, and one of the other provider.
    [{ google: "Robot", openai: "cedar" }, { openai: "cedar" }],
    [{ google: "marin", openai: "Puck" }, {}],
    [{ google: null, acme: "Puck" }, {}],
    [undefined, {}],
    [null, {}],
    ["Puck", {}],
  ];
  for (const [stored, names] of rows)
    expect({ stored, names: agentVoiceNamesOf(stored) }).toStrictEqual({
      stored,
      names,
    });
});

it("changedAgentVoices sets, clears and keeps each provider on its own, and leaves its input as it was", () => {
  const both: AgentVoiceNames = { google: "Puck", openai: "cedar" };
  const rows: [
    AgentVoiceNames | undefined,
    AgentVoiceChange,
    AgentVoiceNames,
  ][] = [
    [undefined, { google: "Leda" }, { google: "Leda" }],
    [{ google: "Puck" }, { openai: "cedar" }, both],
    [both, { google: "Leda" }, { google: "Leda", openai: "cedar" }],
    [both, { google: null }, { openai: "cedar" }],
    [both, { google: null, openai: null }, {}],
    [both, {}, both],
    [undefined, { openai: null }, {}],
  ];
  for (const [before, change, after] of rows)
    expect({
      before,
      change,
      after: changedAgentVoices(before, change),
    }).toStrictEqual({ before, change, after });
  expect(both).toStrictEqual({ google: "Puck", openai: "cedar" });
});
