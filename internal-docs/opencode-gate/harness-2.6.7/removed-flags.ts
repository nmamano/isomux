// Task 47c59869: 2.6.7 removes the flags env_secrets, codemode_wait and
// idle_compaction, and identity_status is always on. A member's config and
// OPENCODE_FLAGS can still name them: does the server start, and does it keep
// the rest of the file? 2.6.6 is the control. The two servers run side by side.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const { makeProfile, makeRepo, startServer, versionOf, writeJson, GATE_ROOT } = await import(`${import.meta.dir}/../harness-2.1.4/common.ts`)
const NAMES = ["env_secrets", "codemode_wait", "idle_compaction", "identity_status"]
async function run(bin: string) {
  const dir = `${GATE_ROOT}/removed-flags-${versionOf(bin)}-${Date.now()}`
  const p = makeProfile(dir)
  const member = join(dir, "member")
  mkdirSync(member)
  writeFileSync(join(member, "opencode.json"), JSON.stringify({ experimental: { ...Object.fromEntries(NAMES.map((n) => [n, true])), todo: true }, model: "gate/KEEP-ME" }))
  const s = await startServer(p, { bin, env: { OPENCODE_CONFIG_DIR: member, OPENCODE_FLAGS: "-machines,env_secrets" } })
  const repo = makeRepo(`${dir}/repo`)
  const config = await s.api("GET", "/api/config", undefined, repo)
  const flags = await s.api("GET", "/api/experimental/flag", undefined, repo)
  await s.stop()
  const text = JSON.stringify(config.body ?? {})
  return [versionOf(bin), { started: true, configStatus: config.status, modelKept: text.includes("KEEP-ME"), otherFlagKept: text.includes('"todo":true'), removedNamesInConfig: NAMES.filter((n) => text.includes(`"${n}"`)), flagStatus: flags.status, flags: flags.body?.data ?? flags.body }]
}
const out = Object.fromEntries(await Promise.all([process.env.GATE_V1_BIN!, process.env.GATE_V2_BIN!].map(run)))
writeJson(`${GATE_ROOT}/evidence/removed-flags.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
