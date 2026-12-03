// Task be6635ff: what the office policy decides for a read of a denied path,
// written plainly and with the machines-flag "local:" prefix.
const { openCodeToolActions } = await import(`${import.meta.dir}/../../../server/backends/opencode/safety-plugin.ts`)
const { evaluateProposedAction } = await import(`${import.meta.dir}/../../../server/safety-policy.ts`)
const cwd = `${process.env.GATE_ROOT}/policy-cwd`
const target = `${process.env.HOME}/.isomux/secrets/probe-not-read`
for (const tool of ["read", "generate_image"]) for (const p of [target, `local:${target}`, `local:/${target}`]) {
  const args = tool === "read" ? { path: p } : { images: [p] }
  const calls = openCodeToolActions(tool, args, cwd) ?? []
  const d = calls.map((c: any) => evaluateProposedAction(c.action, { cwd: c.cwd }).decision)
  console.log(tool, JSON.stringify(p.replace(process.env.HOME!, "~")), calls.length, d.join(","))
}
