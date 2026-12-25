// The composer mic on each recorded engine (task 29f0c0b1), through LogView:
// the clip and the key check go to the engine the member picked, the error
// line names the engine that failed, and a member who picks another engine
// gets a kept clip through Retry. What the recorder does on any engine is
// LogView.openai-voice.dom.test.tsx.
import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const {
  CountingRecognition,
  FakeRecorder,
  bytesOf,
  draftOf,
  failure,
  heldStatus,
  installBrowser,
  keysFor,
  micButton,
  ok,
  page,
  pickMic,
  setUpOpenAIVoice,
  settle,
  status,
  voice,
} = await import("../test-support/openai-voice-fixture.tsx");

type VoiceProvider = import("../../shared/voice.ts").VoiceProvider;
type View = ReturnType<typeof render>;

setUpOpenAIVoice();

const ENGINES = ["google", "openai"] as const;
const other = (engine: VoiceProvider): VoiceProvider =>
  engine === "google" ? "openai" : "google";
// The names as each company writes them.
const BRAND = { google: "Google", openai: "OpenAI" };
const KEY = {
  google: "GEMINI_VOICE_API_KEY",
  openai: "OPENAI_VOICE_API_KEY",
};

const outage = failure(502, "voice_provider_failed", { status: 503 });
const quota = failure(502, "voice_provider_failed", {
  status: 429,
  quotaReached: true,
});
const refusedClip = failure(502, "voice_provider_rejected", { status: 400 });
const refusedKey = failure(502, "voice_provider_failed", {
  status: 403,
  keyRejected: true,
});

async function clickMic(view: View) {
  fireEvent.click(micButton(view.container)!);
  await settle();
}
// One recording from start to its answer.
async function dictate(view: View, reply: () => Promise<Response>) {
  voice.replies.push(reply);
  await clickMic(view);
  expect(FakeRecorder.instances.at(-1)?.state).toBe("recording");
  await clickMic(view);
}
const retryOf = (view: View) =>
  view.queryByRole("alert")?.querySelector('[data-voice-action="retry"]') ??
  null;
async function retry(view: View, reply: () => Promise<Response>) {
  voice.replies.push(reply);
  fireEvent.click(retryOf(view)!);
  await settle();
}
// The error line's own words, without its links and buttons.
function lineOf(view: View): string {
  const line = view.queryByRole("alert")?.querySelector("span");
  return line?.textContent.trim() ?? "(no line)";
}
const brandsIn = (text: string) =>
  ENGINES.filter((engine) => text.includes(BRAND[engine]));

// Firefox: no recognizer. Only the picked engine has a key, so a check or an
// upload that takes the other one shows.
it("records for the engine the member picked, and checks that engine's key", async () => {
  installBrowser({ speechRecognition: false });
  for (const engine of ENGINES) {
    voice.uploads = [];
    const view = render(page(engine, "first"));
    voice.statusReplies.push(status(keysFor(engine)));
    await dictate(view, ok("Put a comma here."));
    expect({ engine, sent: voice.uploads.map((u) => u.provider) }).toEqual({
      engine,
      sent: [engine],
    });
    // Both write the marks themselves, so a mark's name stays a word.
    expect(draftOf(view.container)).toBe("first Put a comma here.");

    voice.statusReplies.push(status(keysFor(other(engine))));
    await clickMic(view);
    const alert = view.getByRole("alert");
    expect({ engine, keys: dataChips(alert) }).toEqual({
      engine,
      keys: [KEY[engine]],
    });
    expect(brandsIn(lineOf(view))).toEqual([engine]);
    expect(FakeRecorder.instances.at(-1)!.state).toBe("inactive");
    expect(voice.uploads).toHaveLength(1);
    view.unmount();
  }
});

it("a refused key names the engine that refused it, also when Retry went to another one", async () => {
  installBrowser({ speechRecognition: false });
  const view = render(page("google"));
  await dictate(view, refusedKey);
  expect(brandsIn(lineOf(view))).toEqual(["google"]);
  await pickMic("openai");
  await retry(view, refusedKey);
  expect(brandsIn(lineOf(view))).toEqual(["openai"]);
  view.unmount();
});

// Google's prepaid credit runs out, which no Retry on Google fixes soon. The
// member has another way: pick the other engine, then Retry.
it("a used-up Google key has its own line, and the kept clip goes to the engine picked next", async () => {
  installBrowser({ speechRecognition: false });
  const view = render(page("google"));
  await dictate(view, outage);
  const outageLine = lineOf(view);
  await retry(view, quota);
  const line = lineOf(view);
  expect(brandsIn(line)).toEqual(["google"]);
  expect(line).not.toBe(outageLine);

  await pickMic("openai");
  // The line still tells what happened, not where Retry goes.
  expect(lineOf(view)).toBe(line);
  await retry(view, ok("kept words"));
  expect(voice.uploads.map((u) => u.provider)).toEqual([
    "google",
    "google",
    "openai",
  ]);
  expect(await bytesOf(voice.uploads[2].audio)).toEqual(
    await bytesOf(voice.uploads[0].audio),
  );
  expect(draftOf(view.container)).toBe("kept words");
  expect(view.queryByRole("alert") === null).toBe(true);
  view.unmount();
});

