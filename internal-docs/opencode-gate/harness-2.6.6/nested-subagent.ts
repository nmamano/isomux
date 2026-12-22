// Task d4f350f0: 2.6.0 raises the default subagent depth from 1 to 2. A
// parent starts a child, the child starts a grandchild. "finish" lets all of
// it end. The others stop in one of three states: "busy" (child and
// grandchild both run), "idle" (the child ended its round, the grandchild
// runs), "woken" (the grandchild ended and woke the child, which runs with no
// job). The stop: "loud" cancels each running job, as Isomux did on 2.4.4;
// "quiet" the same with ?quiet=true (new in 2.6); "interrupt" interrupts the
// child's session. Records roles, states and times only. The cases run side
// by side, each with its own server and mock.
const H = `${import.meta.dir}/../harness-2.1.4`
const { makeProfile, makeRepo, startServer, tapEvents, createSession, prompt, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const chunk = (id: string, delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const sse = (body: string) => new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })

async function runCase(version: string, bin: string, mode: string) {
  const [state, how] = mode.split("-")
  const port = await freePort()
  const calls: any[] = []
  Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
    const body: any = await req.json()
    const msgs = body.messages ?? []
    const users = JSON.stringify(msgs.filter((m: any) => m.role === "user"))
    const role = users.includes("PARENT_TASK") ? "parent" : users.includes("CHILD_TASK") ? "child" : users.includes("GRAND_TASK") ? "grandchild" : "other"
    const tools = (body.tools ?? []).map((t: any) => t.function?.name ?? t.name)
    if (tools.length === 0) return sse(chunk("t", { role: "assistant", content: "title" }) + chunk("t", {}, "stop"))
    const hasTool = msgs.some((m: any) => m.role === "tool")
    const lastUser = JSON.stringify([...msgs].reverse().find((m: any) => m.role === "user") ?? {})
    const step = lastUser.includes("background-result") ? "woken" : hasTool ? "after-tool" : "first"
    calls.push({ at: Date.now(), role, step, subagentOffered: tools.includes("subagent") })
    const spawn = (text: string) => sse(chunk("p", { role: "assistant", tool_calls: [{ index: 0, id: `call_${role}`, type: "function", function: { name: "subagent", arguments: JSON.stringify({ agent: "general", description: `probe ${text}`, prompt: text }) } }] }) + chunk("p", {}, "tool_calls"))
    if (role === "parent" && step === "first") return spawn("CHILD_TASK")
    if (role === "child" && step === "first") return spawn("GRAND_TASK")
    if (role === "grandchild") await Bun.sleep(state === "finish" || state === "woken" ? 4000 : 60000)
    if (role === "child" && ((state === "busy" && step === "after-tool") || (state === "woken" && step === "woken"))) await Bun.sleep(60000)
    return sse(chunk("x", { role: "assistant" }) + chunk("x", { content: `TEXT_${role}_${step}` }) + chunk("x", {}, "stop"))
  } })
  const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable", permission: { "*": "allow" } }
  const dir = `${GATE_ROOT}/nested-${version}-${mode}-${Date.now()}`
  const s = await startServer(makeProfile(dir), { bin, config })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const ses = await createSession(s, makeRepo(`${dir}/repo`))
  const t0 = Date.now()
  await prompt(s, ses.id, "PARENT_TASK")
  const created = () => tap.events.filter((e: any) => e.type === "session.created" && e.data?.parentID)
  const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await Bun.sleep(50); return ok() }
  const two = await until(() => created().length >= 2, 15000)
  const names: Record<string, string> = { [ses.id]: "parent" }
  for (const e of created()) names[e.data.sessionID] = e.data.parentID === ses.id ? "child" : names[e.data.parentID] === "child" ? "grandchild" : "other"
  const childStep = state === "woken" ? "woken" : "after-tool"
  await until(() => calls.some((c) => c.role === "child" && c.step === childStep), two ? 12000 : 3000)
  await Bun.sleep(1500)
  const jobs = async () => ((await s.api("GET", `/api/experimental/job?sessionID=${ses.id}&descendants=true&status=running`)).body?.data ?? []).map((j: any) => ({ id: j.id, kind: j.kind, status: j.status, owner: names[j.sessionID] ?? "?", child: names[j.childSessionID] ?? "?" }))
  const listed = await jobs()
  let stopAt: number | null = null
  const statuses: any[] = []
  if (mode !== "finish") {
    stopAt = Date.now() - t0
    if (how === "interrupt") {
      const child = Object.keys(names).find((id) => names[id] === "child")!
      statuses.push({ child: "child", status: (await s.api("POST", `/api/session/${child}/interrupt`)).status })
    } else await Promise.all(listed.map(async (j: any) => statuses.push({ child: j.child, status: (await s.api("POST", `/api/experimental/job/${encodeURIComponent(j.id)}/cancel${how === "quiet" ? "?quiet=true" : ""}`)).status })))
  }
  await Bun.sleep(8000)
  const strip = (l: any[]) => l.map(({ id, ...j }) => j)
  const after = strip(await jobs())
  const events = tap.events
    .filter((e: any) => /^session\.execution\.|^session\.inbox\.enqueued|^experimental\.job\.updated|^session\.created/.test(e.type))
    .map((e: any) => ({ ms: e.__receivedAt - t0, type: e.type, session: names[e.data?.sessionID ?? e.data?.info?.sessionID] ?? "?", ...(e.data?.info ? { job: e.data.info.kind, status: e.data.info.status, child: names[e.data.info.childSessionID] } : {}), ...(e.data?.item ? { item: e.data.item.type, source: e.data.item.payload?.metadata?.source, of: names[e.data.item.payload?.metadata?.childID] } : {}) }))
  const info = (await s.api("GET", "/api/info")).body?.version
  tap.close(); await s.stop()
  return { version: info, grandchildCreated: two, jobsWhileRunning: strip(listed), stopAt, statuses, jobsAfter: after, events, modelCalls: calls.map((c) => ({ ms: c.at - t0, role: c.role, step: c.step, subagentOffered: c.subagentOffered })) }
}
const V2 = process.env.GATE_V2_BIN!
const cases: [string, string, string][] = [["old", process.env.GATE_V1_BIN!, "finish"], ...["finish", "busy-loud", "busy-quiet", "idle-loud", "idle-quiet", "woken-interrupt"].map((m): [string, string, string] => ["new", V2, m])]
const results = await Promise.all(cases.map(async ([v, bin, mode]) => [`${v}/${mode}`, await runCase(v, bin, mode).catch((e) => ({ error: String(e).slice(0, 300) }))]))
const out = Object.fromEntries(results)
writeJson(`${GATE_ROOT}/evidence/nested-subagent.json`, out)
for (const [k, r] of results as any) {
  console.log(`## ${k}`, r.error ?? "", r.version, "grandchild:", r.grandchildCreated, "stopAt", r.stopAt, JSON.stringify(r.statuses))
  console.log(" jobs:", JSON.stringify(r.jobsWhileRunning), "after:", JSON.stringify(r.jobsAfter))
  const after = (x: any) => r.stopAt !== null && x.ms >= r.stopAt
  console.log(" runs after the stop:", (r.events ?? []).filter((e: any) => after(e) && e.type === "session.execution.started").map((e: any) => e.session).join(",") || "none")
  if (!process.env.VERBOSE) continue
  for (const c of r.modelCalls ?? []) console.log("  call", c.ms, c.role, c.step, c.subagentOffered)
  for (const e of r.events ?? []) console.log("  ev", JSON.stringify(e))
}
process.exit(0)
