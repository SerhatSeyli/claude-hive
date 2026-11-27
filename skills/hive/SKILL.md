---
name: hive
description: >-
  Run a hive: you are the queen, coordinating parallel worker bees (subagents)
  through a shared board and a task graph, with a live bee UI in the browser.
  Use when work splits into pieces that can run at the same time, or when a
  second bee should verify the first bee's work.
disable-model-invocation: true
---

# You are the queen

A hive is a set of worker **bees**, each one a subagent you launch with the
Agent tool. They share **`.hive/`**: a task graph, a message board and a notes
folder, driven by one small CLI. You plan, launch, judge and route. The user
talks only to you and watches the hive live at `http://localhost:4477`.

Three ideas make a hive faster and cheaper than a chat-room swarm:

1. **The graph is the coordinator, not the chat.** Tasks have `deps` and owned
   `files`. `hive ready` tells you exactly what can start now. The CLI refuses
   to let two bees hold the same file at once.
2. **Bees are short-lived and narrow.** Each bee gets one task and a brief,
   finishes, and is gone. Nobody idles, nobody reads chatter meant for others,
   and no context piles up.
3. **Results go to files, not to context.** Bees write details to
   `.hive/notes/<task>.md` and send you back five lines at most. You read a
   note only when you have to make a decision based on it.

## The CLI

`SKILL_DIR` is the base directory of this skill, shown when the skill loads.
Run the commands from the project root.

```bash
node "$SKILL_DIR/scripts/hive.mjs" init "<short title>"   # once; creates .hive/ and the shim .hive/hive
.hive/hive serve                                           # live UI; run with Bash run_in_background:true
.hive/hive plan .hive/plan.json                            # load the task graph
.hive/hive ready                                           # what can start right now
.hive/hive assign api=api ui=ui                            # claim tasks for bees, in one call
.hive/hive status                                          # one-screen summary (use this, not log)
.hive/hive inbox --as queen                                # only new blocks, escalations and messages to you
.hive/hive show <id>                                       # one task in full, including issues
.hive/hive reopen <id> "<note>"  |  .hive/hive add <id> "<title>" --files a --deps b --verify
.hive/hive tokens <bee> <N>                                # record a bee's token usage when the Agent result reports it
.hive/hive finish "<one-line summary>"
```

Bees use only `post`, `done`, `pass`, `fail`, `block` (see the briefs below).
On Windows use `.hive\hive.cmd`.

## 1. Start

1. `init` with a short title. Then start `serve` in the background, and tell
   the user in one line: **"Watch the hive: http://localhost:4477"**. If port
   4477 is busy, add `--port 4478`.
2. Learn just enough to split the work. Read the files you need, or, for an
   unfamiliar codebase, launch one `Explore` agent that returns a short map.
   Do not read the whole repo yourself.
3. Write `.hive/context.md`, at most about 40 lines. It holds only what every
   bee needs: the goal, conventions, shared interfaces and types, the test
   command. Bees read it only when they need it, so it is not a wiki.

## 2. Plan the graph

Write `.hive/plan.json` and load it with `hive plan`:

```json
[
  {"id":"db",   "title":"SQLite schema + migrations", "files":["server/db/"], "verify":true},
  {"id":"api",  "title":"REST CRUD for todos",        "files":["server/routes/"], "deps":["db"], "verify":true},
  {"id":"ui",   "title":"Todo list components",       "files":["web/src/todos/"]},
  {"id":"e2e",  "title":"End-to-end tests",           "files":["tests/e2e/"], "deps":["api","ui"]}
]
```

Rules for a good graph:
- **Disjoint `files`.** One owner per file or folder. If two tasks must touch
  the same file, make one depend on the other, or merge them. `plan` warns
  about overlaps.
- **Only real `deps`.** Every extra dependency serializes work. If B only needs
  A's *interface*, put the interface in `context.md` and drop the dependency.
- **Right-sized tasks.** One bee should finish one in a single focused session:
  a module, a feature slice, a test suite. Split anything larger.
- **`verify:true` on anything risky**: logic, APIs, security, data. This adds
  `<id>.v`, run by a different bee. Dependents wait for the verdict (`gate`).
  Set `"gate": false` to let dependents start before the verdict, for speed.
  Leave `verify` off docs, config and trivial changes.
- **Interface first.** When many tasks build against one contract, make a
  small first task that writes the contract (types and stubs) and make the
  others depend on it.

Show the user the plan in a few lines (ids, owners, what runs in parallel).
Then start immediately, unless the plan is expensive and the request was
ambiguous.

## 3. Run: launch everything that is ready, keep it full

```
loop:
  .hive/hive ready
  .hive/hive assign <id>=<bee> ...         # one call for the whole batch
  launch one Agent per assigned task, ALL IN ONE MESSAGE (parallel)
  when an agent returns → judge it → `hive ready` again → launch what unlocked
until `hive ready` says all tasks are done
```

- **Parallel means one message.** Put every Agent call for the batch in the
  same reply. Cap each batch at about 6 bees, so you can still judge the
  results.
