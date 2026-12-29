// The three cues that say an agent is MID-TURN: output scrolling past on its
// monitor, screen light on its face, and steam off its drink.
//
// All three answer to one state and not to a timer, which is the whole point
// of them - an office where every desk animates all the time says nothing. So
// what these cases pin is the mapping from agent state to cue, state by state,
// including the two that are easy to get wrong: an agent waiting on a reply
// and an agent sitting on an error have a LIT screen but nobody working at it.

import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentInfo, AgentState } from "../../shared/types.ts";
import { SKIN_COLORS } from "../../shared/outfit-options.ts";
import { Character, faceLitColor } from "./Character.tsx";
import { DeskSprite } from "./DeskSprite.tsx";
import { DeskUnit } from "./DeskUnit.tsx";
import { HOME_LOOKS, type HomeLook } from "./skins/home/look.ts";
import { onLanguage } from "../test-support/language-fixture.tsx";

const OUTFIT = {
  color: "#4A90D9",
  hair: "#222",
  hairStyle: "short" as const,
  skin: "#FFD5B8",
  beard: "none" as const,
  accessory: null,
  hat: "none" as const,
};

// Which states a turn is running in, written as a record over the whole of
// AgentState rather than as two lists: a state added to the union and not
// classified here stops this file compiling, instead of quietly going
// untested and picking up whichever cue the branch happens to give it.
const MID_TURN_BY_STATE: Record<AgentState, boolean> = {
  thinking: true,
  tool_executing: true,
  idle: false,
  waiting_for_response: false,
  error: false,
  stopped: false,
};
const states = (midTurn: boolean) =>
  (Object.keys(MID_TURN_BY_STATE) as AgentState[]).filter(
    (s) => MID_TURN_BY_STATE[s] === midTurn,
  );
const MID_TURN = states(true);
const NOT_MID_TURN = states(false);

const desk = (state: AgentState, agentType: "claude" | "codex" = "claude") =>
  renderToStaticMarkup(<DeskSprite state={state} agentType={agentType} />);

describe("monitor", () => {
  it("scrolls output past only while the agent is mid-turn", () => {
    for (const state of MID_TURN)
      expect([state, desk(state).includes("data-screen-scroll")]).toEqual([
        state,
        true,
      ]);
    for (const state of NOT_MID_TURN)
      expect([state, desk(state).includes("data-screen-scroll")]).toEqual([
        state,
        false,
      ]);
  });
});

describe("drink", () => {
  for (const vessel of ["claude", "codex"] as const) {
    it(`steams from a ${vessel} desk only while the agent is mid-turn`, () => {
      for (const state of MID_TURN)
        expect([state, desk(state, vessel).includes("data-steam")]).toEqual([
          state,
          true,
        ]);
      for (const state of NOT_MID_TURN)
        expect([state, desk(state, vessel).includes("data-steam")]).toEqual([
          state,
          false,
        ]);
    });
  }
});

// At a desk the figure leaves its arms out mid-turn, and the desk draws them on
// its keyboard. Each half alone draws an agent with no arms, or with four.
describe("arms on the keyboard", () => {
  const agent = (state: AgentState) =>
    ({
      id: "a1",
      name: "a1",
      desk: 2,
      cwd: "~",
      state,
      agentType: "claude",
      modelFamily: "opus",
      topic: null,
      outfit: OUTFIT,
    }) as unknown as AgentInfo;
  // The upper arms: the only strokes in the shirt's colour.
  const sleeves = (markup: string) =>
    markup.split(`stroke="${OUTFIT.color}"`).length - 1;

  const unit = (state: AgentState, look: HomeLook | null) =>
    renderToStaticMarkup(
      onLanguage(
        "en",
        <DeskUnit
          agent={agent(state)}
          look={look}
          onClick={() => {}}
          onContextMenu={() => {}}
        />,
      ),
    );

  it("draws two arms in every state, on the desk only while mid-turn", () => {
    for (const midTurn of [true, false])
      for (const state of states(midTurn)) {
        const markup = unit(state, null);
        expect({
          state,
          arms: sleeves(markup),
          onDesk: markup.includes("data-desk-arms"),
        }).toEqual({ state, arms: 2, onDesk: midTurn });
      }
  });

  // A home look has furniture and no desk, so nothing else draws the arms.
  it("leaves them on the figure, with a phone, on a home seat", () => {
    for (const look of HOME_LOOKS)
      for (const state of MID_TURN) {
        const markup = unit(state, look);
        expect({
          look,
          state,
          arms: sleeves(markup),
          phone: markup.includes("data-phone"),
          officeChair: markup.includes("data-chair"),
        }).toEqual({ look, state, arms: 2, phone: true, officeChair: false });
      }
  });
});

// Everywhere else (chat header, lobby, back room, home seats) the figure
// stands with nothing in front of it. It is the default, so a new caller
// cannot draw an agent that types in the air.
describe("no desk in front", () => {
  it("holds a phone in both hands while mid-turn, with no monitor's light", () => {
    for (const midTurn of [true, false])
      for (const state of states(midTurn)) {
        const markup = renderToStaticMarkup(
          <Character state={state} outfit={OUTFIT} />,
        );
        expect({
          state,
          phone: markup.includes("data-phone"),
          arms: markup.split(`stroke="${OUTFIT.color}"`).length - 1,
          lit: markup.includes("data-face-light"),
        }).toEqual({ state, phone: midTurn, arms: 2, lit: false });
      }
  });
});

