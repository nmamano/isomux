// The messages between this page and our phone app around it
// (internal-docs/mobile-apps.md, section 7). In a browser, and in an old
// Android web view, there is no channel: then nothing here does anything.

import { useSyncExternalStore } from "react";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

// What the shell puts on the page before its first script, in the shape of
// Android's own (addWebMessageListener).
export interface IsomuxAppPort {
  postMessage(text: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

declare global {
  interface Window {
    isomuxApp?: IsomuxAppPort;
  }
}

// The types that the shell takes, from its last hello.
let shellTakes: readonly unknown[] = [];
// What the shell should know now.
let theme: string | null = null;
let call: string | null = null;
let endCall: (() => void) | null = null;
let badge: number | null = null;
let recording: boolean | null = null;

const helloListeners = new Set<() => void>();

export type NotificationsWant = "on" | "off" | "state" | "saved";

export interface NotificationsAnswer {
  state: "on" | "off" | "denied" | "failed";
  device?: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label?: string;
  };
  // The app waits for "saved".
  save?: boolean;
  // The id of the device that this one takes the place of.
  replaces?: string;
}

// The question that waits for its answer.
let question: {
  want: NotificationsWant;
  done: (answer: NotificationsAnswer | null) => void;
} | null = null;

export interface AppMessage {
  type?: unknown;
  [field: string]: unknown;
}

// The messages that another module reads, by type.
const readers = new Map<string, (message: AppMessage) => void>();

export function readAppMessage(
  type: string,
  reader: (message: AppMessage) => void,
): void {
  readers.set(type, reader);
}

export function post(message: {
  type: string;
  [field: string]: unknown;
}): void {
  window.isomuxApp?.postMessage(JSON.stringify(message));
}

function sayHello(): void {
  post({ type: "hello", signedIn: true, takes: ["call-end", "open", "share"] });
}

function sendTheme(): void {
  if (theme !== null && shellTakes.includes("theme"))
    post({ type: "theme", color: theme });
}

function sendCall(): void {
  if (!shellTakes.includes("call")) return;
  if (call === null) post({ type: "call", on: false });
  else post({ type: "call", on: true, text: call });
}

function sendBadge(): void {
  if (badge !== null && shellTakes.includes("badge"))
    post({ type: "badge", count: badge });
}

function sendRecording(): void {
  if (recording !== null && shellTakes.includes("recording"))
    post({ type: "recording", on: recording });
}

function openPath(path: unknown): void {
  const here = window.location;
  let href = "/";
  try {
    const target = new URL(typeof path === "string" ? path : "/", here.origin);
    // A blob: address of this office has its origin too.
    if (target.origin === here.origin && target.protocol === here.protocol)
      href = target.href;
  } catch {
    // Not an address: the office's start.
  }
  here.assign(href);
}

function takeAnswer(message: AppMessage): void {
  if (!question || message.want !== question.want) return;
  // The app is ours: only what the page does with it needs a check.
  const answer = message as unknown as NotificationsAnswer;
  const { want, done } = question;
  question = null;
  // "off" had set it to 0.
  if (want === "on" && answer.state === "on") sendBadge();
  done(answer);
}

function read(text: string): void {
  let message: AppMessage | null;
  try {
    message = JSON.parse(text) as AppMessage | null;
  } catch {
    return;
  }
  switch (message?.type) {
    case "hello":
      shellTakes = Array.isArray(message.takes) ? message.takes : [];
      sendTheme();
      if (call !== null) sendCall();
      sendBadge();
      sendRecording();
      for (const listener of [...helloListeners]) listener();
      break;
    case "call-end":
      endCall?.();
      break;
    case "open":
      openPath(message.path);
      break;
    case "notifications":
      takeAnswer(message);
      break;
    default:
      if (typeof message?.type === "string")
        readers.get(message.type)?.(message);
  }
}

function greetAgain(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  // The app forgets it with this hello.
  dropQuestion();
  sayHello();
}

// Call once, before the first render. Says hello, and again when the page comes
// back out of the browser's memory.
export function openAppChannel(): void {
  const { isomuxApp } = window;
  if (!isomuxApp) return;
  isomuxApp.onmessage = ({ data }) => read(data);
  window.addEventListener("pageshow", greetAgain);
  sayHello();
}

// The color of the page, "#rrggbb", for the bars of the phone. Kept for a shell
// that says hello later.
export function tellTheme(color: string): void {
  if (color === theme) return;
  theme = color;
  sendTheme();
}

// Whether a call has the microphone. text: the line of the notification that
// Android shows meanwhile; null when the call has none any more. The same again
// sends nothing.
export function tellCall(text: string | null): void {
  if (text === call) return;
  call = text;
  sendCall();
}

// The person ended the call outside the page. One listener at a time.
export function onCallEnd(listener: (() => void) | null): void {
  endCall = listener;
}

// The number on the app's icon: the unseen Inbox count.
export function tellBadge(count: number): void {
  if (count === badge) return;
  badge = count;
  sendBadge();
}

// While it is on, the phone's notifications show only "Isomux".
export function tellRecording(on: boolean): void {
  if (on === recording) return;
  recording = on;
  sendRecording();
}

// Whether the app around the page understands the type. False in a browser, and
// until the app's hello: a control that needs it uses useShellTakes.
export function shellTakesNow(type: string): boolean {
  return shellTakes.includes(type);
}

export function useShellTakes(type: string): boolean {
  return useSyncExternalStore(
    onShellHello,
    () => shellTakesNow(type),
    () => false,
  );
}

// Each hello of the app, also one it says again. Returns the unsubscriber.
export function onShellHello(listener: () => void): () => void {
  helloListeners.add(listener);
  return () => helloListeners.delete(listener);
}

// Null: no answer came, or the question was dropped. One question at a time
// (ui/app-push.ts): a second one drops the first.
export function askNotifications(
  want: "on" | "state",
  key: string,
  timeoutMs?: number,
): Promise<NotificationsAnswer | null> {
  dropQuestion();
  return new Promise((resolve) => {
    const mine = {
      want,
      done: (answer: NotificationsAnswer | null) => {
        clearTimeout(timer);
        resolve(answer);
      },
    };
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            if (question === mine) dropQuestion();
          }, timeoutMs);
    question = mine;
    tellNotifications(want, key);
  });
}

// "off" and "saved" wait for nothing, and nothing waits for them.
export function tellNotifications(want: NotificationsWant, key: string): void {
  post({ type: "notifications", want, key });
}

export function dropQuestion(): void {
  const dropped = question;
  question = null;
  dropped?.done(null);
}

resetBetweenTestFiles(() => {
  shellTakes = [];
  theme = call = endCall = null;
  badge = recording = null;
  helloListeners.clear();
  dropQuestion();
  if (typeof window !== "undefined")
    window.removeEventListener("pageshow", greetAgain);
});
