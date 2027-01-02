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
// A test that failed can leave the list of notifications open.
export async function clearApp(): Promise<void> {
  await closeNotifications();
  await device.shell(`pm clear ${APP_ID}`);
}

// As the person's yes to Android's own question.
export const allow = (permission: string) =>
  device.shell(`pm grant ${APP_ID} android.permission.${permission}`);

export async function startApp() {
  await closeApp();
  await device.shell(`am start -W -n ${APP_ID}/.MainActivity`);
  return runningApp();
}

// The app that something else started.
export async function runningApp() {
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

// Chrome's first start on a new phone can hang for seconds after another app comes to the
// front, and Android then closes it. This one belongs to no test.
export async function warmBrowser(): Promise<void> {
  await device.shell(
    "am start -W -a android.intent.action.VIEW -d http://localhost com.android.chrome",
  );
  await goHome();
  await new Promise((done) => setTimeout(done, 10_000));
  await device.shell("am force-stop com.android.chrome");
}

// What the office's screen did last: "start" or "stop". Android writes it after the
// app's own part has run.
export const officeState = async () =>
  String(
    await device.shell(
      "logcat -d -b events -s wm_on_start_called wm_on_stop_called",
    ),
  )
    .trim()
    .split("\n")
    .findLast((line) => line.includes(`${APP_ID}.OfficeActivity`))
    ?.match(/wm_on_(start|stop)_called/)?.[1];

// What the phone itself shows, as XML. "" when it gives none.
export async function nativeScreen(): Promise<string> {
  return String(
    await device.shell(
      // A dump that fails must not leave the one before it.
      "f=/sdcard/screen.xml; rm -f $f; uiautomator dump $f >/dev/null 2>&1; cat $f",
    ),
  );
}

// The middle of the first part of the phone's screen that isIt.
function place(
  screen: string,
  isIt: (value: (name: string) => string) => boolean,
): [number, number] | null {
  for (const [node] of screen.matchAll(/<node [^>]*>/g)) {
    const value = (name: string) =>
      new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? "";
    if (!isIt(value)) continue;
    const [left, top, right, bottom] = value("bounds")
      .match(/\d+/g)!
      .map(Number) as [number, number, number, number];
    return [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
  }
  return null;
}

// Taps it. False when there is none.
async function tapNode(...where: Parameters<typeof place>): Promise<boolean> {
  const at = place(...where);
  if (at) await device.shell(`input tap ${at.join(" ")}`);
  return at !== null;
}

// Taps what the phone itself shows, such as a button of a dialog, by its text or
// by the end of its id. The text can come in capital letters. Of several, it
// takes the one that is there.
export async function tapNative(...wanted: string[]): Promise<void> {
  const deadline = Date.now() + 30_000;
  let seen = "";
  while (Date.now() < deadline) {
    seen = await nativeScreen();
    const tapped = await tapNode(seen, (value) =>
      wanted.some(
        (one) =>
          value("text").toLowerCase() === one.toLowerCase() ||
          value("resource-id").endsWith(`:id/${one}`),
      ),
    );
    if (tapped) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `the phone does not show "${wanted.join('" or "')}": ${seen}`,
  );
}

// The list of notifications, over whatever is in front. While the phone still
// closes the list after a tap in it, it does not open it again.
export async function openNotifications(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await device.shell("cmd statusbar expand-notifications");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    if ((await nativeScreen()).includes('package="com.android.systemui"'))
      return;
  }
  throw new Error("the list of notifications does not open");
}
export const closeNotifications = () => device.shell("cmd statusbar collapse");

// Android puts several notifications of one app into a closed bundle.
export async function tapNotification(title: string): Promise<void> {
  await openNotifications();
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const opened = await tapNode(
      await nativeScreen(),
      (value) =>
        value("resource-id").endsWith(":id/expand_button") &&
        value("content-desc") === "Expand",
    );
    if (!opened) break;
  }
  await tapNative(title);
}

// Takes the only notification of the app away, as a person does: again when the
// slow phone took the first swipe for a short one.
export async function swipeNotification(title: string): Promise<void> {
  const shown = async () =>
    place(await nativeScreen(), (value) => value("text") === title);
  await openNotifications();
  let at = await shown();
  if (!at) throw new Error(`the list does not show "${title}"`);
  for (let i = 0; at && i < 4; i++) {
    await device.shell(`input swipe 200 ${at[1]} 1000 ${at[1]} 400`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    at = await shown();
  }
}

// Taps the closed bundle, where it shows this title.
export async function tapBundle(title: string): Promise<void> {
  await openNotifications();
  await tapNative(title);
}

// What the stand-in for Google heard from the app (PhoneAddress of the test build).
export const google = async () =>
  String(await device.shell("logcat -d -v raw -s TestGoogle"))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(get|end) /.test(line));

// What Google does (TestPush of the test build), also when the app does not run.
export const tellApp = (what: Record<string, string>) =>
  device.shell(
    `am broadcast --include-stopped-packages -n ${APP_ID}/.TestPush ` +
      Object.entries(what)
        .map(([name, value]) => `--es ${name} ${value}`)
        .join(" "),
  );

