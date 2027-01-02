// The app on Android, against the office of mobile/test/office.ts:
//
//   node mobile/test/android.ts <folder for the screenshots>
//
// Only a real phone shows these: the web view's user agent, its cookies, the
// phone's keys, and what the app lets out of the office's address.

import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import {
  allow,
  banners,
  browserInFront,
  callNotification,
  clearApp,
  closeApp,
  closeNotifications,
  disconnect,
  downloaded,
  everySound,
  goBack,
  google,
  goHome,
  hasLockScreen,
  inFront,
  keepsScreenOn,
  keptPhotos,
  letDownload,
  lockScreen,
  makeFiles,
  nativeScreen,
  noNotification,
  notificationDump,
  notifications,
  officeState,
  openLink,
  openNotifications,
  openNotificationSettings,
  pickFile,
  picture,
  runningApp,
  screenshot,
  service,
  shareFiles,
  shareWith,
  startApp,
  swipeNotification,
  takePhoto,
  takesLinks,
  tapBundle,
  tapIcon,
  tapNative,
  tapNotification,
  tellApp,
  turnVoiceEngine,
  unlockScreen,
  voiceEngine,
  wakeScreen,
  warmBrowser,
} from "./android-app.ts";
import { MAX_UPLOAD_BYTES } from "../../shared/types/chat.ts";

const OFFICE = "http://localhost:4170";
const DOOR = "http://localhost:4171";
const MICROPHONE_OFFICE = "http://localhost:4174";
const CALL_OFFICE = "http://localhost:4175";
const PUSH_OFFICE = "http://localhost:4177";
const OLDER_OFFICE = "http://localhost:4178";
const SHARE_OFFICE = "http://localhost:4179";
const FILES_OFFICE = "http://localhost:4180";
const COMPANY_OFFICE = "http://localhost:4182";
// Nothing listens there.
const NOBODY = "http://localhost:4172";

const folder = process.argv[2];
if (!folder) throw new Error("usage: node mobile/test/android.ts <folder>");

const press = (page: Page | Locator, action: string) =>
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

// "#rrggbb" of the phone's picture above and below the page.
async function bars(page: Page): Promise<string[]> {
  const png = (await picture()).toString("base64");
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(1, 1).getContext("2d")!;
    return [0.002, 0.998].map((y) => {
      const [x, top] = [image.width / 2, Math.floor(image.height * y)];
      canvas.drawImage(image, x, top, 1, 1, 0, 0, 1, 1);
      const [red, green, blue] = canvas.getImageData(0, 0, 1, 1).data;
      return (
        "#" +
        [red, green, blue]
          .map((part) => part.toString(16).padStart(2, "0"))
          .join("")
      );
    });
  }, png);
}

async function barsAre(page: Page, color: string) {
  let seen: string[] = [];
  await until(`bars of ${color}`, async () => {
    seen = await bars(page);
    return seen.every((bar) => bar === color);
  }).catch((error: Error) => {
    throw new Error(`${error.message}; they are ${seen.join(" and ")}`);
  });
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
  // The office tells the app its color.
  const color = await office
    .locator('meta[name="theme-color"]')
    .getAttribute("content");
  await barsAre(office, color!);
  // The office's page gets nothing of Capacitor; the app's own page does.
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

  // Back closes the chat, and from the office's first page it leads to the list of
  // offices. The page with the button, loaded again, would end a call.
  const chat = office.locator("[data-members-chat-list]");
  await office.locator("[data-lobby-chat-fab]").click();
  await chat.waitFor();
  await goBack();
  await chat.waitFor({ state: "detached" });
  await isSignedIn(office);
  await goBack();
  await atStep(await app.firstScreen(), "offices");
  assert.equal(await inFront(), ".MainActivity");
}

// What another app shares while the office asks for a sign-in waits for its page.
async function sharesAcrossTheSignIn() {
  await clearApp();
  const app = await startApp();
  const office = await openOffice(app, await ask("/link"), { consent: true });
  const accept = office.locator('form[action="/auth/accept"] button');
  await accept.waitFor();
  await shareWith("TEXT", "Look at this");
  await wait(3_000);
  assert.equal(await inFront(), ".OfficeActivity");
  await accept.click();
  await office
    .getByText(await ask("/text/appShare.title"))
    .first()
    .waitFor();
  await shot("3-share");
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

// The page tells the app of a call: Android then keeps the microphone while the
// app is out of sight, shows a notification, and asks before Back ends the call.
async function tellsTheAppOfACall() {
  await clearApp();
  await allow("RECORD_AUDIO");
  await allow("POST_NOTIFICATIONS");
  const app = await startApp();
  const first = await app.firstScreen();
  const end = await ask("/text/mobile.call.end");
  const stay = await ask("/text/mobile.cancel");
  const question = await ask("/text/mobile.call.leave");
  const before = Number(await ask("/last-words"));
  let page = await openOffice(app, CALL_OFFICE, {
    consent: true,
    name: "Call office",
    origin: CALL_OFFICE,
  });
  const says = (text: string) =>
    page.getByText(text, { exact: true }).last().waitFor();
  const tap = (name: string) =>
    page.getByRole("button", { name, exact: true }).click({
      noWaitAfter: true,
    });
  const serviceIs = (wanted: string) =>
    until(`the service: ${wanted}`, async () => (await service()) === wanted);
  const questionIsGone = () =>
    until("no question any more", async () => {
      const screen = await nativeScreen();
      return screen !== "" && !screen.includes(question);
    });
  const pickAgain = async () => {
    await atStep(first, "offices");
    await until("the end of the old page", async () => page.isClosed());
    await press(first, "pick");
    page = await app.office(CALL_OFFICE);
    await says("heard hello android");
  };

  await says("heard hello android");
  assert.equal(await service(), "none");
  await tap("Call");
  await serviceIs("microphone");
  await barsAre(page, "#336699");
  assert.match((await callNotification()) ?? "", /mId='calls'[^}]*mSound=null/);
  try {
    await hasLockScreen(true);
    await lockScreen();
    await wait(5_000);
    assert.equal(await service(), "microphone");
    // The person can end the call there: Android leaves out what it takes for silent.
    await wakeScreen();
    await until("the call on the lock screen", async () =>
      (await nativeScreen()).includes("Call with Ana"),
    );
    await shot("5-locked");
  } finally {
    await unlockScreen();
    await hasLockScreen(false);
  }
  await goHome();
  await until("the home screen", async () => !(await inFront()));
  await openNotifications();
  await until("the notification", async () =>
    (await nativeScreen()).includes("Call with Ana"),
  );
  await shot("5-notification");
  await tapNative("Call with Ana");
  await until("the office in front", async () => {
    return (await inFront()) === ".OfficeActivity";
  });
  // The same page, with the same call.
  assert.equal(await page.getByText("load 1", { exact: true }).count(), 1);
  assert.equal(await service(), "microphone");
  await openNotifications();
  await tapNative(end);
  await says("call off");
  await serviceIs("none");
  await closeNotifications();
  assert.equal(await inFront(), ".OfficeActivity");

  await tap("Call");
  await serviceIs("microphone");
  await goBack();
  await shot("5-leave");
  await tapNative(stay);
  // A Back while the question closes reaches nothing.
  await questionIsGone();
  assert.equal(await inFront(), ".OfficeActivity");
  assert.equal(await service(), "microphone");
  await goBack();
  await tapNative(end);
  await atStep(first, "offices");
  await serviceIs("none");
  // The page still sent what waited: from the notification, and from here.
  assert.equal(Number(await ask("/last-words")), before + 2);

  await pickAgain();
  await tap("Call with no end");
  await serviceIs("microphone");
  await goBack();
  await tapNative(end);
  await until("the first screen", async () => {
    return (await inFront()) === ".MainActivity";
  });
  await serviceIs("none");

  // The call ends while the app asks: the person stays.
  await pickAgain();
  await tap("Short call");
  await serviceIs("microphone");
  await goBack();
  await until("the question", async () => {
    return (await nativeScreen()).includes(question);
  });
  await says("call off");
  await questionIsGone();
  assert.equal(await inFront(), ".OfficeActivity");

  // A new page has no call, and nothing to ask.
  await tap("Call");
  await serviceIs("microphone");
  await tap("Load again");
  await says("load 2");
  await serviceIs("none");
  await barsAre(page, "#0a0e16");
  await goBack();

  await pickAgain();
  await tap("Call");
  await serviceIs("microphone");
  await tap("Agent file");
  await says("file: isomuxApp undefined, heard 0");
  assert.equal(await service(), "none");
}

