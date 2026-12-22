// Task be6635ff: on 2.4.4 a subagent runs in the background. Does the parent
// session start a second execution on its own when the child goes idle?
// Per version: a parent turn calls the subagent tool; the child's model call
// waits 3 s. Records the parent's execution events and what the model saw.
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, tapEvents, createSession, prompt, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const port = await freePort()
const calls: any[] = []
const chunk = (id: string, delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const sse = (body: string) => new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
Bun.serve({ hostname: "127.0.0.1", port, async fetch(req) {
  const u = new URL(req.url)
  if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
  const body: any = await req.json()
  const all = JSON.stringify(body.messages ?? [])
  const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find((m: any) => m.role === "user") ?? {})
  const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool")
  const isChild = all.includes("CHILD_TASK")  && !all.includes("PARENT_TASK")
  const kind = isChild ? "child" : lastUser.includes("background-result") ? "parent-woken" : hasTool ? "parent-after-tool" : "parent-first"
  calls.push({ at: Date.now(), kind })
  if (kind === "parent-first") return sse(chunk("p", { role: "assistant", tool_calls: [{ index: 0, id: "call_sub", type: "function", function: { name: "subagent", arguments: JSON.stringify({ agent: "general", description: "probe child", prompt: "CHILD_TASK" }) } }] }) + chunk("p", {}, "tool_calls"))
  if (kind === "child") await Bun.sleep(3000)
  return sse(chunk("x", { role: "assistant" }) + chunk("x", { content: `TEXT_${kind}` }) + chunk("x", {}, "stop"))
} })
const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable", permission: { "*": "allow" } }
const out: any = {}
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) {
  calls.length = 0
  const dir = `${GATE_ROOT}/subagent-bg-${name}-${Date.now()}`
  const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
  const s = await startServer(p, { bin, config })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const ses = await createSession(s, repo)
  const t0 = Date.now()
  await prompt(s, ses.id, "PARENT_TASK")
  await Bun.sleep(12000)
  const ev = tap.events.filter((e: any) => e.data?.sessionID === ses.id && /^session\.execution\.|session\.inbox\./.test(e.type)).map((e: any) => ({ ms: e.__receivedAt - t0, type: e.type }))
  out[name] = { parentEvents: ev, modelCalls: calls.map((c) => ({ ms: c.at - t0, kind: c.kind })) }
  console.log(name, JSON.stringify(out[name]))
  tap.close(); await s.stop()
}
writeJson(`${GATE_ROOT}/evidence/subagent-background.json`, out)
process.exit(0)
