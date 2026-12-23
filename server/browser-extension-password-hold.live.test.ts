// Task 9a36ee35, real Chrome: an input that shows a password while the read
// of the page's fields is late or gives no answer. The bridge holds the
// answer of that read; there is no CPU load. All page content is fake.
import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExtensionConnection } from "./browser-extension-connection";
import {
  decodePng,
  expectations,
  html,
  withOfferedTab,
} from "./test-support/offered-tab";

const live = test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1");
const SECRET = "Hunter 2@x!";
const SEARCH = "green-text";
const DEADLINE_MS = 10_000;

// Each control shows the password, by the event of its own input.
const FIELDS = `<style>input{display:block;font:bold 24px monospace}</style>
<input type=password id=pw aria-label=Password style="color:rgb(255,0,0)">
<button type=button id=eye>Show</button>
<label><input type=checkbox id=box>Show it</label>
<select id=pick aria-label=Pick><option>Hide</option><option>Show</option></select>
<input type=file id=file aria-label=File>
<input id=note aria-label=Note>
<input type=date id=day aria-label=Day>
<input id=search aria-label=Search value=${SEARCH} style="color:rgb(0,160,0)">
<button type=button id=go>Sign in</button>`;
const SCRIPT = `
const by = (id) => document.getElementById(id);
const show = () => { by("pw").type = "text"; };
by("pw").value = ${JSON.stringify(SECRET)};
by("eye").onclick = show;
for (const id of ["box", "pick", "file"]) by(id).onchange = show;
for (const id of ["note", "day"]) by(id).oninput = show;
by("go").onclick = () => {
  location.href = "/next?" + new URLSearchParams({ a: by("pw").value });
};`;
const PAGE = `<!doctype html><title>Sign in</title>${FIELDS}<script>${SCRIPT}</script>`;
const CHILD = `<!doctype html><title>Child</title><input aria-label=Child value=child-text>`;

const site = (url: URL) =>
  html(
    url.pathname === "/child"
      ? CHILD
      : url.pathname === "/next"
        ? `<!doctype html><title>Next</title><p>Next page</p>`
        : url.pathname === "/late"
          ? `<!doctype html><title>Late</title><div id=root></div>`
          : url.pathname === "/framed"
            ? // Another site, so Chrome gives the frame its own session.
              `${PAGE}<iframe src="http://localhost:${url.port}/child"></iframe>`
            : PAGE,
  );

/** Holds the answers of the password reads. delay: each comes that late.
 * never: it comes at release(). child: only those of child frames. */
