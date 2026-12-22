// The model catalog an App Server below Standard runs with (task 3a33f602).
// Codex's model list sets how each model gets its tools: the models after
// gpt-5.5 get one script tool (tool_mode code_mode_only) whatever
// features.code_mode says, and with a ChatGPT sign-in Codex fetches the list,
// so the provider can change it. With model_catalog_json Codex uses this
// list alone, and fetches none.
//
// Codex reads the file at start and again at each thread start, so it sits
// beside the safety hook, where the agent user cannot write in split mode.

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "fs";
import { createHash, randomUUID } from "crypto";
import { dirname, join } from "path";
import { officeAgentHost, type AgentHost } from "../../agent-host.ts";
import {
  hostForEnv,
  memberShareOf,
  reinstallMemberRuntime,
} from "../../member-hosts.ts";
import {
  CODEX_CATALOG_REL,
  memberCodexCatalogPath,
} from "../../member-runtime.ts";
import { SHARE_ROOT, SPLIT_CONFIG } from "../../split/roots.ts";
import { chmodShare } from "../../split/share-mode.ts";
import {
  CODEX_BELOW_STANDARD_MODELS,
  type AgentAccess,
} from "../../../shared/agent-access.ts";
import {
  CODEX_BELOW_STANDARD_LAUNCH_OFF,
  codexBelowStandardRefusal,
} from "./access.ts";
import type { JsonRpcLiteClientOptions } from "./client.ts";
import { isCodexHookWriter } from "./safety-hook-install.ts";

const OFFICE_CATALOG_PATH = join(SHARE_ROOT, CODEX_CATALOG_REL);
const DIR_MODE = SPLIT_CONFIG ? 0o2750 : 0o700;
const FILE_MODE = SPLIT_CONFIG ? 0o640 : 0o600;
// The read takes about 0.1 s; a loaded box gets much more.
const READ_TIMEOUT_MS = 20_000;

export interface CodexModelCatalog {
  models: Record<string, unknown>[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The proven models of `builtIn`, the output of `codex debug models
// --bundled`, each with its tools sent directly. Throws on a shape it cannot
// read, and when a proven model is missing.
export function codexBelowStandardCatalog(builtIn: unknown): CodexModelCatalog {
  if (!isPlainObject(builtIn) || !Array.isArray(builtIn.models))
    throw new Error("the Codex model list has an unknown shape");
  const entries = builtIn.models as unknown[];
  if (!entries.every(isPlainObject))
    throw new Error("the Codex model list has an unknown entry");
  return {
    models: CODEX_BELOW_STANDARD_MODELS.map((slug) => {
      const entry = entries.find((model) => model.slug === slug);
      if (!entry) throw new Error(`the Codex model list has no ${slug}`);
      return {
        ...entry,
        tool_mode: "direct",
        experimental_supported_tools: [],
        // The other request format names each tool differently, and leaves the
        // tools of an earlier stop in the thread's history.
        use_responses_lite: false,
      };
    }),
  };
}

export interface CodexCatalogDeps {
  // The output of `codex debug models --bundled`, run on the office host.
  readBuiltIn: () => Promise<string>;
  // An isolated member's share, or null when they have no OS user.
  shareOf: (userId: string) => string | null;
  // Installs the member's runtime again (reinstallMemberRuntime).
  reinstall: (userId: string) => Promise<void>;
}

const DEFAULT_DEPS: CodexCatalogDeps = {
  readBuiltIn: readBundledModels,
  shareOf: memberShareOf,
  reinstall: reinstallMemberRuntime,
};
let deps = DEFAULT_DEPS;

interface Catalog {
  text: string;
  sha256: string;
}
// This server's catalog, made once; a failure is not kept.
let made: Promise<Catalog> | null = null;

// Tests: replace some of them, and forget the shared list; null restores the
// defaults.
export function setCodexCatalogDeps(
  over: Partial<CodexCatalogDeps> | null,
): void {
  deps = over ? { ...DEFAULT_DEPS, ...over } : DEFAULT_DEPS;
  made = null;
}

// The list built into the pinned Codex. An office host runs it, never a
// member's: every member's Codex gets the same catalog. CODEX_HOME names no
// folder, so no config.toml or fetched list is read.
function readBundledModels(): Promise<string> {
  const host = officeAgentHost();
  const child = host.spawnChild(
    [host.bunPath(), host.codexLauncher(), "debug", "models", "--bundled"],
    {
      cwd: "/",
      env: {
        PATH: host.baseEnv().PATH,
        CODEX_HOME: join(host.agentRoot(), "no-codex-home"),
      },
      stderr: "ignore",
    },
  );
  child.stdin.on("error", () => {});
  child.stdin.end();
  const out: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.signalGroup("SIGKILL");
      reject(new Error("the Codex model list did not arrive in time"));
    }, READ_TIMEOUT_MS);
    child.once("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code: number | null) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`codex debug models exited ${code}`));
    });
  });
}

