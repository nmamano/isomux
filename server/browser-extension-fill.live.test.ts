// The fill action through the extension in a real Chrome.

import { test, expect, spyOn } from "bun:test";
import { PASSWORD_MASK } from "./browser-frames";
import * as passwords from "./browser-passwords";
import {
  decodePng,
  expectations,
  html,
  withOfferedTab,
  type Timed,
} from "./test-support/offered-tab";

const DEADLINE_MS = 5000;

// One field per rule of the key-by-key choice. Each keydown is logged with
// its time, by field id.
const FIELDS_PAGE = `<!doctype html><title>Fields</title>
<input id="text" value="old"> <input id="notype"> <input id="email" type="email">
<input id="url" type="url"> <input id="tel" type="tel"> <input id="password" type="password">
<textarea id="area"></textarea> <textarea id="lines"></textarea>
<input id="accent">
<input id="search" type="search"> <input id="number" type="number">
<input id="combo" role="combobox"> <input id="listed" list="choices"><datalist id="choices"><option value="x"></datalist>
<input id="auto" aria-autocomplete="list"> <input id="autonone" aria-autocomplete="none">
<div id="edit" contenteditable="true"></div>
<input id="mask"> <input class="dup" id="dup1"> <input class="dup" id="dup2">
<input id="arm"> <input id="late" disabled>
<p><button id="press" style="width:120px;height:40px">Press</button></p>
<script>
const keys = (window.keys = {});
document.addEventListener("keydown", (event) => {
  (keys[event.target.id] ??= []).push({ at: event.timeStamp, trusted: event.isTrusted });
}, true);
// A mask that puts the caret first at each key: typed text comes out reversed.
document.getElementById("mask").addEventListener("keydown", (event) => event.target.setSelectionRange(0, 0));
// Typing "go" into #arm enables #late 1 s later.
document.getElementById("arm").addEventListener("input", (event) => {
  if (event.target.value === "go") setTimeout(() => (document.getElementById("late").disabled = false), 1000);
});
const presses = (window.presses = []);
let down = 0;
const press = document.getElementById("press");
press.addEventListener("mousedown", (event) => { down = event.timeStamp; });
press.addEventListener("mouseup", (event) => {
  const box = press.getBoundingClientRect();
  presses.push({
    hold: event.timeStamp - down,
    dx: event.clientX - (box.left + box.width / 2),
    dy: event.clientY - (box.top + box.height / 2),
    trusted: event.isTrusted,
  });
});
</script>`;