// ----- notifications -----

// Presses a button of a push office and waits for what its page then says.
async function pushes(page: Page, button: string, says?: string) {
  await page
    .getByRole("button", { name: button, exact: true })
    .click({ noWaitAfter: true });
  if (says) await hears(page, says);
}
const hears = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).waitFor();

const devices = async (office: string) =>
  JSON.parse(await ask(`/devices/${new URL(office).port}`)) as {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }[];

interface Payload {
  title: string;
  body?: string;
  tag?: string;
  url?: string;
  renotify?: boolean;
}
// A message of the office for the newest address that its page got.
async function message(office: string, payload: Payload) {
  const query = encodeURIComponent(JSON.stringify(payload));
  const answer = await ask(`/message/${new URL(office).port}?${query}`);
  return JSON.parse(answer) as { o: string; m: string };
}
const notified = (title: string, office = "") =>
  until(`the notification "${title}"`, async () =>
    (await notifications()).some(
      (one) => one.title === title && one.tag.startsWith(office),
    ),
  );
async function send(office: string, payload: Payload) {
  await tellApp(await message(office, payload));
  await notified(payload.title);
  // Android gives an app one sound in a second.
  await wait(1_200);
}

// The registrations of this scenario that the app asked Google for, or ended.
const newest = async (office: string) => {
  const { endpoint, keys } = (await devices(office)).at(-1)!;
  const [, phone, id] =
    /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/([\w-]+):([\w-]{22})$/.exec(
      endpoint,
    )!;
  return { phone, id, keys };
};
const googleHeard = async (line: string) => (await google()).includes(line);

// The app asks for each office, and then the phone once for the whole app. The
// registration outlives the app's end, and a new address keeps its keys.
async function turnsNotificationsOn() {
  await clearApp();
  let app = await startApp();
  const yes = await ask("/text/mobile.push.allow");
  const no = await ask("/text/mobile.consent.decline");
  const key = `key of ${new URL(PUSH_OFFICE).port}`;
  const before = (await google()).length;
  let page = await openOffice(app, PUSH_OFFICE, {
    consent: true,
    name: "Push office",
    origin: PUSH_OFFICE,
  });
  await hears(page, "heard hello");
  await pushes(page, "State", "state off");

  await pushes(page, "On");
  await until("the question with the address", async () =>
    (await nativeScreen()).includes(PUSH_OFFICE),
  );
  await shot("6-question");
  await tapNative(no);
  await hears(page, "on off");
  // The phone's own question: after the first no it asks again.
  await pushes(page, "On");
  await tapNative(yes);
  await tapNative("permission_deny_button");
  await hears(page, "on off");
  await pushes(page, "On");
  await tapNative(yes);
  await tapNative(
    "permission_deny_and_dont_ask_again_button",
    "permission_deny_button",
  );
  await hears(page, "on denied");
  await pushes(page, "State", "state denied");
  assert.equal((await google()).length, before);

  // As a yes in the phone's settings.
  await allow("POST_NOTIFICATIONS");
  await pushes(page, "State", "state off");
  for (const why of ["no-google", "refused", "no-answer"]) {
    await tellApp({ google: why });
    await pushes(page, "On");
    await tapNative(yes);
    await hears(page, `on failed ${why}`);
  }
  await tellApp({ google: "answers" });
  await pushes(page, "On");
  await tapNative(yes);
  await hears(page, "on on device");
  const first = await newest(PUSH_OFFICE);
  assert.equal(first.phone, "test-phone-1");
  assert.ok(await googleHeard(`get ${first.id} ${key}`));
  // It is on: no question, and the same address.
  await pushes(page, "On", "on on device");
  assert.deepEqual(await newest(PUSH_OFFICE), first);

  // Google gives the phone a new address, and the next start finds it.
  await tellApp({ phone: "test-phone-2" });
  app = await startApp();
  page = await app.office(PUSH_OFFICE);
  await until("the new address", async () => {
    await pushes(page, "State", "state on device");
    return (await newest(PUSH_OFFICE)).phone === "test-phone-2";
  });
  assert.deepEqual(await newest(PUSH_OFFICE), {
    ...first,
    phone: "test-phone-2",
  });
  // The page that is open hears hello for it, and nothing asks to open the office.
  assert.ok(await noNotification());

  // Off and on at once gives another one, and so do new keys of the office.
  // Google hears of each end.
  await pushes(page, "Off and on");
  await tapNative(yes);
  await hears(page, "on on device");
  const second = await newest(PUSH_OFFICE);
  assert.notEqual(second.id, first.id);
  assert.notDeepEqual(second.keys, first.keys);
  await until("the first end", () => googleHeard(`end ${first.id} ${key}`));
  await pushes(page, "New key", "state off");
  await until("the second end", () => googleHeard(`end ${second.id} ${key}`));
  await pushes(page, "State", "state off");
  await pushes(page, "On");
  await tapNative(yes);
  await hears(page, "on on device");

  // Off while Google does not answer: it hears of the end at the next start.
  const third = await newest(PUSH_OFFICE);
  await tellApp({ google: "no-answer" });
  await pushes(page, "Off", "off off");
  await wait(1_000);
  assert.ok(!(await googleHeard(`end ${third.id} ${key}`)));
  await tellApp({ google: "answers" });
  app = await startApp();
  page = await app.office(PUSH_OFFICE);
  await until("the third end", () => googleHeard(`end ${third.id} ${key}`));
  await pushes(page, "On");
  await tapNative(yes);
  await hears(page, "on on device");

  // The person switches them off in the phone's settings.
  await openNotificationSettings();
  await tapNative("All Isomux notifications");
  await shot("6-settings");
  app = await startApp();
  page = await app.office(PUSH_OFFICE);
  await pushes(page, "State", "state denied device");
}