// The other engine may take a clip that one refused. The size limit is ours,
// so no engine takes a clip over it.
it("Retry for a refused clip shows only while another engine is picked, and never for one too large", async () => {
  installBrowser({ speechRecognition: false });
  for (const [kind, reply, helps] of [
    ["refused", refusedClip, true],
    ["too large", failure(413, "audio_too_large"), false],
  ] as const) {
    voice.uploads = [];
    const view = render(page("google"));
    await dictate(view, reply);
    const shown: boolean[] = [retryOf(view) !== null];
    for (const pick of ["openai", "google", "openai"] as const) {
      await pickMic(pick);
      shown.push(retryOf(view) !== null);
    }
    // First on Google, then after each pick.
    expect({ kind, shown }).toEqual({
      kind,
      shown: [false, helps, false, helps],
    });
    if (helps) {
      await retry(view, refusedClip);
      // OpenAI refused it too: the line is about OpenAI, with no Retry there.
      expect(voice.uploads.map((u) => u.provider)).toEqual([
        "google",
        "openai",
      ]);
      expect(brandsIn(lineOf(view))).toEqual(["openai"]);
      expect(retryOf(view) === null).toBe(true);
    }
    view.unmount();
  }
});

it("a pick while a clip is on its way changes neither where it went nor whom the line names", async () => {
  installBrowser({ speechRecognition: false });
  const view = render(page("google"));
  let answer: (r: Response) => void = () => {};
  await dictate(view, () => new Promise((resolve) => (answer = resolve)));
  expect(voice.uploads.map((u) => u.provider)).toEqual(["google"]);
  await pickMic("openai");
  const refusal = await refusedClip();
  await act(async () => answer(refusal));
  await settle();
  expect(brandsIn(lineOf(view))).toEqual(["google"]);
  // OpenAI has not seen the clip yet.
  expect(retryOf(view) !== null).toBe(true);
  expect(voice.uploads).toHaveLength(1);
  view.unmount();
});

// The clip goes where the page says at the stop. The browser's recognizer
// takes no clip, so there the engine of the press keeps it, and the recording
// ends at the pick: the button now stands for the recognizer.
it("a pick during the recording sends the clip to that engine, and one of the browser to the engine of the press", async () => {
  installBrowser({ speechRecognition: true });
  for (const [press, pick, sent] of [
    ["google", "openai", "openai"],
    ["google", "browser", "google"],
    ["openai", "browser", "openai"],
  ] as const) {
    voice.uploads = [];
    const recognizers = CountingRecognition.constructed;
    const view = render(page(press));
    await clickMic(view);
    expect(FakeRecorder.instances.at(-1)!.state).toBe("recording");
    voice.replies.push(ok("spoken"));
    await pickMic(pick);
    await settle();
    expect([press, pick, FakeRecorder.instances.at(-1)!.state]).toEqual([
      press,
      pick,
      pick === "browser" ? "inactive" : "recording",
    ]);
    // Ctrl+Space's release stops whatever runs.
    fireEvent.keyUp(window, { code: "Space", key: " " });
    await settle();
    expect({ press, pick, sent: voice.uploads.map((u) => u.provider) }).toEqual(
      { press, pick, sent: [sent] },
    );
    expect(draftOf(view.container)).toBe("spoken");
    expect(CountingRecognition.constructed).toBe(recognizers);
    view.unmount();
  }
});

// The answer names the keys of both engines. It ends the recording for the
// key of the press only.
it("the key check stays about the engine of the press when the member picks another before its answer", async () => {
  installBrowser({ speechRecognition: false });
  for (const [usable, state] of [
    ["google", "recording"],
    ["openai", "inactive"],
  ] as const) {
    const view = render(page("google"));
    const check = heldStatus(keysFor(usable));
    voice.statusReplies.push(check.reply);
    await clickMic(view);
    expect(FakeRecorder.instances.at(-1)!.state).toBe("recording");
    await pickMic("openai");
    check.release();
    await settle();
    expect({
      usable,
      state: FakeRecorder.instances.at(-1)!.state,
      keys: [...view.queryAllByRole("alert")].flatMap((el) => dataChips(el)),
    }).toEqual({
      usable,
      state,
      keys: state === "recording" ? [] : [KEY.google],
    });
    view.unmount();
  }
});