const FIELDS_DEADLINE_MS = 10_000;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "fill types plain text into text fields key by key, keeps one fill elsewhere, and a click holds the press",
  async () => {
    await withOfferedTab(
      () => html(FIELDS_PAGE),
      async ({ act, setupPage }) => {
        const { ok } = expectations(act);
        const rows: [string, string, boolean][] = [
          ["#text", "hello world", true],
          ["#notype", "abc", true],
          ["#email", "a@b.co", true],
          ["#url", "http://x.test", true],
          ["#tel", "555 0100", true],
          ["#password", "s3cret!", true],
          ["#area", "short note", true],
          ["#autonone", "abc", true],
          ["#accent", "caf\u00e9", false],
          ["#lines", "a\nb", false],
          ["#search", "abc", false],
          ["#number", "42", false],
          ["#combo", "abc", false],
          ["#listed", "abc", false],
          ["#auto", "abc", false],
          ["#edit", "abc", false],
        ];
        for (const [selector, text] of rows)
          ok(await act({ action: "fill", selector, text }));
        // The mask reverses typed text: the fill after the keys fixes it.
        ok(await act({ action: "fill", selector: "#mask", text: "abc" }));
        // A field that cannot take focus yet gets the text once it can, and
        // no key goes to the field that has the focus.
        ok(await act({ action: "fill", selector: "#arm", text: "go" }));
        ok(await act({ action: "fill", selector: "#late", text: "xyz" }));
        // A selector with two matches fills the first, as before.
        ok(await act({ action: "fill", selector: ".dup", text: "abc" }));
        const seen = await setupPage.evaluate(() => {
          const value = (id: string) => {
            const el = document.getElementById(id)!;
            return el instanceof HTMLInputElement ||
              el instanceof HTMLTextAreaElement
              ? el.value
              : el.textContent;
          };
          const keys = (
            window as unknown as {
              keys: Record<string, { at: number; trusted: boolean }[]>;
            }
          ).keys;
          const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
          return Object.fromEntries(
            ids.map((id) => [id, { value: value(id), keys: keys[id] ?? [] }]),
          );
        });
        console.log(
          "Fill keys:",
          JSON.stringify(
            Object.fromEntries(
              Object.entries(seen).map(([id, f]) => [id, f.keys.length]),
            ),
          ),
        );
        for (const [selector, text, keyed] of rows) {
          const field = seen[selector.slice(1)]!;
          expect({
            selector,
            value: field.value,
            keys: field.keys.length,
          }).toEqual({
            selector,
            value: text,
            keys: keyed ? text.length : 0,
          });
        }
        expect(seen.mask).toEqual({
          value: "abc",
          keys: [expect.anything(), expect.anything(), expect.anything()],
        });
        expect({ arm: seen.arm!.value, late: seen.late!.value }).toEqual({
          arm: "go",
          late: "xyz",
        });
        expect({
          dup1: seen.dup1!.value,
          dup1Keys: seen.dup1!.keys.length,
          dup2: seen.dup2!.value,
        }).toEqual({ dup1: "abc", dup1Keys: 3, dup2: "" });
        // Real key events, about 80 ms apart.
        const typed = seen.text!.keys;
        expect(typed.every((key) => key.trusted)).toBe(true);
        const gaps = typed.slice(1).map((key, i) => key.at - typed[i]!.at);
        console.log("Key gaps:", JSON.stringify(gaps));
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(70);

        // Each click holds the press 50 to 120 ms, at the button's centre.
        for (let i = 0; i < 5; i++)
          ok(await act({ action: "click", selector: "#press" }));
        const presses = await setupPage.evaluate(
          () =>
            (
              window as unknown as {
                presses: {
                  hold: number;
                  dx: number;
                  dy: number;
                  trusted: boolean;
                }[];
              }
            ).presses,
        );
        console.log("Presses:", JSON.stringify(presses));
        expect(presses).toHaveLength(5);
        for (const press of presses) {
          expect(press.trusted).toBe(true);
          // Event times have coarse steps; the upper bound allows for the
          // bridge's round trip.
          expect(press.hold).toBeGreaterThanOrEqual(45);
          expect(press.hold).toBeLessThan(200);
          expect(Math.abs(press.dx)).toBeLessThanOrEqual(1);
          expect(Math.abs(press.dy)).toBeLessThanOrEqual(1);
        }
      },
      FIELDS_DEADLINE_MS,
    );
  },
  60_000,
);

