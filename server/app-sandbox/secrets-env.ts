// The app's secrets file, read back: the exact inverse of renderSecretsEnv
// (server/app-secrets.ts). ISOMUX_APP_TOKEN is dropped: a sandboxed app has
// none, whoever names a secret so. Throws on a line of another form.
export function parseSecretsEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const match = /^([^=\s"]+)="((?:[^"\\`$]|\\["\\`$])*)"$/.exec(line);
    // Never the line itself: it holds a secret.
    if (!match) throw new Error("the app's secrets file has a damaged line");
    if (match[1] === "ISOMUX_APP_TOKEN") continue;
    env[match[1]] = match[2].replace(/\\(.)/g, "$1");
  }
  return env;
}
