# Running Foreman

## Contents

- [Paths](#paths)
- [JSON payloads](#json-payloads)
- [Roadmap stores](#roadmap-stores)
- [Intent and questions](#intent-and-questions)
- [Work and delegation](#work-and-delegation)
- [Bookkeeping and commits](#bookkeeping-and-commits)
- [Discovery](#discovery)
- [Trial events](#trial-events)

Foreman runs in Claude Code, Codex and Antigravity from the same files. Every
rule here applies to every host unless a paragraph names one. A handoff adds the goal,
evidence, constraints, and completion criteria to the destination's own
instructions; it does not replace them or select a fixed model.

In Codex and Antigravity, read [the Codex and Antigravity runtime](runtime-codex.md)
right after this file. Each section here gives the shared rule and what Claude
Code does; that file adds what those two hosts do instead.

## Paths

`${CLAUDE_PLUGIN_ROOT}` in a command means Foreman's plugin root, the directory
that holds `scripts/`, `hooks/`, and `skills/`. In Claude Code the harness fills
it in. Supporting references are relative to the file that links them.

The project directory is separate: scripts resolve `FOREMAN_PROJECT_DIR`, then
`CODEX_CWD`, then `CLAUDE_PROJECT_DIR`, then the shell working directory. Run
commands in the user's project.

## JSON payloads

Commands that carry user-written text show their JSON in a quoted heredoc
(`<<'EOF'`), and a few short ones with only ids and statuses still show it
after `echo` for readability. Every payload-taking verb in `roadmap.js` (including
atomic `batch`) and `craft-handoff.js` also accepts `--input <file>` to read
UTF-8 JSON directly without shell piping or heredocs. Never interpolate
user-written text into a shell command: send that JSON through a quoted
heredoc, a PowerShell literal here-string (`@'...'@`), or a UTF-8 payload file piped to the script. Windows PowerShell 5.1 pipes text to `node` as
ASCII, so there a here-string or `Get-Content` pipe stores every non-ASCII
character as `?`; first run
`$OutputEncoding = [System.Text.UTF8Encoding]::new($false)`, then pipe
`Get-Content -Encoding UTF8 -Raw '<file>'` to `node '<script>' <verb>`. Write a payload file in the
project's `tmp/` directory under a unique name, never outside the project, and
delete it after the call: a leftover file can dirty the tree for `safe-commit.js`. Use the execution and patch tools
the host actually provides rather than tools named for the other host.

## Roadmap stores

Every roadmap or archive read and mutation goes through
`node ${CLAUDE_PLUGIN_ROOT}/scripts/roadmap.js <verb>`. The same CLI owns id
allocation, validation, locking, migration, and compare-and-set guards. Read
[the schema](../../roadmap-schema.md) only when a field needs explanation, and
run `roadmap.js <verb> --help` for that verb's exact payload. Do not edit
those stores by hand.

## Intent and questions

An explicit request to add, correct, defer, archive, or restore specified work
already authorizes that mutation. Do it, show the concrete result, and do not
ask for the same permission again. Ask when Foreman inferred or proposed the
change, when the request leaves the target or the new value open, or when the
change would go beyond what the user named. Inferred new work and unresolved
product choices need the user's decision unless the current conversation
already provides it; destructive replacement and final acceptance always need
the user's own explicit decision.

Ask workflow choices directly, without saying Foreman requires a question or
citing a skill as the reason to choose. Honor choices already supplied, and do
not treat an unanswered question as approval.

- In Claude Code, ask with `AskUserQuestion`: at most four options per question,
  each a label plus a description. It appends its own free-text option, so never
  author one.
- With no usable question tool, ask one self-contained plain-text question and
  never refer to options the user cannot see.

Acceptance is distinct from implementation completion: `requireVerification`
defaults to true, so finished work records `awaiting_acceptance` until the user
accepts it. Never interpret a test passing, a subagent finishing, or a new pick
request as that acceptance. Under `delegatedAcceptance`, the orchestrator it
names accepts for the sessions it lists instead
([Close and acceptance](../roadmap/delivery.md#close-and-acceptance)).

## Work and delegation

Honor the user's destination, or ask Foreman's shared
[destination question](../roadmap/destination-question.md) before crafting the
handoff. A background agent shares this working tree: it must not switch
branches or commit checkpoints. It inherits the model and
reasoning settings unless the user chose otherwise.

- In Claude Code, a background agent is an `Agent` call with
  `run_in_background: true` and no `model`, dispatched without `isolation`.
  Its own handoff opens and closes its roadmap entry. Never call `mcp__ccd_session__spawn_task`: it only offers the user a chip and
  runs nothing until they click it. The session a clicked chip opens does have
  MCP tools (verified 2026-09-24, desktop app 2.7032.0).

## Bookkeeping and commits

Crafting or copying a prompt leaves its entry `planned`; the session that
actually starts the work opens it.

- In Claude Code, Foreman's hooks carry that lifecycle: creating a task whose
  description names an entry opens it, completing that task gates its close, and
  session start surfaces unfinished work.

Respect the user's branch restrictions before every mutation. Never switch,
merge, or commit on a protected branch — one the user said not to modify, or
one the host or repository marks as protected; if a writable branch is needed,
create a descriptive branch first (`codex/<descriptive-name>` in Codex). Keep parent
repositories and submodule pointers outside the task untouched.

Task commits use `scripts/safe-commit.js`: `begin` before changes and `finish`
after verification, with the returned baseline and the owned file surface. A
`dirty:true` start means no automated commits; Foreman's own bookkeeping comes
back under `ledger_dirty` and does not count. A moved HEAD, unexpected files, or
failed staging needs inspection, never a broader staging command.

- On every host, a handoff's entry paragraph runs that boundary through
  `scripts/task.js`, except two paragraphs that never call it: a Codex or
  Antigravity investigation, which takes no boundary and closes with
  `roadmap.js update-status`, and a Codex or Antigravity delegated
  subagent's, whose coordinator owns the start, the close and the check and
  closes with `update-status`. A Claude Code background Agent's entry
  paragraph does call it; a Claude Code Workflow stage's agent carries the
  coordinator paragraph instead, and its Workflow owns the entry.
  Where the paragraph does call it, `start` takes the boundary, except for an
  investigation; in Claude Code it also opens the entry, which
  `hooks/codex-task.js start` opens first in Codex and Antigravity. `finish`
  stages the owned files, closes the entry and commits once, in the form the
  project needs (the staged close at the root, a commit inside the
  submodule, or a commit before the close when git ignores ROADMAP.jsonl).
  Each prints one JSON line; act on its `next`. A `report_dirty` answer
  from `start` means it took no boundary and the close will stage and
  commit nothing; from `finish`, it means nothing was staged or committed.

Every roadmap-owned commit carries the exact final trailer `Foreman: <id>`.
When no entry paragraph supplies `task.js finish`, a staged close by hand
runs `finish --no-commit` to stage the owned work, `update-status` with
`staged:true` to include the close, then one commit that carries that
trailer. Record follow-up commits without changing `awaiting_acceptance` to
`done`. Record model and effort only as the executing environment knows
them — a Claude family label (`haiku`, `sonnet`, `opus`, `fable`) in Claude
Code, the exact model id in Codex and Antigravity — and omit unknown values.

## Discovery

With `discoverySuggestions` on (the default), concrete findings outside the
task's scope become roadmap suggestions. In Claude Code, the commit hook raises
them after each commit.

## Trial events

Trial logging is local and opt-in: a valid call records nothing unless the
project set `trialLog`, a malformed one (an unknown event, a missing or illegal
field) fails in every project, and a failure to record never interrupts work.
Record only events
that actually occurred. `question_asked` is one question interaction the user
saw: one `AskUserQuestion` call in Claude Code, however many questions it
batches; one picker call or one plain-text question in Codex; one
`ask_question` call in Antigravity. A skipped question
is never logged. Log counts, booleans, ranks, and the writer's closed vocabulary
only; never task text, paths, or user input.
