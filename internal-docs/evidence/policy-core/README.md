# Policy core prototype (task 00d83732)

Evidence for `internal-docs/policy-core-design.md`, section 4. The `.txt` files are the runs of 2026-12-04.

- `fit/`: `fitsInside` (`shared/pack-fit.ts`) in Cedar.
  - `gen.ts` writes `fit.cedar`, `fit.cedarschema` and `invariants.cedar` (the `facts-invalid` policy). `fit-wf.cedar` is `fit.cedar` plus `invariants.cedar`.
  - `fit-mut.cedar` is the mutant of item 2 (`fit-mut-wf.cedar` with the invariants). The `diff-mut*.txt` files are `diff.ts` run with the same change made in `gen.ts`.
  - `diff.ts [N | per-area]` compares the Cedar rule with the TS rule: N random pairs, or every area at every level pair. `bench.ts`, `bench-guard.ts` and `bench-guard-slim.ts` time one decision (`bench.txt`).
  - These scripts need `@cedar-policy/cedar-wasm` 4.15.0: install it in a scratch folder and link its `node_modules` here. `diff.ts` needs the TS rule, which slice 2 deleted: run it on the tree of 5d1e5154.
- `replies/`: the token-area and replies-only rules of `authorizeRoute` (`replies.cedar`, with the invariants in `replies-wf.cedar`) and the replies-only property (`prop.cedar`), as they were before tasks df0026db and 1e0d0e5f fixed the finding. A record, not kept in step: the live rules are `server/policy/rules/route.cedar`, and CI proves their properties (`server/policy/properties/`).
- `symcc.sh` in each folder runs the checks. It needs the Cedar CLI built with `cargo install cedar-policy-cli@4.15.0 --features analyze` (`CEDAR`) and cvc5 (`CVC5`). Cedar's README names cvc5 1.3.1; these runs used 1.4.2.
