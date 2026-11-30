// What the browser the member is on says about their computer: the default
// name for a browser they pair (Integrations > Browser) and the companion
// download to highlight (Integrations > Computer Use).

export type BrowserGuess = { browser: string; os: string };

function isPhoneOrTablet(
  userAgent: string,
  platform: string,
  maxTouchPoints: number,
): boolean {
  // iPadOS reports itself as a Mac; the touch points tell them apart.
  return (
    /iPhone|iPad|iPod|Android|Mobile/.test(userAgent) ||
    (platform === "MacIntel" && maxTouchPoints > 1)
  );
}

// Null when this browser cannot load the extension (Firefox, Safari) or runs
// on a phone or tablet: the member then pairs some other computer.
export function guessBrowserName(
  userAgent: string,
  platform: string,
  maxTouchPoints: number,
): BrowserGuess | null {
  if (isPhoneOrTablet(userAgent, platform, maxTouchPoints)) return null;
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : null;
  const os = /Windows/.test(userAgent)
    ? "Windows"
    : /CrOS/.test(userAgent)
      ? "ChromeOS"
      : /Macintosh|Mac OS X/.test(userAgent)
        ? "macOS"
        : /Linux/.test(userAgent)
          ? "Linux"
          : null;
  return browser && os ? { browser, os } : null;
}

/** The companion download that matches the member's computer: Windows, a
 *  Mac, or null when the browser does not say (Linux, a phone, a tablet). */
export function guessCompanionOs(
  userAgent: string,
  platform: string,
  maxTouchPoints: number,
): "windows" | "mac" | null {
  if (isPhoneOrTablet(userAgent, platform, maxTouchPoints)) return null;
  if (/Windows/.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "mac";
  return null;
}
