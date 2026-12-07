> [!IMPORTANT]
> **Archived — Superseded by [Foundry 2.0](https://github.com/V-Songbird/foundry).** Standalone Foundry 1.x `foreman` has been compiled into **[Foundry 2.0](https://github.com/V-Songbird/foundry)** (`foundry@2.0.0`), a single zero-dependency 3-host plugin and unified CLI. The Foundry 1.x marketplace snapshot is preserved at tag [`archive/marketplace-v1`](https://github.com/V-Songbird/foundry/tree/archive/marketplace-v1), and Claude Desktop UI mod tooling now lives in standalone **[Mod Kit](https://github.com/V-Songbird/mod-kit)**.
>
> **Upgrade from Foundry 1.x (Claude Code):**
> ```shell
> claude plugin uninstall foreman@foundry
> claude plugin marketplace update foundry
> claude plugin install foundry@foundry
> ```

<div align="center">
  <img src="assets/banner-light.png#gh-light-mode-only" alt="Foreman" width="900" />
  <img src="assets/banner-dark.png#gh-dark-mode-only" alt="Foreman" width="900" />
  <h1>Foreman</h1>
  <p><strong>Stop re-explaining your project plan in every new chat.</strong></p>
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

Every fresh chat starts with amnesia. Handwritten TODO files drift behind the code, and you waste the first ten minutes reminding the assistant what finished yesterday and what blocks today's work.

Foreman keeps a live task roadmap right beside your repository across Claude Code, Codex and Antigravity. Ask what comes next. It ranks open work by blockers, checks your files on disk, and builds a ready starting prompt.

Finished tasks archive automatically while staying searchable, nested Git folders share one plan, and Claude Code gets a live task panel.

<p align="center"><img src="assets/mascot.svg" alt="An AI bot scatters forgotten tasks and stale TODO notes. Ember holds the Foreman line and points to Task 20 with checked files." width="700"></p>

*Ember and the Foundry workbench. Illustration, not a timing measurement.*

<p align="center"><img src="assets/example.svg" alt="Visual preview of Foreman. Completed tasks 18 and 19 stay checked on the roadmap while Task 20 hands off checked lines in store.js." width="700"></p>

## Install

You need Claude Code 2.1.323 or later, [Node.js](https://nodejs.org) 22 or later (runs Foreman locally), and Git 2.25 or later (tracks file changes).

1. Open Claude Code.
2. Type these two lines, one at a time:

   ```text
   /plugin marketplace add V-Songbird/foundry
   /plugin install foreman@foundry
   ```

3. Start a new session.

To check that it worked, run `claude plugin list` in a terminal. The list names `foreman`. Type `/foreman:init` to create `ROADMAP.jsonl`.

Using Codex or Antigravity? Follow the [install guide](docs/knowledge/install.md). To get a new version, follow [Update](docs/knowledge/install.md#update).

## How to use it

- **Say "add this to the roadmap"** to save new work with its reason and blockers.
- **Say "what's next?"** for **Fast pick**: a ranked task recommendation and a file-checked starting prompt.
- **Open the live task panel** in Claude Code, or ask **"where are we?"** on any host.
- **Say "search the roadmap"** to look up active or archived tasks.
- **Say "check the plan against the code"** for **Reconcile and pick** whenever files changed outside Foreman.

Most people never change a setting. [Foreman settings](docs/knowledge/settings.md) lists every switch, including automatic archiving.

## Does it work?

In recorded test sessions (Claude Code, August 29, 2026), Sonnet 5 and Opus 5 ran coding tasks with Foreman against a hand-written task paragraph. Both completed every task accurately.

<p align="center"><img src="assets/hero.svg" alt="Illustrative Foreman trail showing one task id moving across four checkpoints: roadmap, decision, file check and Git commit." width="700"></p>

Sample size and release version were not recorded, and the current release has no separate head-to-head batch yet.

**Foreman cost more than a hand-written paragraph.** It added 8.3% on Sonnet 5 and 7.3% on Opus 5.

No Codex or Antigravity session has been measured yet. Results vary between runs. [Foreman benchmarks](docs/knowledge/benchmarks.md) holds every result, recorded replay and loss.

## Good to know

- **Built for one developer locally.** Foreman needs no server or cloud account.
- **Direct shell edits stay possible.** Terminal scripts can still edit `ROADMAP.jsonl` directly.
- **Picking a task spends extra tokens.** Fast pick adds roughly 10,000 to 16,000 tokens; reconciling against code reads files first.
- **Automatic hooks vary by host.** Manual commands work everywhere.

[Foreman limits](docs/knowledge/limits.md) lists every limit in full.

**Next on the Foundry workbench:** Link Foreman tasks with [Collet](https://github.com/V-Songbird/collet) to block out-of-scope edits while working, or add [Anneal](https://github.com/V-Songbird/anneal) to map confusing folders.

## Learn more

[How Foreman works](docs/knowledge/how-it-works.md) · [Install and update](docs/knowledge/install.md) · [Foreman settings](docs/knowledge/settings.md) · [Foreman limits](docs/knowledge/limits.md) · [Foreman benchmarks](docs/knowledge/benchmarks.md)

Release notes are on the [Foreman releases page](https://github.com/V-Songbird/foreman/releases). Report a bug on [Foreman's issue tracker](https://github.com/V-Songbird/foreman/issues), a vulnerability as [SECURITY.md](SECURITY.md) says. To change Foreman, read [CONTRIBUTING.md](CONTRIBUTING.md). [Foundry](https://github.com/V-Songbird/foundry) lists the whole family.

## License

MIT, see [LICENSE](LICENSE).
