// code.ts: one file of a model as one bundle: the model, the real server code of this checkout, and the stand-ins for the world around it.
// Nothing is copied to the disk. Each file is read when the bundle needs it, and these changes are made to its text in memory:
//  1. the changes of the model's sets (changes/), for the few places where the code cannot run without its host;
//  2. the edits of a planted bug;
//  3. imports of Node modules and packages go to stand-ins/ (a name that no stand-in has throws when it is called);
//  4. names of the host (URL, Response, process, ...) come from stand-ins/globals.ts, and Date.now() is the model's clock.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";

export const HERE = import.meta.dir;
const OWN = resolve(HERE, "../..");
// Another checkout to take the server code from.
export const ROOT = process.env.SERVER_CODE_ROOT ?? OWN;

/** [the text to replace, the new text]. The old text must be there exactly once. */
export type Edit = [string, string];
/** Per file: "model", "part:chat", "stand-ins/fs.ts" or a path of this repository. A text that moved to another file of the model is found there. */
export type Edits = Record<string, Edit[]>;
/** What a file of changes/ exports. */
export type Changes = {
  /** Path in this repository -> its new text. */
  files?: Record<string, (text: string) => string>;
  /** Import -> file of stand-ins/. */
  imports?: Record<string, string>;
  /** Name of the host -> the file of stand-ins/ that exports it, in place of globals.ts. */
  globals?: Record<string, string>;
};

/** A text that is not there any more: the case is stale, and it says nothing about the server. */
export class Stale extends Error {}

const present = (path: string) => {
  if (!existsSync(join(ROOT, path)))
    throw new Stale(`${path}: this file is gone`);
};
let reads = new Set<string>();
/** The text of a server file, for parts/. The file counts as one that the model loads. */
export const read = (path: string) => {
  present(path);
  reads.add(path);
  return readFileSync(join(ROOT, path), "utf8");
};
// The real access rules answer outside of the bundle (search/setup.ts), for a model that loads cedar.ts.
const CEDAR = "server/policy/cedar.ts";
const RULES = "server/policy/rules";
const cedarFiles = () => [
  "server/policy/core.ts",
  RULES,
  ...readdirSync(join(ROOT, RULES)).map((file) => `${RULES}/${file}`),
];

export const applyEdits = (text: string, edits: Edit[], where: string) => {
  for (const [from, to] of edits) {
    const count = text.split(from).length - 1;
    if (count !== 1)
      throw new Stale(
        `${where}: this text is there ${count} times: ${JSON.stringify(from.slice(0, 160))}`,
      );
    text = text.replace(from, () => to);
  }
  return text;
};

// Modules that no model needs. Their functions throw.
const EMPTY =
  /^(server\/(backends\/(index|claude|claude-install-check)|backends\/opencode\/(supervisor|adapter|authority-broker|session-transfer)|backends\/codex\/(client|adapter|safety-hook-install)|safety-(policy(-[a-z-]+)?|check-[a-z-]+|shell[a-z-]*)|agent-runner\/client|shell-wrappers|isomux-diff|office-api-call|member-runtime|process-guard)|ui\/log-view\/(?!terminal-command\.ts)[a-z-]+)\.ts$/;

const exportsOf = (path: string): string[] => {
  const text = readFileSync(path, "utf8");
  const names = [
    ...text.matchAll(
      /^export (?:async )?(?:function\*?|const|let|class) (\w+)/gm,
    ),
  ].map((m) => m[1]);
  for (const m of text.matchAll(/^export \{([^}]*)\}/gm))
    for (const part of m[1].split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop()!;
      if (name && !part.trim().startsWith("type ")) names.push(name);
    }
  for (const m of text.matchAll(/^export \* from "([^"]+)"/gm))
    names.push(...exportsOf(resolve(dirname(path), m[1])));
  if (/^export default /m.test(text)) names.push("default");
  return [...new Set(names)];
};

const missing = (name: string, what: string) =>
  /^[A-Z][A-Z0-9_]+$/.test(name)
    ? `const ${name}: any = "${name}";`
    : /^[A-Z]/.test(name)
      ? `class ${name} { constructor(..._args: any[]) {} }`
      : `const ${name} = (..._args: any[]): any => { throw new Error("${what} is not in the model"); };`;