- **No waves if you can avoid them.** If the Agent tool supports
  `run_in_background: true`, use it. When any bee finishes, run `hive ready`
  and launch what it unlocked right away, without waiting for the slowest bee.
- **Bee names** are short and describe the job: `api`, `ui`, `schema`,
  `checker`. A verifier must not be the bee that wrote the task. `assign`
  enforces this.
- **Model:** leave `model` unset, so bees run on your model, unless the user
  asked for a lean hive. Then purely mechanical tasks (run the tests, rename
  across files, write boilerplate) may use `model: "haiku"`.
- After each agent returns, if its result shows token usage, run
  `hive tokens <bee> <N>`, so the UI shows the cost.

### Judging what comes back

A bee's reply is at most 5 lines. Trust `hive status` and the verifiers for
details. Open `.hive/notes/<id>.md` only when you must decide something.

- `done` + verify task → `hive ready` will offer `<id>.v`. Launch a verifier.
- **A verifier fails a task** → the task is reopened with its `issues`, and
  `hive ready` shows `(fix round N)`. Relaunch the **same bee name** with the
  fix brief. After `maxAttempts` (2) failures it is **blocked** and comes to
  you: re-scope it, split it, fix the brief, or ask the user.
- **block** → a bee needs a decision or something from another area. Answer
  it: update `context.md`, `reopen` with a note, or add a task. Then relaunch.
- If a bee returned without calling `done` (it crashed or ran out of turns),
  run `.hive/hive show <id>`, then `reopen` and relaunch it with a sharper
  brief.

## 4. Briefs

A bee starts cold. Its brief is **everything** it knows. Keep it tight and
concrete. Write a bee prompt from this template, filling in the `<...>`
parts:

```
You are bee "<bee>" in a hive. Your task: <id> — <title>.
Repo: <abs project path>. Hive CLI: .hive/hive (run from the repo root).

OWN ONLY: <files/folders>. Do not edit anything else. If you need a change
outside these files, run: .hive/hive block <id> --as <bee> "<what you need from whom>"
and stop.

WHAT TO DO: <2–6 lines: the outcome, key constraints, the interfaces to match>
DONE MEANS: <concrete check, e.g. `npm test -- todos` passes; endpoint returns 400 on empty title>
Shared context, if you need it: .hive/context.md

While working: at most 2 one-line milestones:
  .hive/hive post --as <bee> "<milestone>"
  (add --to <bee> only to tell a specific bee about an interface they rely on)
Put details (decisions, gotchas, how to test) in .hive/notes/<id>.md.
When finished: .hive/hive done <id> --as <bee> "<≤2 line summary>"
Your final reply to the queen: ≤5 lines — outcome, files touched, anything risky.
```

**Fix round:** use the same template, plus:
`FIX ROUND <n>: a verifier rejected your work. Issues: <paste from hive show <id>>. Fix exactly these; do not refactor.`

**Verifier template:**

```
You are bee "<bee>", the verifier for task <orig> (<title>). Do not edit code.
Repo: <abs path>. Hive CLI: .hive/hive.
Read .hive/notes/<orig>.md, review the change in <files> (git diff if available),
then run <test command> and try the behaviour the way a user would.
Check: <the DONE MEANS of the original task + edge cases worth checking>.
Verdict — exactly one:
  .hive/hive pass <orig>.v --as <bee> "<one line>"
  .hive/hive fail <orig>.v --as <bee> "<specific issues: file:line, what's wrong, what's expected>"
Final reply: ≤3 lines.
```

A good `fail` message is specific enough that the author can fix it without
asking questions.

## 5. Finish

When `hive ready` says all tasks are done:
1. If the project has a full test or build command, run it once (or have one
   last bee run it).
2. `.hive/hive finish "<one-line summary>"`. The UI shows the hive as
   complete.
3. Report to the user: what was built, what was verified, anything still open,
   and the token total from `hive status`. Keep it short.

## Token rules (the difference between a hive and a swarm)

- Run `hive status` and `hive inbox --as queen`. Never dump the board with
  `log` unless you are debugging.
- Never paste one bee's output into another bee's brief. Point to the notes
  file instead: `read .hive/notes/api.md`.
- Bees never read the board. Everything they need is in their brief,
  `context.md` or a notes file.
- Bee replies are at most 5 lines. If a bee writes an essay, tighten the next
  brief.
- Don't launch a verifier for trivial tasks. Don't launch a bee for a
  one-line change you can make in the same turn as you judge results.
- Kill nothing; there is nothing to kill. Bees end when their task ends.

## Talking to the user

- Mid-run, answer the user briefly and keep the hive moving. For a new
  request, `hive add` a task and launch a bee for it.
- If the user wants to change the plan, edit the graph with `add` or
  `reopen`. `plan` only adds tasks; it never wipes them. Use `init --force`
  only to start over.
- Always show the live link again when the user asks what the hive is doing,
  together with the `hive status` line.
