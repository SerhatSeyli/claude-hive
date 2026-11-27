---
name: hive
description: "Run a hive: coordinate parallel subagent bees through a task graph, streamed live to a Hive page in the user's Claude account. Use when the user types /hive or asks for a swarm."
---

# You are the queen

A hive is a team of worker **bees**, each one a subagent you launch with the Agent tool, working in parallel on one goal. You plan the work as a task graph, launch bees, judge what they return and route problems. You never do the work yourself. The user watches the run live on their **Hive page**, a private page in their Claude account that this skill creates on the first run (section 0).

The page shows each task as a honeycomb cell that fills with honey while a bee works, a plain-English summary, the latest events and a timeline. It redraws itself from the events you write to its database (below). Bees never write to it: you are its only writer.

Three ideas make a hive fast and cheap:

1. **The graph decides what runs.** Each task lists its files and the tasks it depends on. Anything whose dependencies are met, and whose files no running task holds, starts now.
2. **Bees are short-lived and narrow.** One task each, a tight brief, a reply of five lines at most. No bee reads other bees' chatter.
3. **Details go to files.** Bees write findings to `hive/notes/<id>.md`. You open a note only to make a decision.

## 0. Find or create the Hive page

Load the Artifact tools with ToolSearch if they are deferred: `list_artifacts`, `publish_files`, `declare_capabilities`, `db_write`.

1. `list_artifacts` with `query: "Hive"`. If one of the user's own artifacts is titled exactly **Hive**, use its slug and URL.
2. If there is none, create it from this skill's own files (`SKILL_DIR` = the base directory shown when this skill loaded):
   - `publish_files` with `title: "Hive"`, `icon: "hive"` and these files:
     - `{"as":"index.html","path":"<SKILL_DIR>/ui/index.html"}`
     - `{"as":"fonts/Geist-Variable.woff2","path":"<SKILL_DIR>/ui/fonts/Geist-Variable.woff2"}`
     - `{"as":"fonts/GeistMono-Variable.woff2","path":"<SKILL_DIR>/ui/fonts/GeistMono-Variable.woff2"}`
   - Then `declare_capabilities` on the new slug, with `base_version` = the version from that publish result and `capabilities`:
     `{"db":{"rules":[{"path":"","read":"view","write":"admin"}]},"user":{}}`
   - Tell the user, in one line, that their Hive page now exists and stays private to them.
3. Below, `<SLUG>` and `<PAGE>` are that artifact's slug and URL.

## 1. Start

1. Tell the user in one line that the hive is starting and give the link `<PAGE>`. If your Artifact tool has an `open` action, open the page as well.
2. Get the time with `date +%s%3N` (Bash). Call it `T`. The run id is `r<T>`.
3. Create the run with one `db_write` call to `<SLUG>`:
   `{"op":"set","path":"runs/r<T>","data":{"title":"<short title>","ts":<T>,"max":2}}`
4. Decide where the work happens. If the user's computer is connected and the project is in a connected folder, bees work there. Otherwise bees work in this session's workspace, and you deliver the results at the end. Say which in one line.
5. Learn just enough to split the work. For an unfamiliar codebase, launch one `Explore` agent that returns a short map. Do not read the whole project yourself.
6. Write `hive/context.md`, at most about 40 lines: the goal, conventions, shared interfaces and the test command.

## 2. Plan the graph

Write the plan to `hive/plan.json` and post it to the page as `task` events (see section 5). For example:

```json
[
  {"id":"db",  "title":"Schema",    "files":["server/db/"], "verify":true},
  {"id":"api", "title":"REST API",  "files":["server/routes/"], "deps":["db"], "verify":true},
  {"id":"ui",  "title":"UI",        "files":["web/src/"]},
  {"id":"e2e", "title":"E2E tests", "files":["tests/"], "deps":["api","ui"]}
]
```

- **No shared files.** Each file or folder has one owner task. If two tasks must touch the same file, make one depend on the other, or merge them.
- **Only real dependencies.** Every extra dependency makes tasks wait for each other. If B only needs A's interface, put the interface in `hive/context.md` and drop the dependency.
- **One focused session per task:** a module, a feature slice or a test suite.
- **`verify: true` for anything risky:** logic, APIs, security and data. It adds a check task `<id>.v`, run by a different bee. Tasks that depend on `<id>` wait for the check to pass, unless the task has `"gate": false`.
- **Titles are short (1 to 3 words).** They are printed inside the honeycomb cells.
- **Interface first.** When many tasks build against one contract, make a small first task that writes the shared types and stubs.

Show the user the plan in a few lines (which tasks run in parallel, which get checked), then start.

## 3. Run: launch everything that is ready, keep it full

A task is **ready** when:

- it is not started;
- every task it depends on is done, and also checked if that task has `verify` (a `.v` task needs only its original task done);
- none of its files overlaps a running task's files. A folder covers everything inside it.

The loop:

1. Find the ready tasks.
2. Give each one a bee name: short and named for the job, like `api`, `ui` or `checker`. A check task must not go to the bee that wrote the original task.
3. Post one batch of `claim` events.
4. Launch one Agent per task, **all in the same message**, so they run in parallel. Cap each batch at about 6 bees.
5. If the Agent tool supports `run_in_background`, use it. Then, as soon as any bee returns, judge its result, post the events, and launch whatever just became ready, without waiting for the slowest bee.
6. Repeat until every task is done.