// The office and the app then know nothing of each other, and the office asks for a
// new sign-in, also after a new start.
async function signsOut() {
  await clearApp();
  await allow("POST_NOTIFICATIONS");
  let app = await startApp();
  let office = await openOffice(app, await ask("/link"), { consent: true });
  await entersOffice(office, "16-office", () =>
    office.locator('form[action="/auth/accept"] button').click(),
  );
  const button = async (key: string) =>
    office.getByRole("button", {
      name: await ask(`/text/${key}`),
      exact: true,
    });
  const opens = async (page: string) => {
    await (await button("sidebar.show")).click();
    await office.locator(`[data-sidebar-nav="${page}"]`).click();
  };
  const phones = (count: string) =>
    until(`${count} phones`, async () => (await ask("/phones")) === count);
  const before = (await google()).length;

  await opens("settings");
  await (await button("settings.part.notifications")).click();
  await office.locator('[data-testid="push-toggle"]').click();
  await tapNative(await ask("/text/mobile.push.allow"));
  await office.locator('[data-testid="push-toggle"][data-on="true"]').waitFor();
  await phones("1");
  const [asked, ...more] = (await google()).slice(before);
  assert.match(asked, /^get /);
  assert.deepEqual(more, []);
  await shot("16-on");

  await (await button("sidebar.office")).click();
  await opens("settings");
  await (await button("common.signOut")).click();
  await (await button("common.confirmQuestion")).click();
  const signIn = 'form[action="/auth/email-link"] button';
  await office.locator(signIn).waitFor();
  await shot("16-out");
  await phones("0");
  await until("the end at Google", () =>
    googleHeard(asked.replace(/^get/, "end")),
  );

  app = await startApp();
  office = await app.office(OFFICE);
  await office.locator(signIn).waitFor();
  assert.equal(await office.locator("[data-overview-tab]").count(), 0);
}

// Read aloud with the phone's own voice, which the office's page uses under the browser's
// names (ui/app-speech.ts).
async function readsAloud() {
  await clearApp();
  await allow("RECORD_AUDIO");
  await allow("POST_NOTIFICATIONS");
  const app = await startApp();
  const office = await openOffice(app, await ask("/link"), { consent: true });
  await entersOffice(office, "17-office", () =>
    office.locator('form[action="/auth/accept"] button').click(),
  );
  const voices = () =>
    office.evaluate(() =>
      typeof speechSynthesis === "undefined"
        ? null
        : speechSynthesis
            .getVoices()
            .map(({ name, lang }) => `${name} ${lang}`),
    );
  const engine = await voiceEngine();
  assert.ok(engine, "the phone has no voice");
  await until("voices", async () => ((await voices()) ?? []).length > 0);
  const names = (await voices())!;
  console.log(`VOICES ${engine}: ${names.length}, ${names.join(", ")}`);
  for (const name of names) assert.doesNotMatch(name, /network|-language /);
  assert.ok(names.some((name) => / en-[A-Z]{2}$/.test(name)));

  // What the page hears of its texts, each with its number.
  await office.evaluate(() => {
    const page = window as unknown as {
      heard: string[];
      say(text: string): void;
    };
    page.heard = [];
    let count = 0;
    page.say = (text) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const mine = ++count;
      utterance.lang = "en-US";
      for (const type of ["start", "end", "error"] as const)
        utterance[`on${type}`] = () => void page.heard.push(`${mine} ${type}`);
      speechSynthesis.speak(utterance);
    };
  });
  const say = (text: string) =>
    office.evaluate(
      (said) => (window as unknown as { say(text: string): void }).say(said),
      text,
    );
  const heard = () =>
    office.evaluate(() => (window as unknown as { heard: string[] }).heard);
  const hearsOf = (...events: string[]) =>
    until(events.join(", "), async () => {
      const all = await heard();
      return events.every((event) => all.includes(event));
    }).catch(async (error: Error) => {
      throw new Error(`${error.message}; heard ${(await heard()).join(", ")}`);
    });
  const leave = async () => {
    await goHome();
    await officeIs("stop");
  };
  const comeBack = async () => {
    await backToOffice();
    await officeIs("start");
  };
  const LONG = "I can put it on the list for you. ".repeat(60);

  await say("Good morning.");
  await hearsOf("1 start", "1 end");

  // It ends with the person's leave: also the text that waits.
  await say(LONG);
  await say("Two eggs.");
  await hearsOf("2 start");
  await leave();
  await hearsOf("2 error", "3 error");
  await say("Nobody is here.");
  await hearsOf("4 error");
  await comeBack();

  await say(LONG);
  await hearsOf("5 start");
  await office.evaluate(() => speechSynthesis.cancel());
  await say("Good evening.");
  await hearsOf("5 error", "6 start", "6 end");
  assert.deepEqual(await heard(), [
    ...["1 start", "1 end"],
    ...["2 start", "2 error", "3 error"],
    "4 error",
    ...["5 start", "5 error"],
    ...["6 start", "6 end"],
  ]);

  // The person turns the phone's voice off, and on again.
  try {
    await leave();
    await turnVoiceEngine(engine, false);
    await comeBack();
    await until("no voice", async () => (await voices()) === null);
  } finally {
    await turnVoiceEngine(engine, true);
  }
  await leave();
  await comeBack();
  await until("voices", async () => ((await voices()) ?? []).length > 0);

  // Behind the lock a call reads on, and the sound ends with the call.
  const call = async (on: boolean) => {
    await office.evaluate(
      `isomuxApp.postMessage('{"type":"call","on":${on},"text":"Call"}')`,
    );
    const wanted = on ? "microphone" : "none";
    await until(
      `the service: ${wanted}`,
      async () => (await service()) === wanted,
    );
  };
  await call(true);
  try {
    await lockScreen();
    await wait(5_000);
    await say("Good night.");
    await hearsOf("7 start", "7 end");
    await say(LONG);
    await hearsOf("8 start");
    await call(false);
    await hearsOf("8 error");
  } finally {
    await unlockScreen();
  }
}

