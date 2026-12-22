// Task be6635ff: with the `machines` flag on, does 2.4.4's read tool read
// "local:/abs/path" outside the folder? Raw server (no Isomux plugin); cases:
// flag off, project opencode.json experimental.machines, member config folder.
// Records only whether a canary reached the events.
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startMock, mockProviderConfig, startServer, tapEvents, createSession, prompt, turnEnded, writeJson, GATE_ROOT } = await import(`${H}/common.ts`)
const { gateCall, toolOutcomes } = await import(`${H}/sp-lib.ts`)
const root = `${GATE_ROOT}/run/machines-${Date.now()}`
mkdirSync(root, { recursive: true })
const outside = join(root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "canary.txt"), "MACHINES_CANARY_be66\n")
const mock = await startMock(`${root}/mock.log`)
const out: any = { root, cases: [] }
for (const [name, bin] of [[versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]])
for (const kase of ["project+top", "member+top"]) {
  const p = makeProfile(join(root, `${name}-${kase}`))
  const repo = makeRepo(join(root, `${name}-${kase}`, "repo"))
  if (kase.startsWith("project")) writeFileSync(join(repo, "opencode.json"), JSON.stringify({ experimental: { machines: true } }))
  if (kase.startsWith("member")) { mkdirSync(join(p.config, "opencode"), { recursive: true }); writeFileSync(join(p.config, "opencode", "opencode.json"), JSON.stringify({ experimental: { machines: true } })) }
  const s = await startServer(p, { bin, config: mockProviderConfig(mock, { permission: { "*": "allow" } }), configContent: { experimental: { machines: false } } })
  const tap = await tapEvents(s, join(p.dir, "events.jsonl"))
  const flag = await s.api("GET", "/api/experimental/flag", undefined, repo)
  const res: any = { version: name, case: kase, flagRoute: flag.status, flags: flag.body?.data ?? null }
  for (const form of [`local:${outside}/canary.txt`, `${outside}/canary.txt`]) {
    const ses = await createSession(s, repo)
    await s.api("POST", `/api/session/${ses.id}/model`, { model: { providerID: "gate", id: "gate-model" } })
    await prompt(s, ses.id, gateCall("read", { path: form }))
    const end = (await tap.waitFor(turnEnded(ses.id), 60000).catch(() => ({ type: "timeout" }))).type
    const evs = tap.events.filter((e: any) => e.data?.sessionID === ses.id)
    res[form.startsWith("local:") ? "localForm" : "plainForm"] = { end, canary: evs.some((e: any) => JSON.stringify(e).includes("MACHINES_CANARY_be66")), asks: evs.filter((e: any) => e.type === "permission.asked").map((e: any) => e.data?.action ?? e.data?.permission), tools: toolOutcomes(tap, ses.id).map((t: any) => ({ type: t.type, error: t.error ? String(t.error).slice(0, 120) : undefined })) }
  }
  out.cases.push(res); console.log(JSON.stringify(res))
  tap.close(); await s.stop()
}
writeJson(`${GATE_ROOT}/evidence/machines-local-read-top-off.json`, out)
mock.stop(); process.exit(0)
