'use strict';

// Tests for scripts/roadmap.js — the mechanical CRUD CLI for ROADMAP.jsonl.
//
// Covers:
//   - add computes sequential zero-padded ids, validates required fields/source
//   - update-status transitions status, appends (not replaces) commits/notes,
//     and folds add_touches into touches (dedup, never removes) as well as
//     whatever files the given commit's git diff actually shows (best-effort)
//   - update-deps adds a discovered depends_on id to an existing entry,
//     rejecting unknown ids and self-dependencies
//   - list filters by status and/or ids (combinable), returns everything
//     with no filter
//   - a flag a subcommand does not take fails the call and names the flags
//     it does take, or says it takes none, before anything is written
//   - next-candidates filters unblocked planned tasks, ranks by open
//     transitive unblocks, then direct unblocks, then no-collision, then
//     oldest created_at; counts only open dependents; supports --hint
//     relevance ranking; flags touches collisions against in_progress,
//     surfaces each candidate's notes and depends_on, and defaults to a
//     limit of 3; --menu preserves the order while omitting unselected
//     task detail and bounding its why text; every candidate carries a
//     reason naming the ranking key that placed it, identical in both
//     shapes and never affecting the order
//   - add/update-status return a `warnings` field for long why/what/notes
//     without failing the write
//   - annotate appends notes and bumps updated_at without touching status
//   - add, annotate, correct and update-status refuse credential-shaped text
//     before writing, naming the field and never the text; prose about
//     tokens and keys passes, and text already in the file stays readable
//   - check-duplicate finds word-overlap matches against all entries,
//     carrying each match's status so callers can tell declined from tracked
//   - a corrupt line in the file fails loudly (ok:false, exit 1) instead of
//     silently skipping it
//   - doc accepts "none" or a relative .md path on add/update-status,
//     rejects traversal/absolute/non-md values, omits itself when unset,
//     and survives list/next-candidates serialization
//   - kind stores "decision" on add, omits itself for "build"/unset,
//     rejects other values, and survives next-candidates serialization
//   - model/effort record what actually ran on update-status only, accept the
//     Codex edition's exact model ids and effort tiers, reject a model that
//     is not an identifier and an unknown effort, omit themselves when unset,
//     and are never accepted by add; list --stats counts what was recorded
//   - a close's lesson field is ignored: never stored, validated or refused

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { runRoadmap, makeTmpProject, writeRoadmap, writeArchiveFile, initGitRepo, commitFile } = require('./helpers');

let project;
let env;

beforeEach(() => {
  project = makeTmpProject();
  env = { CLAUDE_PROJECT_DIR: project };
});

function run(argv, stdinData) {
  const result = runRoadmap(argv, stdinData, env);
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new Error(`non-JSON stdout (status ${result.status}): ${result.stdout}\n${result.stderr}`);
  }
  return { status: result.status, json };
}

describe('add', () => {
  test('creates ROADMAP.jsonl if missing, first id is 001', () => {
    const { status, json } = run(['add'], {
      title: 'Add JWT refresh middleware',
      why: 'Sessions expire mid-request under load.',
      what: 'Refresh the token before its 15-min expiry.',
      source: 'user',
    });
    assert.equal(status, 0);
    assert.equal(json.ok, true);
    assert.equal(json.entry.id, '001');
    assert.equal(json.entry.status, 'planned');
    assert.deepEqual(json.entry.commits, []);
    assert.ok(fs.existsSync(path.join(project, 'ROADMAP.jsonl')));
  });

  test('ids increment sequentially, zero-padded', () => {
    run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    run(['add'], { title: 'b', why: 'b', what: 'b', source: 'user' });
    const { json } = run(['add'], { title: 'c', why: 'c', what: 'c', source: 'user' });
    assert.equal(json.entry.id, '003');
  });

  test('defaults depends_on/both touch surfaces/notes when omitted', () => {
    const { json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    assert.deepEqual(json.entry.depends_on, []);
    assert.deepEqual(json.entry.planned_touches, []);
    assert.deepEqual(json.entry.observed_touches, []);
    assert.equal(json.entry.notes, '');
    // The old single field is gone from the stored entry, alias or not.
    assert.equal(json.entry.touches, undefined);
  });

  test('rejects missing required fields', () => {
    const { status, json } = run(['add'], { title: 'a', source: 'user' });
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.match(json.error, /requires title, why, what/);
  });

  test('rejects a depends_on id that does not exist', () => {
    run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    const { status, json } = run(['add'], {
      title: 'b', why: 'b', what: 'b', source: 'user', depends_on: ['099'],
    });
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.match(json.error, /unknown depends_on id\(s\): 099/);
  });

  test('accepts a depends_on id that already exists', () => {
    run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    const { status, json } = run(['add'], {
      title: 'b', why: 'b', what: 'b', source: 'user', depends_on: ['001'],
    });
    assert.equal(status, 0);
    assert.deepEqual(json.entry.depends_on, ['001']);
  });

  test('rejects invalid source', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'bot' });
    assert.equal(status, 1);
    assert.match(json.error, /source must be one of/);
  });

  test('rejects deferred as a create-time status', () => {
    const { status, json } = run(['add'], {
      title: 'a', why: 'a', what: 'a', source: 'user', status: 'deferred',
    });
    assert.equal(status, 1);
    assert.match(json.error, /add status must be one of/);
  });

  test('repeating an exact title is an idempotent no-op', () => {
    const payload = { title: 'Safe retry', why: 'retry', what: 'retry', source: 'user' };
    const first = run(['add'], payload);
    const second = run(['add'], payload);

    assert.equal(first.json.entry.id, '001');
    assert.equal(second.json.entry.id, '001');
    assert.equal(second.json.deduped, true);
    assert.equal(run(['list']).json.entries.length, 1);
  });

  test('an exact-title add stays deduplicated even when the caller supplies extra fields', () => {
    const payload = { title: 'Twin task', why: 'first', what: 'first', source: 'user' };
    run(['add'], payload);
    const { json } = run(['add'], {
      ...payload,
      why: 'second',
      what: 'second',
    });

    assert.equal(json.entry.id, '001');
    assert.equal(json.deduped, true);
    assert.equal(run(['list']).json.entries.length, 1);
  });
});

describe('mutation graph facts', () => {
  const base = (id, title, status, depends_on = []) => ({
    id,
    title,
    why: title,
    what: title,
    status,
    source: 'user',
    depends_on,
    touches: [],
    commits: [],
    created_at: '2026-07-01',
    updated_at: '2026-07-01',
    notes: '',
  });

  test('closing the last blocker reports the task that became ready', () => {
    writeRoadmap(project, [
      base('001', 'blocker', 'in_progress'),
      base('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-status'], { id: '001', status: 'done' });

    assert.deepEqual(json.newly_unblocked, [{ id: '002', title: 'dependent' }]);
    assert.equal(json.newly_blocked, undefined);
  });

  test('adding a dependency reports the task that stopped being ready', () => {
    writeRoadmap(project, [
      base('001', 'blocker', 'planned'),
      base('002', 'dependent', 'planned'),
    ]);

    const { json } = run(['update-deps'], { id: '002', add_depends_on: ['001'] });

    assert.deepEqual(json.newly_blocked, [{ id: '002', title: 'dependent' }]);
  });

  test('dropping a dependency reports open dependents that are stranded', () => {
    writeRoadmap(project, [
      base('001', 'blocker', 'planned'),
      base('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-status'], { id: '001', status: 'dropped' });

    assert.deepEqual(json.stranded_dependents, [{ id: '002', title: 'dependent' }]);
  });

  test('rejecting a done dependency reports both blocked and stranded consequences', () => {
    writeRoadmap(project, [
      base('001', 'blocker', 'done'),
      base('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-status'], { id: '001', status: 'rejected' });

    assert.deepEqual(json.newly_blocked, [{ id: '002', title: 'dependent' }]);
    assert.deepEqual(json.stranded_dependents, [{ id: '002', title: 'dependent' }]);
  });

  test('removing a dropped dependency reports the task that became ready', () => {
    writeRoadmap(project, [
      base('001', 'dropped blocker', 'dropped'),
      base('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-deps'], { id: '002', remove_depends_on: ['001'] });

    assert.deepEqual(json.newly_unblocked, [{ id: '002', title: 'dependent' }]);
    assert.equal(json.stranded_dependents, undefined);
  });

  test('the status-mutated entry is not reported as its own graph consequence', () => {
    writeRoadmap(project, [base('001', 'self', 'planned')]);

    const { json } = run(['update-status'], { id: '001', status: 'in_progress' });

    assert.equal(json.newly_blocked, undefined);
  });

  test('unrelated status changes do not return empty graph fields', () => {
    writeRoadmap(project, [base('001', 'standalone', 'in_progress')]);

    const { json } = run(['update-status'], { id: '001', status: 'done' });

    assert.equal(json.newly_unblocked, undefined);
    assert.equal(json.newly_blocked, undefined);
    assert.equal(json.stranded_dependents, undefined);
  });
});

describe('update-status compare-and-set guard', () => {
  test('skips a stale hook transition without regressing the entry', () => {
    writeRoadmap(project, [
      {
        id: '001',
        title: 'finished',
        why: 'done',
        what: 'done',
        status: 'done',
        source: 'user',
        depends_on: [],
        touches: [],
        commits: ['abc1234'],
        created_at: '2026-07-01',
        updated_at: '2026-07-01',
        notes: '',
      },
    ]);

    const { json } = run(['update-status'], {
      id: '001',
      status: 'in_progress',
      expected_status: 'planned',
    });

    assert.equal(json.skipped, true);
    assert.equal(json.entry.status, 'done');
    assert.equal(run(['list', '--ids', '001']).json.entries[0].status, 'done');
  });
});

describe('update-status ready dispatch guard', () => {
  const readyEntry = (id, title, status, depends_on = []) => ({
    id,
    title,
    why: `${title} matters`,
    what: `Implement ${title}`,
    status,
    source: 'user',
    depends_on,
    touches: [],
    commits: [],
    created_at: '2026-07-01',
    updated_at: '2026-07-01',
    notes: '',
  });

  test('atomically skips dispatch when a dependency is no longer done', () => {
    writeRoadmap(project, [
      readyEntry('001', 'blocker', 'planned'),
      readyEntry('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-status'], {
      id: '002',
      status: 'in_progress',
      expected_status: 'planned',
      require_ready: true,
    });

    assert.equal(json.skipped, true);
    assert.equal(json.reason, 'dependencies_not_done');
    assert.deepEqual(json.blocking_dependencies, [
      { id: '001', title: 'blocker', status: 'planned' },
    ]);
    assert.equal(run(['list', '--ids', '002']).json.entries[0].status, 'planned');
  });

  test('starts the unit when every dependency is still done', () => {
    writeRoadmap(project, [
      readyEntry('001', 'blocker', 'done'),
      readyEntry('002', 'dependent', 'planned', ['001']),
    ]);

    const { json } = run(['update-status'], {
      id: '002',
      status: 'in_progress',
      expected_status: 'planned',
      require_ready: true,
    });

    assert.equal(json.skipped, undefined);
    assert.equal(json.entry.status, 'in_progress');
  });

  test('rejects a non-boolean readiness guard', () => {
    writeRoadmap(project, [readyEntry('001', 'unit', 'planned')]);

    const { status, json } = run(['update-status'], {
      id: '001',
      status: 'in_progress',
      require_ready: 'yes',
    });

    assert.equal(status, 1);
    assert.match(json.error, /require_ready must be a boolean/);
  });
});

describe('update-status', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
  });

  test('transitions status and appends a commit', () => {
    const { json } = run(['update-status'], { id: '001', status: 'done', commit: 'a1b2c3d' });
    assert.equal(json.entry.status, 'done');
    assert.deepEqual(json.entry.commits, ['a1b2c3d']);
  });

  test('does not duplicate an already-recorded commit', () => {
    run(['update-status'], { id: '001', status: 'in_progress', commit: 'a1b2c3d' });
    const { json } = run(['update-status'], { id: '001', status: 'done', commit: 'a1b2c3d' });
    assert.deepEqual(json.entry.commits, ['a1b2c3d']);
  });

  // [Foreman: 186] Any other truthy string would persist as evidence nothing
  // can resolve; existence stays the views' concern, shape is the gate's.
  test('rejects a commit that is not sha-shaped, before writing anything', () => {
    for (const bad of ['not-a-sha', 'abc12', 'g1234567', 'HEAD']) {
      const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: bad });
      assert.equal(status, 1, bad);
      assert.match(json.error, /hex sha/);
    }
    const after = run(['list'], null);
    assert.equal(after.json.entries[0].status, 'in_progress', 'the refused close changed nothing');
  });

  test('accepts short, long, and uppercase hex shas', () => {
    for (const good of ['a1b2c3d', 'A1B2C3D4E5F6a7b8c9d0a1b2c3d4e5f6a7b8c9d0']) {
      const { status } = run(['update-status'], { id: '001', status: 'in_progress', commit: good });
      assert.equal(status, 0, good);
    }
  });

  test('appends notes on their own dated line rather than replacing them', () => {
    run(['update-status'], { id: '001', status: 'in_progress', notes: 'first' });
    const { json } = run(['update-status'], { id: '001', status: 'in_progress', notes: 'second' });
    const lines = json.entry.notes.split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^\d{4}-\d{2}-\d{2} first$/);
    assert.match(lines[1], /^\d{4}-\d{2}-\d{2} second$/);
  });

  test('a multi-line notes history still round-trips as one JSONL line', () => {
    run(['update-status'], { id: '001', status: 'in_progress', notes: 'first' });
    run(['update-status'], { id: '001', status: 'in_progress', notes: 'second' });
    // Line 1 is the format marker; the entry itself is still one line.
    const lines = fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).notes.split('\n').length, 2);
  });

  test('rejects unknown id', () => {
    const { status, json } = run(['update-status'], { id: '999', status: 'done' });
    assert.equal(status, 1);
    assert.match(json.error, /no entry with id 999/);
  });

  test('rejects invalid status', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'cancelled' });
    assert.equal(status, 1);
    assert.match(json.error, /status must be one of/);
  });

  test('accepts deferred as a transition target', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'deferred' });
    assert.equal(status, 0);
    assert.equal(json.entry.status, 'deferred');
  });

  test('folds add_touches into observed_touches, leaving the prediction alone', () => {
    const { json } = run(['update-status'], {
      id: '001',
      status: 'done',
      add_touches: ['src/api/retry.ts', 'src/api/githubClient.ts'],
    });
    assert.deepEqual(json.entry.observed_touches, ['src/api/retry.ts', 'src/api/githubClient.ts']);
    assert.deepEqual(json.entry.planned_touches, []);
  });

  test('does not duplicate an already-observed path', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], planned_touches: [], observed_touches: ['src/api/retry.ts'], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { json } = run(['update-status'], { id: '001', status: 'done', add_touches: ['src/api/retry.ts', 'src/api/new.ts'] });
    assert.deepEqual(json.entry.observed_touches, ['src/api/retry.ts', 'src/api/new.ts']);
  });

  // [Foreman: 1166] Hand-typed paths are stored the way git reports them, so
  // they match the same file and dedupe against it.
  test('stores add_touches with forward slashes and no leading ./', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], planned_touches: [], observed_touches: ['docs/x.md'], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { json } = run(['update-status'], {
      id: '001',
      status: 'done',
      add_touches: ['./docs/x.md', '.\\src\\a.js', 'src//b.js', 'docs/*.md', './'],
    });
    assert.deepEqual(json.entry.observed_touches, ['docs/x.md', 'src/a.js', 'src/b.js', 'docs/*.md']);
  });

  test('rejects a non-array add_touches', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', add_touches: 'src/api/retry.ts' });
    assert.equal(status, 1);
    assert.match(json.error, /add_touches must be an array/);
  });
});

