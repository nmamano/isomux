// The bar of a call (task d49f6630), over the real store, composer and call
// with a fake Google: what it says in each state, its buttons, and why a call
// ended.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  AGENT_NAME,
  LOUD,
  READ_MS,
  agentIs,
  bar,
  barButton,
  barState,
  call,
  callButton,
  click,
  entryOf,
  frame,
  google,
  link,
  openChat,
  pass,
  peer,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { MIC_GONE_MS, NO_WORDS_MS, SILENCE_ENDS_MS } = await import("./call.ts");
const { micButton } = await import("../test-support/openai-voice-fixture.tsx");

setUpCalls();

const stateLine = (c: HTMLElement) =>
  c.querySelector("[data-call-state]")?.textContent.trim() ?? "";
const time = (c: HTMLElement) =>
  c.querySelector("[data-call-timer]")?.textContent.trim() ?? null;

it("says in each state what happens, in words of its own, beside the same three buttons, where one that can do nothing is disabled", async () => {
  const { container } = await openChat();
  const lines = new Map<string, string>();
  const see = (state: string, usable: string[]) => {
    const buttons = [
      ...bar(container)!.querySelectorAll<HTMLButtonElement>(
        "[data-call-action]",
      ),
    ];
    expect({
      state: barState(container),
      buttons: buttons.map((b) => b.dataset.callAction),
      usable: buttons
        .filter((b) => !b.disabled)
        .map((b) => b.dataset.callAction),
    }).toEqual({ state, buttons: ["stop", "mute", "hang-up"], usable });
    expect(bar(container)!.textContent).toContain(AGENT_NAME);
    lines.set(state, stateLine(container));
  };

  // Google does not answer yet.
  const answered = Promise.withResolvers<Response>();
  const { answer } = world;
  world.answer = () => answered.promise as unknown as Response;
  await click(callButton(container));
  see("connecting", ["hang-up"]);
  answered.resolve(answer());
  await pass(100);
  see("listening", ["mute", "hang-up"]);

  await frame(agentIs("thinking"));
  see("working", ["stop", "mute", "hang-up"]);
  // A second stop within 2 s counts as the same press (ui/log-view/abort.ts).
  await pass(2_000);
  await click(barButton(container, "stop"));
  expect(world.aborts).toBe(1);

  await link("disconnected");
  see("reconnecting", ["mute", "hang-up"]);
  await link("connected");
  see("working", ["stop", "mute", "hang-up"]);

  // The agent works on while its last answer is read out.
  await frame(
    entryOf("text", "Milk."),
    agentIs("waiting_for_response"),
    agentIs("thinking"),
  );
  await pass(500);
  see("speaking", ["stop", "mute", "hang-up"]);
  await pass(READ_MS + 1_000);
  see("working", ["stop", "mute", "hang-up"]);

  await frame(agentIs("waiting_for_response", { kind: "permission" }));
  see("prompt", ["mute", "hang-up"]);
  await frame(agentIs("waiting_for_response", null));
  // The line about it is read out too.
  await pass(READ_MS + 2_000);
  see("listening", ["mute", "hang-up"]);

  // Sound goes in and no words come back, also from a second session.
  world.loud = LOUD;
  for (let s = 0; s < 3 * (NO_WORDS_MS / 1_000); s++) {
    if (barState(container) === "noWords") break;
    // Louder and louder, so that it stays over the noise.
    world.loud *= 1.3;
    await pass(1_000);
  }
  expect(world.peers).toHaveLength(2);
  see("noWords", ["mute", "hang-up"]);

  // The phone takes the microphone away. The first track is the browser's own;
  // each session has a copy.
  world.tracks[0].muted = true;
  await pass(MIC_GONE_MS + 500);
  see("noMic", ["mute", "hang-up"]);

  expect([...lines.values()].every(Boolean)).toBe(true);
  expect(new Set(lines.values()).size).toBe(8);
});

it("shows how long the call is live: not before, on over a reconnect, and from 0:00 in the next call", async () => {
  const { container } = await openChat();
  const seen = () => ({ state: barState(container), time: time(container) });
  const answered = Promise.withResolvers<Response>();
  const { answer } = world;
  world.answer = () => answered.promise as unknown as Response;
  await click(callButton(container));
  await pass(3_000);
  expect(seen()).toEqual({ state: "connecting", time: null });
  world.answer = answer;
  answered.resolve(answer());
  await pass(100);
  expect(seen()).toEqual({ state: "listening", time: "0:00" });
  await pass(5_400);
  expect(seen()).toEqual({ state: "listening", time: "0:05" });
  await link("disconnected");
  await pass(2_000);
  expect(seen()).toEqual({ state: "reconnecting", time: "0:07" });
  await link("connected");
  await pass(60_000, 1_000);
  expect(seen()).toEqual({ state: "listening", time: "1:07" });

  await click(barButton(container, "hang-up"));
  await call(container);
  expect(seen()).toEqual({ state: "listening", time: "0:00" });
  // A broken link can also be the end.
  await link("disconnected");
  await link("failed");
  expect(bar(container)!.getAttribute("data-call-bar")).toBe("ended");
  expect(time(container)).toBeNull();
});