export interface Shown {
  // The id of the office's registration, and the message's tag.
  tag: string;
  title: string;
  text: string;
  office: string | null;
  // Whether it has a large icon, beside the small one of one colour.
  logo: boolean;
  // Whether Android played its sound.
  sound: boolean;
  // 4 is "high": Android shows a banner on top of other apps.
  importance: number;
}

// Else Android makes the sounds of an app that has many lower, and then mutes them.
export const everySound = () =>
  device.shell("settings put system notification_cooldown_enabled 0");

// A banner has the same text and the same "Expand" button as the list, and covers the top of
// the app. With 0 Android shows none, and a channel keeps its importance.
export const banners = (on: 0 | 1) =>
  device.shell(`settings put global heads_up_notifications_enabled ${on}`);

// By tag, whether the newest one made a sound. Android writes a line for each one
// that it plays or mutes: [0|package|id|tag|uid,vibrates,sounds,...
async function sounds(): Promise<Map<string, boolean>> {
  const log = String(
    await device.shell("logcat -d -b events -s notification_alert"),
  );
  return new Map(
    [...log.matchAll(/\|com\.isomux\.app\|2\|([^,|]*)\|\d+,[01],([01]),/g)].map(
      ([, tag, sound]) => [tag, sound === "1"],
    ),
  );
}

export const notificationDump = async () =>
  String(await device.shell("dumpsys notification --noredact")).replaceAll(
    "\r",
    "",
  );

// The app's notifications in the dump, without that of a call.
const records = (dump: string) =>
  dump
    .split("NotificationRecord(")
    .slice(1)
    .flatMap((record) => {
      const head =
        /^\S+ pkg=com\.isomux\.app .*? id=(-?\d+) tag=(.*?) importance=(\d) .*channel=alerts .*/.exec(
          record,
        );
      return head
        ? [{ id: head[1], tag: head[2], importance: Number(head[3]), record }]
        : [];
    });

// The offices' notifications that stand on the phone. 2 is their number in the app
// (PushNotifications).
export async function notifications(): Promise<Shown[]> {
  const standing = records(await notificationDump());
  const played = await sounds();
  const shown = new Map<string, Shown>();
  for (const { id, tag, importance, record } of standing) {
    if (id !== "2") continue;
    const extra = (name: string) =>
      new RegExp(`android\\.${name}=\\w+ \\((.*)\\)`).exec(record)?.[1];
    shown.set(tag, {
      tag,
      title: extra("title") ?? "",
      text: extra("text") ?? "",
      office: extra("subText") ?? null,
      logo: extra("largeIcon") !== undefined,
      sound: played.get(tag) ?? false,
      importance,
    });
  }
  return [...shown.values()];
}

// The notification of a call as Android holds it, with its channel. 1 is its number in the
// app (CallService).
export const callNotification = async () =>
  (await notificationDump())
    .split("NotificationRecord(")
    .find((it) =>
      /^\S+ pkg=com\.isomux\.app .*? id=1 .*channel=calls /.test(it),
    );

// Nothing stands, also no empty header of the bundle.
export const noNotification = async () =>
  records(await notificationDump()).length === 0;

// The phone's own settings for the app's notifications.
export const openNotificationSettings = () =>
  device.shell(
    `am start -W -a android.settings.APP_NOTIFICATION_SETTINGS --es android.provider.extra.APP_PACKAGE ${APP_ID}`,
  );

export const lockScreen = () => device.shell("input keyevent KEYCODE_SLEEP");
export const wakeScreen = () => device.shell("input keyevent KEYCODE_WAKEUP");
export const unlockScreen = () =>
  device.shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
// Without one, a locked phone wakes with the app in front. An emulator can have none.
export const hasLockScreen = (has: boolean) =>
  device.shell(`locksettings set-disabled ${!has}`);

// ----- a link of isomux.com -----

// Without the store's build, the phone cannot check that isomux.com is the app's.
// This is the person's own yes, in the app's settings.
export const takesLinks = () =>
  device.shell(
    `pm set-app-links-user-selection --user 0 --package ${APP_ID} true isomux.com`,
  );

// As a browser does it: no app is named.
export const openLink = (address: string) =>
  device.shell(
    `am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${address}'`,
  );

// ----- the share sheet -----

const SHARE_FOLDER = "/sdcard/Download/shared";

// As when the person picks Isomux in the share sheet for a text, or for the file
// at an address that no phone's app gives.
export const shareWith = (extra: "TEXT" | "STREAM", value: string) =>
  device.shell(
    `am start -a android.intent.action.SEND -t text/plain -n ${APP_ID}/.ShareActivity ` +
      `${extra === "STREAM" ? "--eu" : "--es"} android.intent.extra.${extra} '${value}'`,
  );