// How long after the click on #spawn the page adds the #later field.
const LATE_FIELD_MS = 5000;
const LONG_PAGE = `<!doctype html><title>Long</title>
<input id="b30"> <input id="b80"> <button id="spawn">Spawn</button>
<script>
const keys = (window.keys = {});
document.addEventListener("keydown", (event) => {
  (keys[event.target.id] ??= []).push(event.timeStamp);
}, true);
document.getElementById("spawn").addEventListener("click", () => {
  setTimeout(() => {
    const field = document.createElement("input");
    field.id = "later";
    document.body.append(field);
  }, ${LATE_FIELD_MS});
});
</script>`;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "fill types long plain text key by key when the keys fit in the time the action has left, and fills it once when they do not",
  async () => {
    await withOfferedTab(
      () => html(LONG_PAGE),
      async ({ act, setupPage }) => {
        const { ok } = expectations(act);
        const text = (length: number) =>
          "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);
        // About 3.9 s of keys: they fit in the deadline after the field
        // checks, the reserve and the read-back.
        ok(await act({ action: "fill", selector: "#b30", text: text(30) }));
        // About 10.4 s of keys: more than the whole deadline.
        ok(await act({ action: "fill", selector: "#b80", text: text(80) }));
        // The field comes 5 s after the click. The keys for 50 characters
        // fit in the deadline when the fill starts, but not in the time left
        // when the field takes the focus.
        ok(await act({ action: "click", selector: "#spawn" }));
        const later = await act({
          action: "fill",
          selector: "#later",
          text: text(50),
        });
        // The fill waited for the field.
        expect(later.elapsed).toBeGreaterThanOrEqual(LATE_FIELD_MS - 1000);
        ok(later);
        const seen = await setupPage.evaluate(() =>
          ["b30", "b80", "later"].map((id) => ({
            id,
            value: (document.getElementById(id) as HTMLInputElement).value,
            keys:
              (window as unknown as { keys: Record<string, number[]> }).keys[id]
                ?.length ?? 0,
          })),
        );
        expect(seen).toEqual([
          { id: "b30", value: text(30), keys: 30 },
          { id: "b80", value: text(80), keys: 0 },
          { id: "later", value: text(50), keys: 0 },
        ]);
      },
      FIELDS_DEADLINE_MS,
    );
  },
  60_000,
);

// Task ed1532b6: a fill on a remote Chrome cost ~470 ms a key, not the
// estimated 130 ms. The keys ran into the deadline and left a cut value.
// Here each keydown holds the page ~1.9 s, which the estimate does not see.
// After 10 keys (~21 s), the last 5 keys fit at the estimate (0.65 s) but
// not at the measured cost (~10 s, past the deadline).
const SLOW_KEY_MS = 1900;
const SLOW_DEADLINE_MS = 27_500;
const SLOW_KEYS_PAGE = `<!doctype html><title>Slow keys</title>
<input id="slow">
<script>
const keys = (window.keys = []);
document.getElementById("slow").addEventListener("keydown", () => {
  keys.push(performance.now());
  const until = performance.now() + ${SLOW_KEY_MS};
  while (performance.now() < until);
});
</script>`;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "fill sets the whole text at once when the keys turn out slower than the estimate",
  async () => {
    await withOfferedTab(
      () => html(SLOW_KEYS_PAGE),
      async ({ act, setupPage }) => {
        const { ok } = expectations(act);
        // 15 keys at the estimate (~2 s) fit in the deadline; at the real
        // cost (~2 s each, ~30 s) they do not.
        const text = "abcdefghijklmno";
        const filled = await act({ action: "fill", selector: "#slow", text });
        ok(filled);
        expect(filled.elapsed).toBeLessThan(SLOW_DEADLINE_MS);
        const seen = await setupPage.evaluate(() => ({
          value: (document.getElementById("slow") as HTMLInputElement).value,
          keys: (window as unknown as { keys: number[] }).keys,
        }));
        console.log("Slow keys:", seen.keys.length);
        expect(seen.value).toBe(text);
        // The fill started with keys (the estimate let them in), and the
        // keys were really slow: the case this test is about.
        expect(seen.keys.length).toBeGreaterThan(0);
        expect(seen.keys.length).toBeLessThan(text.length);
        const gaps = seen.keys.slice(1).map((at, i) => at - seen.keys[i]!);
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(SLOW_KEY_MS);
      },
      SLOW_DEADLINE_MS,
    );
  },
  90_000,
);