const IMPORT = /^import\s+(type\s+)?([^"';]*?)\s*from\s+"([^"]+)";?/gm;
const standIn = (file: string) => join(HERE, "stand-ins", file);
const HOST = exportsOf(standIn("globals.ts"));

const rewriteImports = (
  path: string,
  source: string,
  imports: Record<string, string>,
  globals: Record<string, string>,
) => {
  const head: string[] = [];
  const taken = new Set<string>();
  let text = source.replace(
    IMPORT,
    (all, type, clause: string, from: string) => {
      const names =
        /\{([^}]*)\}/
          .exec(clause)?.[1]
          .replace(/\/\/[^\n]*/g, "")
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name && !name.startsWith("type ")) ?? [];
      const whole = clause
        .replace(/\{[^}]*\}/, "")
        .replace(/,\s*$/, "")
        .trim();
      for (const name of [...names, whole])
        taken.add(name.split(/\s+as\s+/).pop()!);
      if (type) return "";
      const own = /^(\.|\/|part:)/.test(from);
      const bare = from.replace(/^node:/, "");
      const target =
        imports[bare] ??
        (own ? undefined : `${bare.replace(/[^a-z0-9]+/gi, "-")}.ts`);
      if (!target) return all;
      const file = standIn(target);
      const has = new Set(existsSync(file) ? exportsOf(file) : []);
      const kept: string[] = [];
      for (const name of names) {
        const [there, here = there] = name.split(/\s+as\s+/);
        if (has.has(there)) kept.push(name);
        else head.push(missing(here, `${from} ${there}`));
      }
      const lines: string[] = [];
      if (kept.length)
        lines.push(
          `import { ${kept.join(", ")} } from ${JSON.stringify(file)};`,
        );
      if (whole) {
        if (whole.startsWith("*") ? has.size > 0 : has.has("default"))
          lines.push(`import ${whole} from ${JSON.stringify(file)};`);
        else head.push(`const ${whole.replace(/^\*\s+as\s+/, "")}: any = {};`);
      }
      return lines.join(" ");
    },
  );
  if (path.startsWith(join(HERE, "stand-ins")))
    return head.join("\n") + "\n" + text;
  const by = new Map<string, string[]>();
  for (const name of new Set([...HOST, ...Object.keys(globals)])) {
    if (
      taken.has(name) ||
      !new RegExp(`(?<![\\w.$"'\`-])${name}\\b(?!["'\`:])`).test(text)
    )
      continue;
    if (
      new RegExp(
        `\\b(class|function|const|let|type|interface) ${name}\\b`,
      ).test(text)
    )
      continue;
    const file = globals[name] ?? "globals.ts";
    by.set(file, [...(by.get(file) ?? []), name]);
  }
  for (const [file, names] of by)
    head.push(
      `import { ${names.join(", ")} } from ${JSON.stringify(standIn(file))};`,
    );
  if (/Date\.now\(\)|new Date\(\)/.test(text))
    head.push(
      `import { modelClock as clockOfTheModel } from ${JSON.stringify(standIn("clock.ts"))};`,
    );
  text = text
    .replaceAll("Date.now()", "clockOfTheModel.now")
    .replaceAll("new Date()", "new Date(clockOfTheModel.now)")
    .replaceAll("Math.random()", "0.5");
  return head.join("\n") + "\n" + text;
};

// The English texts: only the ones that the code names. All of them would make each state large.
const english = (text: string, wanted: Set<string>) => {
  const start = "export const en = {";
  const from = text.indexOf(start) + start.length;
  const all: Record<string, unknown> = new Function(
    "return {" + text.slice(from, text.indexOf("\n}", from)) + "\n}",
  )();
  return `export const en: any = ${JSON.stringify(Object.fromEntries(Object.entries(all).filter(([key]) => wanted.has(key))))};`;
};

/** The plugin that gives Bun.build the files of one case. `text` is the text of the model file at `model`. */
export const serverCode = (
  model: string,
  modelText: string,
  sets: Changes[],
  edits: Edits,
) => {
  const imports: Record<string, string> = Object.assign(
    {},
    ...sets.map((set) => set.imports ?? {}),
  );
  const globals: Record<string, string> = Object.assign(
    {},
    ...sets.map((set) => set.globals ?? {}),
  );
  /** The files of this repository that the bundle read, and those that its parts and the access rules come from. A new text in shared/i18n/en.ts is no reason to run a model again, so that file is not here. */
  const files = new Set<string>();
  const wanted = new Set<string>();
  /** Each file that the bundle read, with the changes and without the edits. */
  const texts = new Map<string, string>();
  const edited = new Set<string>();
  const failed: Error[] = [];
  /** Who repairs a stale text needs its file. */
  const fail = (key: string, error: Error) =>
    failed.push(
      error instanceof Stale && !error.message.startsWith(key)
        ? new Stale(`${key}: ${error.message}`)
        : error,
    );
  const change = (key: string, source: string) => {
    let text = source;
    try {
      for (const set of sets) if (set.files?.[key]) text = set.files[key](text);
      texts.set(key, text);
      if (edits[key]) {
        edited.add(key);
        text = applyEdits(text, edits[key], key);
      }
    } catch (error) {
      fail(key, error as Error);
    }
    for (const m of text.matchAll(/["'`]([\w.-]+)["'`]/g)) wanted.add(m[1]);
    return text;
  };
  const partKey = (path: string) =>
    `part:${relative(join(HERE, "parts"), path).slice(0, -3)}`;
  const partText = async (path: string) => {
    try {
      const make: () => string = (await import(path)).default;
      reads = new Set();
      const text = make();
      for (const file of reads) files.add(file);
      return text;
    } catch (error) {
      fail(partKey(path), error as Error);
      return "";
    }
  };
  const out = (path: string, text: string) => ({
    loader: "ts" as const,
    contents: rewriteImports(path, text, imports, globals),
  });
  const plugin: BunPlugin = {
    name: "server-code",
    setup(build) {
      build.onResolve({ filter: /^part:/ }, ({ path }) => ({
        path: join(HERE, "parts", `${path.slice(5)}.ts`),
        namespace: "part",
      }));
      build.onResolve({ filter: /^\.{1,2}\// }, ({ path, importer }) => {
        const from = importer.replace(/^part:/, "");
        let to = resolve(dirname(from), path);
        if (from.startsWith(HERE) && !to.startsWith(HERE))
          to = join(ROOT, relative(OWN, to));
        return { path: /\.(ts|json)$/.test(to) ? to : `${to}.ts` };
      });
      build.onLoad({ filter: /./, namespace: "part" }, async ({ path }) => {
        return out(path, change(partKey(path), await partText(path)));
      });
      build.onLoad(
        { filter: /shared\/i18n\/en\.ts$/ },
        async ({ path, defer }) => {
          await defer();
          return {
            loader: "ts",
            contents: english(readFileSync(path, "utf8"), wanted),
          };
        },
      );
      build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
        if (path === model) return out(path, modelText);
        const own = path.startsWith(HERE);
        const key = relative(own ? HERE : ROOT, path);
        if (!own) {
          try {
            present(key);
          } catch (error) {
            failed.push(error as Error);
            return { loader: "ts", contents: "" };
          }
          files.add(key);
          if (key === CEDAR) for (const file of cedarFiles()) files.add(file);
        }
        if (EMPTY.test(key) && !sets.some((set) => set.files?.[key]))
          return {
            loader: "ts",
            contents:
              exportsOf(path)
                .map((name) => `export ${missing(name, name)}`)
                .join("\n") + "\nexport {};",
          };
        return out(path, change(key, readFileSync(path, "utf8")));
      });
    },
  };
  const check = () => {
    if (failed.length) throw failed[0];
    const unused = Object.keys(edits).filter(
      (key) => key !== "model" && !edited.has(key),
    );
    if (unused.length)
      throw new Stale(`the model does not use ${unused.join(", ")}`);
  };
  /** The same edits, each at the file where its text is now. An edit is stale when no file has its text, or more than one. */
  const locate = async (): Promise<{ edits: Edits; moved: string[] }> => {
    const moved: string[] = [];
    const found: Edits = {};
    let built = false;
    const has = (key: string, text: string) =>
      (texts.get(key) ?? "").split(text).length === 2;
    for (const [key, list] of Object.entries(edits)) {
      if (key === "model") {
        found.model = list;
        continue;
      }
      const path = join(key.startsWith("stand-ins/") ? HERE : ROOT, key);
      if (key.startsWith("part:"))
        change(key, await partText(join(HERE, "parts", `${key.slice(5)}.ts`)));
      else if (existsSync(path)) change(key, readFileSync(path, "utf8"));
      for (const each of list) {
        let at = key;
        if (!has(key, each[0])) {
          if (!built)
            await Bun.build({
              entrypoints: [model],
              target: "bun",
              plugins: [plugin],
              throw: false,
            });
          built = true;
          const places = [...texts.keys()].filter((other) =>
            (texts.get(other) ?? "").includes(each[0]),
          );
          if (places.length !== 1 || !has(places[0], each[0]))
            throw new Stale(
              `${key}: this text is ${places.length ? `in ${places.join(", ")}` : "in no file of the model"}: ${JSON.stringify(each[0].slice(0, 160))}`,
            );
          at = places[0];
          moved.push(`${key} -> ${at}`);
        }
        found[at] = [...(found[at] ?? []), each];
      }
    }
    return { edits: found, moved };
  };
  return { plugin, files, check, locate };
};
