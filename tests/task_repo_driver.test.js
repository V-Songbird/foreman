'use strict';

// [Foreman: 1387] Tests for positional `task.js start <id>` / `finish <id> [--repo <dir>]`,
// `--input <file>` on task.js finish, and `--repo <dir>` trailer/touches/evidence
// resolution in commit-evidence.js and roadmap.js (for nested repos & external worktrees).

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  makeTmpProject,
  writeRoadmap,
  writeConfig,
  initGitRepo,
  runNodeScript,
  runRoadmap,
  SCRIPTS_DIR,
} = require('./helpers');

const TASK = path.join(SCRIPTS_DIR, 'task.js');
const { resolveSha, trailerShasFor, evidenceSummary, showCommits } = require(path.join(SCRIPTS_DIR, 'commit-evidence.js'));

let project;
let env;

beforeEach(() => {
  project = makeTmpProject();
  env = { FOREMAN_PROJECT_DIR: project };
});

afterEach(() => {
  fs.rmSync(path.dirname(project), { recursive: true, force: true });
});

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function writeFile(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf-8');
}

function entry(overrides = {}) {
  return {
    id: '001',
    title: 'Update nested tool',
    why: 'Needs isolated repo commit.',
    what: 'Edit script in nested repo.',
    status: 'planned',
    source: 'user',
    depends_on: [],
    planned_touches: ['nested/tool.js'],
    observed_touches: [],
    commits: [],
    created_at: '2026-12-01',
    updated_at: '2026-12-01',
    notes: '',
    ...overrides,
  };
}

