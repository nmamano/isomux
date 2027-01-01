// Task 47c59869: 2.6.7 returns up to 1 MiB of a shell command's output to a
// Code Mode script (2.6.6: the cap of what the model sees). Does the event
// stream to Isomux, or the stored tool row, grow with it? Per version: one
// turn whose Code Mode script runs a command that prints 900 KB and returns
// the length it got. Records sizes only. The two versions run side by side.
import { Database } from "bun:sqlite"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
const H = `${import.meta.dir}/../harness-2.1.4`
const { createSession, makeProfile, makeRepo, mockProviderConfig, prompt, startMock, startServer, tapEvents, turnEnded, versionOf, writeJson, GATE_ROOT } = await import(`${H}/common.ts`)
// The script returns the lengths of the strings in the structured result.
const CODE = `const r = await tools.shell({ command: "head -c 900000 /dev/zero | tr '\\\\0' 'x' | fold -w 99" })
const sizes = {}
for (const [k, v] of Object.entries(r)) sizes[k] = typeof v === "string" ? v.length : typeof v
return "SIZES " + JSON.stringify(sizes)`
const dbFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? dbFiles(join(dir, e.name)) : e.name.endsWith(".db") ? [join(dir, e.name)] : [])) : []
async function run(bin: string) {
  const version = versionOf(bin)
  const dir = `${GATE_ROOT}/shell-out-${version}-${Date.now()}`
  const p = makeProfile(dir)
  const repo = makeRepo(`${dir}/repo`)
  const mock = await startMock(`${dir}/mock.log`)
  const s = await startServer(p, { bin, config: mockProviderConfig(mock, { permission: { "*": "allow" } }) })
  const tap = await tapEvents(s, `${dir}/events.jsonl`)
  const ses = await createSession(s, repo, { permissions: [{ action: "*", resource: "*", effect: "allow" }] })
  await s.api("POST", `/api/session/${ses.id}/model`, { model: { providerID: "gate", id: "gate-model" } })
  await prompt(s, ses.id, `GATE_CALL:${JSON.stringify({ tool: "execute", args: { code: CODE } })}`)
  const end = await tap.waitFor(turnEnded(ses.id), 50_000).catch(() => null)
  await Bun.sleep(300)
  const frames = tap.events.map((e: any) => ({ type: e.type, bytes: JSON.stringify(e).length })).sort((a: any, b: any) => b.bytes - a.bytes)
  const sizes = /SIZES (\{[^}]*\})/.exec(JSON.stringify(tap.events).replaceAll("\\", ""))?.[1] ?? null
  const failed = tap.events.find((e: any) => e.type === "session.tool.failed")?.data?.error?.message?.slice(0, 300) ?? null
  await s.stop()
  tap.close()
  mock.stop()
  // The largest value of each session table, with the server stopped.
  const rows: Record<string, number> = {}
  for (const file of dbFiles(p.data)) {
    const db = new Database(file, { readonly: true })
    for (const { name } of db.query("select name from sqlite_master where type='table' and (name like 'session%' or name in ('event','job'))").all() as any[])
      for (const c of db.query(`pragma table_info("${name}")`).all() as any[]) {
        const n = (db.query(`select max(length("${c.name}")) as n from "${name}"`).get() as any)?.n
        if (typeof n === "number" && n > 20_000) rows[`${name}.${c.name}`] = n
      }
    db.close()
  }
  return [version, { end: end?.type ?? "timeout", scriptGot: sizes ? JSON.parse(sizes) : null, failed, largestFrames: frames.slice(0, 4), allFrameBytes: frames.reduce((n: number, f: any) => n + f.bytes, 0), columnsOver20KB: rows }]
}
const out = Object.fromEntries(await Promise.all([process.env.GATE_V1_BIN!, process.env.GATE_V2_BIN!].map(run)))
writeJson(`${GATE_ROOT}/evidence/shell-output.json`, out)
console.log(JSON.stringify(out, null, 1))
process.exit(0)