// Fields that do not keep the whole text: a length limit, page scripts that
// cut or change the value after the input, browser value sanitization, and
// fields that leave the page after the input.
const CHECKED_PAGE = `<!doctype html><title>Checked</title>
<input id="max" maxlength="20" value="keep"> <textarea id="maxarea" maxlength="20"></textarea>
<input id="max20" maxlength="20"> <input id="num" type="number" maxlength="2">
<input id="cut"> <input id="cutfill"> <input id="upper">
<input id="email" type="email"> <input id="lines"> <input id="crlf">
<input id="vanish"> <input id="vanishkeys">
<script>
const keys = (window.keys = {});
document.addEventListener("keydown", (event) => {
  keys[event.target.id] = (keys[event.target.id] ?? 0) + 1;
}, true);
const $ = (id) => document.getElementById(id);
// 100 ms after each input, the page cuts the value to 10 characters.
for (const id of ["cut", "cutfill"])
  $(id).addEventListener("input", (event) => {
    setTimeout(() => (event.target.value = event.target.value.slice(0, 10)), 100);
  });
// 100 ms after each input, the page changes the value to upper case.
$("upper").addEventListener("input", (event) => {
  setTimeout(() => (event.target.value = event.target.value.toUpperCase()), 100);
});
// The field leaves the page 50 ms after the input.
$("vanish").addEventListener("input", (event) => {
  setTimeout(() => event.target.remove(), 50);
});
// The field leaves the page when the last key is in.
$("vanishkeys").addEventListener("input", (event) => {
  if (event.target.value === "abc") event.target.remove();
});
</script>`;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "fill reports a field that does not keep the whole text, and only that",
  async () => {
    await withOfferedTab(
      () => html(CHECKED_PAGE),
      async ({ act, setupPage }) => {
        const { ok, failed } = expectations(act);
        const ascii = (length: number) =>
          "abcdefghij".repeat(Math.ceil(length / 10)).slice(0, length);
        // Not plain ASCII: the one-fill path.
        const accented = "é".repeat(30);
        const fill = (selector: string, text: string) =>
          act({ action: "fill", selector, text });
        const refused = (timed: Timed) => {
          const result = failed(timed);
          expect(result.code).toBe("action_failed");
          return result.error;
        };

        // A length limit refuses the text before any input, and the error
        // names the limit. Keys and one fill alike.
        expect(refused(await fill("#max", ascii(30)))).toContain("20");
        expect(refused(await fill("#maxarea", accented))).toContain("20");
        // Text at the limit fits; a number field has no limit in Chrome.
        ok(await fill("#max20", ascii(20)));
        ok(await fill("#num", "123"));

        // A page script cuts the value after the input: the error gives how
        // much of the text the field holds. Keys and one fill alike.
        const cut = refused(await fill("#cut", ascii(30)));
        expect(cut).toContain("10");
        expect(cut).toContain("30");
        expect(cut).not.toContain(ascii(10));
        const cutFill = refused(await fill("#cutfill", accented));
        expect(cutFill).toContain("10");
        expect(cutFill).toContain("30");
        // A page script changes the value after the input: another error,
        // which does not echo the value.
        const upper = refused(await fill("#upper", "abcdef"));
        expect(upper).not.toBe(cut);
        expect(upper.toLowerCase()).not.toContain("abcdef");

        // The browser's own handling is not a change: an email field drops
        // the spaces at the ends, and a one-line field takes a line break
        // as a space.
        ok(await fill("#email", " a@b.co "));
        ok(await fill("#lines", "a\nb"));
        ok(await fill("#crlf", "a\r\nb"));

        // A field that leaves the page after the input answers at once.
        const vanish = await fill("#vanish", accented);
        ok(vanish);
        expect(vanish.elapsed).toBeLessThan(FIELDS_DEADLINE_MS / 2);
        const vanishKeys = await fill("#vanishkeys", "abc");
        ok(vanishKeys);
        expect(vanishKeys.elapsed).toBeLessThan(FIELDS_DEADLINE_MS / 2);

        const seen = await setupPage.evaluate(() => {
          const value = (id: string) =>
            (document.getElementById(id) as HTMLInputElement | null)?.value ??
            null;
          return {
            values: Object.fromEntries(
              ["max", "maxarea", "max20", "num", "email", "lines", "crlf"].map(
                (id) => [id, value(id)],
              ),
            ),
            gone: [value("vanish"), value("vanishkeys")],
            keys: (window as unknown as { keys: Record<string, number> }).keys,
          };
        });
        expect(seen.values).toEqual({
          max: "keep",
          maxarea: "",
          max20: ascii(20),
          num: "123",
          email: "a@b.co",
          lines: "a b",
          crlf: "a b",
        });
        expect(seen.gone).toEqual([null, null]);
        // The refused keyed text sent no key; the others took the keyed
        // path this test means.
        expect({
          max: seen.keys.max ?? 0,
          max20: seen.keys.max20 ?? 0,
          cut: (seen.keys.cut ?? 0) > 0,
          upper: (seen.keys.upper ?? 0) > 0,
          email: (seen.keys.email ?? 0) > 0,
          vanishkeys: seen.keys.vanishkeys ?? 0,
        }).toEqual({
          max: 0,
          max20: 20,
          cut: true,
          upper: true,
          email: true,
          vanishkeys: 3,
        });
      },
      FIELDS_DEADLINE_MS,
    );
  },
  90_000,
);