// A live region that is new with its words can stay silent, and one with the
// timer in it speaks each second.
it("a screen reader hears each change of state from one region that stays, and never the time", async () => {
  const { container } = await openChat();
  const LIVE =
    '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';
  const answered = Promise.withResolvers<Response>();
  const { answer } = world;
  world.answer = () => answered.promise as unknown as Response;
  await click(callButton(container));
  const first = bar(container)!.parentElement!.querySelector(LIVE)!;
  first.setAttribute("data-test-first", "");
  const see = (state: string, timer: boolean) => {
    const regions = [...bar(container)!.parentElement!.querySelectorAll(LIVE)];
    const line = container.querySelector("[data-call-state]")!;
    expect({
      state: barState(container),
      timer: time(container) !== null,
      // Of the regions that hold any part of the bar.
      heard: regions
        .filter((r) => r.contains(line) || bar(container)!.contains(r))
        .map((r) => ({
          first: r.hasAttribute("data-test-first"),
          words: r.textContent.trim(),
        })),
    }).toEqual({
      state,
      timer,
      heard: [{ first: true, words: stateLine(container) }],
    });
    expect(stateLine(container)).toBeTruthy();
  };
  see("connecting", false);
  answered.resolve(answer());
  await pass(1_500);
  see("listening", true);
  await link("disconnected");
  see("reconnecting", true);
  await link("connected");
  see("listening", true);
});

it("Mute keeps the member's sound from Google, and a second press gives it back", async () => {
  const { container } = await openChat();
  await call(container);
  const mute = () => barButton(container, "mute");
  const seen = () => ({
    pressed: mute()!.getAttribute("aria-pressed"),
    goesOut: peer().outgoing!.enabled,
  });
  expect(seen()).toEqual({ pressed: "false", goesOut: true });
  const label = mute()!.textContent;
  const talk = stateLine(container);
  await click(mute());
  expect(seen()).toEqual({ pressed: "true", goesOut: false });
  // The bar does not ask a muted member to talk, but still says what the agent
  // does.
  expect(barState(container)).toBe("muted");
  expect(stateLine(container)).toBeTruthy();
  expect(stateLine(container)).not.toBe(talk);
  await frame(agentIs("thinking"));
  expect(barState(container)).toBe("working");
  await frame(agentIs("waiting_for_response"));
  expect(mute()!.textContent).not.toBe(label);
  await click(mute());
  expect(seen()).toEqual({ pressed: "false", goesOut: true });
  expect(barState(container)).toBe("listening");

  // The microphone does not open by itself when the connection is back.
  await link("disconnected");
  await click(mute());
  await link("connected");
  expect(seen()).toEqual({ pressed: "true", goesOut: false });
  expect(barState(container)).toBe("muted");
});

it("Hang up closes the microphone, the sound and Google, and leaves no bar", async () => {
  const { container } = await openChat();
  await call(container);
  await click(barButton(container, "hang-up"));
  expect(bar(container)).toBeNull();
  // Google hears the end before the connection goes.
  expect(peer().events.sent.map((e) => e.event_type)).toEqual([
    "interaction.complete",
  ]);
  await pass(1_000);
  expect(peer().connectionState).toBe("closed");
  expect(world.tracks.length).toBeGreaterThan(1);
  expect(world.tracks.every(({ stopped }) => stopped)).toBe(true);
  expect(world.audio.map(({ state }) => state)).toEqual(["closed"]);
  expect(callButton(container)).not.toBeNull();
  expect(micButton(container)).not.toBeNull();
});

// The member can answer the browser's question after the hang-up.
it("a hang-up while the browser asks for the microphone reaches no Google, and the microphone closes", async () => {
  const { container } = await openChat();
  const asked = Promise.withResolvers<void>();
  world.micAsks = asked.promise;
  await click(callButton(container));
  expect(barState(container)).toBe("connecting");
  await click(barButton(container, "hang-up"));
  expect(bar(container)).toBeNull();
  asked.resolve();
  await pass(1_000);
  expect(world.offers).toEqual([]);
  expect(world.tracks.length).toBeGreaterThan(0);
  expect(world.tracks.every(({ stopped }) => stopped)).toBe(true);
});

