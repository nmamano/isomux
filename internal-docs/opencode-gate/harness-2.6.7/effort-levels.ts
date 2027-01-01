// Task 47c59869: 2.6.7 offers the effort "persistent" on every Responses model
// that lists "disabled". Which models change their effort levels between the
// two versions? Each server has a fresh profile, Isomux's real config and
// fake keys, and reads the public model list. The rows go through the filter
// of Isomux's model picker, so the levels are the ones a member sees. Lists
// models; no model call.
// The two servers run side by side.
import { join } from "node:path"
const H = `${import.meta.dir}/../harness-2.1.4`
const W = `${import.meta.dir}/../../..`
const { makeProfile, makeRepo, startServer, writeJson, versionOf, GATE_ROOT } = await import(`${H}/common.ts`)
const { writeSafetyPlugin } = await import(`${H}/sp-lib.ts`)
const { openCodeDefaultConfig } = await import(`${W}/server/backends/opencode/supervisor.ts`)
const { openCodeConfigOverride } = await import(`${W}/server/backends/opencode/config-layers.ts`)
const { allowDiscoveredModels } = await import(`${W}/server/backends/opencode/catalog.ts`)
const KEYS = ["OPENCODE_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY", "MISTRAL_API_KEY", "AI_GATEWAY_API_KEY"]
type Levels = Record<string, string[]>
async function list(bin: string): Promise<{ plugins: string; waitedMs: number; models: Levels }> {
  const dir = `${GATE_ROOT}/effort-${versionOf(bin)}-${Date.now()}`
  const p = makeProfile(dir)
  const config = openCodeDefaultConfig()
  const plugin = writeSafetyPlugin(join(dir, "isomux-safety"), join(dir, "record.jsonl"))
  const s = await startServer(p, { bin, config, configContent: openCodeConfigOverride(config, plugin, {}), env: { OPENCODE_FLAGS: "-machines", ...Object.fromEntries(KEYS.map((k) => [k, "fake"])) } })
  const repo = makeRepo(`${dir}/repo`)
  const t0 = Date.now()
  let models: Levels = {}, same = 0, plugins = "loading"
  // Until the list stays the same for 5 s with no plugin loading.
  while (same < 10 && Date.now() - t0 < 45_000) {
    const rows = (await s.api("GET", "/api/plugin", undefined, repo)).body?.data ?? []
    plugins = rows.length && !rows.some((x: any) => x.state?.status === "loading") ? "settled" : "loading"
    const data = allowDiscoveredModels((await s.api("GET", "/api/model", undefined, repo)).body)
    const next: Levels = Object.fromEntries(data.map((m: any) => [m.id, m.supportedEfforts.map((e: any) => e.level)]))
    same = plugins === "settled" && data.length && JSON.stringify(next) === JSON.stringify(models) ? same + 1 : 0
    models = next
    await Bun.sleep(500)
  }
  const waitedMs = Date.now() - t0
  await s.stop()
  return { plugins, waitedMs, models }
}
const bins = [process.env.GATE_V1_BIN!, process.env.GATE_V2_BIN!]
const [a, b] = await Promise.all(bins.map(list))
const offering = (m: Levels, level: string) => Object.keys(m).filter((id) => m[id].includes(level)).sort()
const ids = [...new Set([...Object.keys(a.models), ...Object.keys(b.models)])].sort()
const out = {
  versions: bins.map((x) => versionOf(x)),
  settled: [a, b].map(({ plugins, waitedMs, models }) => ({ plugins, waitedMs, models: Object.keys(models).length })),
  persistent: [a, b].map((x) => offering(x.models, "persistent")),
  ultra: [a, b].map((x) => offering(x.models, "ultra")),
  changed: ids.filter((id) => JSON.stringify(a.models[id]) !== JSON.stringify(b.models[id])).map((id) => ({ id, before: a.models[id] ?? null, after: b.models[id] ?? null })),
}
writeJson(`${GATE_ROOT}/evidence/effort-levels.json`, out)
console.log(JSON.stringify(out, null, 1).slice(0, 6000))
process.exit(0)
