# Accept finished work from the pick menu

The user chose an `Accept: <title> (<id>)` row in Q1 of [pick.md](pick.md).
Read the entry back first —
`node ${CLAUDE_PLUGIN_ROOT}/scripts/roadmap.js list --ids <id>` — and take
every `unverified:` line out of its `notes`. Those are the checks the
finishing session could not run itself; leave out any that a later
`verification resolved:` note settles for the same check. With one or
more still unverified, the first option is `Test it first (Recommended)`:
print those lines verbatim, say nothing about whether it works, and stop —
the entry stays `awaiting_acceptance` until they come back. With none, that option does not appear at all. Then
ask whether the work holds up (offering an independent read-only subagent review on the diff with no authoring history alongside accepting or declining); only the user's explicit answer accepts.
Under `.foreman/config.json`'s `delegatedAcceptance`, the orchestrator it
names accepts for the sessions it lists instead: in that orchestrator's own
session its decision stands in for the user's answer, and a listed session
asks nothing and leaves the entry for it
([Close and acceptance](delivery.md#close-and-acceptance)).
Accepting closes it —
`echo '{"id":"<id>","status":"done"}' | node ${CLAUDE_PLUGIN_ROOT}/scripts/roadmap.js update-status`
— and declining sends it back with what they said, through a quoted heredoc
so an apostrophe in their words keeps its quoting (the runtime describes the
PowerShell and payload-file forms):

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/roadmap.js update-status <<'EOF'
{"id":"<id>","status":"in_progress","notes":"<what they said>"}
EOF
```

Either way, say what changed and stop; no prompt is crafted for an accept.

**Trial log.** After the question the user actually saw — the test or
accept question — record it with the pick flow:
`node ${CLAUDE_PLUGIN_ROOT}/scripts/trial-log.js question_asked '{"flow":"pick"}'`.
A skipped question is never logged. A valid call records nothing unless the
project set `trialLog`, so it needs no check first; a malformed one fails in
every project. Either way it never blocks the flow.
