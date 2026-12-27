// The app on Android, against the office of mobile/test/office.ts:
//
//   node mobile/test/android.ts <folder for the screenshots>
//
// Only a real phone shows these: the web view's user agent, its cookies, the
// phone's keys, and what the app lets out of the office's address.

import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";
import {
  clearApp,
  disconnect,
  goBack,
  goHome,
  inFront,
  picture,
  screenshot,
  startApp,
  tapIcon,
} from "./android-app.ts";

const OFFICE = "http://localhost:4170";
const DOOR = "http://localhost:4171";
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

// Finds the office, checks what the screen says of it, and opens it.
async function openOffice(
  app: Awaited<ReturnType<typeof startApp>>,
  address: string,
): Promise<Page> {
  const first = await app.firstScreen();
  await look(first, address);
  await atStep(first, "found");
  assert.equal(await first.locator("[data-name]").textContent(), "Test office");
  assert.equal(await first.locator("[data-origin]").textContent(), OFFICE);
  await press(first, "open");
  return app.office(OFFICE);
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
  const office = await openOffice(await startApp(), OFFICE);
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

  // The app ends as when a person swipes it away: still signed in.
  await goHome();
  await until("the home screen", async () => !(await inFront()));
  const app = await startApp();
  const first = await app.firstScreen();
  await atStep(first, "found");
  assert.deepEqual(await bridge(first), ["Capacitor", "androidBridge"]);
  await press(first, "open");
  const again = await app.office(OFFICE);
  await isSignedIn(again);

  await staysInTheOffice(again);

  // Back from the office's first page.
  await goBack();
  await atStep(first, "found");
  await shot("2-back");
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
    await until(`the browser, from ${from}`, async () => !(await inFront()));
    await backToOffice();
    assert.equal(office.url(), before, from);
  }
  await shot("2-after-browser");
}

async function signInByLink() {
  await clearApp();
  const app = await startApp();
  const office = await openOffice(app, await ask("/link"));
  const accept = office.locator('form[action="/auth/accept"] button');
  await accept.waitFor();
  await shot("3-link");
  // "Copy the link and open it in your browser" is for another app's view.
  assert.equal(await office.locator("[data-in-app-notice]").count(), 0);
  await entersOffice(office, "3-office", () => accept.click());
}

// Each one starts from a fresh install, also after a red one.
for (const scenario of [wrongAddresses, signInByCode, signInByLink]) {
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
