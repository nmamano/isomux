// The app on Android, against the office of mobile/test/office.ts:
//
//   node mobile/test/android.ts <folder for the screenshots>
//
// Only a real phone shows these: the web view's user agent, its cookies, the
// phone's keys, and what the app lets out of the office's address.

import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";
import {
  browserInFront,
  clearApp,
  disconnect,
  goBack,
  goHome,
  inFront,
  picture,
  screenshot,
  startApp,
  tapIcon,
  tapNative,
} from "./android-app.ts";

const OFFICE = "http://localhost:4170";
const DOOR = "http://localhost:4171";
const MICROPHONE_OFFICE = "http://localhost:4174";
// Nothing listens there.
const NOBODY = "http://localhost:4172";

const folder = process.argv[2];
if (!folder) throw new Error("usage: node mobile/test/android.ts <folder>");

const press = (page: Page, action: string) =>
  page.locator(`[data-action="${action}"]`).click();
const atStep = (page: Page, step: string) =>
  page.locator(`#screen[data-step="${step}"]`).waitFor();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The emulator draws a page some time after the page has changed.
async function shot(name: string) {
  await wait(2_000);
  await screenshot(folder, name);
}

async function until(what: string, isTrue: () => Promise<boolean>) {
  const deadline = Date.now() + 30_000;
  while (!(await isTrue())) {
    if (Date.now() > deadline) throw new Error(`not in 30 s: ${what}`);
    await wait(500);
  }
}

// The door has no code before the mail with it arrives.
async function ask(path: string): Promise<string> {
  let answer = "";
  await until(`an answer at ${path}`, async () => {
    const res = await fetch(DOOR + path);
    answer = await res.text();
    return res.ok;
  });
  return answer;
}

// Only a signed-in office has it.
const isSignedIn = (office: Page) =>
  office.locator("[data-overview-tab]").waitFor();

// The colours of 40 x 40 points of the phone's picture. A page of the app
// reads the PNG.
async function colours(page: Page): Promise<number[]> {
  const png = (await picture()).toString("base64");
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(40, 40).getContext("2d")!;
    canvas.imageSmoothingEnabled = false;
    canvas.drawImage(image, 0, 0, 40, 40);
    const { data } = canvas.getImageData(0, 0, 40, 40);
    return [...new Uint32Array(data.buffer)];
  }, png);
}

// `enter` brings the signed-in office. The phone draws it some time after the
// page has it: until then it shows the page before, or 2 or 3 colours. A
// drawn office has over 300.
async function entersOffice(
  office: Page,
  name: string,
  enter: () => Promise<void>,
) {
  const before = await colours(office);
  await enter();
  await isSignedIn(office);
  await until(`a drawn office for ${name}`, async () => {
    const now = await colours(office);
    const changed = now.filter((colour, i) => colour !== before[i]).length;
    return changed > now.length / 2 && new Set(now).size > 150;
  });
  await shot(name);
}

// While the browser starts, it opens itself again and comes over whatever is in
// front by then. So this waits until one screen of it stays.
async function browserStays(from: string) {
  let screen: string | null = null;
  let since = 0;
  await until(`the browser, from ${from}`, async () => {
    const now = await browserInFront();
    if (now !== screen) {
      screen = now;
      since = Date.now();
    }
    return screen !== null && Date.now() - since >= 2_000;
  });
}

async function backToOffice() {
  await tapIcon();
  await until("the office in front", async () => {
    return (await inFront()) === ".OfficeActivity";
  });
}

async function look(first: Page, address: string) {
  await first.locator("input").fill(address);
  await press(first, "look");
}

// Finds the office, checks what the screen says of it, and opens it. consent:
// the app asks before the first office of an install, and only then.
async function openOffice(
  app: Awaited<ReturnType<typeof startApp>>,
  address: string,
  {
    consent,
    name = "Test office",
    origin = OFFICE,
  }: { consent: boolean; name?: string; origin?: string },
): Promise<Page> {
  const first = await app.firstScreen();
  await look(first, address);
  await atStep(first, "found");
  assert.equal(await first.locator("[data-name]").textContent(), name);
  assert.equal(await first.locator("[data-origin]").textContent(), origin);
  await press(first, "open");
  if (consent) {
    await atStep(first, "consent");
    await shot("1-consent");
    await press(first, "agree");
  }
  return app.office(origin);
}

