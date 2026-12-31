// The app on the connected Android phone or emulator, for the tests. It must
// be a debug build: only that one opens its web views to a test.

import { join } from "node:path";
import { _android, type Page } from "playwright-core";

const APP_ID = "com.isomux.app";
const FIRST_SCREEN = "https://localhost/";

const [device] = await _android.devices();
if (!device) throw new Error("no Android device is connected");

export const closeApp = () => device.shell(`am force-stop ${APP_ID}`);

// The state of a fresh install.
export const clearApp = () => device.shell(`pm clear ${APP_ID}`);

// As the person's yes to Android's own question.
export const allow = (permission: string) =>
  device.shell(`pm grant ${APP_ID} android.permission.${permission}`);

export async function startApp() {
  await closeApp();
  await device.shell(`am start -W -n ${APP_ID}/.MainActivity`);
  const view = await device.webView({ pkg: APP_ID }, { timeout: 60_000 });
  const context = (await view.page()).context();
  context.setDefaultTimeout(30_000);

  // The page of each web view of the app: the first screen stays under an
  // office that is open.
  async function page(isIt: (url: string) => boolean): Promise<Page> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const found = context.pages().find((page) => isIt(page.url()));
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const open = context.pages().map((page) => page.url());
    throw new Error(`the app shows only: ${open.join(", ") || "nothing"}`);
  }

  return {
    firstScreen: () => page((url) => url.startsWith(FIRST_SCREEN)),
    // origin: the office's, for example http://localhost:4170.
    office: (origin: string) => page((url) => url.startsWith(`${origin}/`)),
  };
}

// The phone's back button.
export const goBack = () => device.shell("input keyevent KEYCODE_BACK");

export const goHome = () => device.shell("input keyevent KEYCODE_HOME");

// The app's icon, as the phone's own launcher opens it.
export const tapIcon = () =>
  device.shell(`monkey -p ${APP_ID} -c android.intent.category.LAUNCHER 1`);

const screens = async () =>
  String(await device.shell("dumpsys activity activities"));

// Which screen of the app is in front: ".MainActivity" is the first screen.
// null: another app, such as a browser.
export async function inFront(): Promise<string | null> {
  return (
    /topResumedActivity=.*com\.isomux\.app\/(\.\w+)/.exec(
      await screens(),
    )?.[1] ?? null
  );
}

// The browser's screen in front, with the phone's number for this one opening
// of it. IntentDispatcher is none: it only hands an address on.
export async function browserInFront(): Promise<string | null> {
  return (
    /topResumedActivity=(.* com\.android\.chrome\/(?!\S*IntentDispatcher).*)/.exec(
      await screens(),
    )?.[1] ?? null
  );
}

// What the phone itself shows, as XML. "" when it gives none.
export async function nativeScreen(): Promise<string> {
  return String(
    await device.shell(
      // A dump that fails must not leave the one before it.
      "f=/sdcard/screen.xml; rm -f $f; uiautomator dump $f >/dev/null 2>&1; cat $f",
    ),
  );
}

// Taps what the phone itself shows, such as a button of a dialog, by its text or
// by the end of its id. The text can come in capital letters.
export async function tapNative(wanted: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  let seen = "";
  while (Date.now() < deadline) {
    seen = await nativeScreen();
    for (const [node] of seen.matchAll(/<node [^>]*>/g)) {
      const value = (name: string) =>
        new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "";
      if (
        value("text").toLowerCase() !== wanted.toLowerCase() &&
        !value("resource-id").endsWith(`:id/${wanted}`)
      )
        continue;
      const [left, top, right, bottom] = value("bounds")
        .match(/\d+/g)!
        .map(Number) as [number, number, number, number];
      await device.shell(
        `input tap ${Math.round((left + right) / 2)} ${Math.round((top + bottom) / 2)}`,
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the phone does not show "${wanted}": ${seen}`);
}

// The list of notifications, over whatever is in front.
export const openNotifications = () =>
  device.shell("cmd statusbar expand-notifications");
export const closeNotifications = () => device.shell("cmd statusbar collapse");

export const lockScreen = () => device.shell("input keyevent KEYCODE_SLEEP");
export const unlockScreen = () =>
  device.shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");

// The app's service: what Android lets it use while the app is out of sight.
export async function service(): Promise<"none" | "microphone" | "other"> {
  const services = String(
    await device.shell(`dumpsys activity services ${APP_ID}/.CallService`),
  );
  if (!services.includes("ServiceRecord{")) return "none";
  // FOREGROUND_SERVICE_TYPE_MICROPHONE is 0x80.
  return /isForeground=true .*\btypes=(0x)?0*80\b/.test(services)
    ? "microphone"
    : "other";
}

// The phone's own picture as a PNG, status bar included.
export const picture = () => device.screenshot();

export const screenshot = (folder: string, name: string) =>
  device.screenshot({ path: join(folder, `android-${name}.png`) });

export const disconnect = () => device.close();
