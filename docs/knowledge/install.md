---
type: knowledge
summary: "Foreman is retired: how to load the last version from a copy, and how to remove an older install."
related_files:
  - README.md
  - .claude-plugin/plugin.json
  - .codex-plugin/plugin.json
  - plugin.json
---

# Install or remove Foreman

Foreman is retired. It gets no updates, and the marketplace that installed it is no longer available.

## Claude Code

You need Claude Code 2.1.323 or later, Node.js 22 or later, and Git 2.25 or later.

In a terminal, run:

```shell
git clone https://github.com/V-Songbird/foreman.git
claude --plugin-dir ./foreman
```

This loads Foreman for that session only. To check that it worked, run `claude --plugin-dir ./foreman plugin list`. The list names `foreman@inline`.

## Codex

Codex installed Foreman from the marketplace that is no longer available. No other way to install it in Codex has been tested.

## Antigravity

You need the Antigravity CLI, Node.js 22 or later, and Git. In a terminal, run:

```shell
git clone https://github.com/V-Songbird/foreman.git
agy plugin install ./foreman
agy plugin list
```

Then start a new conversation. The list names `foreman` when it worked. The package was checked with `agy plugin validate` on 2026-12-29, but not installed again this way.

## Update

There are no more versions.

## Remove an older install

If you installed Foreman from the Foundry marketplace in Claude Code, run this in a terminal:

```shell
claude plugin uninstall foreman@foundry
```

In Codex, run:

```shell
codex plugin remove foreman@foundry
```
