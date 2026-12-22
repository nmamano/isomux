/**
 * scp's and rsync's remote operands (task 33781106): which operand names a
 * remote host, and the local path one names when its host may be this one
 * (localhost, a loopback, this host's own name or address), which the check
 * then reads as a local copy.
 */

import { readFileSync } from "fs";
import { userInfo } from "os";
import { deny, type PolicyDecision } from "./safety-policy-core.ts";
import { mayBeThisHost, sshOption } from "./safety-policy-runners.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-words.ts";
import { parseCommands } from "./safety-policy-shell.ts";

// scp and rsync send an operand to a remote host when it names one: a colon
// before the first slash, or a bracketed host (`[::1]:/x`, `u@[::1]:x`). The
// rule is the one both programs share (OpenSSH colon(), rsync
// parse_hostspec()): a leading colon, or a bracket in any other form, makes a
// local path. An expanded word is never remote: an expansion can hold a slash
// before the colon, or split the word into a local last operand.
export const REMOTE_COPY_COMMANDS = ["scp", "rsync"];
const BRACKETED_HOST = /^(?:[^/[\]:]*@)?\[[^\]/]+\]:/;

export function isRemoteOperand(command: string, word: ShellWord): boolean {
  if (!REMOTE_COPY_COMMANDS.includes(command)) return false;
  if (word.redirect || word.dynamic) return false;
  const text = word.text;
  const colon = text.indexOf(":");
  if (colon <= 0) return false;
  if (BRACKETED_HOST.test(text)) return true;
  const slash = text.indexOf("/");
  return (slash === -1 || colon < slash) && !/[[\]]/.test(text.slice(0, colon));
}

/** The path part of a remote operand: what follows its host part. */
export function remotePath(text: string): string {
  const bracketed = BRACKETED_HOST.exec(text);
  return text.slice(bracketed ? bracketed[0].length : text.indexOf(":") + 1);
}

// A remote path on this host (task 33781106) is read as a local path. The
// path goes to a shell on this host in legacy scp (-O, scp between two
// remotes) and in rsync --old-args, so only plain text is read: a path
// with any other character, or an rsync daemon module, is not.
const PLAIN_REMOTE_PATH = /^[A-Za-z0-9._/~+@%,=:-]*$/;
const SCP_URI =
  /^scp:\/\/(?:([^@/]*)@)?(\[[^\]/]*\]|[^:/]*)(?::\d*)?(?:\/(.*))?$/s;

/** A remote operand of scp or rsync whose host may be this one: the local
 *  word it names, or null for a path the check cannot read (`word` is then
 *  the operand as written). */
export type LocalOperand = { word: ShellWord | null; operand: ShellWord };

/** The ssh HostName a word list gives with -o (`-o HostName=X`,
 *  `-oHostName=X`), or undefined. */
function sshHostName(
  words: ShellWord[],
  valueLetters: RegExp,
): ShellWord | undefined {
  let host: ShellWord | undefined;
  for (let k = 0; k < words.length; k++) {
    const text = words[k].text;
    if (words[k].redirect) continue;
    if (text === "--") break;
    const match = /^-([A-Za-z0-9]*?)o(.*)$/s.exec(text);
    if (!match || text.startsWith("--")) continue;
    // A letter before o that takes a value holds the rest of the word.
    if (valueLetters.test(match[1])) continue;
    const value = match[2] ? words[k] : words[k + 1];
    if (!value) continue;
    const option = sshOption(match[2] || value.text);
    if (option?.key === "hostname")
      host = {
        ...value,
        text: option.value,
        ...(value.refs?.length || value.outputAt?.length
          ? { dynamic: true }
          : {}),
      };
    if (!match[2]) k++;
  }
  return host;
}

/** The host scp's or rsync's ssh connects to whatever the operand names:
 *  ssh's HostName in scp's own -o, or in an ssh line rsync runs (-e,
 *  --rsh or RSYNC_RSH: rshLines). undefined: the operand's own host. */
export function remoteHost(
  name: string,
  args: ShellWord[],
  rshLines: string[],
): ShellWord | undefined {
  if (name === "scp") return sshHostName(args, /[cFiJlPSXD]/);
  if (name !== "rsync") return undefined;
  // Each line may be the one rsync runs: a host that may be this one wins.
  const hosts: ShellWord[] = [];
  for (const line of rshLines)
    for (const words of parseCommands(line)) {
      const host = sshHostName(words.slice(1), /[bcDEeFIiJLlmOpQRSWw]/);
      if (host) hosts.push(host);
    }
  return hosts.find((host) => mayBeThisHost(host)) ?? hosts.at(-1);
}

