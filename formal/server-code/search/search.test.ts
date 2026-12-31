// The search of formal/server-code against small models with a known number of states (known.ts).
import { expect, test } from "bun:test";

test("the search counts the states of each known model, and refuses what it cannot read", async () => {
  const child = Bun.spawn(["bun", `${import.meta.dir}/known.ts`], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [text, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const last = text.trimEnd().split("\n").pop() ?? "";
  expect(last, errors).toStartWith("{");
  const answers: Record<string, { want: number; got: number; detail: string }> =
    JSON.parse(last);
  expect(Object.keys(answers).length).toBeGreaterThan(0);
  expect(
    Object.entries(answers).filter(([, { want, got }]) => want !== got),
  ).toEqual([]);
}, 60_000);