async function wrongAddresses() {
  await clearApp();
  const first = await (await startApp()).firstScreen();
  await atStep(first, "type");
  await shot("1-first-screen");
  for (const [address, refusal] of [
    // Chrome alone reads this as a host, "my%20office".
    ["my office", "invalid"],
    [DOOR, "notOffice"],
    [NOBODY, "unreachable"],
  ]) {
    await look(first, address);
    await first.locator(`[data-refusal="${refusal}"]`).waitFor();
    await shot(`1-${refusal}`);
  }
}

async function signInByCode() {
  await clearApp();
  const office = await openOffice(await startApp(), OFFICE, { consent: true });
  await office.locator('input[name="email"]').fill("ana@example.com");
  await shot("2-sign-in");
  await office.locator('form[action="/auth/email-link"] button').click();
  const code = office.locator('input[name="code"]');
  await code.waitFor();
  await code.fill(await ask("/code"));
  await entersOffice(office, "2-office", () =>
    office.locator('form[action="/auth/email-code"] button').click(),
  );
  // The office's page gets nothing of the app; the app's own page does.
  const bridge = (page: Page) =>
    page.evaluate(() =>
      ["Capacitor", "androidBridge"].filter((name) => name in window),
    );
  assert.deepEqual(await bridge(office), []);

  // The office stays open behind the phone's home screen.
  await office.evaluate(() => {
    document.documentElement.dataset.samePage = "";
  });
  await goHome();
  await until("the home screen", async () => !(await inFront()));
  await backToOffice();
  await office.locator("html[data-same-page]").waitFor({ timeout: 5_000 });
  await shot("2-after-home");
  // Nothing came over it.
  assert.equal(await inFront(), ".OfficeActivity");

  // The app ends as when a person swipes it away. Its next start opens the
  // office with no tap: still signed in.
  await goHome();
  await until("the home screen", async () => !(await inFront()));
  const app = await startApp();
  const again = await app.office(OFFICE);
  await isSignedIn(again);
  const first = await app.firstScreen();
  assert.deepEqual(await bridge(first), ["Capacitor", "androidBridge"]);

  await staysInTheOffice(again);

  // Back from the office's first page. It does not open again.
  await goBack();
  await atStep(first, "offices");
  await shot("2-back");
  assert.equal(await inFront(), ".MainActivity");
  await atStep(first, "offices");

  await press(first, "pick");
  await comesBackFromACrash(app, first, await app.office(OFFICE));
  await removesTheOffice(app);
}

// It asks for a sign-in again: the next person who holds the phone does not
// get into it.
async function removesTheOffice(app: Awaited<ReturnType<typeof startApp>>) {
  const first = await app.firstScreen();
  await atStep(first, "offices");
  await press(first, "remove");
  await shot("2-remove");
  await press(first, "remove-yes");
  await atStep(first, "type");
  const office = await openOffice(app, OFFICE, { consent: false });
  await office.locator('input[name="email"]').waitFor();
  assert.equal(await office.locator("[data-overview-tab]").count(), 0);
}

// The app's web views share one page process. When it ends, Android makes the
// first screen again under the open office: no second office opens over it.
// Each web view must answer for it, or Android ends the app: also the window
// that staysInTheOffice opened, and one that still waits for its address.
async function comesBackFromACrash(
  app: Awaited<ReturnType<typeof startApp>>,
  first: Page,
  office: Page,
) {
  await isSignedIn(office);
  await office.evaluate(() => {
    const button = document.createElement("button");
    button.id = "wait";
    button.style.cssText = "position:fixed;inset:30% 10%;z-index:2147483647";
    button.onclick = () => {
      button.remove();
      if (window.open("about:blank", "_blank"))
        document.documentElement.dataset.windowWaits = "";
    };
    document.body.append(button);
  });
  await office.locator("#wait").click({ noWaitAfter: true });
  await office.locator("html[data-window-waits]").waitFor();
  const session = await office.context().newCDPSession(office);
  // A page that crashes does not answer.
  void session.send("Page.crash").catch(() => {});
  await until(
    "the end of both pages",
    async () => first.isClosed() && office.isClosed(),
  );
  await isSignedIn(await app.office(OFFICE));
  // Android draws the new first screen only when the person goes back to it, so
  // until then nothing of it is visible.
  await (
    await app.firstScreen()
  )
    .locator('#screen[data-step="offices"]')
    .waitFor({ state: "attached" });
  assert.equal(await inFront(), ".OfficeActivity");
  await shot("2-after-crash");
  await goBack();
  await until("the first screen", async () => {
    return (await inFront()) === ".MainActivity";
  });
}