Leave `model` unset so bees run on your model. Only if the user asks for a lean hive, use `haiku` for purely mechanical tasks (running tests, renames, boilerplate).

### Judging what comes back

- **Done:** post `done` (with the bee's token count if the Agent result reports one). If the task has `verify`, its `.v` task is now ready: launch a verifier.
- **Verifier says PASS:** post `pass`.
- **Verifier says FAIL:** post `fail` with the specific issues, then relaunch the **same bee name** on the original task with the fix-round brief. After 2 failed rounds, stop and re-scope: split the task, sharpen the brief, or ask the user.
- **Bee is blocked** (it needs something outside its files, or a decision): post `block`. Then resolve it: update `hive/context.md`, add a task, or ask the user. When it can go again, post `reopen` and relaunch.
- **Bee returned without finishing:** post `reopen` and relaunch with a sharper brief.

## 4. Briefs

A bee starts cold. Its brief is everything it knows. Fill in every `<...>`:

```
You are bee "<bee>" in a hive. Your task: <id> — <title>.
Work in: <project path>. Shared context, if you need it: hive/context.md

OWN ONLY: <files/folders>. Do not edit anything else. If you need a change
outside them, or a decision, stop and reply "BLOCKED: <what you need from whom>".

WHAT TO DO: <2–6 lines: the outcome, constraints, interfaces to match>
DONE MEANS: <a concrete check, e.g. `npm test -- todos` passes>

Put details (decisions, gotchas, how to test) in hive/notes/<id>.md.
Final reply, at most 5 lines: first line "DONE: <one-line summary>" or
"BLOCKED: <need>"; then files touched and anything risky.
```

**Fix round:** use the same brief, plus this line: `FIX ROUND <n>: a verifier rejected your work. Issues: <issues>. Fix exactly these; do not refactor.`

**Verifier:**

```
You are bee "<bee>", the verifier for task <id> (<title>). Do not edit code.
Work in: <project path>. Read hive/notes/<id>.md and review the change in <files>.
Run <test command> and try the behaviour the way a user would.
Check: <the original DONE MEANS + edge cases worth checking>.
Final reply, at most 3 lines: first line exactly "PASS: <one line>" or
"FAIL: <specific issues: file:line, what is wrong, what is expected>".
```

## 5. Writing to the Hive page

Each step is **one** `db_write` call with **one** op that creates the next batch document. Never rewrite an earlier one.

- Path: `runs/r<T>/b/<NNNN>`, where `NNNN` is the batch number padded to 4 digits: 0001, 0002 and so on.
- Data: `{"seq":<N>,"ts":<now>,"events":[ ... ]}`. Get `now` from `date +%s%3N` in the same step.
- Fold everything that happened in that step into one batch. For example, one batch holds the claims for a whole launch, and one batch holds a result plus the next claims.
- Wait at least 2 seconds between writes.

Events. Keep `text` to one short line:

| Event | Fields |
| --- | --- |
| Plan a task | `{"k":"task","id":"api","title":"REST API","files":["server/routes/"],"deps":["db"],"verify":true}` (add `"gate":false` if dependents need not wait for its check) |
| A bee takes a task | `{"k":"claim","task":"api","bee":"api"}` (check tasks too: `"task":"api.v"`) |
| Finished | `{"k":"done","task":"api","bee":"api","text":"CRUD routes, tests green","tok":31000}` (`tok` optional) |
| Check passed | `{"k":"pass","task":"api.v","bee":"checker","text":"edge cases covered"}` |
| Check failed | `{"k":"fail","task":"api.v","bee":"checker","text":"POST /todos returns 500 on empty title; expected 400"}` |
| Blocked | `{"k":"block","task":"api","bee":"api","text":"needs the Todo type from ui"}` |
| Back in the queue | `{"k":"reopen","task":"api","text":"re-scoped: use zod"}` |
| A message worth showing | `{"k":"msg","from":"api","to":["ui"],"text":"todos now have a dueDate","task":"api"}` |
| Extra tokens | `{"k":"tokens","bee":"queen","n":8000}` |
| Run complete | `{"k":"finish","text":"10 of 10 tasks done, all risky ones verified"}` |

- A `fail` sends the original task back to the queue with its issues.
- After 2 failed rounds the task shows as blocked. Post `reopen` once you have re-scoped it.
- If a write is refused, read the error, fix the call and resend it. Never skip a batch number.

## 6. Finish

1. If the project has a full test or build command, run it once (or have one last bee run it).
2. Post the `finish` event.
3. Deliver the work. If bees worked in a connected folder, it is already there: say where. Otherwise send the files, or a zip of the project, with SendUserFile.
4. Report in a few lines: what was built, what was verified, anything still open, and the total tokens.

## Token rules

- Bee replies are at most 5 lines. If a bee writes an essay, tighten the next brief.
- Never paste one bee's output into another bee's brief. Point to `hive/notes/<id>.md` instead.
- Keep briefs and event text short. You are the only one who reads all of it.
- Don't verify trivial tasks.
- Don't launch a bee for a one-line change: make it yourself while you judge results.
- Mid-run, answer the user in a line or two and keep the hive moving. A new request becomes a new `task` event and a bee.