// Task d4f350f0: 2.6 caps the context windows of Claude and GPT models. Can a
// member turn that off in their own OpenCode config, under Isomux's layer?
// The server gets Isomux's real config and override layer; the member's
// folder is OPENCODE_CONFIG_DIR. Cases: no member config, the two caps
// plugins off, a limit of their own. Lists models with fake keys; no model
// call. The cases run side by side.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const H = `${import.meta.dir}/../harness-2.1.4`
const W = `${import.meta.dir}/../../..`
const { makeProfile, makeRepo, startServer, writeJson, GATE_ROOT } = await import(`${H}/common.ts`)
const { writeSafetyPlugin } = await import(`${H}/sp-lib.ts`)
const { openCodeDefaultConfig } = await import(`${W}/server/backends/opencode/supervisor.ts`)
const { openCodeConfigOverride } = await import(`${W}/server/backends/opencode/config-layers.ts`)
const IDS = ["anthropic/claude-opus-5-6", "openai/gpt-6-sol", "openai/gpt-6.2-sol"]
const CASES: Record<string, unknown> = {
  none: null,
  pluginsOff: { plugins: ["-opencode.provider.claude-context-caps", "-opencode.provider.openai-context-caps"] },
  ownLimit: { providers: { anthropic: { models: { "claude-opus-5-6": { limit: { context: 1000000, output: 128000 } } } } } },
}
async function runCase(name: string, member: unknown) {
  const dir = `${GATE_ROOT}/caps-${name}-${Date.now()}`
  const p = makeProfile(dir)
  const memberDir = join(dir, "member")
  mkdirSync(memberDir)
  if (member) writeFileSync(join(memberDir, "opencode.json"), JSON.stringify(member))
  const plugin = writeSafetyPlugin(join(dir, "isomux-safety"), join(dir, "record.jsonl"))
  const config = openCodeDefaultConfig()
  const s = await startServer(p, { bin: process.env.GATE_V2_BIN!, config, configContent: openCodeConfigOverride(config, plugin, {}), env: { OPENCODE_CONFIG_DIR: memberDir, OPENCODE_FLAGS: "-machines", ANTHROPIC_API_KEY: "fake", OPENAI_API_KEY: "fake" } })
  const q = `location[directory]=${encodeURIComponent(makeRepo(`${dir}/repo`))}`
  let rows: any[] = []
  for (let i = 0; i < 100; i++) {
    rows = (await s.api("GET", `/api/plugin?${q}`)).body?.data ?? []
    if (rows.length && !rows.some((x: any) => x.state?.status === "loading")) break
    await Bun.sleep(200)
  }
  const models = (await s.api("GET", `/api/model?${q}`)).body?.data ?? []
  await s.stop()
  return { safetyPlugin: rows.find((x: any) => x.id === "isomux-safety")?.state?.status ?? "missing", limits: Object.fromEntries(IDS.map((id) => [id, models.find((m: any) => `${m.providerID}/${m.modelID ?? m.id}` === id)?.limit ?? "missing"])) }
}
const out = Object.fromEntries(await Promise.all(Object.entries(CASES).map(async ([k, v]) => [k, await runCase(k, v).catch((e) => ({ error: String(e).slice(0, 300) }))])))
writeJson(`${GATE_ROOT}/evidence/context-caps.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