// Another address opens in the phone's browser, also from a window that gets
// its address after a request, as the sign-in at a provider does.
async function staysInTheOffice(office: Page) {
  // The link comes last: the app gives its navigation to the browser, so for
  // Playwright it never ends, and most calls to this page then wait for it.
  for (const from of ["a window", "a link"]) {
    await isSignedIn(office);
    const before = office.url();
    await office.evaluate(
      ({ from, address }) => {
        const button = document.createElement("button");
        button.id = "leave";
        button.style.cssText =
          "position:fixed;inset:30% 10%;z-index:2147483647";
        button.onclick = () => {
          button.remove();
          if (from === "a link") {
            location.href = address;
            return;
          }
          const popup = window.open("about:blank", "_blank");
          setTimeout(() => {
            if (popup) popup.location.href = address;
          }, 1_000);
        };
        document.body.append(button);
      },
      { from, address: `${DOOR}/` },
    );
    await office.locator("#leave").click({ noWaitAfter: true });
    await browserStays(from);
    await backToOffice();
    assert.equal(office.url(), before, from);
  }
  await shot("2-after-browser");
}

async function signInByLink() {
  await clearApp();
  const app = await startApp();
  const office = await openOffice(app, await ask("/link"), { consent: true });
  const accept = office.locator('form[action="/auth/accept"] button');
  await accept.waitFor();
  await shot("3-link");
  // "Copy the link and open it in your browser" is for another app's view.
  assert.equal(await office.locator("[data-in-app-notice]").count(), 0);
  await entersOffice(office, "3-office", () => accept.click());
}

// The app asks before an office first uses the microphone, and after a yes the
// phone asks once more by itself. Removed, the office has no yes any more.
async function asksForTheMicrophone() {
  await clearApp();
  const app = await startApp();
  const open = (consent: boolean) =>
    openOffice(app, MICROPHONE_OFFICE, {
      consent,
      name: "Microphone office",
      origin: MICROPHONE_OFFICE,
    });
  const agree = await ask("/text/mobile.consent.agree");
  const decline = await ask("/text/mobile.consent.decline");
  const page = await open(true);
  const askNow = (page: Page) =>
    page.locator("button").click({ noWaitAfter: true });
  const answer = async (page: Page, count: number) => {
    const line = page.getByText(`answer ${count}:`);
    await line.waitFor();
    const text = (await line.textContent())!;
    console.log("MICROPHONE", text);
    return text.replace(/^answer \d+: /, "");
  };

  await askNow(page);
  await shot("4-microphone");
  await tapNative(decline);
  assert.equal(await answer(page, 1), "NotAllowedError");
  // A no holds for this one time.
  await askNow(page);
  await tapNative(agree);
  await tapNative("permission_allow_foreground_only_button");
  // The emulator can have no microphone: that is another error.
  assert.notEqual(await answer(page, 2), "NotAllowedError");
  await askNow(page);
  assert.notEqual(await answer(page, 3), "NotAllowedError");

  await goBack();
  const first = await app.firstScreen();
  await atStep(first, "offices");
  await press(first, "remove");
  await press(first, "remove-yes");
  await atStep(first, "type");
  const again = await open(false);
  await askNow(again);
  await tapNative(decline);
  assert.equal(await answer(again, 1), "NotAllowedError");
}

// Each one starts from a fresh install, also after a red one.
for (const scenario of [
  wrongAddresses,
  signInByCode,
  signInByLink,
  asksForTheMicrophone,
]) {
  try {
    await scenario();
    console.log(`PASSED ${scenario.name}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`FAILED ${scenario.name}`, error);
    await shot(`failed-${scenario.name}`);
  }
}
await disconnect();
