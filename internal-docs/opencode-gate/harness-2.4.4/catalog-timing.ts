// Task be6635ff: after a start, when does GET /api/model list the configured
// model, relative to GET /api/plugin? Per version: fresh profile, one folder.
const H = `${import.meta.dir}/../harness-2.1.4`
const { versionOf, makeProfile, makeRepo, mockProviderConfig, startServer, GATE_ROOT } = await import(`${H}/common.ts`)
const out: any = {}
for (const [name, bin] of [[versionOf(process.env.GATE_V1_BIN!), process.env.GATE_V1_BIN!], [versionOf(process.env.GATE_V2_BIN!), process.env.GATE_V2_BIN!]]) {
  out[name] = []
  for (let run = 0; run < 3; run++) {
    const p = makeProfile(`${GATE_ROOT}/cat-${name}-${run}`)
    const repo = makeRepo(`${GATE_ROOT}/cat-${name}-${run}/repo`)
    const s = await startServer(p, { bin, config: mockProviderConfig({ url: "http://127.0.0.1:9/v1" } as any) })
    const t0 = Date.now(); const trace: any[] = []
    for (let i = 0; i < 80; i++) {
      const m = await s.api("GET", "/api/model", undefined, repo)
      const pl = await s.api("GET", "/api/plugin", undefined, repo)
      const models = Array.isArray(m.body?.data) ? m.body.data.map((x: any) => `${x.providerID ?? x.provider?.id}/${x.id}`) : null
      const plugins = Array.isArray(pl.body?.data) ? pl.body.data.map((x: any) => x.state?.status ?? x.status) : null
      trace.push({ ms: Date.now() - t0, modelStatus: m.status, models: models?.length ?? null, gate: models?.some((x: string) => x.startsWith("gate/")) ?? null, pluginStatus: pl.status, plugins })
      if (models?.some((x: string) => x.startsWith("gate/")) && i > 3) break
      await Bun.sleep(50)
    }
    out[name].push(trace)
    await s.stop()
  }
}
await Bun.write(`${GATE_ROOT}/evidence/catalog-timing.json`, JSON.stringify(out, null, 2))
for (const [v, runs] of Object.entries(out)) for (const t of runs as any[]) console.log(v, JSON.stringify(t.slice(0, 4)), "... first gate at", (t as any[]).find((x) => x.gate)?.ms)