function holdReads() {
  type Pending = { sessionId?: string };
  const bridge = ExtensionConnection.prototype as unknown as {
    request(
      a: unknown,
      method: string,
      params: unknown,
      sent?: (id: number) => void,
    ): Promise<unknown>;
    receive(message: unknown): void;
    pending: Map<number, Pending>;
  };
  let mode: number | "never" | "child" | undefined;
  let held = 0;
  const reads = new Map<number, boolean>();
  const waiting: ((failed: boolean) => void)[] = [];
  const { request, receive } = bridge;
  const spies = [
    spyOn(bridge, "request").mockImplementation(function (
      this: typeof bridge,
      a,
      method,
      params,
      sent,
    ) {
      const read = JSON.stringify(params).includes("readPasswordFacts");
      return request.call(this, a, method, params, (id) => {
        if (read) reads.set(id, this.pending.get(id)?.sessionId !== undefined);
        sent?.(id);
      });
    }),
    spyOn(bridge, "receive").mockImplementation(function (
      this: typeof bridge,
      message,
    ) {
      const { kind, id } = message as { kind?: string; id?: number };
      const child = kind === "result" ? reads.get(id!) : undefined;
      const deliver = (failed = false) =>
        receive.call(
          this,
          failed ? { ...(message as object), error: true } : message,
        );
      if (
        child === undefined ||
        mode === undefined ||
        (mode === "child" && !child)
      )
        return deliver();
      held++;
      if (typeof mode === "number") setTimeout(() => deliver(), mode);
      else waiting.push(deliver);
    }),
  ];
  return {
    set: (next: typeof mode) => {
      mode = next;
      held = 0;
    },
    held: () => held,
    // failed: the reads end with an error instead of their answers.
    release: (failed = false) => {
      mode = undefined;
      for (const deliver of waiting.splice(0)) deliver(failed);
    },
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

type Harness = Parameters<Parameters<typeof withOfferedTab>[1]>[0];
async function withHeldReads(
  run: (
    h: Harness & {
      hold: ReturnType<typeof holdReads>;
      // ms, for the inputs only: a read of a snapshot keeps its own time.
      limits: { scan: number; input: number };
      seen(): Promise<{ password: boolean; search: boolean; text: string }>;
      fieldType(): Promise<string>;
    },
  ) => Promise<void>,
) {
  const hold = holdReads();
  const limits = { scan: 5000, input: 5000 };
  try {
    await withOfferedTab(
      site,
      async (h) => {
        const { ok } = expectations(h.act);
        await run({
          ...h,
          hold,
          limits,
          seen: async () => {
            const text = ok(await h.act({ action: "snapshot" })).snapshot!;
            // The read got the page, whatever it masks.
            expect(text).toContain("Search");
            return {
              password: text.includes(SECRET),
              search: text.includes(SEARCH),
              text,
            };
          },
          fieldType: () =>
            h.setupPage.evaluate(
              () => (document.getElementById("pw") as HTMLInputElement).type,
            ),
        });
      },
      DEADLINE_MS,
      undefined,
      undefined,
      { gapMs: () => 0, pressMs: () => 10, keyDelayMs: () => 5 },
      { scan: () => limits.scan, input: () => limits.input },
    );
  } finally {
    hold.restore();
  }
}

live(
  "every input that shows a password waits for a late read: the password is masked and the other fields stay readable",
  async () => {
    await withHeldReads(
      async ({
        act,
        dir,
        origin,
        hold,
        limits,
        seen,
        fieldType,
        retireClient,
        stopClient,
      }) => {
        const { ok } = expectations(act);
        const path = join(dir, "upload.txt");
        writeFileSync(path, "fixture");
        for (const input of [
          { action: "click", selector: "#eye" },
          { action: "press", selector: "#eye", key: "Enter" },
          { action: "press", selector: "#eye", key: "Space" },
          { action: "check", selector: "#box", checked: true },
          { action: "select", selector: "#pick", label: "Show" },
          { action: "upload", selector: "#file", path },
          // Key by key, in one fill, and by script with no Input command.
          { action: "fill", selector: "#note", text: "note" },
          { action: "fill", selector: "#note", text: "né" },
          { action: "fill", selector: "#day", text: "2026-01-02" },
        ]) {
          // Forgets the password that the input before this one showed.
          retireClient();
          stopClient();
          ok(await act({ action: "goto", url: origin + "/" }));
          // Later than a scan waits, sooner than the read before an input.
          limits.scan = 50;
          hold.set(400);
          ok(await act(input));
          // The condition: answers did come late.
          expect(hold.held()).toBeGreaterThan(0);
          hold.set(undefined);
          limits.scan = 5000;
          expect(await fieldType()).toBe("text");
          const { password, search } = await seen();
          expect({ input, password, search }).toEqual({
            input,
            password: false,
            search: true,
          });
        }
      },
    );
  },
  90_000,
);

live(
  "a password field that renders after the scan and before the input is masked, and no other field",
  async () => {
    await withHeldReads(
      async ({
        act,
        dir,
        origin,
        setupPage,
        seen,
        fieldType,
        retireClient,
        stopClient,
      }) => {
        const { ok } = expectations(act);
        const path = join(dir, "upload.txt");
        writeFileSync(path, "fixture");
        for (const input of [
          { action: "click", selector: "#eye" },
          // The page takes these with no Input command.
          { action: "select", selector: "#pick", label: "Show" },
          { action: "upload", selector: "#file", path },
          { action: "fill", selector: "#day", text: "2026-01-02" },
        ]) {
          // Forgets the password that the input before this one showed.
          retireClient();
          stopClient();
          ok(await act({ action: "goto", url: origin + "/late" }));
          await setupPage.evaluate(
            ([fields, script]) => {
              setTimeout(() => {
                document.getElementById("root")!.innerHTML = fields;
                const element = document.createElement("script");
                element.textContent = script;
                document.body.append(element);
              }, 1000);
            },
            [FIELDS, `{${SCRIPT}}`],
          );
          const result = await act(input);
          ok(result);
          // The condition: the action did wait for its control.
          expect(result.elapsed).toBeGreaterThan(500);
          expect(await fieldType()).toBe("text");
          const { password, search } = await seen();
          expect({ input, password, search }).toEqual({
            input,
            password: false,
            search: true,
          });
        }
      },
    );
  },
  60_000,
);

live(
  "an input whose read gives no answer goes through, and its page masks every text field until another document loads",
  async () => {
    await withHeldReads(
      async ({
        act,
        origin,
        hold,
        limits,
        seen,
        fieldType,
        setupPage,
        retireClient,
      }) => {
        const { ok, failed } = expectations(act);
        const showUnanswered = async () => {
          ok(await act({ action: "goto", url: origin + "/" }));
          limits.scan = 50;
          limits.input = 200;
          hold.set("never");
          const click = await act({ action: "click", selector: "#eye" });
          ok(click);
          expect(hold.held()).toBeGreaterThan(0);
          limits.scan = 5000;
          expect(await fieldType()).toBe("text");
        };
        const copy = async () =>
          failed(
            await act({
              action: "press",
              selector: "#search",
              key: "ControlOrMeta+a",
            }),
          ).error;

        // For comparison: the same page whose read answered.
        ok(await act({ action: "goto", url: origin + "/" }));
        ok(await act({ action: "click", selector: "#eye" }));
        const checked = await seen();
        expect(checked.search).toBe(true);
        const shownReason = await copy();

        // The answer comes after the click: it sees only text fields.
        await showUnanswered();
        hold.release();
        for (let i = 0; i < 2; i++) {
          const { password, search, text } = await seen();
          expect({ password, search }).toEqual({
            password: false,
            search: false,
          });
          // The agent is told why.
          expect(text.split("\n").length).toBeGreaterThan(
            checked.text.split("\n").length,
          );
        }
        const read = ok(await act({ action: "text" })).text!;
        expect(read).toContain("Show it");
        const shot = decodePng(ok(await act({ action: "screenshot" })).png!);
        let red = 0;
        let green = 0;
        for (let y = 0; y < shot.height; y++)
          for (let x = 0; x < shot.width; x++) {
            const [r, g, b] = shot.pixel(x, y);
            if (r > 180 && g < 80 && b < 80) red++;
            if (g > 120 && r < 80 && b < 80) green++;
          }
        expect({ red, green }).toEqual({ red: 0, green: 0 });
        expect(await copy()).not.toBe(shownReason);

        // The page puts the value in its next address: this result and every
        // later one mask it there.
        const next = ok(await act({ action: "click", selector: "#go" }));
        await setupPage.waitForURL("**/next?**");
        const later = ok(await act({ action: "snapshot" }));
        const tabs = ok(await act({ action: "tabs" }));
        expect(later.url).toStartWith(origin + "/next?a=");
        for (const url of [next.url, later.url, tabs.tabs![0].url])
          for (const form of [
            SECRET,
            encodeURIComponent(SECRET),
            new URLSearchParams({ a: SECRET }).toString().slice(2),
          ])
            expect(url).not.toContain(form);

        // The client goes before the answer comes, as after a stuck page: the
        // next client masks the page too. No read between, so that the office
        // does not know yet which document it was: a goto to a fragment loads
        // no document, and does not end that.
        await showUnanswered();
        retireClient();
        hold.release();
        ok(await act({ action: "goto", url: origin + "/#part" }));
        expect(await fieldType()).toBe("text");
        expect(await seen()).toMatchObject({ password: false, search: false });

        // The read ends with an error of the office's own, as when its command
        // gets no answer for 30 s. Playwright gives that error the words of a
        // navigation, but the page is still there.
        await showUnanswered();
        hold.release(true);
        expect(await seen()).toMatchObject({ password: false, search: false });

        // Another page and back: a new document.
        ok(await act({ action: "goto", url: origin + "/next" }));
        ok(await act({ action: "goto", url: origin + "/" }));
        expect(await seen()).toMatchObject({ password: false, search: true });
        ok(
          await act({
            action: "press",
            selector: "#search",
            key: "ControlOrMeta+a",
          }),
        );
      },
    );
  },
  90_000,
);

live(
  "a child frame whose read gives no answer masks its own fields and not the page's",
  async () => {
    await withHeldReads(
      async ({ act, origin, hold, limits, seen, fieldType }) => {
        const { ok } = expectations(act);
        ok(await act({ action: "goto", url: origin + "/framed" }));
        expect((await seen()).text).toContain("child-text");
        limits.scan = 50;
        hold.set("child");
        ok(await act({ action: "click", selector: "#eye" }));
        expect(hold.held()).toBeGreaterThan(0);
        limits.scan = 5000;
        hold.release();
        expect(await fieldType()).toBe("text");
        const { password, search, text } = await seen();
        expect({ password, search }).toEqual({ password: false, search: true });
        expect(text).toContain('"Child"');
        expect(text).not.toContain("child-text");
      },
    );
  },
  60_000,
);
