// The camera reads a QR code: an office shows a sign-in link in one, at
// Settings > You > New device. No picture leaves this page.

import decodeQR from "qr/decode.js";
import { button, element, line, type MobileT } from "./parts.ts";

export interface ScanOptions {
  // The first code, once. The camera is off by then.
  found: (text: string) => void;
  cancel: () => void;
  t: MobileT;
}

// An old web view has no camera for a page.
export const canScan = (): boolean =>
  typeof navigator.mediaDevices?.getUserMedia === "function";

const EVERY_MS = 150;
// A larger picture takes a phone longer and finds no more codes.
const LONG_SIDE = 800;

// Draws the screen in `root`, which carries data-step "scan". data-action
// "cancel" ends it. With no camera, it shows an alert in place of the picture.
// The camera also goes off when another screen takes this one's place.
export function mountScan(
  root: HTMLElement,
  { found, cancel, t }: ScanOptions,
): void {
  const video = element("video", { muted: true, playsInline: true });
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop(): void {
    clearTimeout(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  function look(): void {
    if (!video.isConnected) return stop();
    const text = readCode(video);
    if (text === null) {
      timer = setTimeout(look, EVERY_MS);
      return;
    }
    stop();
    found(text);
  }

  async function begin(): Promise<void> {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 } },
      });
      // The person can leave while the phone asks.
      if (video.isConnected) {
        video.srcObject = stream;
        await video.play();
      }
      look();
    } catch {
      stop();
      video.replaceWith(line(t("mobile.scan.noCamera"), "alert"));
    }
  }

  root.dataset.step = "scan";
  root.replaceChildren(
    line(t("mobile.scan.where")),
    video,
    button("cancel", t("mobile.cancel"), () => {
      stop();
      cancel();
    }),
  );
  void begin();
}

const canvas = document.createElement("canvas");

function readCode(video: HTMLVideoElement): string | null {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight) return null;
  const scale = Math.min(1, LONG_SIDE / Math.max(videoWidth, videoHeight));
  const width = Math.round(videoWidth * scale);
  const height = Math.round(videoHeight * scale);
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return null;
  pen.drawImage(video, 0, 0, width, height);
  try {
    return decodeQR(pen.getImageData(0, 0, width, height)) || null;
  } catch {
    // No code in this picture.
    return null;
  }
}