// Android stops and starts the office only some time after another screen shows. The
// page cannot tell: a connected test keeps it "visible".
const officeIs = (wanted: string) =>
  until(`the office: ${wanted}`, async () => (await officeState()) === wanted);
const screenMayGoOff = () =>
  until("the screen may go off", async () => !(await keepsScreenOn()));
const screenStaysOn = () => until("the screen stays on", keepsScreenOn);

async function newOffice() {
  await clearApp();
  await allow("RECORD_AUDIO");
  await allow("POST_NOTIFICATIONS");
  const app = await startApp();
  const office = await openOffice(app, await ask("/link"), { consent: true });
  await office.locator('form[action="/auth/accept"] button').click();
  await isSignedIn(office);
  return office;
}

// The screen stays on while the page reads, and only then. A connected test itself keeps
// the screen on, and hides what the app wants: so the page is alone here.
async function keepsTheScreenOn() {
  const office = await newOffice();
  await until("a voice", () =>
    office.evaluate(
      () =>
        typeof speechSynthesis !== "undefined" &&
        speechSynthesis.getVoices().length > 0,
    ),
  );
  // Twelve seconds with no sound, then a text, and so on.
  await office.evaluate((text) => {
    const later = () =>
      setTimeout(() => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = "en-US";
        utterance.onend = utterance.onerror = later;
        speechSynthesis.speak(utterance);
      }, 12_000);
    later();
  }, "I can put it on the list for you. ".repeat(8));
  await office.context().close();
  await screenMayGoOff();
  await screenStaysOn();
  await screenMayGoOff();
  // The person leaves in the middle of a text.
  await screenStaysOn();
  await goHome();
  await officeIs("stop");
  await screenMayGoOff();
  await backToOffice();
  await officeIs("start");
  await screenMayGoOff();
  await screenStaysOn();
  await lockScreen();
  await officeIs("stop");
  await unlockScreen();
  await officeIs("start");
  await screenMayGoOff();
  await screenStaysOn();
  await screenMayGoOff();
}

// A call asks for the screen as ui/voice-call/active-call.ts does, also when the person
// comes back from the lock. Android can then keep the screen on for good.
async function freesTheScreenAfterACall() {
  const office = await newOffice();
  await office.evaluate(() => {
    const { isomuxApp } = window as unknown as {
      isomuxApp: { postMessage(message: string): void };
    };
    const call = (on: boolean) =>
      isomuxApp.postMessage(JSON.stringify({ type: "call", on, text: "Call" }));
    let lock: WakeLockSentinel | undefined;
    const hold = async () => {
      lock = await navigator.wakeLock.request("screen");
    };
    setTimeout(() => {
      call(true);
      void hold();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        void hold();
        setTimeout(() => {
          call(false);
          void lock?.release();
        }, 15_000);
      });
    }, 10_000);
  });
  await office.context().close();
  await screenMayGoOff();
  await until("a call", async () => (await service()) === "microphone");
  await screenStaysOn();
  await lockScreen();
  await officeIs("stop");
  await unlockScreen();
  await officeIs("start");
  await screenStaysOn();
  await until("no call", async () => (await service()) === "none");
  await screenMayGoOff();
}

// Two offices, and Google gives the phone a new address. The page of the open
// one tells its office; the other one needs the person.
async function asksToOpenAnOffice() {
  await clearApp();
  await allow("POST_NOTIFICATIONS");
  let app = await startApp();
  const yes = await ask("/text/mobile.push.allow");
  const reopen = await ask("/text/mobile.push.reopen");
  const page = await openOffice(app, OLDER_OFFICE, {
    consent: true,
    name: "Older office",
    origin: OLDER_OFFICE,
  });
  await pushes(page, "On");
  await tapNative(yes);
  await hears(page, "on on device");
  const { id } = await newest(OLDER_OFFICE);
  await goBack();
  const first = await app.firstScreen();
  await atStep(first, "offices");
  await press(first, "add");
  const push = await openOffice(app, PUSH_OFFICE, {
    consent: false,
    name: "Push office",
    origin: PUSH_OFFICE,
  });
  await pushes(push, "On");
  await tapNative(yes);
  await hears(push, "on on device");

  await tellApp({ phone: "test-phone-2" });
  app = await startApp();
  await app.office(PUSH_OFFICE);
  await notified(reopen, id);
  const [line, ...more] = await notifications();
  assert.deepEqual([line.office, more], ["Older office", []]);
  await openNotifications();
  await shot("6-reopen");
  await closeNotifications();

  // It goes when that office's page asks, however the person got there.
  await goBack();
  const list = await app.firstScreen();
  await atStep(list, "offices");
  await press(list.locator(`[data-office="${OLDER_OFFICE}"]`), "pick");
  const older = await app.office(OLDER_OFFICE);
  await pushes(older, "State", "state on device");
  await until("no notification", noNotification);
  assert.equal((await newest(OLDER_OFFICE)).phone, "test-phone-2");
}