describe('update-status auto-derives observed_touches from the commit', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    initGitRepo(project);
  });

  test('folds in the files the commit actually changed', () => {
    const sha = commitFile(project, 'src/foo.ts', 'export const x = 1;\n');
    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });
    assert.deepEqual(json.entry.observed_touches, ['src/foo.ts']);
    assert.deepEqual(json.derived_touches, ['src/foo.ts']);
    // The derivation is history, never a correction of the forecast.
    assert.deepEqual(json.entry.planned_touches, []);
  });

  test('merges derived files with manual add_touches, deduped', () => {
    const sha = commitFile(project, 'src/foo.ts', 'export const x = 1;\n');
    const { json } = run(['update-status'], {
      id: '001',
      status: 'done',
      commit: sha,
      add_touches: ['src/foo.ts', 'docs/migration.md'],
    });
    assert.deepEqual(json.entry.observed_touches, ['src/foo.ts', 'docs/migration.md']);
  });

  test('an unknown sha fails soft — write still succeeds, nothing derived', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: 'deadbeef' });
    assert.equal(status, 0);
    assert.equal(json.entry.status, 'done');
    assert.deepEqual(json.entry.observed_touches, []);
    assert.equal(json.derived_touches, undefined);
  });

  test('no commit given — no derivation attempted, add_touches still works alone', () => {
    const { json } = run(['update-status'], { id: '001', status: 'in_progress', add_touches: ['src/manual.ts'] });
    assert.deepEqual(json.entry.observed_touches, ['src/manual.ts']);
    assert.equal(json.derived_touches, undefined);
  });
});

// [Foreman: 569] A commit whose trailer names only other entries is refused,
// so a close that ran after a failed commit cannot record the old HEAD.
describe('update-status refuses another entry\'s commit', () => {
  const { spawnSync } = require('node:child_process');
  function commitWith(repo, file, message) {
    fs.writeFileSync(path.join(repo, file), `${message}\n`, 'utf-8');
    spawnSync('git', ['add', file], { cwd: repo });
    spawnSync('git', ['commit', '-q', '-m', message], { cwd: repo });
    return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf-8' }).stdout.trim();
  }

  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      { id: '002', title: 'b', why: 'b', what: 'b', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    initGitRepo(project);
  });

  test('a commit trailered for another entry is refused and nothing is written', () => {
    const sha = commitWith(project, 'b.txt', 'Other work\n\nForeman: 002');
    const before = fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8');
    const { status, json } = run(['update-status'], { id: '001', status: 'awaiting_acceptance', commit: sha });
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.ok(json.error.includes(`commit ${sha}`), json.error);
    assert.ok(json.error.includes('"Foreman: 002", not 001'), json.error);
    assert.equal(fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8'), before);
  });

  test('a short sha of such a commit is refused too', () => {
    const sha = commitWith(project, 'b.txt', 'Other work\n\nForeman: 002');
    const { status } = run(['update-status'], { id: '001', status: 'done', commit: sha.slice(0, 7) });
    assert.equal(status, 1);
  });

  for (const [label, message] of [
    ['names this entry', 'Own work\n\nForeman: 001'],
    ['names this entry among others', 'Shared work\n\nForeman: 002, 001'],
    ['has no trailer', 'Untrailered work'],
  ]) {
    test(`a commit that ${label} is recorded`, () => {
      const sha = commitWith(project, 'a.txt', message);
      const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: sha });
      assert.equal(status, 0, JSON.stringify(json));
      assert.deepEqual(json.entry.commits, [sha]);
      assert.deepEqual(json.entry.observed_touches, ['a.txt']);
    });
  }

  test('another entry\'s commit inside a submodule is refused', () => {
    fs.writeFileSync(path.join(project, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n', 'utf-8');
    const sub = path.join(project, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    initGitRepo(sub);
    const sha = commitWith(sub, 'b.txt', 'Other work\n\nForeman: 002');
    const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: sha });
    assert.equal(status, 1);
    assert.ok(json.error.includes('"Foreman: 002"'), json.error);
  });

  test('a sha git cannot find still closes', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: 'deadbeef' });
    assert.equal(status, 0);
    assert.deepEqual(json.entry.commits, ['deadbeef']);
  });
});