describe('task.js positional <id>, --repo <dir>, and --input <file>', () => {
  test('supports positional start <id> and finish <id> --input <file> at root', () => {
    initGitRepo(project);
    writeFile(project, 'src/a.js', 'v1\n');
    writeRoadmap(project, [entry({ planned_touches: ['src/a.js'] })]);
    writeConfig(project, { requireVerification: false });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'base');

    const started = runNodeScript(TASK, ['start', '001'], null, env);
    assert.equal(started.status, 0, started.stdout + started.stderr);
    const startJson = JSON.parse(started.stdout);
    assert.equal(startJson.ok, true);
    assert.equal(startJson.next, 'work');
    assert.ok(startJson.baseline);

    writeFile(project, 'src/a.js', 'v2\n');
    const payloadFile = path.join(path.dirname(project), 'finish-001.json');
    fs.writeFileSync(payloadFile, JSON.stringify({
      status: 'done',
      files: ['src/a.js'],
      message: 'Update src/a.js',
      notes: 'updated a',
    }), 'utf-8');

    const finished = runNodeScript(
      TASK,
      ['finish', '001', '--baseline', startJson.baseline, '--input', payloadFile],
      null,
      env
    );
    assert.equal(finished.status, 0, finished.stdout + finished.stderr);
    const finJson = JSON.parse(finished.stdout);
    assert.equal(finJson.ok, true);
    assert.equal(finJson.next, 'closed');
    assert.equal(finJson.status, 'done');
    assert.match(git(project, 'log', '-1', '--format=%B'), /Foreman: 001/);
  });

  test('commits inside a nested non-submodule --repo <dir>, refuses unexpected files, and resolves evidence via --repo', () => {
    initGitRepo(project);
    writeRoadmap(project, [entry()]);
    writeConfig(project, { requireVerification: false });
    writeFile(project, '.gitignore', 'nested/\n');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'root base');

    // Nested repo NOT declared in .gitmodules
    const nested = path.join(project, 'nested');
    fs.mkdirSync(nested, { recursive: true });
    initGitRepo(nested);
    writeFile(nested, 'tool.js', 'v1\n');
    git(nested, 'add', 'tool.js');
    git(nested, 'commit', '-q', '-m', 'nested base');

    const startRes = runNodeScript(TASK, ['start', '001', '--repo', 'nested'], null, env);
    assert.equal(startRes.status, 0, startRes.stdout);
    const startJson = JSON.parse(startRes.stdout);
    assert.equal(startJson.next, 'work');
    assert.equal(startJson.repo, 'nested');
    assert.equal(startJson.baseline, git(nested, 'rev-parse', 'HEAD').trim());
    assert.match(startJson.then, /--repo nested/);

    // Never auto-stage unexpected files
    writeFile(nested, 'tool.js', 'v2\n');
    writeFile(nested, 'stray.txt', 'unexpected\n');
    const refused = runNodeScript(
      TASK,
      ['finish', '001', '--baseline', startJson.baseline, '--repo', 'nested'],
      { status: 'done', files: ['nested/tool.js'], message: 'Update tool' },
      env
    );
    assert.equal(refused.status, 0, refused.stdout);
    const refJson = JSON.parse(refused.stdout);
    assert.equal(refJson.next, 'refused');
    assert.equal(refJson.reason, 'unexpected_files');
    assert.equal(git(nested, 'diff', '--cached', '--name-only').trim(), '');

    // Remove stray file and finish cleanly
    fs.unlinkSync(path.join(nested, 'stray.txt'));
    const finRes = runNodeScript(
      TASK,
      ['finish', '001', '--baseline', startJson.baseline, '--repo', 'nested'],
      { status: 'done', files: ['nested/tool.js'], message: 'Update tool', notes: 'nested commit landed' },
      env
    );
    assert.equal(finRes.status, 0, finRes.stdout);
    const finJson = JSON.parse(finRes.stdout);
    assert.equal(finJson.next, 'closed');
    assert.equal(finJson.repo, 'nested');
    assert.equal(finJson.commit, git(nested, 'rev-parse', 'HEAD').trim());
    assert.deepEqual(finJson.files, ['nested/tool.js']);
    assert.match(git(nested, 'log', '-1', '--format=%B'), /Foreman: 001/);

    // Show & list --ids resolve commit_evidence via --repo
    const shownNoRepo = JSON.parse(runRoadmap(['show', '001'], null, env).stdout);
    assert.equal(shownNoRepo.entry.commit_evidence.resolved_count, 0);
    assert.equal(shownNoRepo.entry.commit_evidence.has_trailer_match, false);

    const shownWithRepo = JSON.parse(runRoadmap(['show', '001', '--repo', 'nested'], null, env).stdout);
    assert.equal(shownWithRepo.entry.commit_evidence.resolved_count, 1);
    assert.equal(shownWithRepo.entry.commit_evidence.has_trailer_match, true);
    assert.deepEqual(shownWithRepo.entry.observed_touches, ['nested/tool.js']);

    const listWithRepo = JSON.parse(runRoadmap(['list', '--ids', '001', '--repo', 'nested'], null, env).stdout);
    assert.equal(listWithRepo.entries[0].commit_evidence.resolved_count, 1);
    assert.equal(listWithRepo.entries[0].commit_evidence.has_trailer_match, true);
  });

  test('roadmap.js update-status --repo resolves trailer mismatch and touches in an external sibling repo', () => {
    initGitRepo(project);
    writeRoadmap(project, [
      entry({ id: '001', status: 'in_progress', planned_touches: ['app.js'] }),
      entry({ id: '002', title: 'Other task', status: 'in_progress', planned_touches: ['other.js'] }),
    ]);
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'root base');

    const externalRepo = path.join(path.dirname(project), 'external-repo');
    fs.mkdirSync(externalRepo, { recursive: true });
    initGitRepo(externalRepo);
    writeFile(externalRepo, 'app.js', 'hello\n');
    git(externalRepo, 'add', 'app.js');
    git(externalRepo, 'commit', '-q', '-m', 'Ship 002', '-m', 'Foreman: 002');
    const sha002 = git(externalRepo, 'rev-parse', '--short', 'HEAD').trim();

    // Closing 001 with 002's commit in --repo must be refused by trailer check
    const mismatch = runRoadmap(
      ['update-status', '--repo', externalRepo],
      { id: '001', status: 'done', commit: sha002 },
      env
    );
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.json ? mismatch.json.error : JSON.parse(mismatch.stdout).error, /carries the trailer "Foreman: 002", not 001/);

    // Closing 002 with its own commit in --repo succeeds and derives observed_touches
    const ok = runRoadmap(
      ['update-status', '--repo', externalRepo],
      { id: '002', status: 'done', commit: sha002, notes: 'shipped in external repo' },
      env
    );
    assert.equal(ok.status, 0, ok.stdout);
    const json = JSON.parse(ok.stdout);
    assert.deepEqual(json.entry.observed_touches, ['app.js']);

    // Direct commit-evidence helpers resolve via repo argument
    assert.equal(resolveSha(project, sha002, externalRepo).exists, true);
    assert.deepEqual(trailerShasFor(project, '002', externalRepo), [sha002]);
    assert.equal(evidenceSummary(project, json.entry, externalRepo).has_trailer_match, true);
    assert.match(showCommits(project, [sha002], externalRepo), /hello/);
  });
});