// Two offices. A tap leads to the right one, with the app closed or in another
// office, and no office shows more than it may.
async function showsNotifications() {
  await clearApp();
  await everySound();
  await allow("RECORD_AUDIO");
  let app = await startApp();
  const yes = await ask("/text/mobile.push.allow");
  let page = await openOffice(app, PUSH_OFFICE, {
    consent: true,
    name: "Push office",
    origin: PUSH_OFFICE,
  });
  await pushes(page, "On");
  await tapNative(yes);
  await tapNative("permission_allow_button");
  await hears(page, "on on device");
  await goBack();
  let first = await app.firstScreen();
  await atStep(first, "offices");
  await press(first, "add");
  let older = await openOffice(app, OLDER_OFFICE, {
    consent: false,
    name: "Older office",
    origin: OLDER_OFFICE,
  });
  // The phone said yes for the whole app: only the app asks for this office.
  await pushes(older, "On");
  await tapNative(yes);
  await hears(older, "on on device");

  // Two notifications: each one leads to its own place.
  const body = "é".repeat(1_300);
  // About as long as an office sends.
  await send(PUSH_OFFICE, { title: "First", body, url: "/one" });
  await send(OLDER_OFFICE, { title: "Second", body: "Hello", url: "/two?a=2" });
  await openNotifications();
  await shot("6-notifications");
  await closeNotifications();
  const [one, two] = ["First", "Second"].map(async (title) =>
    (await notifications()).find((it) => it.title === title)!,
  );
  // Android itself cuts a long text.
  assert.ok((await one).text.startsWith("é".repeat(500)));
  assert.equal((await one).office, "Push office");
  assert.equal((await one).sound, true);
  assert.deepEqual(
    { ...(await two), tag: "" },
    {
      tag: "",
      title: "Second",
      text: "Hello",
      office: "Older office",
      logo: true,
      sound: true,
      importance: 4,
    },
  );
  await tapNotification("First");
  page = await app.office(PUSH_OFFICE);
  await hears(page, "at /one");
  assert.deepEqual(
    (await notifications()).map((it) => it.title),
    ["Second"],
  );
  await tapNotification("Second");
  older = await app.office(OLDER_OFFICE);
  await hears(older, "at /two?a=2");
  await until("no notification", noNotification);

  // Its page does not know "open": the app loads the address, and never leaves
  // the office for it.
  await send(OLDER_OFFICE, { title: "Away", url: `//${new URL(DOOR).host}/` });
  await tapNotification("Away");
  await until("another page", async () => !older.url().endsWith("/two?a=2"));
  assert.equal(new URL(older.url()).origin, OLDER_OFFICE);

  await send(OLDER_OFFICE, { title: "Swiped" });
  await swipeNotification("Swiped");
  await until("no notification", noNotification);
  // A tap on the closed bundle does what the app's icon does.
  await send(PUSH_OFFICE, { title: "Left", url: "/left" });
  await send(OLDER_OFFICE, { title: "Right", url: "/right" });
  const [screen, address] = [await inFront(), older.url()];
  await goHome();
  await tapBundle("Right");
  await until("the app", async () => (await inFront()) === screen);
  assert.equal(older.url(), address);
  await until("no notification", noNotification);

  // The app is closed. The tap opens nothing at the next start.
  await closeApp();
  await send(PUSH_OFFICE, { title: "Cold", url: "/cold" });
  await tapNotification("Cold");
  app = await runningApp();
  page = await app.office(PUSH_OFFICE);
  await hears(page, "at /cold");
  app = await startApp();
  page = await app.office(PUSH_OFFICE);
  await hears(page, "at /");

  // The same tag takes the place of the one before, and only in its own office.
  await send(PUSH_OFFICE, {
    title: "Ask",
    tag: "a",
    url: "/a",
    renotify: true,
  });
  await send(OLDER_OFFICE, { title: "Other", tag: "a", renotify: true });
  await send(PUSH_OFFICE, {
    title: "Answered",
    tag: "a",
    url: "/answered",
    renotify: false,
  });
  const shown = (await notifications()).map((it) => [it.title, it.sound]);
  assert.deepEqual(shown.sort(), [
    ["Answered", false],
    ["Other", true],
  ]);

  // This page knows "open". With a call, the app asks first.
  await pushes(page, "Call");
  await until("the call", async () => (await service()) === "microphone");
  await tapNotification("Answered");
  const question = await ask("/text/mobile.call.leave");
  // Only then: the call's own notification has the same button.
  const asks = () =>
    until("the question", async () =>
      (await nativeScreen()).includes(question),
    );
  await asks();
  await tapNative(await ask("/text/mobile.call.end"));
  await hears(page, "call off");
  await hears(page, "heard open /answered");
  // The person stays, and that tap is over. The next one goes on when the call
  // ends by itself under the question.
  const ends = () =>
    page.evaluate(`isomuxApp.postMessage('{"type":"call","on":false}')`);
  for (const stays of [true, false]) {
    await pushes(page, "Call");
    await until("the call", async () => (await service()) === "microphone");
    await send(PUSH_OFFICE, { title: "Under a call", url: "/under" });
    await tapNotification("Under a call");
    await asks();
    if (stays) {
      await tapNative(await ask("/text/mobile.cancel"));
      // The slow phone takes the tap some time later.
      await until("no question any more", async () => {
        const screen = await nativeScreen();
        return screen !== "" && !screen.includes(question);
      });
    }
    await ends();
    await until("no call", async () => (await service()) === "none");
    if (!stays) await hears(page, "heard open /under");
    else {
      await wait(2_000);
      assert.equal(await page.getByText("heard open /under").count(), 0);
    }
  }
  // While a page loads, the tap waits for its hello.
  await pushes(page, "Load slowly");
  await hears(page, "at /slow");
  await send(PUSH_OFFICE, { title: "Soon", url: "/soon" });
  await tapNotification("Soon");
  await hears(page, "heard open /soon");

  // Recorded, it says nothing. What does not open, or has no title, says only
  // that something came.
  await pushes(page, "Record");
  const secret = await message(PUSH_OFFICE, { title: "Secret", body: "Text" });
  await tellApp(secret);
  await notified("Isomux", secret.o);
  const hidden = (await notifications()).find((it) =>
    it.tag.startsWith(secret.o),
  )!;
  assert.deepEqual([hidden.text, hidden.office, hidden.logo], ["", null, true]);
  const { o, m } = await message(OLDER_OFFICE, { title: "" });
  await tellApp({ o, m: secret.m });
  const unreadable = await ask("/text/mobile.push.unreadable");
  await notified(unreadable, o);
  await tellApp({ o, m });
  await until("the second one", async () => {
    const all = await notifications();
    return all.filter((it) => it.title === unreadable).length === 2;
  });

  // Off, an office's notifications go, and none comes after it.
  await pushes(page, "Off", "off off");
  await until("only the other office's", async () =>
    (await notifications()).every((it) => it.tag.startsWith(o)),
  );
  await tellApp(secret);
  await wait(3_000);
  const left = await notifications();
  assert.ok(left.length > 0 && left.every((it) => it.tag.startsWith(o)));
  // So do those of an office that the person takes out of the app. "Load slowly" left
  // one page behind.
  await goBack();
  await hears(page, "at /");
  await goBack();
  first = await app.firstScreen();
  await atStep(first, "offices");
  const row = first.locator(`[data-office="${OLDER_OFFICE}"]`);
  await row.locator('[data-action="remove"]').click();
  await row.locator('[data-action="remove-yes"]').click();
  await until("no notification", noNotification);
}

// ----- shares -----