// A submodule layout: ROADMAP.jsonl sits at the project root, but the commit
// being closed lives inside a submodule the root repo cannot see.
describe('update-status derives touches from a commit inside a submodule', () => {
  function seedSubmodule(touches) {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches, commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    initGitRepo(project);
    fs.writeFileSync(path.join(project, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n', 'utf-8');
    const sub = path.join(project, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    initGitRepo(sub);
    return sub;
  }

  test('paths come back prefixed with the submodule path', () => {
    const sub = seedSubmodule([]);
    const sha = commitFile(sub, 'scripts/foo.js', 'module.exports = 1;\n');

    const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(status, 0);
    assert.deepEqual(json.derived_touches, ['sub/scripts/foo.js']);
    assert.deepEqual(json.entry.observed_touches, ['sub/scripts/foo.js']);
  });

  test('a submodule commit still scores drift against the prediction', () => {
    const sub = seedSubmodule(['sub/scripts/predicted.js']);
    const sha = commitFile(sub, 'scripts/foo.js', 'module.exports = 1;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.deepEqual(json.scope_drift.untouched, ['sub/scripts/predicted.js']);
    assert.deepEqual(json.scope_drift.unpredicted, ['sub/scripts/foo.js']);
  });

  test('a commit the root repo can see is never looked for in a submodule', () => {
    const sub = seedSubmodule([]);
    commitFile(sub, 'scripts/foo.js', 'module.exports = 1;\n');
    const rootSha = commitFile(project, 'root.js', 'module.exports = 2;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: rootSha });

    assert.deepEqual(json.derived_touches, ['root.js']);
  });
});

// Scope drift: the touches recorded before a close is the entry's prediction,
// and the close compares it against what the commit actually changed. Recorded
// as a note line, never a gate.
describe('update-status records scope drift', () => {
  function seed(touches) {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches, commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    initGitRepo(project);
  }

  test('drift in both directions is recorded on the entry and returned', () => {
    seed(['src/predicted.ts', 'docs/never.md']);
    const sha = commitFile(project, 'src/surprise.ts', 'export const x = 1;\n');

    const { status, json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(status, 0, 'drift is recorded information, never a gate');
    assert.deepEqual(json.scope_drift.untouched, ['src/predicted.ts', 'docs/never.md']);
    assert.deepEqual(json.scope_drift.unpredicted, ['src/surprise.ts']);
    assert.match(json.entry.notes, /scope drift — predicted but untouched: src\/predicted\.ts, docs\/never\.md; touched but unpredicted: src\/surprise\.ts/);
  });

  test('a prediction that matches exactly records nothing', () => {
    seed(['src/foo.ts']);
    const sha = commitFile(project, 'src/foo.ts', 'export const x = 1;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(json.scope_drift, undefined);
    assert.equal(json.entry.notes.includes('scope drift'), false);
  });

  test('an area-level prediction covers every file beneath it', () => {
    seed(['src']);
    const sha = commitFile(project, 'src/nested/deep.ts', 'export const x = 1;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(json.scope_drift, undefined, 'a directory hint is not drift');
  });

  // `touches` is typed by a human or a model, so it arrives in whatever shape
  // they typed. The collision rule already reads it through normalizedTouch;
  // drift has to read it the same way or it invents drift that never happened.
  test('a prediction written with Windows separators is not drift', () => {
    seed(['./SRC\\Auth/']);
    const sha = commitFile(project, 'src/auth/index.ts', 'export const x = 1;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(json.scope_drift, undefined, 'the touched file was predicted');
    assert.equal(json.entry.notes.includes('scope drift'), false);
  });

  test('an entry that predicted nothing records nothing', () => {
    seed([]);
    const sha = commitFile(project, 'src/foo.ts', 'export const x = 1;\n');

    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(json.scope_drift, undefined);
    assert.equal(json.entry.notes.includes('scope drift'), false);
  });

  test('a close with no commit behind it records nothing', () => {
    seed(['src/predicted.ts']);

    const { json } = run(['update-status'], { id: '001', status: 'done' });

    assert.equal(json.scope_drift, undefined);
    assert.equal(json.entry.notes.includes('scope drift'), false);
  });

  test('re-running the same close does not append the line twice', () => {
    seed(['src/predicted.ts']);
    const sha = commitFile(project, 'src/surprise.ts', 'export const x = 1;\n');

    run(['update-status'], { id: '001', status: 'done', commit: sha });
    const { json } = run(['update-status'], { id: '001', status: 'done', commit: sha });

    assert.equal(json.entry.notes.match(/scope drift/g).length, 1);
  });
});

describe('annotate', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: 'first' },
    ]);
  });

  test('appends notes and bumps updated_at without touching status', () => {
    const { status, json } = run(['annotate'], { id: '001', notes: 'second' });
    assert.equal(status, 0);
    const lines = json.entry.notes.split('\n');
    assert.equal(lines[0], 'first');
    assert.match(lines[1], /^\d{4}-\d{2}-\d{2} second$/);
    assert.equal(json.entry.status, 'in_progress');
    assert.notEqual(json.entry.updated_at, '2026-07-01');
  });

  test('starts notes fresh when the entry has none yet', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { json } = run(['annotate'], { id: '001', notes: 'only note' });
    assert.match(json.entry.notes, /^\d{4}-\d{2}-\d{2} only note$/);
  });

  // [Foreman: 788] A caller's own leading date is dropped when it is today's,
  // so the line carries one date; a different date is the caller's text.
  test("drops the caller's leading date when it is today's, and keeps another", () => {
    const { today } = require('../scripts/roadmap');
    const { json } = run(['annotate'], { id: '001', notes: `${today()} ${today()} orchestrator: second` });
    assert.equal(json.entry.notes.split('\n')[1], `${today()} orchestrator: second`);
    const other = run(['annotate'], { id: '001', notes: '2000-01-02 owner decided' }).json;
    assert.equal(other.entry.notes.split('\n')[2], `${today()} 2000-01-02 owner decided`);
  });

  test('rejects a missing notes field', () => {
    const { status, json } = run(['annotate'], { id: '001' });
    assert.equal(status, 1);
    assert.match(json.error, /annotate requires id, notes/);
  });

  test('rejects unknown id', () => {
    const { status, json } = run(['annotate'], { id: '999', notes: 'x' });
    assert.equal(status, 1);
    assert.match(json.error, /no entry with id 999/);
  });

  test('returns a warning for an overlong notes append, but still writes', () => {
    const { status, json } = run(['annotate'], { id: '001', notes: 'y'.repeat(3500) });
    assert.equal(status, 0);
    assert.ok(json.warnings && json.warnings.some((w) => w.startsWith('notes')));
  });
});

describe('update-deps', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'prereq', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      { id: '002', title: 'target', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
  });

  test('adds a discovered dependency', () => {
    const { json } = run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    assert.deepEqual(json.entry.depends_on, ['001']);
  });

  test('does not duplicate an already-present dependency', () => {
    run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    const { json } = run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    assert.deepEqual(json.entry.depends_on, ['001']);
  });

  test('rejects an unknown dependency id', () => {
    const { status, json } = run(['update-deps'], { id: '002', add_depends_on: ['999'] });
    assert.equal(status, 1);
    assert.match(json.error, /unknown depends_on id/);
  });

  test('rejects a task depending on itself', () => {
    const { status, json } = run(['update-deps'], { id: '002', add_depends_on: ['002'] });
    assert.equal(status, 1);
    assert.match(json.error, /cannot depend on itself/);
  });

  test('rejects an indirect cycle', () => {
    // set up 002 -> 001 first; making 001 -> 002 would close the loop.
    run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    const { status, json } = run(['update-deps'], { id: '001', add_depends_on: ['002'] });
    assert.equal(status, 1);
    assert.match(json.error, /would create a cycle/);
  });

  test('rejects a longer indirect cycle (001 -> 002 -> 003 -> 001)', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      { id: '002', title: 'b', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: ['001'], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      { id: '003', title: 'c', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: ['002'], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { status, json } = run(['update-deps'], { id: '001', add_depends_on: ['003'] });
    assert.equal(status, 1);
    assert.match(json.error, /would create a cycle/);
  });

  test('rejects unknown id', () => {
    const { status, json } = run(['update-deps'], { id: '999', add_depends_on: ['001'] });
    assert.equal(status, 1);
    assert.match(json.error, /no entry with id 999/);
  });

  test('rejects an empty add_depends_on', () => {
    const { status, json } = run(['update-deps'], { id: '002', add_depends_on: [] });
    assert.equal(status, 1);
    assert.match(json.error, /requires id and a non-empty add_depends_on/);
  });

  test('removes a dependency', () => {
    run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    const { json } = run(['update-deps'], { id: '002', remove_depends_on: ['001'] });
    assert.deepEqual(json.entry.depends_on, []);
  });

  test('removing a dependency that is not there is a no-op', () => {
    const { status, json } = run(['update-deps'], { id: '002', remove_depends_on: ['001'] });
    assert.equal(status, 0);
    assert.deepEqual(json.entry.depends_on, []);
  });

  test('removals apply before additions in the same call', () => {
    run(['update-deps'], { id: '002', add_depends_on: ['001'] });
    const { json } = run(['update-deps'], {
      id: '002',
      remove_depends_on: ['001'],
      add_depends_on: ['001'],
    });
    assert.deepEqual(json.entry.depends_on, ['001']);
  });

  test('a removal alone does not need a cycle or existence check', () => {
    writeRoadmap(project, [
      { id: '001', title: 'prereq', why: 'a', what: 'a', status: 'dropped', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      { id: '002', title: 'target', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: ['001', '099'], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { status, json } = run(['update-deps'], { id: '002', remove_depends_on: ['099'] });
    assert.equal(status, 0);
    assert.deepEqual(json.entry.depends_on, ['001']);
  });
});

describe('list', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', status: 'planned' },
      { id: '002', title: 'b', status: 'in_progress' },
      { id: '003', title: 'c', status: 'done' },
    ]);
  });

  test('no filter returns everything', () => {
    const { json } = run(['list']);
    assert.equal(json.entries.length, 3);
  });

  test('filters by a single status', () => {
    const { json } = run(['list', '--status', 'planned']);
    assert.deepEqual(json.entries.map((e) => e.id), ['001']);
  });

  test('filters by a comma-separated status list', () => {
    const { json } = run(['list', '--status', 'planned,done']);
    assert.deepEqual(json.entries.map((e) => e.id).sort(), ['001', '003']);
  });

  test('filters by a comma-separated ids list', () => {
    const { json } = run(['list', '--ids', '001,003']);
    assert.deepEqual(json.entries.map((e) => e.id).sort(), ['001', '003']);
  });

  test('--ids enriches only selected entries with direct dependency document pointers', () => {
    writeRoadmap(project, [
      { id: '001', title: 'documented decision', status: 'done', depends_on: [], doc: 'docs/foreman/001.md' },
      { id: '002', title: 'no document', status: 'done', depends_on: [], doc: 'none' },
      { id: '003', title: 'selected task', status: 'planned', depends_on: ['001', '002'] },
      { id: '004', title: 'unselected task', status: 'planned', depends_on: [] },
    ]);

    const { json } = run(['list', '--ids', '003']);
    assert.deepEqual(json.entries.map((e) => e.id), ['003']);
    assert.deepEqual(json.entries[0].depends_on_docs, ['docs/foreman/001.md']);
  });

  test('whole-roadmap list output is not enriched with dependency document pointers', () => {
    writeRoadmap(project, [
      { id: '001', title: 'documented decision', status: 'done', depends_on: [], doc: 'docs/foreman/001.md' },
      { id: '002', title: 'dependent task', status: 'planned', depends_on: ['001'] },
    ]);

    const { json } = run(['list']);
    assert.equal(json.entries.find((e) => e.id === '002').depends_on_docs, undefined);
  });

  test('combines --status and --ids (AND, not OR)', () => {
    const { json } = run(['list', '--status', 'planned,done', '--ids', '001,002']);
    assert.deepEqual(json.entries.map((e) => e.id), ['001']);
  });

  test('--summary strips entries to id/title/status/depends_on/planned_touches', () => {
    const { json } = run(['list', '--summary']);
    assert.equal(json.entries.length, 3);
    for (const e of json.entries) {
      assert.deepEqual(Object.keys(e).sort(), ['depends_on', 'id', 'planned_touches', 'status', 'title']);
    }
  });

  test('--summary carries planned_touches, not the prose fields', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', status: 'planned', touches: ['src/a.ts'] },
    ]);
    const { json } = run(['list', '--summary']);
    assert.deepEqual(json.entries[0].planned_touches, ['src/a.ts']);
    assert.equal(json.entries[0].why, undefined);
  });

  test('--summary combines with --status', () => {
    const { json } = run(['list', '--status', 'planned', '--summary']);
    assert.deepEqual(json.entries.map((e) => e.id), ['001']);
    assert.equal(json.entries[0].why, undefined);
  });

  test('a project with no ROADMAP.jsonl yet returns an empty list, not an error', () => {
    const freshProject = makeTmpProject();
    const result = runRoadmap(['list'], undefined, { CLAUDE_PROJECT_DIR: freshProject });
    const json = JSON.parse(result.stdout);
    assert.equal(result.status, 0);
    assert.deepEqual(json.entries, []);
  });
});

describe('check-duplicate', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'Extract duplicated retry logic', why: 'Same backoff loop copy-pasted across API clients', status: 'rejected', source: 'claude-suggested' },
      { id: '002', title: 'Unrelated planned task', why: 'Totally different thing', status: 'planned', source: 'user' },
    ]);
  });

  test('finds a word-overlap match against a rejected entry, with its status', () => {
    const { json } = run(['check-duplicate'], {
      title: 'Extract duplicated retry logic',
      why: 'Same backoff loop copy-pasted across API clients',
    });
    assert.equal(json.duplicate, true);
    assert.equal(json.matches[0].id, '001');
    assert.equal(json.matches[0].status, 'rejected');
  });

  test('matches non-rejected entries too, carrying their status', () => {
    const { json } = run(['check-duplicate'], {
      title: 'Unrelated planned task',
      why: 'Totally different thing',
    });
    assert.equal(json.duplicate, true);
    assert.equal(json.matches[0].id, '002');
    assert.equal(json.matches[0].status, 'planned');
  });

  test('names a planned match as addTo, and never a rejected one', () => {
    const planned = run(['check-duplicate'], { title: 'Unrelated planned task', why: 'Totally different thing' }).json;
    assert.equal(planned.addTo, '002');
    const rejected = run(['check-duplicate'], {
      title: 'Extract duplicated retry logic',
      why: 'Same backoff loop copy-pasted across API clients',
    }).json;
    assert.equal(rejected.duplicate, true);
    assert.equal(rejected.addTo, undefined);
  });

  test('gives no addTo for in_progress, deferred or archived matches', () => {
    writeRoadmap(project, [
      { id: '003', title: 'Retry the webhook delivery', why: 'Webhook delivery drops on timeout', status: 'in_progress', source: 'user' },
      { id: '004', title: 'Retry the webhook delivery later', why: 'Webhook delivery drops on timeout', status: 'deferred', source: 'user' },
    ]);
    writeArchiveFile(project, [
      { id: '005', title: 'Retry the webhook delivery', why: 'Webhook delivery drops on timeout', status: 'planned', source: 'user' },
    ]);
    const { json } = run(['check-duplicate'], { title: 'Retry the webhook delivery', why: 'Webhook delivery drops on timeout' });
    assert.equal(json.duplicate, true);
    assert.equal(json.addTo, undefined);
  });

  test('unrelated text finds no match', () => {
    const { json } = run(['check-duplicate'], {
      title: 'Completely different concern about styling',
      why: 'Nothing to do with retries or backoff at all',
    });
    assert.equal(json.duplicate, false);
    assert.deepEqual(json.matches, []);
  });

  // [Foreman: 342]
  test('finds an accented near-duplicate', () => {
    writeRoadmap(project, [
      { id: '003', title: 'Renovar la sesión caducada', why: 'La sesión expira a mitad de la petición', status: 'planned', source: 'user' },
    ]);
    const { json } = run(['check-duplicate'], {
      title: 'Renovar sesión caducada',
      why: 'La sesión expira en mitad de una petición',
    });
    assert.equal(json.duplicate, true);
    assert.equal(json.matches[0].id, '003');
  });

  // The ASCII-only rule stripped a Cyrillic entry to no words at all, so
  // nothing could ever match it.
  test('finds a near-duplicate written in another script', () => {
    writeRoadmap(project, [
      { id: '004', title: 'Обновить просроченную сессию', why: 'Сессия истекает посреди запроса', status: 'planned', source: 'user' },
    ]);
    const { json } = run(['check-duplicate'], {
      title: 'Обновить просроченную сессию',
      why: 'Сессия истекает во время запроса',
    });
    assert.equal(json.duplicate, true);
    assert.equal(json.matches[0].id, '004');
  });
});

// [Foreman: 342] Words are Unicode letters and digits, not ASCII only.
describe('normalizeWords', () => {
  const { normalizeWords } = require('../scripts/roadmap');
  const words = (text) => [...normalizeWords(text)].sort();

  test('ASCII text splits exactly as the old [a-z0-9] rule did', () => {
    assert.deepEqual(words('Fix the JWT-refresh bug in auth_v2 (2x)!'), ['auth', 'bug', 'fix', 'jwt', 'refresh', 'the']);
  });

  test('accented, Cyrillic and Devanagari words stay whole', () => {
    assert.deepEqual(words('Renovar la sesión'), ['renovar', 'sesión']);
    // A decomposed accent reads as the same word as a composed one.
    assert.deepEqual(words('sesión'), ['sesión']);
    assert.deepEqual(words('Обновить токен'), ['обновить', 'токен']);
    assert.deepEqual(words('हिन्दी पाठ'), ['पाठ', 'हिन्दी']);
  });

  // CJK text has no spaces, so a whole run stays one token and a two-character
  // word falls under the length filter. Matching CJK needs word segmentation,
  // which Foreman does not do; this pins the limit so changing it is deliberate.
  test('a CJK run stays one token: CJK matching needs segmentation', () => {
    assert.deepEqual(words('会话刷新失败'), ['会话刷新失败']);
    assert.deepEqual(words('刷新'), []);
  });
});

