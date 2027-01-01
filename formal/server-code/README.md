# Models that run the server's own code

Each model takes a part of the server (sign-in links, sudo requests, the runs of a schedule), puts a small world around it, and tries **every order of steps** in that world: a member clicks, a file write fails, the server stops between two writes, a manager changes. After each step it checks rules such as "a link signs in once".

The other models in `formal/` are written in TLA+ and say in their own words what the server does. These models run the functions of `server/` themselves. The order in which the server calls some of them is written by hand, for example the steps of a member's removal. That order can go out of step. `byHand` in the cases file names the server files that it follows, so a change of one runs the model again. A good answer then does not prove that the order is still right: read it.

## Run

```
bun formal/server-code/run.ts links                       # all runs of one model
bun formal/server-code/run.ts links bug:evictKeepsLinks   # one run
bun formal/server-code/run.ts --all                       # all models
bun formal/server-code/run.ts --changed <commit>          # the models whose server files changed since then
bun formal/server-code/run.ts --match                     # only: does the text of each planted bug still match?
```

The head of `run.ts` has the options. A run needs one processor core and up to about 1 GB. All models take HOURS on a small machine: run them where there are free cores. CI does not run them; the nightly does ([formal/README.md](../README.md)).

## What an answer means

Each model has three kinds of runs:

- **clean**: must be `ok`. The search saw every state that the steps can reach within the limits of this run, and no rule broke in any of them.
- **`bug:`**: the same model with one planted fault, for example a check that is left out. The rule that the fault breaks must break. It shows that the rule and the search see such a fault.
- **`reached:`**: a situation that must come up. It shows that a rule is not true only because nothing ever happens.

Other answers:

- `BROKEN` gives the shortest list of steps that breaks a rule. In a clean run, first ask if the model's world is wrong, then if the server is.
- `STALE`: the server's code changed, and a text that the model looks for is not there any more. This says nothing about the server.
- `REFUSED`: the search met something that it cannot read as part of a state, or a rule that throws. It says nothing about the server.
- `STOPPED`: the time (900 s of processor time) was over before all states were seen. No clean run may end like this: make its limits smaller.

## What an `ok` does not say

- The limits of a run are small: two links, one restart, five steps. A fault that needs more is not found.
- The world is ours: the disk, the clock, the network, the engines and systemd are stand-ins (`stand-ins/`). A wrong stand-in hides a fault.
- A step runs to its end, or to a wait that the model controls. Two requests mix only at those waits.
- Only the rules that a model names are checked.

## A second checker

The search here (`search/`) is our own, and a checker can be wrong too. So we also read these models with [tla-ts](https://github.com/aidenybai/tla-ts), another checker for TypeScript, outside this repository: it is not a dependency. It takes short random runs, not a second full search.

An `ok` counts only when the planted bugs of the model are found and its `reached:` situations are reached. That holds per model, not per clean run: many clean runs have no planted bug of their own. So each clean run also names the steps that never did anything, and one with a single state is not good. For what we say in public about the server we use the TLA+ models and TLC.

Our search stays for now, with repairs and no new features. We look again at a move to tla-ts when its [pull request 3314](https://github.com/aidenybai/tla-ts/pull/3314) is in a release.

## Files

- `models/<name>.ts`: the model. At the top its constants (the limits of a run), then the world, the steps (`export const accept = (link: 0 | 1) => ...`; the search takes every value of a parameter's type) and the rules (`export const linkSingleUse = (): boolean => ...`).
- `models/<name>.cases.ts`: its runs.
- `stand-ins/`: the world. An import of `node:fs` goes to `stand-ins/fs.ts`, and so on. A function that has no stand-in throws.
- `parts/`: takes single functions out of a server file that cannot be loaded alone (`part:chat` in an import).
- `changes/`: small changes of the server's text that a model needs, for example a temporary file and its rename as one step. `common.ts` is for all models, the others only where `uses` names them. Keep them few: a changed line is a line that the model does not check.
- `closure.ts`: helps `parts/` to make one function out of several pieces of a server file.
- `trace.ts`: after a `BROKEN`, shows what each step of the path changes in the state.
- `code.ts` puts a model and the server's files into one bundle, in memory. `search/` takes all orders of its steps.

## Repair a stale model

`--match` names the text. It says nothing about the answers: a model whose texts all match can still be out of step, for example when the server reads a new file and a stand-in answers wrongly. Then a `bug:` or `reached:` run fails, or a clean run has far fewer states than before. So run the whole model after a change.

A text that only moved to another file is found there. If the server does the same in other words, write the new text into the cases file. If the rule changed, change the model. Then run the model.

A planted bug that changes server text needs repair when that text changes, so a model has at most five of them, on short and stable texts. Plant a bug in the model or in a stand-in when that shows the same.

## Write a model

Start from a small one (`links`). Keep a state small: a counter that only grows, or a list of all that happened, makes a new state for each order of steps. For each rule, plant a bug that breaks it; if you cannot, the rule may say nothing. Set the limits so that each clean run ends within five minutes on one core.

The search reads the whole memory of a model as its state: variables, what closures hold, promises that wait. So a model needs no list of its variables. Steps must give the same result each time: `Date.now()` is `modelClock.now`, and random values count up.