// Task 5a6b5acb: a password that a page shows after a "Show password" click
// stays out of every read, screenshot and clipboard route. The Show click is
// the agent's first input: it puts the value in, as Chrome gives a saved
// password to the page at the first click, and turns the field to
// type=text. The field's id needs CSS escapes. The Token field, a text
// field with a password autocomplete token, holds a value while the password
// shows: a screenshot covers it too.
const SHOWN_SECRET = "Hunter 2@x!";
const SHOW_PASSWORD_PAGE = String.raw`<!doctype html><title>Sign in</title>
<style>input{display:block;width:700px;font:bold 40px monospace}#search{color:rgb(0,160,0)}</style>
<input type=password id="p&quot;w\x" aria-label="Password" style="color:rgb(255,0,0)">
<button type=button id=eye>Show</button>
<input autocomplete="current-password" aria-label="Token" id=token style="color:rgb(255,0,0)">
<input id=search aria-label="Search" value="green-text">
<button type=button id=say>Say</button>
<button type=button id=go>Sign in</button>
<script>
const pw = document.getElementById('p"w\\x');
eye.onclick = () => {
  if (!pw.value) pw.value = ${JSON.stringify(SHOWN_SECRET)};
  pw.type = pw.type === "password" ? "text" : "password";
  token.value = pw.type === "text" ? "token-secret" : "";
};
say.onclick = () => alert("Your password is " + pw.value);
go.onclick = () => {
  location.href = "/next?a=" + encodeURIComponent(pw.value) + "&" + new URLSearchParams({ b: pw.value });
};
</script>`;

