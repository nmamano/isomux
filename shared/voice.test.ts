// Which engine and voice a member gets (task d1333d7b): their own pick, else
// the office default that a key can run for them, else the browser. Who sets
// the default, and how it reaches a page, is
// server/test-support/routes-office-voice.test.ts.

import { describe, expect, it } from "bun:test";
import {
  DEFAULT_VOICE_NAMES,
  officeVoiceFor,
  resolveVoice,
  voiceNameFor,
  type VoiceChoice,
  type VoiceInput,
  type VoiceName,
  type VoiceOutput,
} from "./voice.ts";

const KORE = DEFAULT_VOICE_NAMES.google;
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
      [{ voiceOutput: "google", voiceName: "marin" }, undefined, KORE],
      // On the browser no engine speaks: the name that is kept for later.
      [{ voiceName: "marin" }, { voiceName: "Leda" }, "marin"],
      [{}, { voiceName: "cedar" }, "cedar"],
      [{}, undefined, KORE],
    ];
    for (const [own, office, voiceName] of rows)
      expect({
        own,
        office,
        voiceName: resolveVoice(own, office).voiceName,
      }).toEqual({ own, office, voiceName });
  });
});

// A call is on Google whatever reads aloud.
it("voiceNameFor skips a name the provider does not have", () => {
  expect([
    voiceNameFor("google", "marin", "Puck"),
    voiceNameFor("google", "Leda", "Puck"),
    voiceNameFor("google", undefined, "cedar"),
    voiceNameFor("openai", "Leda", "cedar"),
  ]).toEqual(["Puck", "Leda", KORE, "cedar"]);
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
