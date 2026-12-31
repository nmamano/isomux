// A call in the page on a phone. When the screen of an iPhone locks (task
// daf8a779): the page's events, the microphone, and the press on Continue; what
// the call makes of them is call-away.test.ts. And what our phone app knows of
// the call (task 49e075ad).

import { afterAll, afterEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { ANDROID_ISOMUX_APP, IOS_UA } from "../test-support/ios-browsers.ts";

setUpDomTestFile();

const {
  AGENT_NAME,
  answer,
  bar,
  barButton,
  call,
  callButton,
  click,
  link,
  openChat,
  pass,
  peer,
  say,
  setUpCalls,
  told,
  world,
} = await import("../test-support/call-fixture.tsx");
const { AUTO_BACK_MS, SILENCE_ENDS_MS } = await import("./call.ts");
const { openAppChannel } = await import("../app-channel.ts");
const { appShell } = await import("../test-support/app-shell.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { act, fireEvent, renderHook } = await import("@testing-library/react");
const { useStreamedSpeech } = await import("../hooks/useStreamedSpeech.ts");

setUpCalls();

// Kept: the harness closes the window before this file's afterAll runs.
const doc = document;
let hidden = false;
Object.defineProperty(doc, "hidden", {
  configurable: true,
  get: () => hidden,
});
Object.defineProperty(doc, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});
afterAll(() => {
  const own = doc as { hidden?: boolean; visibilityState?: string };
  delete own.hidden;
  delete own.visibilityState;
});

function look(at: "away" | "here"): void {
  hidden = at === "away";
  fireEvent(doc, new Event("visibilitychange"));
}

function onDevice(device: {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}): void {
  for (const [name, value] of Object.entries(device))
    Object.defineProperty(navigator, name, { configurable: true, value });
}
const iphone = (userAgent: string) => ({
  userAgent,
  platform: "iPhone",
  maxTouchPoints: 5,
});

// navigator.audioSession, which only WebKit has. changes: each new type, with
// how often the page had asked for sound and for the microphone before it.
function audioSession() {
  let type = "auto";
  const changes: { type: string; sounds: number; micAsked: number }[] = [];
  const session = {
    get type() {
      return type;
    },
    set type(next: string) {
      type = next;
      const { audio, micAsked } = world;
      changes.push({ type, sounds: audio.length, micAsked });
    },
  };
  Object.defineProperty(navigator, "audioSession", {
    configurable: true,
    value: session,
  });
  return { session, changes };
}
afterEach(() => {
  hidden = false;
  delete window.isomuxApp;
  for (const name of [
    "userAgent",
    "platform",
    "maxTouchPoints",
    "audioSession",
  ])
    delete (navigator as unknown as Record<string, unknown>)[name];
});

// Not on other devices: a call goes on there in a tab that is out of sight.
it("an iPhone's call sends no sound while the page is out of sight, and goes on by itself after it", async () => {
  const { container } = await openChat();
  await call(container);
  look("away");
  await pass(1_000);
  expect(peer().outgoing!.enabled).toBe(true);
  look("here");
  await click(barButton(container, "hang-up"));

  onDevice(iphone(IOS_UA.safari));
  const { changes } = audioSession();
  await call(container);
  const old = peer();
  look("away");
  expect(old.outgoing!.enabled).toBe(false);
  await pass(20_000);
  expect(peer()).toBe(old);
  look("here");
  await pass(3_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(peer()).not.toBe(old);
  expect(peer().outgoing!.enabled).toBe(true);
  expect(old.outgoing!.stopped).toBe(true);
  await say("Buy milk");
  expect(world.sent).toMatchObject([{ text: "Buy milk", call: true }]);
  expect(changes).toEqual([]);
});

// The app declares background audio, which a browser does not.
it.each([
  ["iPhone", iphone(IOS_UA.isomuxApp)],
  [
    "iPad",
    {
      userAgent: IOS_UA.ipadIsomuxApp,
      platform: "MacIntel",
      maxTouchPoints: 5,
    },
  ],
  // No audio session there.
  [
    "Android",
    {
      userAgent: ANDROID_ISOMUX_APP,
      platform: "Linux armv8l",
      maxTouchPoints: 5,
    },
  ],
])(
  "in our phone app a call goes on while the page is out of sight: %s",
  async (_, device) => {
    onDevice(device);
    const { container } = await openChat();
    await call(container);
    const connection = peer();
    look("away");
    await pass(20_000);
    expect(connection.outgoing!.enabled).toBe(true);
    await say("What is left?");
    expect(world.sent).toMatchObject([{ text: "What is left?", call: true }]);
    await answer(world.sent[0].clientMessageId, "Two eggs.");
    expect(told()).toEqual(["Two eggs."]);
    look("here");
    await pass(3_000);
    expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
    expect(peer()).toBe(connection);
  },
);

it("a connection that drops out of sight comes back with the same microphone, and one request at a time", async () => {
  onDevice(iphone(IOS_UA.isomuxApp));
  const { container } = await openChat();
  await call(container);
  const [microphone] = world.tracks;
  const { answer: works } = world;
  // A Wi-Fi with no internet: nothing fails, and nothing comes.
  world.answer = () => new Promise(() => {});
  look("away");
  await link("failed");
  await pass(30_000, 1_000);
  expect(world.offers.length).toBeGreaterThan(3);
  expect(world.offersOpen).toBeLessThanOrEqual(1);
  const open = () =>
    world.peers.filter(({ connectionState }) => connectionState !== "closed");
  expect(open()).toHaveLength(1);
  // The office answers, and the way to Google does not open.
  world.answer = () => Response.json({ answerSdp: "v=0" });
  await pass(20_000, 1_000);
  expect(open()).toHaveLength(1);

  world.answer = works;
  await pass(10_000, 1_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(peer().outgoing!.enabled).toBe(true);
  expect([world.micAsked, microphone.stopped]).toEqual([1, false]);
});

// A session with that track would hear nothing, and the quiet would end the
// call.
it("a microphone that the phone ends while the connection is gone waits until the page is in sight", async () => {
  onDevice(iphone(IOS_UA.isomuxApp));
  const { container } = await openChat();
  await call(container);
  const { answer: works } = world;
  world.answer = () => new Response(null, { status: 502 });
  look("away");
  await link("failed");
  await pass(2_000);
  expect(world.offers).toHaveLength(2);
  world.tracks[0].readyState = "ended";
  world.answer = works;
  await pass(SILENCE_ENDS_MS + 10_000, 1_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("reconnecting");
  expect(world.micAsked).toBe(1);
  look("here");
  await pass(5_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(world.micAsked).toBe(2);
  expect(peer().outgoing!.readyState).toBe("live");
});

// WebKit stops the sound of a page that goes out of sight, except in a session
// of this type.
it("in our iPhone app the call has the audio session from before its first sound to its end, however it ends", async () => {
  onDevice(iphone(IOS_UA.isomuxApp));
  const { session, changes } = audioSession();
  const { container } = await openChat();
  const starts = async () => {
    changes.length = 0;
    const [sounds, micAsked] = [world.audio.length, world.micAsked];
    await click(callButton(container));
    expect(world.micAsked).toBe(micAsked + 1);
    expect(changes[0]).toEqual({ type: "play-and-record", sounds, micAsked });
  };

  await starts();
  look("away");
  await pass(1_000);
  look("here");
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(session.type).toBe("play-and-record");
  await click(barButton(container, "hang-up"));
  expect(session.type).toBe("auto");

  world.micError = "NotAllowedError";
  await starts();
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("ended");
  expect(session.type).toBe("auto");

  world.micError = null;
  world.answer = () => new Response(null, { status: 500 });
  await starts();
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("ended");
  expect(session.type).toBe("auto");
});

// Read aloud has a session type of its own (useStreamedSpeech), in which the
// page gets no microphone.
it("a message that is read aloud before or in the call does not take the audio session from it", async () => {
  onDevice(iphone(IOS_UA.isomuxApp));
  const { session, changes } = audioSession();
  const { container } = await openChat();
  const { result } = renderHook(() => useStreamedSpeech());
  const read = () =>
    act(async () => result.current.speak("Hello.", "google", "Puck"));
  await read();
  expect(session.type).toBe("playback");
  await call(container);
  expect(session.type).toBe("play-and-record");
  changes.length = 0;
  await read();
  expect(result.current.speaking).toBe(true);
  await pass(5_000);
  expect(result.current.speaking).toBe(false);
  expect(changes.filter(({ type }) => type !== "play-and-record")).toEqual([]);
  expect(session.type).toBe("play-and-record");
  await click(barButton(container, "hang-up"));
  expect(session.type).toBe("auto");
});

it("a call that was away for long waits with its microphone off, and Continue takes sound and microphone inside the press", async () => {
  onDevice(iphone(IOS_UA.safari));
  const { container } = await openChat();
  const stops = async () => {
    await call(container);
    look("away");
    jest.setSystemTime(Date.now() + AUTO_BACK_MS);
    look("here");
    await pass(200);
    expect(bar(container)?.getAttribute("data-call-bar")).toBe("stopped");
    expect(bar(container)?.getAttribute("role")).toBe("alert");
    expect(world.tracks.every(({ stopped }) => stopped)).toBe(true);
  };
  await stops();
  const [asked, sounds] = [world.micAsked, world.audio.length];
  // With no wait: after one, the browser no longer counts it as the press.
  fireEvent.click(barButton(container, "continue")!);
  expect(world.micAsked).toBe(asked + 1);
  expect(world.audio.length).toBe(sounds + 1);
  await pass(3_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(peer().outgoing!.enabled).toBe(true);
  // The answer sounds on the new sound: the old one is closed.
  await say("What is left?");
  await answer(world.sent[0].clientMessageId, "Two eggs.");
  expect(told()).toEqual(["Two eggs."]);

  await click(barButton(container, "hang-up"));
  await stops();
  await click(barButton(container, "hang-up"));
  expect(bar(container)).toBeNull();
});

// The app asks the person before it closes the page, and closes it at "off".
it("our phone app knows of a call while it has the microphone, and an end from there still sends the last words", async () => {
  // How many messages the office had at each "off".
  const sentAtOff: number[] = [];
  const shell = appShell(undefined, ({ type, on }) => {
    if (type === "call" && on === false) sentAtOff.push(world.sent.length);
  });
  openAppChannel();
  const { container } = await openChat();
  const allow = Promise.withResolvers<void>();
  world.micAsks = allow.promise;
  await click(callButton(container));
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("connecting");
  expect(shell.call).toBeNull();
  allow.resolve();
  await pass(500);
  expect(shell.call).toBe(
    translatorFor("en").t("call.withAgent", { agent: AGENT_NAME }),
  );

  // The office refused these words once, and they wait for the next try.
  world.refuse = 1;
  await say("Buy milk");
  expect(world.sent).toHaveLength(1);
  shell.say({ type: "call-end" });
  await pass(100);
  expect(bar(container)).toBeNull();
  expect(shell.call).toBeNull();
  expect(world.sent.map(({ text }) => text)).toEqual(["Buy milk", "Buy milk"]);
  expect(sentAtOff).toEqual([2]);
  expect(world.tracks.every(({ stopped }) => stopped)).toBe(true);
});