test.skipIf(process.env.ISOMUX_TEST_BROWSER_EXTENSION !== "1")(
  "a password the page shows after a Show click stays out of reads, screenshots, dialogs, urls and the clipboard",
  async () => {
    await withOfferedTab(
      (url) => {
        if (url.pathname !== "/next") return html(SHOW_PASSWORD_PAGE);
        const b = (url.searchParams.get("b") ?? "").replace(/[<&]/g, "");
        return html(
          `<!doctype html><title>Welcome ${b}</title><h1>Welcome ${b}</h1><input id=search aria-label="Search">`,
        );
      },
      async ({ act, setupPage }) => {
        const { ok, failed } = expectations(act);
        const field = () =>
          setupPage.evaluate(() => {
            const pw = document.getElementById('p"w\\x') as HTMLInputElement;
            return { type: pw.type, value: pw.value };
          });
        const search = () =>
          setupPage.evaluate(
            () => (document.getElementById("search") as HTMLInputElement).value,
          );
        const PW = "input[aria-label=Password]";
        const press = (selector: string, key: string) =>
          act({ action: "press", selector, key });
        const leaks = (text: string, value: string) =>
          [
            value,
            encodeURIComponent(value),
            new URLSearchParams({ b: value }).toString().slice(2),
          ].filter((form) => text.includes(form));

        // The first click is the agent's first action: no read or scan
        // before it saw the field with a value.
        ok(await act({ action: "click", selector: "#eye" }));
        expect(await field()).toEqual({ type: "text", value: SHOWN_SECRET });

        const shown = ok(await act({ action: "snapshot" })).snapshot!;
        expect(shown).toContain(`textbox "Password": ${PASSWORD_MASK}`);
        expect(leaks(shown, SHOWN_SECRET)).toEqual([]);

        // The password fields' text is red and the search text green: the
        // green shows that the shot draws input text, and no red may show.
        const shot = decodePng(ok(await act({ action: "screenshot" })).png!);
        let red = 0;
        let green = 0;
        for (let y = 0; y < shot.height; y++)
          for (let x = 0; x < shot.width; x++) {
            const [r, g, b] = shot.pixel(x, y);
            if (r > 180 && g < 80 && b < 80) red++;
            if (g > 120 && r < 80 && b < 80) green++;
          }
        expect(green).toBeGreaterThan(0);
        expect(red).toBe(0);

        // No copy or cut while the password shows.
        failed(await press(PW, "ControlOrMeta+a"));
        failed(await press(PW, "ControlOrMeta+c"));
        failed(await press(PW, "Shift+Delete"));
        expect(await field()).toEqual({ type: "text", value: SHOWN_SECRET });

        const said = ok(await act({ action: "click", selector: "#say" }));
        expect(said.dialogs).toHaveLength(1);
        expect(leaks(said.dialogs![0].message, SHOWN_SECRET)).toEqual([]);

        // A part of the value left in the shown field is masked too.
        ok(await press(PW, "Home"));
        ok(await press(PW, "Delete"));
        ok(await press(PW, "Delete"));
        const rest = SHOWN_SECRET.slice(2);
        expect(await field()).toEqual({ type: "text", value: rest });
        const cut = ok(await act({ action: "snapshot" })).snapshot!;
        expect(cut).toContain(`textbox "Password": ${PASSWORD_MASK}`);
        expect(leaks(cut, rest)).toEqual([]);

        // Hidden again, a paste gives no part of the password. Then the
        // clipboard is shown to work through the agent's presses while no
        // password shows: copy, clear, paste.
        ok(await act({ action: "click", selector: "#eye" }));
        expect((await field()).type).toBe("password");
        ok(await act({ action: "fill", selector: "#search", text: "" }));
        ok(await press("#search", "ControlOrMeta+v"));
        const pasted = await search();
        const parts = Array.from({ length: SHOWN_SECRET.length - 3 }, (_, i) =>
          SHOWN_SECRET.slice(i, i + 4),
        );
        expect(parts.filter((part) => pasted.includes(part))).toEqual([]);
        ok(
          await act({
            action: "fill",
            selector: "#search",
            text: "probe-text",
          }),
        );
        ok(await press("#search", "ControlOrMeta+a"));
        ok(await press("#search", "ControlOrMeta+c"));
        ok(await act({ action: "fill", selector: "#search", text: "" }));
        ok(await press("#search", "ControlOrMeta+v"));
        expect(await search()).toBe("probe-text");

        // The value in a GET url, in its title and in the next document.
        const next = ok(await act({ action: "click", selector: "#go" }));
        expect(next.url).toContain("/next?a=");
        expect(leaks(next.url, rest)).toEqual([]);
        expect(next.title).toStartWith("Welcome");
        expect(leaks(next.title, rest)).toEqual([]);
        const text = ok(await act({ action: "text" })).text!;
        expect(text).toContain("Welcome");
        expect(leaks(text, rest)).toEqual([]);
        const tabs = ok(await act({ action: "tabs" }));
        expect(tabs.tabs!.some((tab) => tab.url.includes("/next?a="))).toBe(
          true,
        );
        expect(leaks(JSON.stringify(tabs), rest)).toEqual([]);

        // A scan that fails refuses a Control press and a screenshot; the
        // same actions run once it answers again.
        const scan = spyOn(passwords, "scanPasswordFields").mockRejectedValue(
          new Error("scan failed"),
        );
        try {
          failed(await press("#search", "ControlOrMeta+a"));
          failed(await act({ action: "screenshot" }));
          expect(scan).toHaveBeenCalled();
        } finally {
          scan.mockRestore();
        }
        ok(await press("#search", "ControlOrMeta+a"));
        ok(await act({ action: "screenshot" }));
      },
      DEADLINE_MS,
    );
  },
  90_000,
);
