// The messages between this page and our phone app around it
// (internal-docs/mobile-apps.md, section 7). In a browser, and in an old
// Android web view, there is no channel: then nothing here does anything.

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

// Whether the app around the page understands the type. False in a browser, and
// until the app's hello.
export function shellTakesNow(type: string): boolean {
  return shellTakes.includes(type);
}

function sayHello(): void {
  post({ type: "hello", signedIn: true, takes: ["call-end", "share"] });
}

function sendTheme(): void {
  if (theme !== null && shellTakesNow("theme"))
    post({ type: "theme", color: theme });
}

function sendCall(): void {
  if (!shellTakesNow("call")) return;
  if (call === null) post({ type: "call", on: false });
  else post({ type: "call", on: true, text: call });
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
      break;
    case "call-end":
      endCall?.();
      break;
    default:
      if (typeof message?.type === "string")
        readers.get(message.type)?.(message);
  }
}

function greetAgain(event: PageTransitionEvent): void {
  if (event.persisted) sayHello();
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

resetBetweenTestFiles(() => {
  shellTakes = [];
  theme = call = endCall = null;
  if (typeof window !== "undefined")
    window.removeEventListener("pageshow", greetAgain);
});
