// Builds deploy/office-down.html, the page that Caddy shows while nothing
// answers behind it: the office is stopped for an update, or is down.
//
// The file is a Go template, and Caddy fills it in for each request (the
// `templates` directive in deploy/caddy/*.caddyfile), so the page needs no
// process of ours. One file, with nothing from outside.
//
// Anyone on the internet can open it before the sign-in. Caddy's templates do
// not escape HTML, so the page prints no value of a record and no request
// header. The exceptions are two whole numbers: the seconds that the template
// computed, and the start of the update, which it made an integer first.
//
// The step names, the title and the hint are the office's own update screen's
// (ui/components/UpdateOverlay.tsx), from the same catalog keys.
//
//   bun run scripts/embed-deploy-scripts.ts    # writes the file

import {
  translatorFor,
  type PlainMessageKey,
} from "../shared/i18n/translate.ts";
import { CLOUD_HOST } from "../shared/cloud-host.ts";
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  type SupportedLanguageCode,
} from "../shared/languages.ts";
import {
  stepOf,
  UPDATE_RESTART_AFTER_SECONDS,
  UPDATE_RESTART_NOTICE_AFTER_SECONDS,
  UPDATE_SLOW_AFTER_SECONDS,
  UPDATE_STEP_KEYS,
  type UpdateStep,
} from "../shared/update-steps.ts";
import {
  CONTAINER_PROGRESS_DIR,
  PUBLIC_PROGRESS_DIR,
  UPDATE_PHASES,
} from "../server/update-progress.ts";
import { LOCKED_HEADER } from "../shared/errors.ts";

/** What the script asks for. Not a real address of the office or of an app:
 *  any answer to it but this page means that something answers again. */
const POLL_PATH = "/__isomux/office-down";

/** The script in the page. Its globals: document, fetch, location, DOMParser,
 *  setInterval, Intl. A fixed address, so an invite or a sign-in link is not opened
 *  again and again. */
export const OFFICE_DOWN_SCRIPT = `
const pad = (n) => String(n).padStart(2, "0");
const clock = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? h + ":" + pad(m) : m) + ":" + pad(s % 60);
};
let seconds = null;
const read = () => {
  const el = document.querySelector("[data-elapsed]");
  seconds = el ? Number(el.dataset.elapsed) : null;
};
read();
setInterval(() => {
  const el = document.querySelector("[data-elapsed]");
  if (el && seconds !== null) el.textContent = clock(++seconds);
}, 1000);
// Only the browser knows the visitor's time zone. The line with the times comes
// hidden, and takes the place of the one before it.
const times = (main) => {
  const line = main.querySelector("[data-started]");
  if (!line) return;
  const short = new Intl.DateTimeFormat(document.documentElement.lang, {
    timeStyle: "short",
  });
  for (const el of line.querySelectorAll("[data-after]"))
    el.textContent = short.format(
      (Number(line.dataset.started) + Number(el.dataset.after)) * 1000,
    );
  line.hidden = false;
  line.previousElementSibling.remove();
};
let sent = 0, shown = 0;
const open = [];
setInterval(async () => {
  const id = ++sent;
  // A try that hangs does not hold the next ones, and ends after four of them.
  const abort = new AbortController();
  open.push(abort);
  if (open.length > 4) open.shift().abort();
  try {
    const res = await fetch("${POLL_PATH}", {
      headers: { Accept: "text/html" },
      cache: "no-store",
      redirect: "manual",
      signal: abort.signal,
    });
    if (res.headers.get("X-Isomux-Page") === "down") {
      const next = new DOMParser()
        .parseFromString(await res.text(), "text/html")
        .querySelector("main");
      // Caddy sends an empty page when a record went away while it read it.
      if (next && id > shown) {
        shown = id;
        times(next);
        document.querySelector("main").replaceWith(next);
        read();
      }
    } else if (
      ![502, 503, 504].includes(res.status) ||
      res.headers.get("${LOCKED_HEADER}") === "1"
    ) {
      location.reload();
    }
  } catch {
    // No connection, for example while the server restarts: ask again.
  }
}, 5000);
// Last: an error in it stops nothing above.
times(document.querySelector("main"));
`;