// Files of the phone's own Files app, by name: how many bytes. Of a small one, the
// bytes are random. Gives what sha256sum says of each small one.
export async function makeFiles(
  files: Record<string, number>,
): Promise<Record<string, string>> {
  await device.shell(`rm -rf ${SHARE_FOLDER}; mkdir -p ${SHARE_FOLDER}`);
  const hashes: Record<string, string> = {};
  for (const [name, size] of Object.entries(files)) {
    const path = `${SHARE_FOLDER}/${name}`;
    if (size > 1_000_000) {
      await device.shell(`truncate -s ${size} ${path}`);
      continue;
    }
    await device.shell(`head -c ${size} /dev/urandom > ${path}`);
    const line = String(await device.shell(`sha256sum ${path}`));
    hashes[name] = line.split(" ")[0]!;
  }
  return hashes;
}

// Marks them in the Files app, presses its "Share", and picks Isomux.
export async function shareFiles(names: string[]): Promise<void> {
  await device.shell(
    "am start -W -a android.intent.action.VIEW -t vnd.android.document/directory " +
      "-d content://com.android.externalstorage.documents/document/primary%3ADownload%2Fshared",
  );
  // A long press starts the choice, and then each tap takes one more. The slow phone
  // can miss a tap or drop the choice, so a file counts only while it shows as marked.
  for (let tries = 0; ; tries++) {
    const screen = await nativeScreen();
    const marked = (name: string) =>
      place(
        screen,
        (value) => value("text") === name && value("selected") === "true",
      ) !== null;
    const next = names.find((name) => !marked(name));
    if (!next) break;
    if (tries === 30) throw new Error(`${next} is not marked in: ${screen}`);
    const at = place(screen, (value) => value("text") === next)?.join(" ");
    if (at)
      await device.shell(
        names.some(marked) ? `input tap ${at}` : `input swipe ${at} ${at} 1500`,
      );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  await tapNative("action_menu_share");
  for (let tries = 0; tries < 8; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    if (
      await tapNode(await nativeScreen(), (value) => value("text") === "Isomux")
    )
      return;
    // The sheet shows the first apps only.
    await device.shell("input swipe 540 1800 540 900 300");
  }
  throw new Error(`no Isomux in the share sheet: ${await nativeScreen()}`);
}

// A file in the phone's Downloads. "" when it is not there. Playwright counts letters,
// not bytes, and would cut the end of a command with an "é".
export async function downloaded(name: string): Promise<string> {
  const ascii = [...Buffer.from(name)]
    .map((byte) =>
      byte < 128 ? String.fromCharCode(byte) : `\\${byte.toString(8)}`,
    )
    .join("");
  return String(
    await device.shell(
      `cat "/sdcard/Download/$(printf '${ascii}')" 2>/dev/null`,
    ),
  );
}

// The photos that the app keeps for the page, by name. Only a debug build shows them.
export const keptPhotos = async () =>
  String(await device.shell(`run-as ${APP_ID} ls cache/photos 2>/dev/null`))
    .split(/\s+/)
    .filter(Boolean);

// In the phone's own camera, which another app opened for one photo.
export async function takePhoto(): Promise<void> {
  await tapNative("shutter_button");
  await tapNative("done_button");
}

// The switch "Download Manager" in Android's list of apps.
// The package of the phone's own voice. Turned off, the phone has none.
export const voiceEngine = async () =>
  /packageName=(\S+)/.exec(
    String(
      await device.shell(
        "cmd package query-services -a android.intent.action.TTS_SERVICE",
      ),
    ),
  )?.[1] ?? null;
export const turnVoiceEngine = (name: string, on: boolean) =>
  device.shell(`pm ${on ? "enable" : "disable-user"} --user 0 ${name}`);
// What holds the screen on, as one of the phone's own windows asks for it.
export const keepsScreenOn = async () =>
  String(await device.shell("dumpsys power")).includes(
    "SCREEN_BRIGHT_WAKE_LOCK",
  );

export const letDownload = (on: boolean) =>
  device.shell(
    `pm ${on ? "enable" : "disable-user"} --user 0 com.android.providers.downloads`,
  );

// Taps a file in the phone's picker, which starts with the recent ones.
export async function pickFile(name: string): Promise<void> {
  for (let tries = 0; tries < 10; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    if (await tapNode(await nativeScreen(), (value) => value("text") === name))
      return;
  }
  const opened = await tapNode(
    await nativeScreen(),
    (value) => value("content-desc") === "Show roots",
  );
  if (!opened) throw new Error(`no picker: ${await nativeScreen()}`);
  await tapNative("Downloads");
  await tapNative(name);
}

// The app's service: what Android lets it use while the app is out of sight.
export async function service(): Promise<"none" | "microphone" | "other"> {
  const name = `${APP_ID}/.CallService`;
  const services = String(
    await device.shell(`dumpsys activity services ${name}`),
  );
  // Android also names the last service of any app that hung.
  const ours = services
    .split("ServiceRecord{")
    .slice(1)
    .find((record) => record.split("}")[0].includes(name));
  if (!ours) return "none";
  // FOREGROUND_SERVICE_TYPE_MICROPHONE is 0x80.
  return /isForeground=true .*\btypes=(0x)?0*80\b/.test(ours)
    ? "microphone"
    : "other";
}

// The phone's own picture as a PNG, status bar included.
export const picture = () => device.screenshot();

export const screenshot = (folder: string, name: string) =>
  device.screenshot({ path: join(folder, `android-${name}.png`) });

export const disconnect = () => device.close();
