<div align="center">

# 🐝 Hive

**A faster, leaner multi-agent swarm skill for Claude, with a live honeycomb view of who's doing what.**

You describe what to build. A queen agent breaks it into a task graph, launches parallel worker bees,
has risky work checked by a second bee, and shows the whole run live as bees filling a honeycomb.

[Install](#install) · [How it works](#how-it-works) · [The live view](#the-live-view) · [Why it's cheaper](#why-its-faster-and-cheaper) · [CLI](#cli-reference)

<img src="docs/images/hive-live.png" alt="Hive live view: a dark honeycomb of task cells. Four are capped with honey, two are filling with a bee on each, one has a red 'fix round 1' tag. Side panels show a plain-English summary, recent events, a progress ring, active bees and a timeline." width="100%">

</div>

## What is Hive?

Hive is a **skill**, a packaged set of instructions and tools, that turns one Claude session into a small team:

| Role | Who | What it does |
| --- | --- | --- |
| 👑 **Queen** | your main Claude session | Plans the work as a dependency graph, launches bees, judges their results, routes problems. Never does the work itself. |
| 🐝 **Bees** | subagents, running in parallel | Each takes **one** task with a tight brief, does it, writes details to a notes file and reports back in five lines or fewer. |
| 🔍 **Checkers** | bees too | Review risky work (APIs, data, security). A failed check sends the task back to its author with specific issues. |
| 🍯 **The hive** | a task graph + a live view | Decides what can run right now and shows everyone's progress as a honeycomb. |

It's inspired by "swarm" features in agentic IDEs. Hive replaces the chat room those tools coordinate through with a **task graph**, which makes runs faster, cheaper and easier to follow.

## Install

Hive comes in two editions. Download the one you need:

| Edition | Download | Use it in |
| --- | --- | --- |
| Claude Code | [**hive-claude-code.zip**](https://github.com/SerhatSeyli/claude-hive/raw/main/download/hive-claude-code.zip) | the `claude` terminal app |
| Claude app | [**hive-claude-app.zip**](https://github.com/SerhatSeyli/claude-hive/raw/main/download/hive-claude-app.zip) | claude.ai, Claude desktop and mobile |

### Claude Code (terminal)

Needs **Node 18+**. Nothing else to install.

```bash
# macOS / Linux
unzip hive-claude-code.zip -d ~/.claude/skills/
```

```powershell
# Windows (PowerShell)
Expand-Archive hive-claude-code.zip "$HOME\.claude\skills"
```

Then, inside any project:

```
claude
> /hive build a todo app with a REST API, React UI and end-to-end tests
```

The live view opens at **http://localhost:4477**.

### Claude app (claude.ai, desktop, mobile)

1. Download `hive-claude-app.zip`. Don't unzip it.
2. In Claude, go to **Customize › Skills**, click **+**, then **Create skill › Upload a skill**, and choose the zip.
   Skills need code execution turned on: on Free, Pro and Max plans that's **Settings › Capabilities › Code execution and file creation**. ([Anthropic's guide](https://support.claude.com/en/articles/12512180-using-skills-on-claude-ai))
3. In any chat, type `/hive` and what you want built.

On the first run, Hive creates a private **Hive** page in your Claude account and streams the run there. Bees work in the chat's workspace, or in a folder on your computer if you've connected one.

> **Try the view without running anything:** open [`skills/hive/ui/index.html`](skills/hive/ui/index.html) in a browser and it plays a simulated run.

## How it works

```mermaid
flowchart LR
    A["/hive &lt;goal&gt;"] --> B["Queen plans<br/>task graph"]
    B --> C{"What's ready?<br/>deps done ·<br/>files free"}
    C -->|launch all at once| D["🐝 Bees work<br/>in parallel"]
    D --> E{"Risky task?"}
    E -->|no| C
    E -->|yes| F["🔍 Checker bee"]
    F -->|pass| C
    F -->|"fail (≤ 2 rounds)"| D
    F -->|"fails 3x"| G["Queen re-scopes<br/>or asks you"]
    C -->|all done| H["✅ Finish +<br/>deliver"]
```

1. **Plan.** The queen reads just enough of your project to split the work. Each task lists the files it owns, the tasks it depends on, and whether it needs a check:

   ```json
   {"id": "api", "title": "REST API", "files": ["server/routes/"], "deps": ["db"], "verify": true}
   ```

2. **Launch.** Every task whose dependencies are done, and whose files no running task holds, starts **at the same time**. Nothing waits for a batch to finish: as soon as any bee returns, whatever it unblocked launches.
3. **Check.** `verify: true` adds a check task run by a *different* bee. A failed check sends the work back to its author with exact issues, like `routes/todos.js:22 returns 500 on empty title; expected 400`. After two failed rounds the task is escalated to the queen.
4. **Finish.** A final build or test pass, then a short report: what was built, what was verified, what's still open, and the token total.

## The live view

<table>
<tr>
<td width="50%"><img src="docs/images/hive-fix-round.png" alt="A run mid-way: auth being checked, api in a fix round after a checker sent it back."></td>
<td width="50%"><img src="docs/images/hive-details.png" alt="Clicking a cell opens its details: owner, files, dependencies, what it unlocks, the checker's issues."></td>
</tr>
<tr>
<td align="center"><sub>A checker sent <code>api</code> back. The cell is red-edged and its bee's card shows the issue.</sub></td>
<td align="center"><sub>Click any cell or bee for details. Related cells stay lit.</sub></td>
</tr>
</table>

Each task is a cell in a real honeycomb. Rows follow the order in which work unlocks, and each cell follows the life of honey:

| Cell | Meaning |
| --- | --- |
| ⬡ dashed | **Empty.** Waiting on other tasks. |
| ⬡ outlined | **Ready.** Can start now. |
| 🍯 rising honey | **Filling.** A bee is working. A red edge plus "fix round" means a checker sent it back. |
| ✨ pale, blue dashed edge | **Curing.** Done, and a checker is reviewing it. |
| 🟧 wax cap | **Capped.** Done, and verified where a check was planned. |

Bees fly to the cell they're working on and leave when they finish. The queen hovers above the comb, and messages between bees fly as honey trails. The panels show:

- a plain-English summary ("Four of ten cells are capped. *api* is refilling REST API after the checker sent it back…");
- the latest events;
- a progress ring with token totals;
- a card for each working bee;
- a timeline you can click.

The view works on phones, can be used with the keyboard, passes an automated accessibility scan, and has a pause button for all animation.

## Why it's faster and cheaper

| | Chat-room swarm | Hive |
| --- | --- | --- |
| What runs next | coordinator reads the chat and decides | computed from the task graph |
| Two agents, same file | "please don't" | impossible: tasks own files, and the hive never hands a file out twice |
| Idle agents | wait on the board, reading every post | don't exist: a bee lives for one task |
| Context growth | every message reaches every agent | bees never read the board; details go to `hive/notes/*.md` |
| Parallelism | waves of manually assigned work | every ready task launches at once; finished work unblocks the next task immediately |
| Quality control | ad hoc | built-in checks, automatic send-backs, escalation after 2 rounds |
| Visibility | a text log | a live honeycomb, a timeline and a plain-English status |

## CLI reference

*Claude Code edition.* After `init`, run commands from the project root as `.hive/hive <cmd>` (`.hive\hive.cmd` on Windows). The queen and the bees call these; you only need them for debugging.

| Command | What it does |
| --- | --- |
| `init "<title>"` | create `.hive/` and the command shortcut |
| `plan <file.json>` | load tasks (warns about shared files) |
| `add <id> "<title>" --files a,b --deps x --verify` | add one task |
| `ready` | tasks that can start now, and any waiting on a held file |
| `assign <id>=<bee> …` | claim several tasks in one call |
| `post --as <bee> "<text>" [--to a,b]` | a short message on the board |
| `done <id> --as <bee> "<summary>" [--tokens N]` | finish a task |
| `pass` / `fail <id>.v --as <bee> "<text>"` | a checker's verdict |
| `block <id> --as <bee> "<need>"` | hand a problem to the queen |
| `reopen <id> ["<note>"]` | put a task back in the queue |
| `status` · `show <id>` · `inbox --as <bee>` · `log` | compact views |
| `finish "<summary>"` | mark the run complete |
| `serve [--port 4477]` | the live view |

Every write goes through a file lock, so many bees can call the CLI at the same moment safely.

## Repository layout

```
skills/
  hive/            Claude Code edition: SKILL.md, scripts/hive.mjs (CLI + server), ui/
  hive-app/        Claude app edition: SKILL.md, ui/ (published as your Hive page)
examples/plan.json a sample task graph
test/smoke.sh      end-to-end test of the CLI
scripts/package.sh builds the two zips in download/
download/          ready-to-install zips
docs/images/       screenshots
```

## Development

```bash
bash test/smoke.sh         # 9 checks: graph, locks, checks, escalation, finish
bash scripts/package.sh    # rebuild both zips into download/
node skills/hive/scripts/hive.mjs serve --port 4477   # then open http://localhost:4477/?demo
```

## Good to know

- **It uses more tokens than a single chat.** That's the nature of multiple agents. Hive keeps the overhead down: short-lived bees, five-line replies, no shared chatter. It's worth it when the work really splits into independent parts.
- **The rising honey is an estimate.** Bees don't report a percentage, so the fill is based on time spent compared with how long similar tasks took. A cell only fills completely when its task is done.
- **Model choice.** Bees run on the same model as the queen, unless you ask for a "lean hive", which puts purely mechanical tasks on a smaller model.

## Credits

Built with Claude. Fonts: [Geist and Geist Mono](https://vercel.com/font) (SIL Open Font License).
Licensed under [MIT](LICENSE).