describe("face", () => {
  const character = (state: AgentState, portrait = false) =>
    renderToStaticMarkup(
      <Character state={state} outfit={OUTFIT} portrait={portrait} atDesk />,
    );

  it("catches the screen light only while the agent is mid-turn", () => {
    for (const state of MID_TURN)
      expect([state, character(state).includes("data-face-light")]).toEqual([
        state,
        true,
      ]);
    for (const state of NOT_MID_TURN)
      expect([state, character(state).includes("data-face-light")]).toEqual([
        state,
        false,
      ]);
  });

  // The portrait is a plaque avatar with no desk in front of it, so there is
  // no screen to be lit by - and it is drawn at 40px, where a gradient is
  // mud.
  it("leaves the portrait unlit whatever the agent is doing", () => {
    for (const state of [...MID_TURN, ...NOT_MID_TURN])
      expect([
        state,
        character(state, true).includes("data-face-light"),
      ]).toEqual([state, false]);
  });

  it("paints the light in the face's own skin, not in a colour of its own", () => {
    for (const tone of SKIN_COLORS) {
      const markup = renderToStaticMarkup(
        <Character
          state="thinking"
          outfit={{ ...OUTFIT, skin: tone }}
          atDesk
        />,
      );
      const lit = faceLitColor(tone);
      // Every stop of the gradient, so nobody can reintroduce one fixed pale
      // blue at the bright end and leave the fall-off looking right.
      const stops = [...markup.matchAll(/stop-color="([^"]+)"/g)].map(
        (m) => m[1],
      );
      expect([tone, stops.length > 0]).toEqual([tone, true]);
      expect([tone, new Set(stops)]).toEqual([tone, new Set([lit])]);
    }
  });

  it("returns a colour it cannot read untouched", () => {
    for (const bad of ["", "cornflower", "#12", "#ggghhh", "rgb(1,2,3)"])
      expect(faceLitColor(bad)).toBe(bad);
  });

  // Two characters on screen at once must not share one gradient: the office
  // draws up to eight, and a definition that outlives its owner is a face that
  // loses its light when an unrelated agent goes idle.
  it("gives every character its own light definitions", () => {
    const two = renderToStaticMarkup(
      <>
        <Character state="thinking" outfit={OUTFIT} atDesk />
        <Character state="thinking" outfit={OUTFIT} atDesk />
      </>,
    );
    const ids = [...two.matchAll(/id="(face-[a-z]+-[^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });
});

// The same light has to fall on every agent. The first cut of this cue mixed
// each face towards one fixed pale blue, so how much a face moved depended on
// how far from that blue it already was: measured at 1x on 2026-09-16, the
// palest skin the picker offers moved 22/255 at its peak and the darkest
// 89/255 - invisible on one agent, washing the face flat on another.
//
// What these cases pin is the fix, at BOTH ends at once. A change that dims
// the pale end or brightens the dark end fails here, and so does going back to
// mixing towards a fixed colour.
describe("face light, across every skin the picker offers", () => {
  const rgb = (hex: string) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const lifts = SKIN_COLORS.map((tone) => {
    const base = rgb(tone);
    const lit = rgb(faceLitColor(tone));
    return { tone, base, lit, gain: lit.map((v, i) => v - base[i]) };
  });

  it("gains the same light on every skin, channel by channel", () => {
    for (const a of lifts) {
      for (const b of lifts) {
        for (let ch = 0; ch < 3; ch++) {
          // A channel already at white cannot gain any more, and a face that
          // clips is the one case where two gains may honestly differ.
          if (a.lit[ch] === 255 || b.lit[ch] === 255) continue;
          expect([a.tone, b.tone, ch, a.gain[ch]]).toEqual([
            a.tone,
            b.tone,
            ch,
            b.gain[ch],
          ]);
        }
      }
    }
  });

  it("stays faint on the darkest skin and stays visible on the palest", () => {
    const peaks = lifts.map((l) => ({
      tone: l.tone,
      peak: Math.max(...l.gain),
    }));
    for (const { tone, peak } of peaks) {
      // Below this the cue is not there; above it, it is an effect.
      expect([tone, peak >= 24, peak <= 44]).toEqual([tone, true, true]);
    }
    // And no face may be lit appreciably harder than any other, which is the
    // defect itself rather than either of its ends.
    const spread =
      Math.max(...peaks.map((p) => p.peak)) -
      Math.min(...peaks.map((p) => p.peak));
    expect(spread).toBeLessThanOrEqual(6);
  });
});

// Sweat is the long-stretch cue. DeskUnit decides when a stretch is long; the
// character draws it only while it works, so a stale flag never leaves
// drops on an agent that has stopped.
describe("sweat", () => {
  const sweaty = (state: AgentState, atDesk: boolean) =>
    renderToStaticMarkup(
      <Character state={state} outfit={OUTFIT} sweating atDesk={atDesk} />,
    ).includes("data-sweat");

  it("shows only on an agent that is mid-turn and asked to sweat", () => {
    for (const atDesk of [true, false])
      for (const midTurn of [true, false])
        for (const state of states(midTurn))
          expect([atDesk, state, sweaty(state, atDesk)]).toEqual([
            atDesk,
            state,
            midTurn,
          ]);
    expect(
      renderToStaticMarkup(
        <Character state="thinking" outfit={OUTFIT} />,
      ).includes("data-sweat"),
    ).toBe(false);
  });
});