export interface OfficeDownPageOpts {
  /** The updater's progress files, the first with a running update wins. */
  records?: string[];
  /** Where the processes are, /proc on a server. */
  proc?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** One text in every language, picked by the template's $lang. */
function inEachLanguage(
  text: (language: SupportedLanguageCode) => string,
): string {
  const others = SUPPORTED_LANGUAGES.filter((l) => l.code !== DEFAULT_LANGUAGE);
  return (
    others
      .map(
        ({ code }, i) =>
          `{{${i ? "else " : ""}if eq $lang "${code}"}}${text(code)}`,
      )
      .join("") + `{{else}}${text(DEFAULT_LANGUAGE)}{{end}}`
  );
}

/** Chinese puts no space between two sentences. */
const join = (language: SupportedLanguageCode, sentences: string[]) =>
  sentences.join(language === "zh" ? "" : " ");

/** One or more sentences. */
const t = (...keys: PlainMessageKey[]) =>
  inEachLanguage((language) =>
    join(
      language,
      keys.map((key) => escapeHtml(translatorFor(language).t(key))),
    ),
  );

// What the restart lines name, and its HTML. The script writes the times.
const SLOTS = {
  host: `<a href="https://${CLOUD_HOST}">${CLOUD_HOST}</a>`,
  start: `<time data-after="0"></time>`,
  end: `<time data-after="${UPDATE_RESTART_AFTER_SECONDS}"></time>`,
};
type Slot = keyof typeof SLOTS;
const MARKS: Record<Slot, string> = {
  host: "\u0001",
  start: "\u0002",
  end: "\u0003",
};

/** A line with slots, then more sentences. */
const withSlots = (
  key:
    | "officeDown.hosted"
    | "update.screen.restartHosted"
    | "update.screen.restartHostedBy"
    | "update.screen.restartSelfHostedBy",
  ...then: PlainMessageKey[]
) =>
  inEachLanguage((language) => {
    let line = escapeHtml(translatorFor(language).t(key, MARKS)).replace(
      /&lt;(\/?)strong&gt;/g,
      "<$1strong>",
    );
    for (const slot of Object.keys(SLOTS) as Slot[])
      line = line.replace(MARKS[slot], SLOTS[slot]);
    return join(language, [
      line,
      ...then.map((k) => escapeHtml(translatorFor(language).t(k))),
    ]);
  });

const goList = (values: readonly string[]) =>
  `(list ${values.map((v) => `"${v}"`).join(" ")})`;

const phasesOf = (step: UpdateStep) =>
  UPDATE_PHASES.filter((phase) => stepOf(phase) === step);

/** The page, a Go template that Caddy's `templates` fills in. `.Args 0` is
 *  what is behind the address: hosted, self-hosted or app. */
export function officeDownPage(opts: OfficeDownPageOpts = {}): string {
  const proc = opts.proc ?? "/proc";
  const records = opts.records ?? [
    `${CONTAINER_PROGRESS_DIR}/progress.json`,
    `${PUBLIC_PROGRESS_DIR}/progress.json`,
  ];
  const languages = SUPPORTED_LANGUAGES.map((l) => l.code);
  return `{{- /* Generated by scripts/office-down-page.ts. Do not edit. */ -}}
{{- $kind := index .Args 0 -}}

{{- /* The browser's languages, in its order. */ -}}
{{- $lang := "" -}}
{{- range splitList "," (.Req.Header.Get "Accept-Language") -}}
  {{- $code := . | splitList ";" | first | splitList "-" | first | trim | lower -}}
  {{- if and (not $lang) (has $code ${goList(languages)}) -}}{{- $lang = $code -}}{{- end -}}
{{- end -}}
{{- if not $lang -}}{{- $lang = "${DEFAULT_LANGUAGE}" -}}{{- end -}}

{{- /* Is an update running? The rules of server/update-progress.ts: a record
that says so counts only while the updater's process lives. A record that goes
away between two reads here ends the template, and Caddy then sends an empty
page. The script and the next visit ask again. */ -}}
{{- $running := false -}}
{{- $phase := "" -}}
{{- $elapsed := -1 -}}
{{- $start := 0 -}}
{{- $restartSafe := false -}}
{{- if ne $kind "app" -}}
{{- range ${goList(records)} -}}
{{- if and (not $running) (fileExists .) -}}
  {{- $rec := readFile . | fromJson -}}
  {{- if kindIs "map" $rec -}}
  {{- $pid := get $rec "pid" -}}
  {{- $ticks := get $rec "pidStart" -}}
  {{- $boot := get $rec "boot" -}}
  {{- $name := get $rec "phase" -}}
  {{- $started := get $rec "started" -}}
  {{- if and (eq (toString (get $rec "result")) "running") (kindIs "float64" $pid) (kindIs "string" $ticks) (kindIs "string" $boot) (kindIs "string" $name) (or (not (hasKey $rec "started")) (kindIs "float64" $started)) -}}
  {{- if and (has $name ${goList(UPDATE_PHASES)}) (eq $boot (readFile "${proc}/sys/kernel/random/boot_id" | trim)) -}}
    {{- $seconds := -1 -}}
    {{- if kindIs "float64" $started -}}{{- $seconds = sub now.Unix (int64 $started) | max 0 -}}{{- end -}}
    {{- $stat := printf "${proc}/%.0f/stat" $pid -}}
    {{- if fileExists $stat -}}
      {{- /* The start time is field 22; the name in field 2 can hold spaces. */ -}}
      {{- $fields := regexReplaceAll "(?s)^.*\\\\) " (readFile $stat) "" | splitList " " -}}
      {{- if gt (len $fields) 19 -}}{{- $running = eq (index $fields 19) $ticks -}}{{- end -}}
    {{- else if not (fileExists "${proc}/1/stat") -}}
      {{- /* This server hides processes, so nobody knows if the updater lives.
      Believe the record for as long as an update usually takes. */ -}}
      {{- $running = and (ge $seconds 0) (lt $seconds ${UPDATE_SLOW_AFTER_SECONDS}) -}}
    {{- end -}}
    {{- if $running -}}{{- $phase = $name -}}{{- $elapsed = $seconds -}}
      {{- if ge $seconds 0 -}}{{- $start = int64 $started -}}{{- end -}}
      {{- /* Only the updater knows it. An older one says nothing. */ -}}
      {{- $safe := get $rec "restartSafe" -}}{{- $restartSafe = and (kindIs "bool" $safe) $safe -}}
    {{- end -}}
  {{- end -}}
  {{- end -}}
  {{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

<!doctype html>
<html lang="{{$lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>{{if eq $kind "app"}}${t("officeDown.app.title")}{{else if $running}}${t("update.screen.title")}{{else}}${t("officeDown.title")}{{end}}</title>
<noscript><meta http-equiv="refresh" content="15"></noscript>
<style>
:root { color-scheme: light dark; --bg: #f0f2f6; --text: #1a2030; --dim: #3f4a5a; --accent: #0a5bdf; }
@media (prefers-color-scheme: dark) { :root { --bg: #0a0e16; --text: #e0e8f5; --dim: #a3afc7; --accent: #7eb8ff; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--bg); color: var(--text); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { max-width: 420px; text-align: center; text-wrap: balance; }
h1 { margin: 0 0 8px; font-size: 21px; line-height: 1.3; }
p { margin: 8px 0 0; }
.dim { color: var(--dim); font-size: 14px; }
.time { font-variant-numeric: tabular-nums; }
a { color: var(--accent); }
.dots { display: flex; justify-content: center; gap: 6px; margin-bottom: 16px; }
.dots i { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: dot 1.4s infinite ease-in-out both; }
.dots i:nth-child(2) { animation-delay: .16s; }
.dots i:nth-child(3) { animation-delay: .32s; }
@keyframes dot { 0%, 80%, 100% { transform: scale(.5); opacity: .5; } 40% { transform: none; opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .dots i { animation: none; } }
</style>
</head>
<body>
<main>
{{- if eq $kind "app"}}
<h1>${t("officeDown.app.title")}</h1>
<p>${t("officeDown.app.opens")}</p>
{{- else if $running}}
<div class="dots" aria-hidden="true"><i></i><i></i><i></i></div>
<h1>${t("update.screen.title")}</h1>
<p>{{if has $phase ${goList(phasesOf("prepare"))}}}${t(UPDATE_STEP_KEYS.prepare)}{{else if has $phase ${goList(phasesOf("install"))}}}${t(UPDATE_STEP_KEYS.install)}{{else}}${t(UPDATE_STEP_KEYS.restart)}{{end}}</p>
<p class="dim">{{if ge $elapsed 0}}<span class="time" data-elapsed="{{$elapsed}}">{{if ge $elapsed 3600}}{{div $elapsed 3600}}:{{printf "%02d" (mod (div $elapsed 60) 60)}}{{else}}{{div $elapsed 60}}{{end}}:{{printf "%02d" (mod $elapsed 60)}}</span> · {{end}}{{if ge $elapsed ${UPDATE_SLOW_AFTER_SECONDS}}}${t("update.screen.slow")}{{else}}${t("update.screen.hint")}{{end}}</p>
<p>{{if and $restartSafe (ge $elapsed ${UPDATE_RESTART_AFTER_SECONDS})}}{{if eq $kind "hosted"}}${withSlots("update.screen.restartHosted", "officeDown.opens")}{{else}}${t("update.screen.restartSelfHosted", "officeDown.opens")}{{end}}{{else}}${t("update.screen.noRestart", "officeDown.opens")}{{end}}</p>
{{- if and $restartSafe (ge $elapsed ${UPDATE_RESTART_NOTICE_AFTER_SECONDS}) (lt $elapsed ${UPDATE_RESTART_AFTER_SECONDS})}}
<p hidden data-started="{{$start}}">{{if eq $kind "hosted"}}${withSlots("update.screen.restartHostedBy", "officeDown.opens")}{{else}}${withSlots("update.screen.restartSelfHostedBy", "officeDown.opens")}{{end}}</p>
{{- end}}
{{- else}}
<h1>${t("officeDown.title")}</h1>
<p>${t("officeDown.maybeRestarting", "officeDown.opens")}</p>
<p class="dim">{{if eq $kind "hosted"}}${withSlots("officeDown.hosted")}{{else}}${t("officeDown.selfHosted")}{{end}}</p>
{{- end}}
</main>
<script>${OFFICE_DOWN_SCRIPT}</script>
</body>
</html>
`;
}
