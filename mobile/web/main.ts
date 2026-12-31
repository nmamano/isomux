// The entry of the app's own page: the first screen, and the native parts it
// asks for. Capacitor puts window.Capacitor on the page before this runs, so
// no package of it is imported here.

import { OFFICE_CARD_PATH } from "../../shared/floors.ts";
import { CATALOGS, translatorFor } from "../../shared/i18n/translate.ts";
import type { SupportedLanguageCode } from "../../shared/languages.ts";
import { PRIVACY_URL } from "./consent.ts";
import { mountFirstScreen } from "./first-screen.ts";
import {
  toOfficeAnswer,
  type HttpResult,
  type OfficeViewEnd,
  type PageStart,
  type Tap,
} from "./native.ts";

interface Capacitor {
  nativePromise(
    plugin: string,
    method: string,
    options: object,
  ): Promise<unknown>;
  addListener(plugin: string, event: string, listener: () => void): unknown;
}

// mobile/build.ts sets it; true only in the test build.
declare const ALLOW_HTTP: boolean;

const CARD_TIMEOUT_MS = 8_000;

const { Capacitor } = window as unknown as { Capacitor: Capacitor };

const code = navigator.language.split("-")[0];
const language: SupportedLanguageCode =
  code in CATALOGS ? (code as SupportedLanguageCode) : "en";
document.documentElement.lang = language;
const { t } = translatorFor(language);

mountFirstScreen(document.getElementById("screen")!, {
  native: {
    async start() {
      const start = await Capacitor.nativePromise("OfficeView", "start", {});
      return (start as { as: PageStart }).as;
    },
    onLeave(listener) {
      Capacitor.addListener("OfficeView", "leave", listener);
    },
    onTap(listener) {
      Capacitor.addListener("OfficeView", "tap", listener);
    },
    async takeTap() {
      const tap = (await Capacitor.nativePromise(
        "OfficeView",
        "takeTap",
        {},
      )) as Tap | Record<string, never>;
      return "origin" in tap || "link" in tap ? (tap as Tap) : null;
    },
    async hasShare() {
      const share = await Capacitor.nativePromise("OfficeView", "hasShare", {});
      return (share as { waits: boolean }).waits;
    },
    keepOffices(offices) {
      Capacitor.nativePromise("OfficeView", "keepOffices", {
        offices,
        texts: {
          unreadable: t("mobile.push.unreadable"),
          reopen: t("mobile.push.reopen"),
          channel: t("mobile.push.channel"),
        },
      }).catch(() => {});
    },
    readCard(origin) {
      const read = Capacitor.nativePromise("CapacitorHttp", "request", {
        method: "GET",
        url: origin + OFFICE_CARD_PATH,
        headers: { Accept: "application/json" },
        disableRedirects: true,
        connectTimeout: CARD_TIMEOUT_MS,
        readTimeout: CARD_TIMEOUT_MS,
      }).then((result) => toOfficeAnswer(result as HttpResult));
      // The native timeouts do not cover the name lookup or a slow body.
      const late = new Promise<null>((resolve) =>
        setTimeout(resolve, CARD_TIMEOUT_MS, null),
      );
      return Promise.race([read, late]);
    },
    async request(options) {
      return (await Capacitor.nativePromise(
        "CapacitorHttp",
        "request",
        options,
      )) as HttpResult;
    },
    async openOffice({ url, origin }) {
      const { ended } = (await Capacitor.nativePromise("OfficeView", "open", {
        url,
        origin,
        // The words of the ways back to the list, on the iPhone.
        offices: t("mobile.offices"),
        // The question before the person leaves an office with a call, and the
        // call's notification on Android.
        call: {
          leave: t("mobile.call.leave"),
          end: t("mobile.call.end"),
          stay: t("mobile.cancel"),
          channel: t("mobile.call.channel"),
        },
        // The phone's own dialog before an office first uses the microphone.
        voice: {
          title: t("mobile.consent.voice.title"),
          text: t("mobile.consent.voice.text", {
            company: /Android/.test(navigator.userAgent) ? "Google" : "Apple",
          }),
          agree: t("mobile.consent.agree"),
          decline: t("mobile.consent.decline"),
          privacy: t("mobile.privacy"),
          privacyUrl: PRIVACY_URL,
        },
        // The app's own question before an office's notifications.
        notifications: {
          title: t("mobile.push.ask", { address: origin }),
          agree: t("mobile.push.allow"),
          decline: t("mobile.consent.decline"),
        },
      })) as { ended: OfficeViewEnd };
      return ended;
    },
    async closeOffice() {
      await Capacitor.nativePromise("OfficeView", "closeOffice", {});
    },
    async forget(office) {
      await Capacitor.nativePromise("OfficeView", "forget", office);
    },
    forgetHistory() {
      Capacitor.nativePromise("OfficeView", "forgetHistory", {}).catch(
        () => {},
      );
    },
    openOutside(url) {
      Capacitor.nativePromise("OfficeView", "openOutside", { url }).catch(
        () => {},
      );
    },
  },
  storage: localStorage,
  allowHttp: ALLOW_HTTP,
  t,
});
