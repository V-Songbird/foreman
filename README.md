<div align="center">
  <img src="assets/banner-light.png#gh-light-mode-only" alt="Foreman" width="900" />
  <img src="assets/banner-dark.png#gh-dark-mode-only" alt="Foreman" width="900" />
  <h1>Foreman</h1>
  <p><strong>Remember your project plan across chats with checked next-task context.</strong></p>
</div>

<p align="center"><strong>Available on</strong></p>
<table align="center">
  <tr>
    <td align="center"><a href="#install"><img src="assets/edition-claude.svg" alt="" width="80" height="80" /><br />Claude Code</a></td>
    <td align="center"><a href="docs/knowledge/install.md#codex"><img src="assets/edition-codex.svg" alt="" width="80" height="80" /><br />Codex</a></td>
    <td align="center"><a href="docs/knowledge/install.md#antigravity"><img src="assets/edition-antigravity.svg" alt="" width="80" height="80" /><br />Antigravity</a></td>
  </tr>
</table>

<p align="center"><a href="#install"><strong>Install</strong></a> · <a href="#how-to-use-it">How to use it</a> · <a href="#does-it-work">Does it work?</a> · <a href="#learn-more">Learn more</a></p>

## What does it do?

Foreman is an add-on for Claude Code, the AI assistant that writes code for you. It remembers your project plan across chats so every session knows what comes next.

Plain task lists go stale, and new chats forget why work matters. Foreman ranks open tasks by what must finish first, checks your files, and builds a ready next-task prompt.

Finished old tasks archive automatically, and past work stays searchable. Claude Code adds a live task panel, and one plan works across Claude Code, Codex, Antigravity and nested Git folders.

<p align="center"><img src="assets/mascot.svg" alt="Papers labeled Task #1, Side Request and Issue 104 gather into a plan. Ember answers 'What's next? This one.' and a stamp presses the Foreman seal on it." width="700"></p>

*Ember is the mascot of the Foundry plugins. The scene is an illustration, not a measurement.*

**You ask:** "What's next?"

**You get:** ranked tasks, one pick, and a ready prompt checked against your files. This is an illustration, not recorded output.

<details>
<summary>Watch a recorded session on Claude Opus 5</summary>

<p align="center"><img src="assets/demo.svg" alt="Recorded Foreman exchange on Claude Opus 5. Ask what is next, get ranked tasks, and open a fresh session with checked file lines." width="700"></p>

</details>

## Install

You need Claude Code 2.1.323 or later, Node.js 22 or later and Git 2.25 or later. Node.js runs Foreman locally, and Git tracks file changes.

1. Open Claude Code.
2. Type these two lines, one at a time:

   ```text
   /plugin marketplace add V-Songbird/foundry
   /plugin install foreman@foundry
   ```

3. Start a new session.

To check that it worked, run `claude plugin list` in a terminal. The list names `foreman`. Type `/foreman:init` to create `ROADMAP.jsonl`.

Using Codex or Antigravity? Follow the [install guide](docs/knowledge/install.md).

To get a new version, follow [Update](docs/knowledge/install.md#update).

## How to use it

- **Say "add this to the roadmap"** to save work with its reason and blockers.
- **Say "what's next?"** for a ranked pick and a file-checked prompt.
- **Open the task panel** in Claude Code, or say **"where are we?"** anywhere.
- **Say "search the roadmap"** to find active or archived tasks.
- **Say "check the plan against the code"** when the plan drifts.

Most people never change a setting. [Foreman settings](docs/knowledge/settings.md) lists every switch, including automatic archiving.

## Does it work?

In recorded test sessions (Claude Code, August 29, 2026), Sonnet 5 and Opus 5 ran each task with Foreman against a written task paragraph. Both got every task right.

Sample size and release version were not recorded. The current release has no separate measurement.

**Foreman cost more.** It added 8.3% on Sonnet 5 and 7.3% on Opus 5.

No Codex or Antigravity session has been measured yet. Results vary between runs.

[Foreman benchmarks](docs/knowledge/benchmarks.md) has every result, method and loss.

## Good to know

- **It is for one developer.** Foreman needs no server or account.
- **Hand edits are partly open.** Shell commands can still change `ROADMAP.jsonl`.
- **A pick costs extra.** **Fast pick** adds roughly 10,000 to 16,000 tokens; **Reconcile and pick** reads code first.
- **Hosts differ.** Automatic help varies by host.

[Foreman limits](docs/knowledge/limits.md) lists every limit in full.

## Learn more

[How Foreman works](docs/knowledge/how-it-works.md) · [Install and update](docs/knowledge/install.md) · [Foreman settings](docs/knowledge/settings.md) · [Foreman limits](docs/knowledge/limits.md) · [Foreman benchmarks](docs/knowledge/benchmarks.md)

Release notes are on the [Foreman releases page](https://github.com/V-Songbird/foreman/releases). Report a bug on [Foreman's issue tracker](https://github.com/V-Songbird/foreman/issues), a vulnerability as [SECURITY.md](SECURITY.md) says. To change Foreman, read [CONTRIBUTING.md](CONTRIBUTING.md). [Foundry](https://github.com/V-Songbird/foundry) lists the whole family.

## License

MIT, see [LICENSE](LICENSE).