it("the agent's name opens its chat, also from another agent's", async () => {
  const { container, openOther } = await openChat();
  await call(container);
  await openOther();
  expect(barState(container)).toBe("listening");
  await click(container.querySelector<HTMLElement>("[data-call-agent]"));
  expect(world.opened).toEqual([AGENT_ID]);
});

const refusal = (code: string, extra: object = {}) =>
  Response.json({ error: { code, message: "x", ...extra } }, { status: 502 });

it("says when the browser's voice reads in place of Google's, and when nothing can be heard", async () => {
  // The Speak button of a reply would look for the browser's voices too.
  const { container } = await openChat({
    voiceInput: "google",
    voiceOutput: "google",
  });
  const line = () => container.querySelector("[data-call-voice]");
  const g = globalThis as Record<string, unknown>;
  let spoken = 0;
  const works = {
    getVoices: () => [],
    cancel() {},
    speak(u: { onstart?(): void; onend?(): void }) {
      spoken++;
      setTimeout(() => {
        u.onstart?.();
        setTimeout(() => u.onend?.(), 200);
      }, 200);
    },
  };
  const lines: string[] = [];
  for (const [speech, shown] of [
    [works, "browser"],
    [undefined, "none"],
  ] as const) {
    if (speech) {
      g.speechSynthesis = speech;
      g.SpeechSynthesisUtterance = class {};
    }
    try {
      // An iPhone lets the browser's voice speak later only when it began
      // inside the press.
      spoken = 0;
      const live = call(container);
      expect(spoken).toBe(speech ? 1 : 0);
      await live;
      expect(line() === null).toBe(true);
      world.read = () => refusal("voice_provider_failed");
      await frame(
        agentIs("thinking"),
        entryOf("text", "Milk."),
        agentIs("waiting_for_response"),
      );
      await pass(3_000);
      expect(line()?.getAttribute("data-call-voice")).toBe(shown);
      lines.push(line()!.textContent);
      await click(barButton(container, "hang-up"));
    } finally {
      delete g.speechSynthesis;
      delete g.SpeechSynthesisUtterance;
    }
  }
  expect(lines.every(Boolean)).toBe(true);
  expect(new Set(lines).size).toBe(2);
});

it("a call that ends by itself says why, each reason in its own words, until the member closes it", async () => {
  const { container } = await openChat();
  const { answer } = world;
  const start = () => click(callButton(container));
  const ends: Record<string, () => Promise<void>> = {
    "microphone refused": async () => {
      world.micError = "NotAllowedError";
      await start();
      world.micError = null;
    },
    "no microphone": async () => {
      world.micError = "NotFoundError";
      await start();
      world.micError = null;
    },
    "connection lost": async () => {
      await call(container);
      await google({ event_type: "interaction.completed" });
    },
    silence: async () => {
      await call(container);
      await pass(SILENCE_ENDS_MS + 1_000, 1_000);
    },
  };
  for (const [name, code, extra] of [
    ["no key", "voice_key_missing", {}],
    ["key refused", "voice_provider_failed", { keyRejected: true }],
    ["quota", "voice_provider_failed", { quotaReached: true }],
    ["outage", "voice_provider_failed", {}],
  ] as const)
    ends[name] = async () => {
      world.answer = () => refusal(code, extra);
      await start();
      world.answer = answer;
    };

  const lines = new Map<string, string>();
  for (const [name, end] of Object.entries(ends)) {
    await end();
    const shown = bar(container);
    expect({
      name,
      bar: shown?.getAttribute("data-call-bar"),
      role: shown?.getAttribute("role"),
      hangUp: barButton(container, "hang-up") !== null,
      // Only a key problem sends the member to Variables.
      link: !!shown?.querySelector('a[href="/integrations/variables"]'),
      key: dataChips(shown!),
    }).toEqual({
      name,
      bar: "ended",
      role: "alert",
      hangUp: false,
      link: name === "no key" || name === "key refused",
      key: name === "no key" ? ["GEMINI_VOICE_API_KEY"] : [],
    });
    lines.set(name, shown!.textContent.trim());
    // The page can call again at once.
    expect({ name, button: callButton(container) !== null }).toEqual({
      name,
      button: true,
    });
    await click(shown!.querySelector("button"));
    expect({ name, bar: bar(container) !== null }).toEqual({
      name,
      bar: false,
    });
  }
  expect([...lines.values()].every(Boolean)).toBe(true);
  expect(new Set(lines.values()).size).toBe(lines.size);
});