// What the person shares from another app waits until the page of its office has
// read it.
async function takesWhatOtherAppsShare() {
  await clearApp();
  await allow("RECORD_AUDIO");
  // Else Android asks for it over the first call.
  await allow("POST_NOTIFICATIONS");
  await ask("/share/open");
  const tooOld = await ask("/text/mobile.share.tooOld");
  const close = await ask("/text/mobile.report.close");
  const shows = (text: string) =>
    until(`"${text}"`, async () => (await nativeScreen()).includes(text));
  const inOffice = () =>
    until("the office", async () => (await inFront()) === ".OfficeActivity");

  // With no office, each one waits for the first one.
  await shareWith("TEXT", "No office yet");
  const app = await runningApp();
  await until("the app", async () => (await inFront()) === ".MainActivity");
  await shareWith("TEXT", "One more");
  let first = await app.firstScreen();
  await first.locator("[data-shared]").waitFor();
  await shot("7-no-office");
  const page = await openOffice(app, SHARE_OFFICE, {
    consent: true,
    name: "Share office",
    origin: SHARE_OFFICE,
  });
  await hears(page, "shared, No office yet");
  // A new page hears of it again, until one has read it. Then the next one comes.
  await pushes(page, "Load again", "shared, No office yet");
  assert.equal(await page.getByText("shared, One more").count(), 0);
  await pushes(page, "Done", "shared, One more");
  await pushes(page, "Done");
  await pushes(page, "Load again", "heard hello");
  await wait(2_000);
  assert.equal(await page.getByText(/^shared/).count(), 0);

  // Another app must not make ours give what only ours can read.
  await shareWith("STREAM", "file:///proc/self/cmdline");
  await shows(await ask("/text/mobile.share.failed"));
  await tapNative(close);
  await inOffice();

  // The largest file that an office takes, and one that is too large.
  const hashes = await makeFiles({
    "small.txt": 600_000,
    "full.bin": MAX_UPLOAD_BYTES,
    "large.bin": MAX_UPLOAD_BYTES + 1,
  });
  await shareFiles(["small.txt", "full.bin", "large.bin"]);
  await page
    .getByText(
      "shared, " +
        `full.bin application/octet-stream ${MAX_UPLOAD_BYTES}, ` +
        `large.bin application/octet-stream ${MAX_UPLOAD_BYTES + 1}, ` +
        "small.txt text/plain 600000",
      { exact: true },
    )
    .waitFor({ timeout: 120_000 });
  await inOffice();
  await pushes(page, "Read", `small.txt: ${hashes["small.txt"]}`);
  await hears(page, "full.bin: 10 bytes, last true");
  await hears(page, "large.bin: error");
  await pushes(page, "Done");

  // Of two offices, the person picks one, also from the other one.
  await goBack();
  first = await app.firstScreen();
  await atStep(first, "offices");
  await press(first, "add");
  let older = await openOffice(app, OLDER_OFFICE, {
    consent: false,
    name: "Older office",
    origin: OLDER_OFFICE,
  });
  await hears(older, "heard hello");
  const share = async (text: string, name: string, origin: string) => {
    await shareWith("TEXT", text);
    await shows(origin);
    if (text === "Picked") await shot("7-choose");
    // As the phone writes the end of a line.
    await tapNative(`${name}&#10;${origin}`);
  };
  await share("Picked", "Share office", SHARE_OFFICE);
  const other = await app.office(SHARE_OFFICE);
  await hears(other, "shared, Picked");
  await pushes(other, "Done");

  // A call goes on when the person shares to its own office. Before another
  // office, the app asks. This one does not know "share".
  await pushes(other, "Call");
  await until("the call", async () => (await service()) === "microphone");
  await share("In a call", "Share office", SHARE_OFFICE);
  await hears(other, "shared, In a call");
  await inOffice();
  assert.equal(await service(), "microphone");
  for (const text of ["To the older one", "Once more"]) {
    await share(text, "Older office", OLDER_OFFICE);
    await shows(await ask("/text/mobile.call.leave"));
    await tapNative(await ask("/text/mobile.cancel"));
    await inOffice();
  }
  assert.equal(await service(), "microphone");
  await other.evaluate(`isomuxApp.postMessage('{"type":"call","on":false}')`);
  await until("no call", async () => (await service()) === "none");
  const opensTheOlderOne = async () => {
    await goBack();
    await atStep(await app.firstScreen(), "offices");
    await until("the end of the old page", async () => older.isClosed());
    await press(
      (await app.firstScreen()).locator(`[data-office="${OLDER_OFFICE}"]`),
      "pick",
    );
    older = await app.office(OLDER_OFFICE);
  };
  await opensTheOlderOne();
  await shows(tooOld);
  await shot("7-too-old");
  await tapNative(close);
  // A Back while it closes reaches nothing.
  await until("no message any more", async () => {
    const screen = await nativeScreen();
    return screen !== "" && !screen.includes(tooOld);
  });
  // It says so once for both.
  await opensTheOlderOne();
  await hears(older, "heard hello");
  await wait(3_000);
  const after = await nativeScreen();
  assert.ok(after !== "" && !after.includes(tooOld), after);

  // So does a page that says nothing for 20 seconds, but not a locked office: there
  // the share waits.
  await share("To a page that says nothing", "Share office", SHARE_OFFICE);
  const last = await app.office(SHARE_OFFICE);
  // What the person left there has waited, also for the shares to the other office.
  await hears(last, "shared, In a call");
  await pushes(last, "Done", "shared, To a page that says nothing");
  const answers = async (how: string) => {
    await ask(`/share/${how}`);
    // As the page itself does it.
    await last.evaluate("void setTimeout(() => location.reload(), 100)");
    if (how !== "open") await last.getByText(how, { exact: true }).waitFor();
  };
  await answers("locked");
  await wait(25_000);
  const screen = await nativeScreen();
  assert.ok(screen !== "" && !screen.includes(tooOld), screen);
  await answers("open");
  await hears(last, "shared, To a page that says nothing");
  await answers("silent");
  await shows(tooOld);
  await tapNative(close);
}

// ----- files -----

