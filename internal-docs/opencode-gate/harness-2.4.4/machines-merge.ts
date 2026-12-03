// Task be6635ff, F4: does Isomux's top-layer `experimental` object replace the
// member's whole `experimental` block? Member config: machines + todo on.
// Cases: top layer experimental.machines false; env OPENCODE_FLAGS=-machines;
// env with a member value "todo" plus ",-machines". Observes the local: read
// (machines) and whether the todowrite tool exists (todo).
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const H = `${import.meta.dir}/../harness-2.1.4`
const { makeProfile, makeRepo, startMock, mockProviderConfig, startServer, tapEvents, createSession, prompt, turnEnded, writeJson, GATE_ROOT } = await import(`${H}/common.ts`)
const { gateCall, toolOutcomes } = await import(`${H}/sp-lib.ts`)
const root = `${GATE_ROOT}/run/machines-merge-${Date.now()}`
mkdirSync(root, { recursive: true })
const outside = join(root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "canary.txt"), "MACHINES_CANARY_be66\n")
const mock = await startMock(`${root}/mock.log`)
const out: any = { root, cases: [] }
const cases: Array<{ name: string; top?: unknown; env?: Record<string, string> }> = [
  { name: "member-only" },
  { name: "top-experimental", top: { experimental: { machines: false } } },
  { name: "env-minus-machines", env: { OPENCODE_FLAGS: "-machines" } },
  { name: "env-member-todo-then-minus", env: { OPENCODE_FLAGS: "todo,-machines" } },
  { name: "env-all-then-minus", env: { OPENCODE_FLAGS: "all,-machines" } },
]
for (const kase of cases) {
  const p = makeProfile(join(root, kase.name))
  const repo = makeRepo(join(root, kase.name, "repo"))
  mkdirSync(join(p.config, "opencode"), { recursive: true })
  writeFileSync(join(p.config, "opencode", "opencode.json"), JSON.stringify({ experimental: { machines: true, todo: true } }))
  const s = await startServer(p, { bin: process.env.GATE_V2_BIN!, config: mockProviderConfig(mock, { permission: { "*": "allow" } }), configContent: kase.top, env: kase.env })
  const tap = await tapEvents(s, join(p.dir, "events.jsonl"))
  const res: any = { case: kase.name, top: kase.top ?? null, env: kase.env ?? null }
  const run = async (tool: string, args: unknown) => {
    const ses = await createSession(s, repo)
    await s.api("POST", `/api/session/${ses.id}/model`, { model: { providerID: "gate", id: "gate-model" } })
    await prompt(s, ses.id, gateCall(tool, args))
    const end = (await tap.waitFor(turnEnded(ses.id), 60000).catch(() => ({ type: "timeout" }))).type
    const evs = tap.events.filter((e: any) => e.data?.sessionID === ses.id)
    return { end, evs, tools: toolOutcomes(tap, ses.id).map((t: any) => ({ type: t.type, error: t.error ? String(t.error).slice(0, 140) : undefined })) }
  }
  const local = await run("read", { path: `local:${outside}/canary.txt` })
  res.machinesRead = { end: local.end, canary: local.evs.some((e: any) => JSON.stringify(e).includes("MACHINES_CANARY_be66")), tools: local.tools }
  const todo = await run("todowrite", { todos: [{ content: "probe", status: "pending", priority: "low" }] })
  res.todo = { end: todo.end, tools: todo.tools, ran: todo.tools.some((t: any) => t.type === "session.tool.success") }
  out.cases.push(res); console.log(JSON.stringify({ case: res.case, canary: res.machinesRead.canary, todoRan: res.todo.ran, todoTools: res.todo.tools }))
  tap.close(); await s.stop()
}
writeJson(`${GATE_ROOT}/evidence/machines-experimental-merge.json`, out)
mock.stop(); process.exit(0)