const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

function catalog(): Promise<Catalog> {
  if (!made) {
    const making = deps.readBuiltIn().then((builtIn) => {
      const text = JSON.stringify(
        codexBelowStandardCatalog(JSON.parse(builtIn)),
      );
      return { text, sha256: sha256(text) };
    });
    made = making;
    making.catch(() => {
      if (made === making) made = null;
    });
  }
  return made;
}

function fileHash(path: string): string | null {
  try {
    return sha256(readFileSync(path));
  } catch {
    return null;
  }
}

async function ensureOfficeFile(): Promise<Catalog> {
  const want = await catalog();
  if (fileHash(OFFICE_CATALOG_PATH) === want.sha256) return want;
  // As the safety hook: only the office server installs it.
  if (!isCodexHookWriter())
    throw new Error(
      "the installed Codex model catalog differs from this checkout's, and only the office server installs it",
    );
  const dir = dirname(OFFICE_CATALOG_PATH);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  if (SPLIT_CONFIG) chmodShare(dir, DIR_MODE);
  const temporary = `${OFFICE_CATALOG_PATH}.new-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(temporary, want.text, { mode: FILE_MODE, flag: "wx" });
    chmodSync(temporary, FILE_MODE);
    renameSync(temporary, OFFICE_CATALOG_PATH);
  } finally {
    rmSync(temporary, { force: true });
  }
  return want;
}

// Where the catalog is for an App Server on `host`: <share>/bin of the
// office, or the runtime of an isolated member. With no share the path names
// nothing, and ensureCodexModelCatalog rejects before Codex starts.
export function codexModelCatalogPath(host: AgentHost): string {
  if (host.member === undefined) return OFFICE_CATALOG_PATH;
  return memberCodexCatalogPath(deps.shareOf(host.member) ?? "/nonexistent");
}

// Before an App Server below Standard starts: rejects when Codex may not run
// `access` with `model` here, or has no right catalog.
export async function prepareCodexBelowStandard(
  access: AgentAccess,
  model: string,
  env: object | undefined,
): Promise<void> {
  const refusal = codexBelowStandardRefusal(access, model);
  if (refusal) throw new Error(refusal);
  await ensureCodexModelCatalog(hostForEnv(env));
}

// How an App Server below Standard starts, over the options of any other.
export function codexBelowStandardLaunch(
  env: object | undefined,
): Pick<JsonRpcLiteClientOptions, "disableFeatures" | "modelCatalogPath"> {
  return {
    disableFeatures: CODEX_BELOW_STANDARD_LAUNCH_OFF,
    modelCatalogPath: codexModelCatalogPath(hostForEnv(env)),
  };
}

// The file at codexModelCatalogPath(host) holds this server's catalog when
// this resolves; it writes a missing or changed one again. Rejects when it
// cannot, and then Codex must not start.
export async function ensureCodexModelCatalog(host: AgentHost): Promise<void> {
  try {
    if (host.member === undefined) {
      await ensureOfficeFile();
      return;
    }
    if (!deps.shareOf(host.member)) throw new Error("the member has no share");
    const { sha256: want } = await catalog();
    const path = codexModelCatalogPath(host);
    if (fileHash(path) === want) return;
    await deps.reinstall(host.member);
    if (fileHash(path) !== want)
      throw new Error(`no right catalog at ${path} after a reinstall`);
  } catch (err) {
    console.error("[codex] model catalog below Standard:", err);
    throw new Error(CATALOG_REFUSAL, { cause: err });
  }
}

// What the member reads; the log has the cause.
const CATALOG_REFUSAL =
  "Codex not started: Isomux could not set up the model list for an agent below Standard. Tell the office owner.";

// The office's file and its sha256, which a member runtime carries
// (member-runtime.ts).
export async function codexCatalogArtifact(): Promise<{
  path: string;
  sha256: string;
}> {
  const { sha256: hash } = await ensureOfficeFile();
  return { path: OFFICE_CATALOG_PATH, sha256: hash };
}