// What the person saves goes to Downloads, and they attach from the phone's picker.
async function savesAndAttachesFiles() {
  await clearApp();
  const page = await openOffice(await startApp(), FILES_OFFICE, {
    consent: true,
    name: "Files office",
    origin: FILES_OFFICE,
  });
  await hears(page, "heard hello");
  const holds = (name: string, text: string) =>
    until(
      `${name} in Downloads`,
      async () => (await downloaded(name)) === text,
    );
  const link = (name: string) =>
    page.getByRole("link", { name, exact: true }).click({ noWaitAfter: true });

  // Android loads this one itself, with the page's sign-in.
  await link("Download");
  await holds("réport.txt", "The report of Ana");
  await shot("8-saved");
  // The page makes the other one.
  await pushes(page, "Save");
  await holds("Chät 1.html", "<p>Grüße, 报告</p>");

  // With no file, the page still can ask again.
  const attach = async () => {
    await page.getByLabel("Attach").click({ noWaitAfter: true });
    await tapNative(await ask("/text/mobile.attach.file"));
    await until("the picker", async () => (await inFront()) === null);
  };
  await attach();
  await wait(2_000);
  await goBack();
  await hears(page, "attached nothing");
  await attach();
  await shot("8-picker");
  await pickFile("réport.txt");
  await hears(page, "attached réport.txt: The report of Ana");

  // The person switched Android's downloads off: that must not end the app.
  await letDownload(false);
  try {
    await link("Download");
    await wait(3_000);
    await shot("8-no-downloads");
    assert.equal(await inFront(), ".OfficeActivity");
    // All of it in one page: none of the files took its place.
    assert.equal(await page.getByText("heard hello").count(), 1);
    await hears(page, "attached nothing");
  } finally {
    await letDownload(true);
  }
}

// The phone's camera takes a photo for the page. Android asks for the camera only then,
// and each way out leaves a page that can ask again.
async function attachesAPhoto() {
  await clearApp();
  const page = await openOffice(await startApp(), FILES_OFFICE, {
    consent: true,
    name: "Files office",
    origin: FILES_OFFICE,
  });
  await hears(page, "heard hello");
  const photo = await ask("/text/mobile.attach.photo");
  let nothing = 0;
  const hearsNothing = async () => {
    await page.getByText("attached nothing").nth(nothing++).waitFor();
    await until(
      "the office",
      async () => (await inFront()) === ".OfficeActivity",
    );
    assert.deepEqual(await keptPhotos(), []);
  };
  const asks = async () => {
    await page.getByLabel("Attach").click({ noWaitAfter: true });
    await until("the choice", async () =>
      (await nativeScreen()).includes(photo),
    );
  };
  await asks();
  await shot("8-attach");
  await goBack();
  await hearsNothing();
  await asks();
  await tapNative(photo);
  await tapNative("permission_deny_button");
  await shot("8-no-camera");
  await hearsNothing();

  await asks();
  await tapNative(photo);
  await tapNative("permission_allow_foreground_only_button");
  const inCamera = () =>
    until("the camera", async () => (await inFront()) === null);
  await inCamera();
  await wait(3_000);
  await shot("8-camera");
  await goBack();
  await hearsNothing();

  await asks();
  await tapNative(photo);
  await inCamera();
  await takePhoto();
  await page
    .getByText(/^attached photo-\S+\.jpg: image\/jpeg, a picture$/)
    .waitFor();
  const [kept, ...more] = await keptPhotos();
  assert.ok(kept);
  assert.deepEqual(more, []);

  // Only our app reads that photo, so no other app can make us share it.
  await shareWith("STREAM", `content://com.isomux.app.photos/photos/${kept}`);
  const failed = await ask("/text/mobile.share.failed");
  await until("the refusal", async () =>
    (await nativeScreen()).includes(failed),
  );
  await tapNative(await ask("/text/mobile.report.close"));

  // A page that takes no photo gets the picker at once.
  await page.getByLabel("PDF").click({ noWaitAfter: true });
  await until("the picker", async () => (await inFront()) === null);
}

// ----- the scanner -----

// Android asks for the camera, and a no does not leave the person stuck. The unit
// test (mobile/web/first-screen.dom.test.ts) shows it a code.
async function opensTheCamera() {
  await clearApp();
  const first = await (await startApp()).firstScreen();
  await first.locator("input").fill("office.example");
  await press(first, "scan");
  await tapNative("permission_deny_button");
  await first.getByRole("alert").waitFor();
  await shot("9-no-camera");
  await press(first, "cancel");
  assert.equal(await first.locator("input").inputValue(), "office.example");
  await press(first, "scan");
  await tapNative("permission_allow_foreground_only_button");
  // The page's own rules let no test wait inside it.
  await until("the camera's picture", () =>
    first.evaluate(() => {
      const video = document.querySelector("video");
      return video !== null && video.videoWidth > 0 && !video.paused;
    }),
  );
  await shot("9-camera");
  await press(first, "cancel");
  await atStep(first, "type");
}

// ----- the demo -----

// "Open in the Isomux app": the app shows the office, and the person opens it.
async function opensALink() {
  await clearApp();
  await allow("RECORD_AUDIO");
  await allow("POST_NOTIFICATIONS");
  await takesLinks();
  const carried = (link: string) =>
    `https://isomux.com/open#${encodeURIComponent(link)}`;
  await openLink(carried(await ask("/link")));
  const app = await runningApp();
  const first = await app.firstScreen();
  const finds = async (origin: string) => {
    await atStep(first, "found");
    assert.equal(await first.locator("[data-origin]").textContent(), origin);
    await until("the first screen", async () => {
      return (await inFront()) === ".MainActivity";
    });
  };
  await finds(OFFICE);
  await shot("11-link");
  await press(first, "open");
  await press(first, "agree");
  const office = await app.office(OFFICE);
  await office.locator('form[action="/auth/accept"] button').click();
  await isSignedIn(office);

  // Without a link, the office stays. With one it goes, also for a link of its own.
  await openLink("https://isomux.com/open");
  await wait(3_000);
  // A slow phone still has LinkActivity in front then.
  await until("the office again", async () => {
    return (await inFront()) === ".OfficeActivity";
  });
  await openLink(carried(OFFICE));
  await finds(OFFICE);

  // With a call, the app asks first, and a "no" is the end of that link.
  await openLink(carried(CALL_OFFICE));
  await first.locator("[data-origin]", { hasText: CALL_OFFICE }).waitFor();
  await press(first, "open");
  const page = await app.office(CALL_OFFICE);
  await hears(page, "heard hello android");
  await page.getByRole("button", { name: "Call", exact: true }).click();
  await until("the call", async () => (await service()) === "microphone");
  const question = await ask("/text/mobile.call.leave");
  const asks = (isThere: boolean) =>
    until(`the question: ${isThere}`, async () => {
      const screen = await nativeScreen();
      return screen !== "" && screen.includes(question) === isThere;
    });
  await openLink(carried(OFFICE));
  await asks(true);
  await tapNative(await ask("/text/mobile.cancel"));
  await asks(false);
  assert.equal(await inFront(), ".OfficeActivity");
  assert.equal(await service(), "microphone");
  await openLink(carried(OFFICE));
  await asks(true);
  await tapNative(await ask("/text/mobile.call.end"));
  await finds(OFFICE);
}

