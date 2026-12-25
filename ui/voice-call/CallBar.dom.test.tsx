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
  agentIs,
  bar,
  barButton,
  barState,
  call,
  callButton,
  click,
  frame,
  google,
  openChat,
  pass,
  peer,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { NO_WORDS_MS, SILENCE_ENDS_MS } = await import("./call.ts");
const { micButton } = await import("../test-support/openai-voice-fixture.tsx");

setUpCalls();

const stateLine = (c: HTMLElement) =>
  c.querySelector("[data-call-state]")?.textContent.trim() ?? "";

it("says in each state what happens, in words of its own, and offers Stop only while the agent works", async () => {
  const { container } = await openChat();
  const lines = new Map<string, string>();
  const see = (state: string, buttons: string[]) => {
    expect({
      state: barState(container),
      buttons: ["mute", "stop", "hang-up"].filter(
        (action) => barButton(container, action) !== null,
      ),
    }).toEqual({ state, buttons });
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
  see("working", ["mute", "stop", "hang-up"]);
  // A second stop within 2 s counts as the same press (ui/log-view/abort.ts).
  await pass(2_000);
  await click(barButton(container, "stop"));
  expect(world.aborts).toBe(1);

  world.loud.voice = LOUD;
  await pass(300);
  see("speaking", ["mute", "stop", "hang-up"]);
  world.loud.voice = 0;
  await pass(1_000);
  see("working", ["mute", "stop", "hang-up"]);

  await frame(agentIs("waiting_for_response", { kind: "permission" }));
  see("prompt", ["mute", "hang-up"]);
  await frame(agentIs("waiting_for_response", null));
  await pass(500);
  see("listening", ["mute", "hang-up"]);

  // Sound goes in and no words come back, also from a second session.
  world.loud.member = LOUD;
  for (let s = 0; s < 3 * (NO_WORDS_MS / 1_000); s++) {
    if (barState(container) === "noWords") break;
    // Louder and louder, so that it stays over the noise.
    world.loud.member *= 1.3;
    await pass(1_000);
  }
  expect(world.peers).toHaveLength(2);
  see("noWords", ["mute", "hang-up"]);

  expect([...lines.values()].every(Boolean)).toBe(true);
  expect(new Set(lines.values()).size).toBe(6);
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