describe('next-candidates', () => {
  test('excludes anything not planned', () => {
    writeRoadmap(project, [
      { id: '001', title: 'done one', status: 'done', depends_on: [], touches: [] },
      { id: '002', title: 'in progress one', status: 'in_progress', depends_on: [], touches: [] },
      { id: '003', title: 'planned one', status: 'planned', depends_on: [], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['003']);
  });

  test('excludes deferred tasks entirely', () => {
    writeRoadmap(project, [
      { id: '001', title: 'deferred one', status: 'deferred', depends_on: [], touches: [] },
      { id: '002', title: 'planned one', status: 'planned', depends_on: [], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['002']);
  });

  test('excludes planned tasks with an undone dependency', () => {
    writeRoadmap(project, [
      { id: '001', title: 'prereq', status: 'planned', depends_on: [], touches: [] },
      { id: '002', title: 'blocked', status: 'planned', depends_on: ['001'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['001']);
  });

  test('includes a planned task once its dependency is done', () => {
    writeRoadmap(project, [
      { id: '001', title: 'prereq', status: 'done', depends_on: [], touches: [] },
      { id: '002', title: 'unblocked now', status: 'planned', depends_on: ['001'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['002']);
  });

  test('depends_on_docs resolves direct parents\' decision docs, dropping none', () => {
    writeRoadmap(project, [
      { id: '001', title: 'decided prereq', status: 'done', depends_on: [], touches: [], doc: 'docs/foreman/001.md' },
      { id: '002', title: 'undocumented prereq', status: 'done', depends_on: [], touches: [], doc: 'none' },
      { id: '003', title: 'builds on both', status: 'planned', depends_on: ['001', '002'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    const c = json.candidates.find((x) => x.id === '003');
    assert.deepEqual(c.depends_on_docs, ['docs/foreman/001.md']);
  });

  test('depends_on_docs is empty when no direct parent carries a doc', () => {
    writeRoadmap(project, [
      { id: '001', title: 'plain prereq', status: 'done', depends_on: [], touches: [] },
      { id: '002', title: 'builds on it', status: 'planned', depends_on: ['001'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.find((c) => c.id === '002').depends_on_docs, []);
  });

  test('ranks by unblocks-count (most depended-on first)', () => {
    writeRoadmap(project, [
      { id: '001', title: 'unblocks nothing', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      { id: '002', title: 'unblocks two others', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      { id: '003', title: 'waiting on 002', status: 'planned', depends_on: ['002'], touches: [] },
      { id: '004', title: 'also waiting on 002', status: 'planned', depends_on: ['002'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates[0].id, '002');
    assert.equal(json.candidates[0].unblocks, 2);
    assert.equal(json.candidates[0].unblocks_total, 2);
  });

  test('closed referrers do not count as unblocks', () => {
    // A done/dropped/rejected dependent no longer benefits from this entry
    // landing — only open work (planned/in_progress/deferred) counts.
    writeRoadmap(project, [
      { id: '001', title: 'a', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      { id: '002', title: 'b', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-02' },
      { id: '003', title: 'closed referrer', status: 'dropped', depends_on: ['002'], touches: [] },
      { id: '004', title: 'done referrer', status: 'done', depends_on: ['002'], touches: [] },
      { id: '005', title: 'deferred referrer', status: 'deferred', depends_on: ['001'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    const byId = Object.fromEntries(json.candidates.map((c) => [c.id, c]));
    assert.equal(byId['002'].unblocks, 0);
    assert.equal(byId['001'].unblocks, 1); // deferred still wants its dep
    assert.equal(json.candidates[0].id, '001');
  });

  test('a whole open chain outranks more direct-but-shallow dependents', () => {
    // 001 sits under a 3-deep chain (002<-003<-004); 005 has 2 direct
    // dependents and nothing further. The chain wins on unblocks_total.
    writeRoadmap(project, [
      { id: '001', title: 'chain root', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-02' },
      { id: '002', title: 'chain 2', status: 'planned', depends_on: ['001'], touches: [] },
      { id: '003', title: 'chain 3', status: 'planned', depends_on: ['002'], touches: [] },
      { id: '004', title: 'chain 4', status: 'planned', depends_on: ['003'], touches: [] },
      { id: '005', title: 'two shallow', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      { id: '006', title: 'leaf a', status: 'planned', depends_on: ['005'], touches: [] },
      { id: '007', title: 'leaf b', status: 'planned', depends_on: ['005'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates[0].id, '001');
    assert.equal(json.candidates[0].unblocks_total, 3);
    assert.equal(json.candidates[0].unblocks, 1);
    assert.equal(json.candidates[1].id, '005');
    assert.equal(json.candidates[1].unblocks_total, 2);
  });

  test('a chain severed by a dropped middle entry does not inflate unblocks_total', () => {
    writeRoadmap(project, [
      { id: '001', title: 'root', status: 'planned', depends_on: [], touches: [] },
      { id: '002', title: 'dropped middle', status: 'dropped', depends_on: ['001'], touches: [] },
      { id: '003', title: 'behind the dropped one', status: 'planned', depends_on: ['002'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates.find((c) => c.id === '001').unblocks_total, 0);
  });

  test('ties in unblocks prefer the candidate without a touches collision', () => {
    writeRoadmap(project, [
      { id: '001', title: 'in flight', status: 'in_progress', depends_on: [], touches: ['src/shared.ts'] },
      { id: '002', title: 'older but colliding', status: 'planned', depends_on: [], touches: ['src/shared.ts'], created_at: '2026-06-01' },
      { id: '003', title: 'newer and clean', status: 'planned', depends_on: [], touches: ['src/other.ts'], created_at: '2026-07-01' },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['003', '002']);
  });

  test('ties in unblocks-count break by oldest created_at first', () => {
    writeRoadmap(project, [
      { id: '001', title: 'newer', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-03' },
      { id: '002', title: 'older', status: 'planned', depends_on: [], touches: [], created_at: '2026-06-01' },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates.map((c) => c.id), ['002', '001']);
  });

  test('flags a touches collision against an in_progress entry', () => {
    writeRoadmap(project, [
      { id: '001', title: 'in progress', status: 'in_progress', depends_on: [], touches: ['src/shared.ts'] },
      { id: '002', title: 'candidate, overlaps', status: 'planned', depends_on: [], touches: ['src/shared.ts'] },
      { id: '003', title: 'candidate, no overlap', status: 'planned', depends_on: [], touches: ['src/other.ts'] },
    ]);
    const { json } = run(['next-candidates']);
    const byId = Object.fromEntries(json.candidates.map((c) => [c.id, c]));
    assert.equal(byId['002'].collision, true);
    assert.equal(byId['003'].collision, false);
  });

  // [Foreman: 125] Collision matching is the same normalized, folder-aware
  // rule safe-commit uses — an area hint owns everything beneath it, in
  // either direction, whatever separators/case/decoration the author typed.
  describe('folder-aware collision matching', () => {
    const cases = [
      ['folder in progress covers a file planned beneath it', 'src/auth', 'src/auth/middleware.ts', true],
      ['file in progress collides with the folder planned over it', 'src/auth/middleware.ts', 'src/auth', true],
      ['windows separators normalize to the same path', 'src/auth', 'src\\auth\\middleware.ts', true],
      ['casing is ignored', 'SRC/Auth', 'src/auth/middleware.ts', true],
      ['a trailing slash is decoration, not a different path', 'src/auth/', 'src/auth', true],
      ['a ./ prefix is decoration, not a different path', './src/auth', 'src/auth/middleware.ts', true],
      ['siblings sharing a name prefix do not collide', 'src/auth', 'src/auth-utils/index.ts', false],
      ['siblings sharing a name prefix do not collide, inverted', 'src/auth-utils', 'src/auth', false],
      ['unrelated paths do not collide', 'src/auth', 'src/billing/index.ts', false],
      ['an empty touch never collides', '', 'src/auth', false],
    ];

    for (const [name, inProgress, planned, expected] of cases) {
      test(name, () => {
        writeRoadmap(project, [
          { id: '001', title: 'in progress', status: 'in_progress', depends_on: [], touches: [inProgress] },
          { id: '002', title: 'candidate', status: 'planned', depends_on: [], touches: [planned] },
        ]);
        const { json } = run(['next-candidates']);
        assert.equal(json.candidates[0].collision, expected);
      });
    }

    test('the menu shape carries the same folder-aware flag', () => {
      writeRoadmap(project, [
        { id: '001', title: 'in flight', why: 'w', what: 'x', status: 'in_progress', depends_on: [], touches: ['src/auth'], updated_at: '2026-07-01' },
        { id: '002', title: 'nested', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/auth/middleware.ts'], created_at: '2026-06-01' },
      ]);
      const { json } = run(['next-candidates', '--menu']);
      assert.equal(json.candidates[0].collision, true);
      assert.match(json.candidates[0].reason, /may overlap in-progress work$/);
    });
  });

  test('surfaces notes so a survey breadcrumb is visible without a separate list call', () => {
    writeRoadmap(project, [
      { id: '001', title: 'surveyed', status: 'planned', depends_on: [], touches: [], notes: 'surveyed 2026-07-04: prefer after 002, shared risk pattern' },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates[0].notes, 'surveyed 2026-07-04: prefer after 002, shared risk pattern');
  });

  test('surfaces depends_on so survey can resolve dependency ids without a separate list call', () => {
    writeRoadmap(project, [
      { id: '001', title: 'prereq', status: 'done', depends_on: [], touches: [] },
      { id: '002', title: 'candidate', status: 'planned', depends_on: ['001'], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.candidates[0].depends_on, ['001']);
  });

  test('defaults to a limit of 3 when --limit is omitted', () => {
    writeRoadmap(
      project,
      Array.from({ length: 5 }, (_, i) => ({
        id: String(i + 1).padStart(3, '0'),
        title: `task ${i + 1}`,
        status: 'planned',
        depends_on: [],
        touches: [],
        created_at: '2026-07-01',
      }))
    );
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates.length, 3);
    assert.equal(json.total_unblocked, 5);
  });

  test('returns in_progress entries alongside candidates', () => {
    writeRoadmap(project, [
      { id: '001', title: 'started', status: 'in_progress', why: 'w', what: 'x', planned_touches: ['a.js'], observed_touches: ['b.js'], depends_on: [], notes: 'n', updated_at: '2026-07-01' },
      { id: '002', title: 'ready', status: 'planned', why: 'w', what: 'x', depends_on: [] },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.in_progress.length, 1);
    const ip = json.in_progress[0];
    assert.equal(ip.id, '001');
    assert.equal(ip.updated_at, '2026-07-01');
    // Both surfaces ride along, kept apart.
    assert.deepEqual(ip.planned_touches, ['a.js']);
    assert.deepEqual(ip.observed_touches, ['b.js']);
    assert.equal(ip.notes, 'n');
    assert.deepEqual(json.candidates.map((c) => c.id), ['002']);
  });

  test('in_progress is an empty array when nothing is started', () => {
    writeRoadmap(project, [{ id: '001', title: 'a', status: 'planned', why: 'w', what: 'x', depends_on: [] }]);
    const { json } = run(['next-candidates']);
    assert.deepEqual(json.in_progress, []);
  });

  test('--hint ranks by relevance and reports hint_matched', () => {
    writeRoadmap(project, [
      { id: '001', title: 'Refactor payment retries', why: 'flaky checkout', what: 'backoff in payments.js', status: 'planned', depends_on: [], touches: ['src/payments.js'], created_at: '2026-06-01' },
      { id: '002', title: 'Fix auth token refresh', why: 'sessions expire', what: 'refresh middleware', status: 'planned', depends_on: [], touches: ['src/auth/middleware.ts'], created_at: '2026-07-01' },
    ]);
    const { json } = run(['next-candidates', '--hint', 'something about auth tokens']);
    assert.equal(json.hint_matched, true);
    assert.equal(json.candidates[0].id, '002');
    assert.ok(json.candidates[0].hint_score > 0);
    assert.equal(json.candidates[1].hint_score, 0);
  });

  test('--hint matches against touches paths too', () => {
    writeRoadmap(project, [
      { id: '001', title: 'Tidy formatting', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/format.js'], created_at: '2026-06-01' },
      { id: '002', title: 'Speed up parser', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/tokenizer.js'], created_at: '2026-07-01' },
    ]);
    const { json } = run(['next-candidates', '--hint', 'tokenizer work']);
    assert.equal(json.candidates[0].id, '002');
  });

  test('--hint with no match keeps standard order and says so', () => {
    writeRoadmap(project, [
      { id: '001', title: 'older', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-06-01' },
      { id: '002', title: 'newer', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
    ]);
    const { json } = run(['next-candidates', '--hint', 'quantum blockchain']);
    assert.equal(json.hint_matched, false);
    assert.deepEqual(json.candidates.map((c) => c.id), ['001', '002']);
  });

  test('no --hint means no hint fields at all', () => {
    writeRoadmap(project, [{ id: '001', title: 'a', why: 'w', what: 'x', status: 'planned', depends_on: [] }]);
    const { json } = run(['next-candidates']);
    assert.equal(json.hint_matched, undefined);
    assert.equal(json.candidates[0].hint_score, undefined);
  });

  test('respects --limit and reports total_unblocked separately', () => {
    writeRoadmap(
      project,
      Array.from({ length: 8 }, (_, i) => ({
        id: String(i + 1).padStart(3, '0'),
        title: `task ${i + 1}`,
        status: 'planned',
        depends_on: [],
        touches: [],
        created_at: '2026-07-01',
      }))
    );
    const { json } = run(['next-candidates', '--limit', '3']);
    assert.equal(json.candidates.length, 3);
    assert.equal(json.total_unblocked, 8);
  });

  test('--menu preserves the full result ordering and ranking signals', () => {
    writeRoadmap(project, [
      { id: '001', title: 'in flight', why: 'Already underway', what: 'x', status: 'in_progress', depends_on: [], touches: ['src/shared.js'], updated_at: '2026-07-01' },
      { id: '002', title: 'clean chain root', why: 'Unlock the chain', what: 'x', status: 'planned', depends_on: [], touches: ['src/clean.js'], created_at: '2026-07-03' },
      { id: '003', title: 'blocked leaf', why: 'Waits on root', what: 'x', status: 'planned', depends_on: ['002'], touches: [] },
      { id: '004', title: 'older collision', why: 'Touches shared code', what: 'x', status: 'planned', depends_on: [], touches: ['src/shared.js'], created_at: '2026-06-01' },
    ]);

    const full = run(['next-candidates', '--hint', 'chain']).json;
    const menu = run(['next-candidates', '--menu', '--hint', 'chain']).json;

    assert.deepEqual(menu.candidates.map((c) => c.id), full.candidates.map((c) => c.id));
    assert.deepEqual(
      menu.candidates.map(({ unblocks, unblocks_total, hint_score, collision, created_at }) => ({
        unblocks, unblocks_total, hint_score, collision, created_at,
      })),
      full.candidates.map(({ unblocks, unblocks_total, hint_score, collision, created_at }) => ({
        unblocks, unblocks_total, hint_score, collision, created_at,
      }))
    );
    assert.equal(menu.total_unblocked, full.total_unblocked);
    assert.equal(menu.hint_matched, full.hint_matched);
  });

  test('--menu carries only compact choice fields for candidates and in-progress rows', () => {
    writeRoadmap(project, [
      {
        id: '001',
        title: 'Resume me',
        why: `${'resume '.repeat(50)}\nwith context`,
        what: 'large resume details',
        status: 'in_progress',
        depends_on: [],
        touches: ['src/resume.js'],
        notes: 'full prior findings',
        updated_at: '2026-07-02',
        doc: 'docs/foreman/001.md',
        kind: 'decision',
      },
      {
        id: '002',
        title: 'Choose me',
        why: `${'candidate '.repeat(40)}\nwith context`,
        what: 'large candidate details',
        status: 'planned',
        depends_on: [],
        touches: ['src/candidate.js'],
        notes: 'full candidate findings',
        created_at: '2026-07-01',
        doc: 'docs/foreman/002.md',
        kind: 'decision',
      },
    ]);

    const { json } = run(['next-candidates', '--menu']);
    assert.deepEqual(Object.keys(json.candidates[0]).sort(), [
      'collision', 'created_at', 'id', 'reason', 'title', 'unblocks', 'unblocks_total', 'why',
    ]);
    assert.deepEqual(Object.keys(json.in_progress[0]).sort(), [
      'id', 'title', 'updated_at', 'why',
    ]);
    assert.ok(json.candidates[0].why.length <= 240);
    assert.ok(json.in_progress[0].why.length <= 240);
    assert.doesNotMatch(json.candidates[0].why, /\n/);
    assert.doesNotMatch(json.in_progress[0].why, /\n/);
    for (const row of [...json.candidates, ...json.in_progress]) {
      assert.equal(row.what, undefined);
      assert.equal(row.planned_touches, undefined);
      assert.equal(row.observed_touches, undefined);
      assert.equal(row.notes, undefined);
      assert.equal(row.depends_on, undefined);
      assert.equal(row.depends_on_docs, undefined);
      assert.equal(row.doc, undefined);
      assert.equal(row.kind, undefined);
    }
  });

  test('--menu materially reduces payload when unselected tasks have large details', () => {
    writeRoadmap(
      project,
      Array.from({ length: 3 }, (_, i) => ({
        id: String(i + 1).padStart(3, '0'),
        title: `large task ${i + 1}`,
        why: 'A short reason',
        what: 'implementation detail '.repeat(300),
        status: 'planned',
        depends_on: [],
        touches: Array.from({ length: 100 }, (_unused, n) => `src/area-${i}/file-${n}.js`),
        notes: 'recorded finding '.repeat(500),
        created_at: `2026-07-0${i + 1}`,
        doc: `docs/foreman/00${i + 1}.md`,
      }))
    );

    const full = JSON.stringify(run(['next-candidates']).json);
    const menu = JSON.stringify(run(['next-candidates', '--menu']).json);
    assert.ok(menu.length < full.length * 0.1, `expected menu ${menu.length} to be <10% of full ${full.length}`);
  });

  describe('reason', () => {
    test('names the hint when relevance is what ranked the row', () => {
      writeRoadmap(project, [
        { id: '001', title: 'Refactor payment retries', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-06-01' },
        { id: '002', title: 'Fix auth token refresh', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      ]);
      const { json } = run(['next-candidates', '--hint', 'auth refresh']);
      assert.equal(json.candidates[0].id, '002');
      assert.equal(json.candidates[0].reason, "matches your hint 'auth refresh'");
      // A zero-scoring row falls through to the next rule, not to the hint.
      assert.equal(json.candidates[1].reason, 'oldest ready task');
    });

    test('names the downstream work when the chain is what ranked the row', () => {
      writeRoadmap(project, [
        { id: '001', title: 'chain root', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
        { id: '002', title: 'direct dependent', why: 'w', what: 'x', status: 'planned', depends_on: ['001'], touches: [] },
        { id: '003', title: 'transitive dependent', why: 'w', what: 'x', status: 'planned', depends_on: ['002'], touches: [] },
        { id: '004', title: 'lone task', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-02' },
      ]);
      const { json } = run(['next-candidates']);
      assert.equal(json.candidates[0].id, '001');
      assert.equal(json.candidates[0].reason, 'unblocks 2 open tasks (1 directly)');
    });

    test('singularizes a one-task chain', () => {
      writeRoadmap(project, [
        { id: '001', title: 'root', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
        { id: '002', title: 'dependent', why: 'w', what: 'x', status: 'planned', depends_on: ['001'], touches: [] },
      ]);
      const { json } = run(['next-candidates']);
      assert.equal(json.candidates[0].reason, 'unblocks 1 open task (1 directly)');
    });

    test('names the collision-free preference when it beat a colliding sibling', () => {
      writeRoadmap(project, [
        { id: '001', title: 'in flight', why: 'w', what: 'x', status: 'in_progress', depends_on: [], touches: ['src/shared.js'], updated_at: '2026-07-01' },
        { id: '002', title: 'older but colliding', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/shared.js'], created_at: '2026-06-01' },
        { id: '003', title: 'newer but clean', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/clean.js'], created_at: '2026-07-05' },
      ]);
      const { json } = run(['next-candidates']);
      assert.deepEqual(json.candidates.map((c) => c.id), ['003', '002']);
      assert.equal(json.candidates[0].reason, 'no file overlap with in-progress work, unlike an otherwise equal task');
    });

    test('falls back to seniority when nothing else separated the row', () => {
      writeRoadmap(project, [
        { id: '001', title: 'older', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-06-01' },
        { id: '002', title: 'newer', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: [], created_at: '2026-07-01' },
      ]);
      const { json } = run(['next-candidates']);
      assert.deepEqual(json.candidates.map((c) => c.reason), ['oldest ready task', 'oldest ready task']);
    });

    test('appends the overlap caution to a colliding row on top of its own reason', () => {
      writeRoadmap(project, [
        { id: '001', title: 'in flight', why: 'w', what: 'x', status: 'in_progress', depends_on: [], touches: ['src/shared.js'], updated_at: '2026-07-01' },
        { id: '002', title: 'colliding chain root', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/shared.js'], created_at: '2026-06-01' },
        { id: '003', title: 'dependent', why: 'w', what: 'x', status: 'planned', depends_on: ['002'], touches: [] },
      ]);
      const { json } = run(['next-candidates']);
      assert.equal(json.candidates[0].id, '002');
      assert.equal(json.candidates[0].reason, 'unblocks 1 open task (1 directly); may overlap in-progress work');
    });

    test('menu and full shapes carry identical reasons, and reasons never reorder', () => {
      writeRoadmap(project, [
        { id: '001', title: 'in flight', why: 'Already underway', what: 'x', status: 'in_progress', depends_on: [], touches: ['src/shared.js'], updated_at: '2026-07-01' },
        { id: '002', title: 'auth chain root', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/auth.js'], created_at: '2026-07-03' },
        { id: '003', title: 'blocked leaf', why: 'w', what: 'x', status: 'planned', depends_on: ['002'], touches: [] },
        { id: '004', title: 'older collision', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/shared.js'], created_at: '2026-06-01' },
        { id: '005', title: 'clean and newest', why: 'w', what: 'x', status: 'planned', depends_on: [], touches: ['src/clean.js'], created_at: '2026-07-09' },
      ]);

      const full = run(['next-candidates', '--limit', '5']).json;
      const menu = run(['next-candidates', '--limit', '5', '--menu']).json;

      // The documented precedence, unchanged by reason derivation: chain
      // first, then collision-free before colliding, then oldest.
      assert.deepEqual(full.candidates.map((c) => c.id), ['002', '005', '004']);
      assert.deepEqual(menu.candidates.map((c) => c.id), full.candidates.map((c) => c.id));
      assert.deepEqual(menu.candidates.map((c) => c.reason), full.candidates.map((c) => c.reason));
      assert.deepEqual(full.candidates.map((c) => c.reason), [
        'unblocks 1 open task (1 directly)',
        'no file overlap with in-progress work, unlike an otherwise equal task',
        'oldest ready task; may overlap in-progress work',
      ]);
    });
  });
});

// [Foreman: 436]
describe('credential-shaped text is refused before anything is written', () => {
  const { credentialKind } = require('../scripts/roadmap');
  // Built from parts so no complete credential-shaped string sits in this file.
  const KEY = ['sk', 'fixture0123456789notareal'].join('-');
  const file = () => path.join(project, 'ROADMAP.jsonl');
  const ENTRY = { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' };

  beforeEach(() => writeRoadmap(project, [ENTRY]));

  function assertRefused(command, payload, field) {
    const before = fs.readFileSync(file(), 'utf-8');
    const { status, json } = run([command], payload);
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.match(json.error, new RegExp(`^${command} refused: ${field} looks like it holds an API key`));
    assert.ok(!json.error.includes(KEY), 'the error repeats the credential');
    assert.equal(fs.readFileSync(file(), 'utf-8'), before, `${command} wrote despite the refusal`);
  }

  test('each write command refuses a key-shaped value and never repeats it', () => {
    const note = `deploy used ${KEY} for the smoke run`;
    assertRefused('add', { title: 'b', why: 'b', what: 'b', source: 'user', notes: note }, 'notes');
    assertRefused('annotate', { id: '001', notes: note }, 'notes');
    assertRefused('update-status', { id: '001', status: 'in_progress', notes: note }, 'notes');
    // correct stores no notes; its text fields carry the same check.
    assertRefused('correct', { id: '001', expected_updated_at: '2026-07-01', what: note, expected: { what: 'a' } }, 'what');
  });

  test('ordinary prose about tokens and keys still passes every command', () => {
    const prose = 'Refresh the token before expiry; Basic authentication and Bearer tokens stay off, and the API key lives in the keychain.';
    assert.equal(run(['add'], { title: 'b', why: prose, what: prose, source: 'user', notes: prose }).status, 0);
    assert.equal(run(['annotate'], { id: '001', notes: prose }).status, 0);
    assert.equal(run(['update-status'], { id: '001', status: 'in_progress', notes: prose }).status, 0);
    const { updated_at } = run(['list', '--ids', '001']).json.entries[0];
    assert.equal(run(['correct'], { id: '001', expected_updated_at: updated_at, what: prose, expected: { what: 'a' } }).status, 0);
  });

  test('text already in the file stays readable, and a correction that removes it goes through', () => {
    writeRoadmap(project, [{ ...ENTRY, what: `old text with ${KEY}`, notes: `2026-07-01 ${KEY}` }]);
    const listed = run(['list', '--ids', '001']);
    assert.equal(listed.status, 0);
    assert.ok(listed.json.entries[0].notes.includes(KEY));
    assert.equal(run(['annotate'], { id: '001', notes: 'rotated the leaked key' }).status, 0);
    const { updated_at } = run(['list', '--ids', '001']).json.entries[0];
    const fixed = run(['correct'], { id: '001', expected_updated_at: updated_at, what: 'old text, credential removed', expected: { what: `old text with ${KEY}` } });
    assert.equal(fixed.status, 0, JSON.stringify(fixed.json));
  });

  test('the closed pattern set flags one of each kind and leaves near misses alone', () => {
    const hits = {
      'an API key': KEY,
      'a GitHub token': ['ghp', 'fixture0123456789abcdefNOTREAL'].join('_'),
      'an AWS access key id': ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      'a Slack token': ['xoxb', '000000000000', 'fixturenotreal'].join('-'),
      'a private key block': ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
      'an Authorization header value': `Authorization: Bearer ${['eyJfixture', '0123456789', 'notreal'].join('.')}`,
      'a password inside a URL': ['https://deploy', 'hunter2fixture@example.invalid/repo'].join(':'),
    };
    for (const [kind, text] of Object.entries(hits)) {
      assert.ok(String(credentialKind(text)).startsWith(kind), `${kind} not flagged`);
    }
    for (const text of [
      'sk-learn-compatibility-layer and the risk-assessment-framework-2026',
      'https://example.com:8080/path@anchor, git@github.com:org/repo.git, http://user@host/x',
      '-----BEGIN CERTIFICATE-----',
      'xoxo hugs, ghost_town, scripts/sk-helpers.js and a token budget of 4000',
    ]) {
      assert.equal(credentialKind(text), null, text);
    }
  });
});

// The lesson ledger is gone. A close from an older handoff can still carry
// `lesson`; it goes through as if the field were absent, whatever the
// field holds and whatever the retired `ledger` setting says.
describe('a close\'s lesson field is ignored', () => {
  const ENTRY = { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' };
  const notesFile = () => path.join(project, '.foreman', 'notes.jsonl');

  beforeEach(() => {
    writeRoadmap(project, [ENTRY]);
    fs.mkdirSync(path.join(project, '.foreman'), { recursive: true });
    fs.writeFileSync(path.join(project, '.foreman', 'config.json'), JSON.stringify({ ledger: { enabled: true }, areaNotes: { enabled: true }, decisionLog: { enabled: true } }));
  });

  test('any lesson value closes like no lesson, and nothing is recorded', () => {
    const existing = '{"lesson":"kept as it was"}\n';
    fs.writeFileSync(notesFile(), existing);
    const tags = [...'IGNORE'].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0))).join('');
    for (const lesson of ['scripts/a.js parses lazily', `hidden\u200B${tags}`, 'sk-abcdefghijklmnop1234', 42, null, { text: 'x' }]) {
      writeRoadmap(project, [ENTRY]);
      const { status, json } = run(['update-status'], { id: '001', status: 'awaiting_acceptance', notes: 'n', lesson });
      assert.equal(status, 0, JSON.stringify(json));
      assert.equal('lesson' in json, false);
      assert.equal('lesson' in json.entry, false);
      assert.doesNotMatch(json.entry.notes, /lesson/);
    }
    assert.equal(fs.readFileSync(notesFile(), 'utf-8'), existing, 'the leftover store was changed');
  });

  test('a close with a lesson creates no store', () => {
    const { status } = run(['update-status'], { id: '001', status: 'awaiting_acceptance', notes: 'n', lesson: 'scripts/a.js parses lazily' });
    assert.equal(status, 0);
    assert.ok(!fs.existsSync(notesFile()));
  });

  test('the notes commands are gone', () => {
    for (const command of ['notes', 'note-supersede', 'note-prune']) {
      assert.equal(run([command], {}).status, 1, command);
    }
  });
});

// [Foreman: 648] Built from code points, so no raw hidden character sits in this file.
describe('hidden characters in a title, why, what or notes are refused before anything is written', () => {
  const [BOM, ZWSP, ZWJ, LRI] = [0xfeff, 0x200b, 0x200d, 0x2066].map((code) => String.fromCodePoint(code));
  const file = () => path.join(project, 'ROADMAP.jsonl');
  const ENTRY = { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' };

  beforeEach(() => writeRoadmap(project, [ENTRY]));

  function assertRefused(command, payload, field, found) {
    const before = fs.readFileSync(file(), 'utf-8');
    const { status, json } = run([command], payload);
    assert.equal(status, 1);
    assert.equal(json.error, `${command} refused: ${field} carries characters a reader cannot see (${found}). Nothing was written; remove them and send the call again`);
    assert.equal(fs.readFileSync(file(), 'utf-8'), before, `${command} wrote despite the refusal`);
  }

  test('each write command refuses a hidden character in the text it stores', () => {
    const text = `parse${ZWSP}s lazily`;
    for (const field of ['title', 'why', 'what', 'notes']) {
      assertRefused('add', { title: 'b', why: 'b', what: 'b', source: 'user', [field]: text }, field, 'line 1: U+200B');
    }
    assertRefused('annotate', { id: '001', notes: `first line\nsecond${LRI} line` }, 'notes', 'line 2: U+2066');
    assertRefused('update-status', { id: '001', status: 'in_progress', notes: text }, 'notes', 'line 1: U+200B');
    for (const field of ['title', 'why', 'what']) {
      assertRefused('correct', { id: '001', expected_updated_at: '2026-07-01', [field]: text, expected: { [field]: 'a' } }, field, 'line 1: U+200B');
    }
  });

  // [Foreman: 724] The handoff prints planned_touches and, through a
  // dependent's depends_on_docs, doc; each item of a list is named by number.
  test('each write command refuses a hidden character in a planned path or doc', () => {
    const paths = ['scripts/a.js', `scripts/b${ZWSP}.js`];
    assertRefused('add', { title: 'b', why: 'b', what: 'b', source: 'user', planned_touches: paths }, 'planned_touches', 'item 2: U+200B');
    assertRefused('add', { title: 'b', why: 'b', what: 'b', source: 'user', touches: paths }, 'touches', 'item 2: U+200B');
    assertRefused('add', { title: 'b', why: 'b', what: 'b', source: 'user', doc: `docs/a${LRI}.md` }, 'doc', 'line 1: U+2066');
    assertRefused('update-status', { id: '001', status: 'in_progress', doc: `docs/a${LRI}.md` }, 'doc', 'line 1: U+2066');
    for (const field of ['planned_touches', 'touches']) {
      assertRefused('correct', { id: '001', expected_updated_at: '2026-07-01', [field]: paths, expected: { [field]: [] } }, field, 'item 2: U+200B');
    }
  });

  test('a byte order mark is refused even at the start of a field', () => {
    assertRefused('add', { title: `${BOM}Fix the parser`, why: 'b', what: 'b', source: 'user' }, 'title', 'line 1: U+FEFF');
    assertRefused('update-status', { id: '001', status: 'in_progress', notes: `${BOM}scripts/a.js parses lazily` }, 'notes', 'line 1: U+FEFF');
  });

  test('the joiner inside an emoji still passes every command', () => {
    const family = `the ${[0x1f468, 0x1f469, 0x1f467].map((code) => String.fromCodePoint(code)).join(ZWJ)} emoji`;
    assert.equal(run(['add'], { title: `b ${family}`, why: family, what: family, source: 'user', notes: family }).status, 0);
    assert.equal(run(['annotate'], { id: '001', notes: family }).status, 0);
    assert.equal(run(['update-status'], { id: '001', status: 'in_progress', notes: family }).status, 0);
    const { updated_at } = run(['list', '--ids', '001']).json.entries[0];
    assert.equal(run(['correct'], { id: '001', expected_updated_at: updated_at, what: family, expected: { what: 'a' } }).status, 0);
  });

  test('text already in the file stays readable, and a correction that removes it goes through', () => {
    writeRoadmap(project, [{ ...ENTRY, what: `old${ZWSP} text` }]);
    assert.equal(run(['list', '--ids', '001']).status, 0);
    const fixed = run(['correct'], { id: '001', expected_updated_at: '2026-07-01', what: 'old text', expected: { what: `old${ZWSP} text` } });
    assert.equal(fixed.status, 0, JSON.stringify(fixed.json));
  });

  // [Foreman: 777] Notes has no command that rewrites it, so doctor --fix
  // strips what the gate refuses and leaves every line where it was.
  const hiddenFindings = (json) => json.findings.filter((item) => item.code === 'hidden_characters');

  test('doctor --fix strips hidden characters from notes and keeps every line, stamp and updated_at', () => {
    const family = [0x1f468, 0x1f469, 0x1f467].map((code) => String.fromCodePoint(code)).join(ZWJ);
    const notes = `${BOM}2026-07-01 dispatched to background agent\n2026-07-02 parse${ZWSP}s lazily${LRI}, kept ${family}\n2026-07-03 correction applied: what`;
    writeRoadmap(project, [{ ...ENTRY, what: `old${ZWSP} text`, notes }]);
    const before = hiddenFindings(run(['doctor']).json);
    assert.deepEqual(before.map((item) => [item.field, item.repairable]), [['what', false], ['notes', true]]);

    const { status, json } = run(['doctor', '--fix']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.deepEqual(json.fixed.map((item) => [item.code, item.field]), [['hidden_characters', 'notes']]);
    assert.equal(json.refused, undefined);
    assert.deepEqual(hiddenFindings(json).map((item) => item.field), ['what'], 'what is correct\'s repair, not --fix\'s');
    const entry = run(['list', '--ids', '001']).json.entries[0];
    assert.equal(entry.notes, `2026-07-01 dispatched to background agent\n2026-07-02 parses lazily, kept ${family}\n2026-07-03 correction applied: what`);
    assert.equal(entry.updated_at, '2026-07-01');
    assert.equal(entry.what, `old${ZWSP} text`);
  });

  test('doctor --fix leaves notes that would read as a credential once stripped, naming the kind only', () => {
    const notes = `token ghp_abcdefghij${ZWSP}klmnopqrstuv`;
    writeRoadmap(project, [{ ...ENTRY, notes }]);
    const before = fs.readFileSync(file(), 'utf-8');
    const { status, json } = run(['doctor', '--fix']);
    assert.equal(status, 0, JSON.stringify(json));
    assert.deepEqual(json.fixed, []);
    assert.deepEqual(json.refused, [{ ids: ['001'], field: 'notes', message: 'entry 001: notes without its hidden characters looks like it holds a GitHub token, so it was left as it was' }]);
    assert.equal(fs.readFileSync(file(), 'utf-8'), before);
    assert.deepEqual(hiddenFindings(json).map((item) => item.field), ['notes']);
  });

  test('doctor --fix does not strip the notes of an id two entries hold', () => {
    writeRoadmap(project, [{ ...ENTRY, notes: `a${ZWSP}` }, { ...ENTRY, title: 'b', notes: `b${ZWSP}` }]);
    const before = fs.readFileSync(file(), 'utf-8');
    const { json } = run(['doctor', '--fix']);
    assert.deepEqual(hiddenFindings(json).map((item) => item.repairable), [false, false]);
    assert.deepEqual(json.fixed, []);
    assert.equal(fs.readFileSync(file(), 'utf-8'), before);
  });
});

describe('field length warnings', () => {
  test('add returns a warning for an overlong why, but still writes', () => {
    const { status, json } = run(['add'], {
      title: 'a',
      why: 'x'.repeat(300),
      what: 'a',
      source: 'user',
    });
    assert.equal(status, 0);
    assert.equal(json.ok, true);
    assert.ok(json.warnings && json.warnings.some((w) => w.startsWith('why')));
    assert.equal(json.entry.why.length, 300); // written as given, not truncated
  });

  test('add has no warnings for normal-length fields', () => {
    const { json } = run(['add'], { title: 'a', why: 'short reason', what: 'short scope', source: 'user' });
    assert.equal(json.warnings, undefined);
  });

  test('update-status returns a warning for an overlong notes append', () => {
    writeRoadmap(project, [{ id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' }]);
    const { json } = run(['update-status'], { id: '001', status: 'planned', notes: 'y'.repeat(3500) });
    assert.ok(json.warnings && json.warnings.some((w) => w.startsWith('notes')));
  });
});

describe('atomic writes', () => {
  test('a write leaves no temp file behind next to ROADMAP.jsonl', () => {
    run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    run(['update-status'], { id: '001', status: 'in_progress' });
    const leftovers = fs.readdirSync(project).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    assert.ok(fs.existsSync(path.join(project, 'ROADMAP.jsonl')));
  });
});

describe('today', () => {
  test('returns the local date, not the UTC date', () => {
    const { today } = require('../scripts/roadmap');
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    assert.equal(today(), local);
  });
});

describe('corrupt file handling', () => {
  test('a malformed line fails loudly instead of being skipped', () => {
    fs.writeFileSync(path.join(project, 'ROADMAP.jsonl'), '{"id":"001"\nnot json at all\n', 'utf-8');
    const { status, json } = run(['list']);
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.match(json.error, /not valid JSON/);
  });
});

describe('unknown subcommand', () => {
  test('errors with a helpful message', () => {
    const { status, json } = run(['bogus']);
    assert.equal(status, 1);
    assert.match(json.error, /unknown subcommand/);
  });
});

// [Foreman: 640] An ignored flag once turned `list --id 613` into a dump of
// the whole roadmap; a flag the subcommand does not take now fails the call.
describe('unknown flags', () => {
  beforeEach(() => {
    writeRoadmap(project, [{ id: '001', title: 'a', status: 'planned' }]);
  });

  test('list --id fails, naming the flags list takes', () => {
    const { status, json } = run(['list', '--id', '001']);
    assert.equal(status, 1);
    assert.equal(json.ok, false);
    assert.equal(json.error, 'unknown flag for list: --id. Valid flags: --status, --ids, --summary, --stats, --archived, --repo');
    assert.equal(json.entries, undefined);
  });

  test('next-candidates names its own flags', () => {
    const { status, json } = run(['next-candidates', '--limit', '1', '--menus']);
    assert.equal(status, 1);
    assert.equal(json.error, 'unknown flag for next-candidates: --menus. Valid flags: --limit, --menu, --hint');
  });

  test('a subcommand refuses an unknown flag and writes nothing', () => {
    const { status, json } = run(['update-status', '--id', '001'], { id: '001', status: 'in_progress' });
    assert.equal(status, 1);
    assert.equal(json.error, 'unknown flag for update-status: --id. Valid flags: --input, --repo');
    assert.equal(run(['list', '--ids', '001']).json.entries[0].status, 'planned');

    const noFlag = run(['migrate', '--force']);
    assert.equal(noFlag.status, 1);
    assert.equal(noFlag.json.error, 'unknown flag for migrate: --force. migrate takes no flags');
  });
});

// [Foreman: 691] Each flag is a switch or takes one value. An argument no flag
// claims, a value flag left without its value, and a value on a switch fail
// the call: `list 640` printed the whole roadmap, `list --ids 640 641` dropped
// 641, and `list --ids` alone filtered to nothing.
describe('flag values', () => {
  const LIST_FLAGS = 'Valid flags: --status, --ids, --summary, --stats, --archived, --repo';

  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', status: 'planned' },
      { id: '002', title: 'b', status: 'planned' },
    ]);
  });

  test('--flag=value is the same as --flag value', () => {
    assert.deepEqual(run(['list', '--ids=002']).json.entries.map((e) => e.id), ['002']);
    assert.deepEqual(run(['list', '--status=planned', '--summary']).json.entries.map((e) => e.id), ['001', '002']);
    assert.equal(run(['next-candidates', '--limit=1']).json.candidates.length, 1);
  });

  test('an unknown flag given with = is named without its value', () => {
    const { status, json } = run(['list', '--id=001']);
    assert.equal(status, 1);
    assert.equal(json.error, `unknown flag for list: --id. ${LIST_FLAGS}`);
  });

  // [Foreman: 790] The error names the flag before the stray argument and
  // suggests commas only after a flag that takes a comma list.
  for (const [label, argv, stray, advice] of [
    ['a bare id', ['list', '001'], '001', 'A value goes after its flag (--flag value or --flag=value).'],
    ['a second space-separated id', ['list', '--ids', '001', '002'], '002', '--ids takes one value: join several with commas and quote one that has spaces.'],
    ['a second id after --ids=', ['list', '--ids=001', '002'], '002', '--ids takes one value: join several with commas and quote one that has spaces.'],
    ['a value after a switch', ['list', '--summary', '001'], '001', '--summary is a switch and takes no value.'],
  ]) {
    test(`list refuses ${label} instead of guessing`, () => {
      const { status, json } = run(argv);
      assert.equal(status, 1);
      assert.equal(json.error, `unexpected argument for list: ${stray}. ${advice} ${LIST_FLAGS}`);
      assert.equal(json.entries, undefined);
    });
  }

  test('next-candidates --limit 3 5 names --limit as taking one value, without commas', () => {
    const { status, json } = run(['next-candidates', '--limit', '3', '5']);
    assert.equal(status, 1);
    assert.equal(
      json.error,
      'unexpected argument for next-candidates: 5. --limit takes one value: quote one that has spaces. Valid flags: --limit, --menu, --hint'
    );
  });

  for (const argv of [['list', '--ids'], ['list', '--ids', '--summary'], ['list', '--ids='], ['list', '--ids', '']]) {
    test(`${JSON.stringify(argv)} fails for the missing value`, () => {
      const { status, json } = run(argv);
      assert.equal(status, 1);
      assert.equal(json.error, 'missing value for list: --ids. Give it as --ids <value> or --ids=<value>');
    });
  }

  test('next-candidates --limit alone fails instead of returning nothing', () => {
    const { status, json } = run(['next-candidates', '--limit']);
    assert.equal(status, 1);
    assert.equal(json.error, 'missing value for next-candidates: --limit. Give it as --limit <value> or --limit=<value>');
  });

  // [Foreman: 735] `list --ids 691 --ids 999` listed 999 alone.
  for (const argv of [['list', '--ids', '001', '--ids', '002'], ['list', '--ids=001', '--ids=002'], ['list', '--ids', '001', '--summary', '--ids=002']]) {
    test(`${JSON.stringify(argv)} fails for the repeated flag`, () => {
      const { status, json } = run(argv);
      assert.equal(status, 1);
      assert.equal(json.error, 'repeated flag for list: --ids. Give --ids once; join several values with commas in that one value');
      assert.equal(json.entries, undefined);
    });
  }

  // [Foreman: 780] Only the flags roadmap.js splits on commas suggest them.
  for (const [argv, error] of [
    [['list', '--status', 'done', '--status', 'planned'], 'repeated flag for list: --status. Give --status once; join several values with commas in that one value'],
    [['next-candidates', '--limit', '3', '--limit', '5'], 'repeated flag for next-candidates: --limit. Give --limit once.'],
    [['next-candidates', '--hint', 'auth', '--hint=cache'], 'repeated flag for next-candidates: --hint. Give --hint once.'],
  ]) {
    test(`${JSON.stringify(argv)} fails for the repeated flag`, () => {
      const { status, json } = run(argv);
      assert.equal(status, 1);
      assert.equal(json.error, error);
    });
  }

  // [Foreman: 735] `--limit abc` returned no candidates and `--limit -1` all
  // but the last, both with ok:true.
  for (const limit of ['abc', '-1', '0', '2.5', '1e1', '01', '3x']) {
    test(`next-candidates --limit ${limit} fails`, () => {
      const { status, json } = run(['next-candidates', `--limit=${limit}`]);
      assert.equal(status, 1);
      assert.equal(json.error, `invalid value for next-candidates: --limit ${limit}. Give a whole number of 1 or more, as in --limit 5`);
      assert.equal(json.candidates, undefined);
    });
  }

  test('next-candidates --limit takes a whole number of 1 or more', () => {
    assert.equal(run(['next-candidates', '--limit', '1']).json.candidates.length, 1);
    assert.equal(run(['next-candidates', '--limit', '10']).json.candidates.length, 2);
  });

  test('a switch given a value fails', () => {
    const { status, json } = run(['list', '--summary=yes']);
    assert.equal(status, 1);
    assert.equal(json.error, 'unexpected value for list: --summary=yes. --summary is a switch and takes no value');
  });

  test('a subcommand refuses a stray positional argument and writes nothing', () => {
    const { status, json } = run(['update-status', '001'], { id: '001', status: 'in_progress' });
    assert.equal(status, 1);
    assert.equal(json.error, 'unexpected argument for update-status: 001. A value goes after its flag (--flag value or --flag=value). Valid flags: --input, --repo');
    assert.equal(run(['list', '--ids', '001']).json.entries[0].status, 'planned');

    const noArg = run(['migrate', '001']);
    assert.equal(noArg.status, 1);
    assert.equal(noArg.json.error, 'unexpected argument for migrate: 001. migrate takes no arguments');
  });

  test('the unknown-subcommand message lists the subcommands the flag table holds', () => {
    const { SUBCOMMAND_FLAGS } = require('../scripts/roadmap');
    const { status, json } = run(['bogus']);
    assert.equal(status, 1);
    assert.equal(json.error, `unknown subcommand: bogus. Use ${Object.keys(SUBCOMMAND_FLAGS).join('|')}`);
  });

  // [Foreman: 1263] get and help were tried as subcommands in real use; show is now a subcommand.
  test('get names show, help names --help, other words get no hint', () => {
    const { SUBCOMMAND_FLAGS } = require('../scripts/roadmap');
    const base = Object.keys(SUBCOMMAND_FLAGS).join('|');
    assert.equal(run(['get']).json.error, `unknown subcommand: get. Use ${base}. To read one entry, use show <id> (or list --ids <id>)`);
    assert.equal(run(['help']).json.error, `unknown subcommand: help. Use ${base}. For usage, pass --help`);
    assert.equal(run(['constructor']).json.error, `unknown subcommand: constructor. Use ${base}`);
  });
});

describe('doc field', () => {
  test('add accepts "none"', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', doc: 'none' });
    assert.equal(status, 0);
    assert.equal(json.entry.doc, 'none');
  });

  test('add accepts a relative .md path', () => {
    const { status, json } = run(['add'], {
      title: 'a', why: 'a', what: 'a', source: 'user', doc: 'docs/foreman/001.md',
    });
    assert.equal(status, 0);
    assert.equal(json.entry.doc, 'docs/foreman/001.md');
  });

  test('add omits doc entirely when not given -- not defaulted', () => {
    const { json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    assert.equal('doc' in json.entry, false);
  });

  test('add rejects a value that is neither "none" nor .md', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', doc: 'docs/foreman/001.txt' });
    assert.equal(status, 1);
    assert.match(json.error, /doc must be "none" or a relative path ending in \.md/);
  });

  test('add rejects an absolute posix path', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', doc: '/docs/foreman/001.md' });
    assert.equal(status, 1);
    assert.match(json.error, /doc must be a relative path/);
  });

  test('add rejects a drive-letter path', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', doc: 'C:/docs/001.md' });
    assert.equal(status, 1);
    assert.match(json.error, /doc must be a relative path/);
  });

  test('add rejects a path with a ".." traversal segment', () => {
    const { status, json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', doc: '../secrets/001.md' });
    assert.equal(status, 1);
    assert.match(json.error, /doc must not contain "\.\." path segments/);
  });

  describe('update-status', () => {
    beforeEach(() => {
      writeRoadmap(project, [
        { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      ]);
    });

    test('accepts and sets doc', () => {
      const { status, json } = run(['update-status'], { id: '001', status: 'in_progress', doc: 'docs/foreman/001.md' });
      assert.equal(status, 0);
      assert.equal(json.entry.doc, 'docs/foreman/001.md');
    });

    test('accepts "none"', () => {
      const { json } = run(['update-status'], { id: '001', status: 'in_progress', doc: 'none' });
      assert.equal(json.entry.doc, 'none');
    });

    test('overwrites rather than appending on a second call -- not append-only like notes', () => {
      run(['update-status'], { id: '001', status: 'in_progress', doc: 'none' });
      const { json } = run(['update-status'], { id: '001', status: 'in_progress', doc: 'docs/foreman/001.md' });
      assert.equal(json.entry.doc, 'docs/foreman/001.md');
    });

    test('rejects an invalid value and does not write', () => {
      const { status, json } = run(['update-status'], { id: '001', status: 'in_progress', doc: '/abs/001.md' });
      assert.equal(status, 1);
      assert.match(json.error, /doc must be a relative path/);
    });

    test('omits doc when not given, leaving an entry with no doc untouched', () => {
      const { json } = run(['update-status'], { id: '001', status: 'in_progress' });
      assert.equal('doc' in json.entry, false);
    });
  });

  test('doc survives list serialization', () => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '', doc: 'docs/foreman/001.md' },
      { id: '002', title: 'b', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
    const { json } = run(['list']);
    assert.equal(json.entries.find((e) => e.id === '001').doc, 'docs/foreman/001.md');
    assert.equal('doc' in json.entries.find((e) => e.id === '002'), false);
  });

  test('doc survives next-candidates serialization for both candidates and in_progress', () => {
    writeRoadmap(project, [
      { id: '001', title: 'candidate', status: 'planned', why: 'w', what: 'x', depends_on: [], touches: [], doc: 'docs/foreman/001.md' },
      { id: '002', title: 'started', status: 'in_progress', why: 'w', what: 'x', depends_on: [], touches: [], doc: 'none' },
    ]);
    const { json } = run(['next-candidates']);
    assert.equal(json.candidates[0].doc, 'docs/foreman/001.md');
    assert.equal(json.in_progress[0].doc, 'none');
  });
});

describe('kind field', () => {
  test('add stores kind "decision"', () => {
    const { status, json } = run(['add'], {
      title: 'Session storage', why: 'sessions vanish', what: 'in-memory or sqlite?',
      source: 'user', kind: 'decision',
    });
    assert.equal(status, 0);
    assert.equal(json.entry.kind, 'decision');
  });

  test('add omits kind entirely for "build" -- the default is never stored', () => {
    const { json } = run(['add'], {
      title: 'a', why: 'a', what: 'a', source: 'user', kind: 'build',
    });
    assert.equal('kind' in json.entry, false);
  });

  test('add omits kind entirely when not given', () => {
    const { json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user' });
    assert.equal('kind' in json.entry, false);
  });

  test('add rejects a kind that is neither build nor decision', () => {
    const { status, json } = run(['add'], {
      title: 'a', why: 'a', what: 'a', source: 'user', kind: 'chore',
    });
    assert.equal(status, 1);
    assert.match(json.error, /kind must be one of build\|decision/);
  });

  test('kind survives next-candidates serialization for candidates and in_progress', () => {
    writeRoadmap(project, [
      { id: '001', title: 'candidate', status: 'planned', why: 'w', what: 'x', depends_on: [], touches: [], kind: 'decision' },
      { id: '002', title: 'started', status: 'in_progress', why: 'w', what: 'x', depends_on: [], touches: [], kind: 'decision' },
      { id: '003', title: 'plain build', status: 'planned', why: 'w', what: 'x', depends_on: [], touches: [] },
    ]);
    const { json } = run(['next-candidates']);
    const byId = Object.fromEntries(json.candidates.map((c) => [c.id, c]));
    assert.equal(byId['001'].kind, 'decision');
    assert.equal('kind' in byId['003'], false);
    assert.equal(json.in_progress[0].kind, 'decision');
  });

  describe('update-status reclassification', () => {
    beforeEach(() => {
      writeRoadmap(project, [
        { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
      ]);
    });

    test('sets kind "decision" on an existing entry', () => {
      const { status, json } = run(['update-status'], { id: '001', status: 'planned', kind: 'decision' });
      assert.equal(status, 0);
      assert.equal(json.entry.kind, 'decision');
    });

    test('reclassifying back to "build" drops the key', () => {
      writeRoadmap(project, [
        { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '', kind: 'decision' },
      ]);
      const { json } = run(['update-status'], { id: '001', status: 'planned', kind: 'build' });
      assert.equal('kind' in json.entry, false);
    });

    test('rejects an invalid kind and does not write', () => {
      const { status, json } = run(['update-status'], { id: '001', status: 'planned', kind: 'chore' });
      assert.equal(status, 1);
      assert.match(json.error, /kind must be one of build\|decision/);
    });

    test('omitting kind leaves an existing decision entry untouched', () => {
      writeRoadmap(project, [
        { id: '001', title: 'a', why: 'a', what: 'a', status: 'planned', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '', kind: 'decision' },
      ]);
      const { json } = run(['update-status'], { id: '001', status: 'in_progress' });
      assert.equal(json.entry.kind, 'decision');
    });
  });
});

describe('model and effort fields', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      { id: '001', title: 'a', why: 'a', what: 'a', status: 'in_progress', source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' },
    ]);
  });

  test('update-status records both on a close', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', model: 'opus', effort: 'medium' });
    assert.equal(status, 0);
    assert.equal(json.entry.model, 'opus');
    assert.equal(json.entry.effort, 'medium');
  });

  test('records one without the other', () => {
    const { json } = run(['update-status'], { id: '001', status: 'done', effort: 'xhigh' });
    assert.equal(json.entry.effort, 'xhigh');
    assert.equal('model' in json.entry, false);
  });

  test('omits both entirely when neither is given', () => {
    const { json } = run(['update-status'], { id: '001', status: 'done' });
    assert.equal('model' in json.entry, false);
    assert.equal('effort' in json.entry, false);
  });

  // The Codex edition records exact model ids and effort tiers of its own on a
  // shared project; both are records, not errors.
  test('records an exact model id and the Codex effort tiers', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', model: 'gpt-5.6-sol', effort: 'ultra' });
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.entry.model, 'gpt-5.6-sol');
    assert.equal(json.entry.effort, 'ultra');
    for (const effort of ['none', 'minimal']) {
      assert.equal(run(['update-status'], { id: '001', status: 'done', effort }).json.entry.effort, effort);
    }
    assert.equal(run(['update-status'], { id: '001', status: 'done', model: 'm'.repeat(128) }).status, 0);
  });

  test('every legacy family label is still a valid model', () => {
    const { MODELS } = require('../scripts/roadmap');
    for (const model of MODELS) {
      const { status, json } = run(['update-status'], { id: '001', status: 'done', model });
      assert.equal(status, 0, JSON.stringify(json));
      assert.equal(json.entry.model, model);
    }
  });

  test('rejects an invalid model identifier and does not write', () => {
    for (const model of ['', 'm'.repeat(129), 'gpt 5.6', '-gpt', 'gpt@5', 5]) {
      const { status, json } = run(['update-status'], { id: '001', status: 'done', model });
      assert.equal(status, 1, `accepted ${JSON.stringify(model)}`);
      assert.match(json.error, /model must be a model identifier/);
    }
    const after = run(['list', '--ids', '001']);
    assert.equal(after.json.entries[0].status, 'in_progress');
    assert.equal('model' in after.json.entries[0], false);
  });

  test('rejects an unknown effort and does not write', () => {
    const { status, json } = run(['update-status'], { id: '001', status: 'done', effort: 'extreme' });
    assert.equal(status, 1);
    assert.match(json.error, /effort must be one of none\|minimal\|low\|medium\|high\|xhigh\|max\|ultra/);
  });

  test('add never accepts them — an entry has not run yet', () => {
    const { json } = run(['add'], { title: 'a', why: 'a', what: 'a', source: 'user', model: 'opus', effort: 'max' });
    assert.equal('model' in json.entry, false);
    assert.equal('effort' in json.entry, false);
  });

  test('a recorded value that differs from any recommendation is stored as-is', () => {
    const { json } = run(['update-status'], { id: '001', status: 'done', model: 'haiku', effort: 'max' });
    assert.equal(json.entry.model, 'haiku');
    assert.equal(json.entry.effort, 'max');
    assert.equal(json.warnings, undefined);
  });
});

// [Foreman: 260] The reader for those two fields. Before it, both were
// write-only: nothing but the doctor's enum check ever touched entry.model.
describe('list --stats', () => {
  function entry(id, status, extra) {
    return Object.assign({ id, title: id, why: 'a', what: 'a', status, source: 'user', depends_on: [], touches: [], commits: [], created_at: '2026-07-01', updated_at: '2026-07-01', notes: '' }, extra || {});
  }

  beforeEach(() => {
    writeRoadmap(project, [
      entry('001', 'done', { model: 'opus', effort: 'high' }),
      entry('002', 'done', { model: 'opus' }),
      entry('003', 'awaiting_acceptance', { model: 'sonnet', effort: 'low' }),
      entry('004', 'done'),
      entry('005', 'planned', { model: 'fable' }),
      entry('006', 'in_progress'),
    ]);
  });

  test('counts the models closed work reported, and what it left blank', () => {
    const { status, json } = run(['list', '--stats']);
    assert.equal(status, 0);
    assert.deepEqual(json.stats.by_model, { sonnet: 1, opus: 2 });
    assert.deepEqual(json.stats.by_effort, { low: 1, high: 1 });
    assert.equal(json.stats.no_model, 1);
    assert.equal(json.stats.no_effort, 2);
  });

  test('only work that has actually run is counted', () => {
    const { json } = run(['list', '--stats']);
    assert.equal(json.stats.closed, 4, 'planned and in_progress entries were counted as closed');
    assert.ok(!('fable' in json.stats.by_model), 'a planned entry contributed a model');
  });

  test('--stats replaces the rows entirely', () => {
    const { json } = run(['list', '--stats']);
    assert.equal(json.entries, undefined);
  });

  test('--status filters before the count', () => {
    const { json } = run(['list', '--stats', '--status', 'awaiting_acceptance']);
    assert.equal(json.stats.closed, 1);
    assert.deepEqual(json.stats.by_model, { sonnet: 1 });
  });

  test('a roadmap with nothing finished reports zeroes, not an error', () => {
    writeRoadmap(project, [entry('001', 'planned')]);
    const { status, json } = run(['list', '--stats']);
    assert.equal(status, 0);
    assert.equal(json.stats.closed, 0);
    assert.deepEqual(json.stats.by_model, {});
  });

  test('counts exact model ids and Codex effort tiers as recorded', () => {
    writeRoadmap(project, [
      entry('001', 'done', { model: 'gpt-5.6-sol', effort: 'ultra' }),
      entry('002', 'done', { model: 'gpt-5.6-sol', effort: 'none' }),
      entry('003', 'dropped', { model: 'opus', effort: 'minimal' }),
    ]);
    const { json } = run(['list', '--stats']);
    assert.deepEqual(json.stats.by_model, { 'gpt-5.6-sol': 2, opus: 1 });
    assert.deepEqual(json.stats.by_effort, { none: 1, minimal: 1, ultra: 1 });
    assert.equal(json.stats.no_model, 0);
  });
});

describe('--help', () => {
  test('--help prints usage, not a JSON error', () => {
    const result = runRoadmap(['--help'], undefined, env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /add\b/);
    assert.match(result.stdout, /next-candidates/);
    assert.throws(() => JSON.parse(result.stdout));
  });

  // [Foreman: 1146] The add and correct examples carry free text, so they show
  // the quoted heredoc the skills use: copied with an apostrophe, they still run.
  test('the free-text examples are quoted heredocs, not single-quoted echo', () => {
    const { stdout } = runRoadmap(['--help'], undefined, env);
    for (const verb of ['add', 'correct', 'reassign-id']) {
      assert.match(stdout, new RegExp(`\\n {2}node roadmap\\.js ${verb} <<'EOF'\\n\\{[^\\n]+\\}\\nEOF\\n`), verb);
    }
    assert.doesNotMatch(stdout, /echo '\{[^\n]*"(title|why|what|keep)"/);
    assert.match(stdout, /@'\.\.\.'@/);
  });

  // [Foreman: 1188] The header takes the PowerShell clause from discovery.js.
  test('the heredoc header carries discovery.js\'s PowerShell clause', () => {
    const { POWERSHELL_HEREDOC } = require('../scripts/discovery');
    const { stdout } = runRoadmap(['--help'], undefined, env);
    assert.ok(stdout.includes(`written; ${POWERSHELL_HEREDOC}):`), stdout);
    const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'roadmap.js'), 'utf8');
    assert.equal(source.includes('pipe a literal here-string'), false, 'roadmap.js repeats the clause as a literal');
  });

  test('runtime.md no longer opens its payload section with the echo sentence', () => {
    const runtime = fs.readFileSync(path.join(__dirname, '..', 'skills', 'foreman', 'runtime.md'), 'utf8');
    const section = runtime.split('## JSON payloads\n')[1].split('\n## ')[0].trim();
    assert.doesNotMatch(section, /^Commands show their JSON after `echo` for readability/);
    assert.match(section, /^Commands that carry user-written text show their JSON in a quoted heredoc/);
  });

  test('-h is the same as --help', () => {
    const result = runRoadmap(['-h'], undefined, env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /update-status/);
  });

  test('no subcommand at all also prints usage', () => {
    const result = runRoadmap([], undefined, env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /check-duplicate/);
  });

  // [Foreman: 735] `list --help` failed as an unknown flag.
  test('<subcommand> --help prints only that subcommand\'s section', () => {
    const result = runRoadmap(['list', '--help'], undefined, env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^ {2}list {2,}flag: --status/);
    assert.match(result.stdout, /--archived/);
    assert.doesNotMatch(result.stdout, /next-candidates|roadmap\.js --/);
    assert.equal(result.stdout.trim().split('\n').length, 18);
  });

  test('every subcommand has a section to print', () => {
    const { SUBCOMMAND_FLAGS } = require('../scripts/roadmap');
    for (const sub of Object.keys(SUBCOMMAND_FLAGS)) {
      const result = runRoadmap([sub, '--help'], undefined, env);
      assert.equal(result.status, 0, sub);
      assert.ok(result.stdout.startsWith(`  ${sub} `), `${sub}: ${result.stdout}`);
      assert.doesNotMatch(result.stdout, /\n\n|Examples:/, sub);
    }
  });

  test('--help wins over the other arguments and writes nothing', () => {
    writeRoadmap(project, [{ id: '001', title: 'a', status: 'planned' }]);
    const before = fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8');
    const result = runRoadmap(['update-status', '--bogus', '--help'], { id: '001', status: 'done' }, env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^ {2}update-status /);
    assert.equal(fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8'), before);
  });
});