// The page that a link or a notification opened has nothing of the office under it.
// Back there still closes the open side menu first, also over the chat that the
// person went on to.
async function closesTheMenuFirst() {
  await clearApp();
  const app = await startApp();
  const first = await app.firstScreen();
  const signIn = await openOffice(app, await ask("/link"), { consent: true });
  await signIn.locator('form[action="/auth/accept"] button').click();
  await isSignedIn(signIn);
  await goBack();
  await atStep(first, "offices");
  await until("the end of the old page", async () => signIn.isClosed());

  await ask("/question");
  await press(first, "add");
  const office = await openOffice(app, `${OFFICE}/inbox/asks`, {
    consent: false,
  });
  await office.locator("[data-ask-office-link]").click();
  const chat = office.locator(".log-view-shell");
  await chat.locator("[data-show-sidebar]").click();
  const menu = office.locator("[data-phone-sidebar]");
  await menu.waitFor();
  await shot("12-menu");
  await goBack();
  await menu.waitFor({ state: "detached" });
  await chat.waitFor();
  assert.equal(await inFront(), ".OfficeActivity");
  await shot("12-menu-closed");
  await goBack();
  await atStep(first, "offices");
  assert.equal(await inFront(), ".MainActivity");
}

// A page of the app, with no office. Back goes the way that the person came, step
// by step, and then out of the app.
async function opensTheDemo() {
  await clearApp();
  const first = await (await startApp()).firstScreen();
  await press(first, "demo");
  const demo = first.frameLocator("iframe");
  await demo.locator("[data-overview-tab]").waitFor();
  await shot("10-demo");
  const chat = demo.locator("[data-members-chat-list]");
  await demo.locator("[data-lobby-chat-fab]").click();
  await chat.waitFor();
  await shot("10-demo-chat");
  await goBack();
  await chat.waitFor({ state: "detached" });
  await atStep(first, "demo");
  await goBack();
  await atStep(first, "type");
  // The steps of the demo are over, also those that Back did not go through.
  await press(first, "demo");
  await demo.locator("[data-lobby-chat-fab]").click();
  await chat.waitFor();
  await press(first, "demo-close");
  await atStep(first, "type");
  assert.equal(await inFront(), ".MainActivity");
  await goBack();
  await until("the app behind", async () => (await inFront()) === null);
}

// The sign-in sheet is a stand-in here: the door says where it ends.
async function signsInWithTheCompany() {
  await clearApp();
  await takesLinks();
  const app = await startApp();
  const page = await openOffice(app, COMPANY_OFFICE, {
    consent: true,
    name: "Company office",
    origin: COMPANY_OFFICE,
  });
  await hears(page, "signed out");
  const sheets = async () => Number(await ask("/sheets"));
  const button = (name: string) =>
    page
      .getByRole("button", { name, exact: true })
      .click({ noWaitAfter: true });
  const before = await sheets();
  const opened = (count: number) =>
    until(`${count} sheets`, async () => (await sheets()) === before + count);

  const callbacks = async () => Number(await ask("/callbacks"));
  const none = await callbacks();

  // The person closes it. The page opens no second one by itself.
  await ask("/sheet-ends/closed");
  await button("Sign in twice");
  await opened(1);
  await wait(8_000);
  assert.equal(await sheets(), before + 1);

  // The answer to another sign-in. A real tap: the app waits for one after a closed
  // sheet, and Playwright's click goes past the app to the page.
  await ask("/sheet-ends/with-another-state");
  await tapNative("Sign in");
  await opened(2);
  await wait(3_000);

  // The office signs in at another address of its own.
  await ask("/sheet-ends/at-another-office");
  await button("Sign in");
  const words = (await ask("/text/mobile.company.address")).replace(
    "{address}",
    OFFICE,
  );
  await until("the other address", async () =>
    (await nativeScreen()).includes(words),
  );
  await shot("13-other-address");
  await tapNative(await ask("/text/mobile.report.close"));

  // Another app brings an answer, first when nobody waits for one, then under an open
  // sheet. The office hears of none of all these, so the sign-in goes on.
  const bring = async (state: string) => {
    const answer = new URLSearchParams({
      office: COMPANY_OFFICE,
      answer: `code=code&state=${state}`,
    });
    await openLink(`https://isomux.com/app/signed-in#${answer}`);
    await wait(3_000);
    await until("the office", async () => {
      return (await inFront()) === ".OfficeActivity";
    });
  };
  await bring("app.another");
  await ask("/sheet-ends/later");
  await button("Sign in");
  await opened(4);
  await bring("app.another");
  await hears(page, "signed out");
  assert.equal(await callbacks(), none);
  // The web view has kept the cookie of the sign-in, and sends it with the answer.
  await ask("/sheet-ends/well");
  await hears(page, `signed in, answer ${none + 1}`);

  // A browser without a sign-in tab: LinkActivity brings the right answer, and the tab
  // ends after it. That end does not count as "closed by the person".
  await ask("/sheet-ends/later");
  await button("Sign in");
  await opened(5);
  await bring(await ask("/sheet-state"));
  await hears(page, `signed in, answer ${none + 2}`);
  await ask("/sheet-ends/closed");
  await wait(2_000);

  // The provider is asked again: that sheet opens with no touch.
  await ask("/sheet-ends/twice");
  await button("Sign in");
  await opened(7);
  await hears(page, `signed in, answer ${none + 4}`);
}

await warmBrowser();
await banners(0);
// Each one starts from a fresh install, also after a red one.
for (const scenario of [
  wrongAddresses,
  signInByCode,
  signInByLink,
  sharesAcrossTheSignIn,
  asksForTheMicrophone,
  tellsTheAppOfACall,
  turnsNotificationsOn,
  signsOut,
  readsAloud,
  keepsTheScreenOn,
  freesTheScreenAfterACall,
  asksToOpenAnOffice,
  showsNotifications,
  takesWhatOtherAppsShare,
  savesAndAttachesFiles,
  attachesAPhoto,
  opensTheCamera,
  opensALink,
  signsInWithTheCompany,
  opensTheDemo,
  // The office starts again in it.
  closesTheMenuFirst,
]) {
  try {
    await scenario();
    console.log(`PASSED ${scenario.name}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`FAILED ${scenario.name}`, error);
    await writeFile(
      join(folder, `failed-${scenario.name}.txt`),
      await notificationDump().catch(String),
    );
    await shot(`failed-${scenario.name}`);
  }
}
await banners(1);
await disconnect();
