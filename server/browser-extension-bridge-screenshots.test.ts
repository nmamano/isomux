// Screenshots through the extension bridge: the screencast that frees a stuck
// capture, and clipped captures.

import { describe, test, expect, spyOn } from "bun:test";
import { LIFT_LINGER_MS } from "./browser-extension-bridge";
import { FENCE_CEILING_MS } from "./browser-extension-connection";
import { fields, type Fields } from "../shared/browser-extension-protocol";
import {
  create,
  fakeTimeline,
  harness,
} from "./test-support/browser-extension-bridge-fixture.ts";

// Chrome can leave a capture of a background tab unanswered while no other
// tab draws (task c04479de). A second capture of the tab frees it, but two
// captures in flight leave the member's view of the tab broken (task
// f6dc01e6), so the bridge frees it with a screencast instead: the one every
// client command holds on its page (task 9db104c5,
// browser-extension-draw-lease.test.ts).
describe("screenshot kicks", () => {
  const sent = (h: Awaited<ReturnType<typeof harness>>, method: string) =>
    h.extension.messages.filter(
      (m) => m.method === "cdp" && fields(m.params).method === method,
    );
  const answer = (
    h: Awaited<ReturnType<typeof harness>>,
    command: Fields,
    reply: { result: Fields } | { error: Fields },
  ) =>
    h.connection.receive({
      kind: "result",
      generation: h.connection.generation,
      id: command.id,
      ...reply,
    });
  const reply = (h: Awaited<ReturnType<typeof harness>>, id: number) =>
    h.client.messages.find((m) => m.id === id);
  // The bridge's diagnostic lines for kicks.
  const kickLines = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls
      .map((call) => String(call[0]))
      .filter(
        (line) =>
          line.includes('"capture_slow"') ||
          line.includes('"draw_kick_failed"'),
      )
      .map((line) => JSON.parse(line.slice(line.indexOf("{"))) as Fields);
  const popup = (h: Awaited<ReturnType<typeof harness>>, assignment: string) =>
    h.connection.receive({
      kind: "event",
      generation: h.connection.generation,
      assignment,
      method: "popup",
      params: {
        sessionId: "popup-session",
        targetInfo: { type: "page", targetId: "popup", openerId: "owned" },
      },
    });

  for (const shape of [
    { name: "viewport", params: { format: "png" }, popup: false },
    {
      name: "full-page",
      params: { format: "png", captureBeyondViewport: true },
      popup: false,
    },
    {
      name: "popup",
      params: { format: "jpeg", quality: 40 },
      popup: true,
    },
  ])
    test(`a stuck ${shape.name} capture is drawn by one screencast on its session until after its answer, and gets no second capture`, async () => {
      const time = fakeTimeline();
      const log = spyOn(console, "info");
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId: main } = await create(h);
        if (shape.popup) popup(h, assignment);
        const sessionId = shape.popup ? "popup-session" : main;
        const shot = h.agent.receive({
          id: 4,
          sessionId,
          method: "Page.captureScreenshot",
          params: shape.params,
        });
        const [capture] = sent(h, "Page.captureScreenshot");
        expect(fields(capture.params).params).toEqual(shape.params);
        const target = fields(capture.params).sessionId;
        // The screencast goes out with the capture, before it.
        const starts = sent(h, "Page.startScreencast");
        expect(starts).toHaveLength(1);
        expect(fields(starts[0].params).sessionId).toBe(target);
        expect(h.extension.messages.indexOf(starts[0])).toBeLessThan(
          h.extension.messages.indexOf(capture),
        );
        await time.advanceTo(200);
        expect(kickLines(log)).toHaveLength(0);
        await time.advanceTo(1_000);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        // The screencast is outside the action fence.
        expect(h.connection.pendingCount(assignment)).toBe(1);
        // A capture still unanswered gets a diagnostic line.
        const lines = kickLines(log);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
          reason: "capture_slow",
          generation: h.connection.generation,
          assignment,
          session: shape.popup ? "popup" : "main",
          fullPage: shape.name === "full-page",
        });

        await time.advanceTo(20_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(0);
        answer(h, capture, { result: { data: "capture" } });
        await shot;
        expect(reply(h, 4)?.result).toEqual({ data: "capture" });
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await time.advanceTo(20_000 + LIFT_LINGER_MS - 1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(0);
        await time.advanceTo(20_000 + LIFT_LINGER_MS);
        const stops = sent(h, "Page.stopScreencast");
        expect(stops).toHaveLength(1);
        expect(fields(stops[0].params).sessionId).toBe(target);

        // Late kick answers reach no client.
        const heard = h.client.messages.length;
        answer(h, starts[0], { result: {} });
        answer(h, stops[0], { result: {} });
        await time.flush();
        expect(h.client.messages).toHaveLength(heard);
        expect(h.extension.closed).toBe(false);
        await time.advanceTo(120_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      } finally {
        log.mockRestore();
        time.restore();
        h.connection.close();
      }
    });

  for (const end of ["error", "late answer", "retirement"] as const)
    test(`a capture's screencast stops LIFT_LINGER_MS after it settles by ${end}, and not before`, async () => {
      const time = fakeTimeline();
      const log = spyOn(console, "info");
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId } = await create(h);
        const shot = h.agent.receive({
          id: 5,
          sessionId,
          method: "Page.captureScreenshot",
          params: { format: "png" },
        });
        const [capture] = sent(h, "Page.captureScreenshot");
        await time.advanceTo(1_000);
        const [start] = sent(h, "Page.startScreencast");
        expect(start).toBeDefined();
        const stops = () => sent(h, "Page.stopScreencast").length;
        let settled: number;
        if (end === "error") {
          // A refused start is logged once and changes nothing.
          answer(h, start, {
            error: { message: "Browser control ended or debugger detached" },
          });
          await time.flush();
          expect(
            kickLines(log).filter((l) => l.reason === "draw_kick_failed"),
          ).toHaveLength(1);
          expect(stops()).toBe(0);
          answer(h, capture, { error: { message: "failed" } });
          await shot;
          expect(reply(h, 5)?.error).toBeDefined();
          settled = 1_000;
        } else {
          await time.advanceTo(30_000);
          await shot;
          // The client has its timeout; the capture still runs in Chrome.
          expect(reply(h, 5)?.error).toBeDefined();
          expect(h.connection.pendingTimedOut(assignment)).toBe(true);
          await time.advanceTo(40_000);
          expect(stops()).toBe(0);
          if (end === "late answer") {
            answer(h, capture, { result: { data: "late" } });
            await time.flush();
            settled = 40_000;
          } else {
            // The ceiling counts from the client's timeout.
            settled = 30_000 + FENCE_CEILING_MS;
            await time.advanceTo(settled);
            expect(h.client.closed).toBe(true);
          }
        }
        expect(h.connection.pendingCount(assignment)).toBe(0);
        await time.advanceTo(settled + LIFT_LINGER_MS - 1);
        expect(stops()).toBe(0);
        await time.advanceTo(settled + LIFT_LINGER_MS);
        expect(stops()).toBe(1);
        expect(fields(sent(h, "Page.stopScreencast")[0].params).sessionId).toBe(
          fields(capture.params).sessionId,
        );
        await time.advanceTo(120_000);
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(stops()).toBe(1);
      } finally {
        log.mockRestore();
        time.restore();
        h.connection.close();
      }
    });

  test("a capture answered in time gets no diagnostic line and one screencast", async () => {
    const time = fakeTimeline();
    const log = spyOn(console, "info");
    const h = await harness(false, time.clock);
    try {
      const { assignment, sessionId } = await create(h);
      await time.advanceTo(5_000);
      const shot = h.agent.receive({
        id: 7,
        sessionId,
        method: "Page.captureScreenshot",
        params: { format: "png" },
      });
      await time.advanceTo(5_100);
      answer(h, sent(h, "Page.captureScreenshot")[0], {
        result: { data: "capture" },
      });
      await shot;
      expect(reply(h, 7)?.result).toEqual({ data: "capture" });
      await time.advanceTo(120_000);
      expect(h.connection.pendingCount(assignment)).toBe(0);
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(1);
      // A capture with no clip goes out as it came.
      expect(sent(h, "Page.getLayoutMetrics")).toHaveLength(0);
      expect(sent(h, "Page.startScreencast")).toHaveLength(1);
      expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      expect(kickLines(log)).toHaveLength(0);
    } finally {
      log.mockRestore();
      time.restore();
      h.connection.close();
    }
  });

  test("screencast events reach no client, and a client cannot send screencast commands", async () => {
    const h = await harness();
    try {
      const { assignment, sessionId } = await create(h);
      const event = (method: string, params: Fields) =>
        h.connection.receive({
          kind: "event",
          generation: h.connection.generation,
          assignment,
          method,
          params,
        });
      const heard = h.client.messages.length;
      event("Page.screencastFrame", {
        data: "frame",
        metadata: {},
        sessionId: 1,
      });
      event("Page.screencastVisibilityChanged", { visible: true });
      expect(h.client.messages).toHaveLength(heard);
      // The enabling condition: another page event reaches the client.
      event("Runtime.consoleAPICalled", {});
      expect(h.client.messages).toHaveLength(heard + 1);

      const methods = [
        "Page.startScreencast",
        "Page.stopScreencast",
        "Page.screencastFrameAck",
      ];
      for (const [i, method] of methods.entries()) {
        await h.agent.receive({
          id: 30 + i,
          sessionId,
          method,
          params: method === "Page.screencastFrameAck" ? { sessionId: 1 } : {},
        });
        expect(reply(h, 30 + i)?.error).toBeDefined();
        expect(sent(h, method)).toHaveLength(0);
      }
    } finally {
      h.connection.close();
    }
  });

  // Task 03cc142c. Playwright sends the clip in CSS px and Chrome reads it in
  // DIPs, so in a tab with page zoom (Cmd +) a shot showed only part of the
  // view. The bridge scales the clip by the zoom of the capture's session.
  const CLIP = { x: 10, y: 400, width: 800, height: 600, scale: 2 };
  for (const shape of [
    {
      name: "zoom 1.5",
      zoom: 1.5,
      popup: false,
      clip: { x: 15, y: 600, width: 1200, height: 900, scale: 2 },
    },
    {
      name: "zoom 0.75 in a popup",
      zoom: 0.75,
      popup: true,
      clip: { x: 7.5, y: 300, width: 600, height: 450, scale: 2 },
    },
    { name: "zoom 1", zoom: 1, popup: false, clip: CLIP },
    { name: "no zoom", zoom: undefined, popup: false, clip: CLIP },
  ])
    test(`a clipped capture at ${shape.name} goes out after its session's layout metrics, with the clip in DIPs, and is drawn`, async () => {
      const time = fakeTimeline();
      const h = await harness(false, time.clock);
      try {
        const { assignment, sessionId: main } = await create(h);
        if (shape.popup) popup(h, assignment);
        const sessionId = shape.popup ? "popup-session" : main;
        const params = {
          format: "png",
          captureBeyondViewport: true,
          clip: CLIP,
        };
        const shot = h.agent.receive({
          id: 8,
          sessionId,
          method: "Page.captureScreenshot",
          params,
        });
        await time.flush();
        expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
        const metrics = sent(h, "Page.getLayoutMetrics");
        expect(metrics).toHaveLength(1);
        // On the capture's own session: a popup has its own zoom.
        expect(fields(metrics[0].params).sessionId).toBe(
          shape.popup ? "popup-session" : undefined,
        );
        answer(h, metrics[0], {
          result: {
            cssVisualViewport: {
              pageX: 10,
              pageY: 400,
              clientWidth: 800,
              clientHeight: 600,
              scale: 1,
              ...(shape.zoom === undefined ? {} : { zoom: shape.zoom }),
            },
          },
        });
        await time.flush();
        const captures = sent(h, "Page.captureScreenshot");
        expect(captures).toHaveLength(1);
        expect(fields(captures[0].params).sessionId).toBe(
          fields(metrics[0].params).sessionId,
        );
        expect(fields(captures[0].params).params).toEqual({
          ...params,
          clip: shape.clip,
        });
        // One screencast from the layout metrics to after the capture.
        await time.advanceTo(1_000);
        const starts = sent(h, "Page.startScreencast");
        expect(starts).toHaveLength(1);
        expect(fields(starts[0].params).sessionId).toBe(
          fields(captures[0].params).sessionId,
        );
        expect(h.extension.messages.indexOf(starts[0])).toBeLessThan(
          h.extension.messages.indexOf(metrics[0]),
        );
        answer(h, captures[0], { result: { data: "capture" } });
        await shot;
        expect(reply(h, 8)?.result).toEqual({ data: "capture" });
        await time.advanceTo(1_000 + LIFT_LINGER_MS);
        expect(sent(h, "Page.startScreencast")).toHaveLength(1);
        expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
        expect(h.connection.pendingCount(assignment)).toBe(0);
      } finally {
        time.restore();
        h.connection.close();
      }
    });

  // An unscaled capture would return the wrong picture with no error.
  test("a clipped capture fails, and no capture goes out, when its layout metrics fail", async () => {
    const time = fakeTimeline();
    const h = await harness(false, time.clock);
    try {
      const { assignment, sessionId } = await create(h);
      const shot = h.agent.receive({
        id: 9,
        sessionId,
        method: "Page.captureScreenshot",
        params: { format: "png", clip: CLIP },
      });
      await time.flush();
      const metrics = sent(h, "Page.getLayoutMetrics");
      expect(metrics).toHaveLength(1);
      answer(h, metrics[0], { error: { message: "metrics failed" } });
      await time.flush();
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
      await shot;
      expect(reply(h, 9)?.error).toBeDefined();
      expect(reply(h, 9)?.result).toBeUndefined();
      await time.advanceTo(120_000);
      expect(sent(h, "Page.captureScreenshot")).toHaveLength(0);
      // Drawn for the layout metrics only.
      expect(sent(h, "Page.startScreencast")).toHaveLength(1);
      expect(sent(h, "Page.stopScreencast")).toHaveLength(1);
      expect(h.connection.pendingCount(assignment)).toBe(0);
    } finally {
      time.restore();
      h.connection.close();
    }
  });
});
