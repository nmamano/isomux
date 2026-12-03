// Task be6635ff: on 2.4.4, (a) does experimental.job.updated reach /api/event,
// (b) does cancelling a background subagent's job (or interrupting its
// session) wake the parent with a synthetic item?
const H = `${import.meta.dir}/../harness-2.1.4`
const { makeProfile, makeRepo, startServer, tapEvents, createSession, prompt, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const port = await freePort()
const chunk = (id: string, delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const sse = (body: string) => new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
const calls: any[] = []
Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, async fetch(req) {
  const u = new URL(req.url)
  if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
  const body: any = await req.json()
  const all = JSON.stringify(body.messages ?? [])
  const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find((m: any) => m.role === "user") ?? {})
  const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool")
  const isChild = all.includes("CHILD_TASK") && !all.includes("PARENT_TASK")
  const kind = isChild ? "child" : lastUser.includes("background-result") ? "parent-woken" : hasTool ? "parent-after-tool" : "parent-first"
  calls.push({ at: Date.now(), kind })
  if (kind === "parent-first") return sse(chunk("p", { role: "assistant", tool_calls: [{ index: 0, id: "call_sub", type: "function", function: { name: "subagent", arguments: JSON.stringify({ agent: "general", description: "probe child", prompt: "CHILD_TASK" }) } }] }) + chunk("p", {}, "tool_calls"))
  if (kind === "child") { await Bun.sleep(20000) }
  return sse(chunk("x", { role: "assistant" }) + chunk("x", { content: `TEXT_${kind}` }) + chunk("x", {}, "stop"))
} })
const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable", permission: { "*": "allow" } }
const out: any = {}
for (const mode of ["job-cancel", "child-interrupt"]) {
  calls.length = 0
  const dir = `${GATE_ROOT}/subagent-cancel-${mode}-${Date.now()}`
  const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
  const s = await startServer(p, { bin: process.env.GATE_V2_BIN!, config })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const ses = await createSession(s, repo)
  const t0 = Date.now()
  await prompt(s, ses.id, "PARENT_TASK")
  // Wait for the owned execution's end.
  while (!tap.events.some((e: any) => e.data?.sessionID === ses.id && e.type === "session.execution.succeeded")) await Bun.sleep(100)
  await Bun.sleep(500)
  const list: any = await s.api("GET", `/api/experimental/job?sessionID=${ses.id}&descendants=true&status=running`)
  const jobs = list.body?.data ?? []
  const child = jobs.find((j: any) => j.kind === "subagent")
  let stop: any = null
  if (mode === "job-cancel") {
    const r = await s.api("POST", `/api/experimental/job/${encodeURIComponent(child.id)}/cancel`)
    stop = { status: r.status }
  } else {
    const r = await s.api("POST", `/api/session/${encodeURIComponent(child.childSessionID)}/interrupt`)
    stop = { status: r.status, body: r.body }
  }
  const tStop = Date.now() - t0
  await Bun.sleep(8000)
  const ev = tap.events.filter((e: any) => (e.data?.sessionID === ses.id && /^session\.execution\.|session\.inbox\./.test(e.type)) || e.type === "experimental.job.updated" || (e.data?.sessionID === child?.childSessionID && /^session\.execution\./.test(e.type)))
    .map((e: any) => ({ ms: e.__receivedAt - t0, type: e.type, session: e.data?.sessionID === ses.id ? "parent" : e.data?.sessionID ? "child" : undefined, job: e.type === "experimental.job.updated" ? { kind: e.data?.info?.kind, status: e.data?.info?.status, owner: e.data?.info?.sessionID === ses.id ? "parent" : "other", idIsChild: e.data?.info?.id === child?.childSessionID } : undefined, item: e.type === "session.inbox.enqueued" ? { type: e.data?.item?.type, source: e.data?.item?.payload?.metadata?.source, state: e.data?.item?.payload?.metadata?.state } : undefined }))
  out[mode] = { jobsListed: jobs.map((j: any) => ({ kind: j.kind, status: j.status, idIsChild: j.id === j.childSessionID })), stop, tStop, events: ev, modelCalls: calls.map((c) => ({ ms: c.at - t0, kind: c.kind })) }
  console.log(mode, JSON.stringify(out[mode], null, 1))
  tap.close(); await s.stop()
}
writeJson(`${GATE_ROOT}/evidence/subagent-cancel.json`, out)
process.exit(0)