/**
 * The local word a remote operand of scp or rsync names when its host may
 * be this one (mayBeThisHost), or null when it is local, or not remote, or
 * on another host. An absolute or ~ path is as written; an empty or
 * relative one starts in the remote user's home. An scp URI's path starts
 * after the host's slash, with %XX decoded.
 */
export function localOperand(
  command: string,
  word: ShellWord,
  host?: ShellWord,
): LocalOperand | null {
  if (!isRemoteOperand(command, word)) return null;
  const text = word.text;
  let user: string | null = null;
  let hostText: string;
  let path: string | null;
  const uri = command === "scp" ? SCP_URI.exec(text) : null;
  if (uri) {
    user = uri[1] ?? null;
    hostText = uri[2];
    try {
      path = decodeURIComponent(uri[3] ?? "");
    } catch {
      path = null;
    }
  } else if (command === "rsync" && /^rsync:\/\//i.test(text)) {
    hostText = text.slice("rsync://".length).replace(/[/].*$/s, "");
    hostText = hostText.replace(/:\d*$/, "");
    path = null;
  } else {
    const bracketed = BRACKETED_HOST.exec(text);
    const head = bracketed
      ? bracketed[0].slice(0, -1)
      : text.slice(0, text.indexOf(":"));
    const at = head.lastIndexOf("@");
    if (at !== -1 && !bracketed?.[0].startsWith("[")) user = head.slice(0, at);
    hostText = head;
    path = remotePath(text);
    // host::module is an rsync daemon's module.
    if (command === "rsync" && path.startsWith(":")) path = null;
  }
  const local =
    host !== undefined
      ? mayBeThisHost(host)
      : mayBeThisHost({ text: hostText, quoted: true });
  if (!local) return null;
  if (path === null || !PLAIN_REMOTE_PATH.test(path))
    return { word: null, operand: word };
  const home =
    user !== null && user !== userInfo().username ? userHome(user) : "~";
  const localText =
    path.startsWith("/") || path.startsWith("~")
      ? path
      : path
        ? `${home}/${path}`
        : home;
  return {
    word: { text: localText, raw: localText, quoted: false },
    operand: word,
  };
}

let passwdHomes: Map<string, string> | null = null;

/** Another user's home on this host: /etc/passwd gives it, read once;
 *  /home/USER for a user it does not list. */
function userHome(user: string): string {
  if (!passwdHomes) {
    passwdHomes = new Map();
    let text = "";
    try {
      text = readFileSync("/etc/passwd", "utf8");
    } catch {
      // No passwd file: /home/USER for each user.
    }
    for (const line of text.split("\n")) {
      const fields = line.split(":");
      if (fields.length >= 6 && fields[5])
        passwdHomes.set(fields[0], fields[5]);
    }
  }
  return passwdHomes.get(user) ?? `/home/${user}`;
}

/** The remote operands of an scp or rsync call on this host whose path the
 *  check cannot read (localOperand). values: the words that are option
 *  values; host: remoteHost's. */
export function unreadRemotePaths(
  command: EffectiveCommand,
  values: Set<ShellWord> | undefined,
  host: ShellWord | undefined,
): ShellWord[] {
  if (!REMOTE_COPY_COMMANDS.includes(command.name)) return [];
  return command.args.filter(
    (word) =>
      !word.redirect &&
      !values?.has(word) &&
      localOperand(command.name, word, host)?.word === null,
  );
}

/** Whether an rsync call removes each source it sent
 *  (--remove-source-files, or its old name --remove-sent-files). */
export function removesSources(command: EffectiveCommand): boolean {
  return (
    command.name === "rsync" &&
    command.args.some((word) =>
      /^--remove-(?:source|sent)-files$/.test(word.text),
    )
  );
}

/** A remote operand of scp or rsync on this host whose path Isomux cannot
 *  read: a shell on this host may run it, or an rsync daemon module. */
export function denyRemotePath(
  word: ShellWord,
  command: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: \`${word.raw ?? word.text}\` is a path on this host that Isomux cannot read: ${command} may hand it to a shell here, or it names an rsync daemon module.\n\n` +
      `Use cp for a copy on this host, or write the path with only letters, digits and . _ / ~ + @ % , = : -`,
  );
}
