// Task be6635ff, reviewer item 1: does the 824be3df retry's model of a frozen
// server hold on 2.4.4? Per version and run: prompt "alpha", SIGSTOP the
// server as soon as POST /prompt answers, SIGKILL it, start a replacement on
// the same profile. Record the input's inbox row and whether history holds
// it; then (case keep) prompt "beta" and record which marker texts reach the
// model, or (case cancel) DELETE the row first. Records markers only.
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, startServer, tapEvents, createSession, turnEnded, writeJson, GATE_ROOT, freePort } = await import(`${H}/common.ts`)
const N = Number(process.env.N ?? 4)
const port = await freePort()
let seen: string[][] = []
const chunk = (id: string, delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "gate-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
Bun.serve({ hostname: "127.0.0.1", port, async fetch(req) {
  const u = new URL(req.url)
  if (u.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gate-model", object: "model" }] })
  const body: any = await req.json()
  const text = JSON.stringify((body.messages ?? []).filter((m: any) => m.role === "user"))
  seen.push(["ALPHA_MARK", "BETA_MARK"].filter((m) => text.includes(m)))
  return new Response(chunk("x", { role: "assistant" }) + chunk("x", { content: "ok" }) + chunk("x", {}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
} })
const config = { providers: { gate: { name: "Gate", env: ["GATE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gate-model": { name: "Gate model" } } } }, model: "gate/gate-model", update: "disable" }
const out: any = { N, versions: {} }
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) {
  out.versions[name] = []
  for (let run = 0; run < N; run++) {
    const kase = run % 2 === 0 ? "keep" : "cancel"
    const dir = `${GATE_ROOT}/probe-a-${name}-${run}`
    const p = makeProfile(dir); const repo = makeRepo(`${dir}/repo`)
    const s1 = await startServer(p, { bin, config })
    const ses = await createSession(s1, repo)
    // Warm the session so the frozen prompt is not its first.
    const tap1 = await tapEvents(s1, `${dir}/ev1.jsonl`)
    await s1.api("POST", `/api/session/${ses.id}/prompt`, { text: "warm" })
    await tap1.waitFor(turnEnded(ses.id), 60000); tap1.close()
    seen = []
    const r = await fetch(`${s1.base}/api/session/${ses.id}/prompt`, { method: "POST", headers: { authorization: `Basic ${btoa(`opencode:${s1.password}`)}`, "content-type": "application/json" }, body: JSON.stringify({ text: "ALPHA_MARK" }) })
    process.kill(s1.pid, "SIGSTOP")
    const posted = await r.json().catch(() => null)
    const inputID = posted?.data?.id ?? posted?.data?.inbox?.id ?? null
    const modelBeforeFreeze = seen.length
    process.kill(s1.pid, "SIGKILL"); await Bun.sleep(300)
    const s2 = await startServer(p, { bin, config })
    await Bun.sleep(1500)
    const inbox = await s2.api("GET", `/api/session/${ses.id}/inbox`)
    const rows = (inbox.body?.data ?? []).map((x: any) => ({ id: x.id, type: x.type, delivery: x.delivery, isInput: x.id === inputID }))
    const msgs = await s2.api("GET", `/api/session/${ses.id}/message`)
    const history = JSON.stringify(msgs.body ?? {})
    const res: any = { run, case: kase, postStatus: r.status, inputID: !!inputID, modelCallsBeforeFreeze: modelBeforeFreeze, inboxStatus: inbox.status, rowsAfterRestart: rows, historyHasAlpha: history.includes("ALPHA_MARK"), modelCallsAfterRestartIdle: seen.length }
    if (kase === "cancel") {
      const target = rows.find((x: any) => x.isInput) ?? rows.find((x: any) => x.type === "user")
      if (target) { const d = await s2.api("DELETE", `/api/session/${ses.id}/inbox/${target.id}`); res.cancelStatus = d.status }
      const again = await s2.api("DELETE", `/api/session/${ses.id}/inbox/${target?.id ?? "x"}`); res.cancelGoneStatus = again.status
    }
    const tap2 = await tapEvents(s2, `${dir}/ev2.jsonl`)
    seen = []
    await s2.api("POST", `/api/session/${ses.id}/prompt`, { text: "BETA_MARK" })
    await tap2.waitFor(turnEnded(ses.id), 60000).catch(() => null); tap2.close()
    await Bun.sleep(500)
    res.modelSawAfterBeta = seen
    out.versions[name].push(res)
    console.log(name, JSON.stringify(res))
    await s2.stop()
  }
}
writeJson(`${GATE_ROOT}/evidence/probe-a-frozen-input.json`, out)
process.exit(0)
