'use strict';

// [Foreman: 1386] Tests for --input <file> on roadmap.js mutations, atomic
// transactional `batch`, native `pick-batch` (--max, --shared, --wave, --skip),
// and craft-handoff.js --out-prompt <file> --summary-only --input <file>.

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  makeTmpProject,
  writeRoadmap,
  writeConfig,
  runRoadmap,
  runNodeScript,
  SCRIPTS_DIR,
} = require('./helpers');

const CRAFT = path.join(SCRIPTS_DIR, 'craft-handoff.js');

let project;
let env;

function run(argv, stdin) {
  const res = runRoadmap(argv, stdin, env);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json: JSON.parse(res.stdout) };
}

function writeJson(name, obj, bom = false) {
  const p = path.join(project, 'tmp', name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, (bom ? '\uFEFF' : '') + JSON.stringify(obj), 'utf-8');
  return p;
}

function entry(overrides) {
  return {
    id: '001',
    title: 'Sample task',
    why: 'Needed for test.',
    what: 'Do the thing.',
    status: 'planned',
    source: 'user',
    depends_on: [],
    planned_touches: ['src/app.js'],
    observed_touches: [],
    commits: [],
    created_at: '2026-06-01',
    updated_at: '2026-06-01',
    notes: '',
    ...overrides,
  };
}

beforeEach(() => {
  project = makeTmpProject();
  env = { FOREMAN_PROJECT_DIR: project };
});

describe('roadmap.js --input <file>', () => {
  test('reads UTF-8 JSON (with or without BOM) across mutations without stdin', () => {
    writeRoadmap(project, []);
    const addFile = writeJson('add.json', {
      title: 'Add via file',
      why: 'Avoid shell heredoc quoting.',
      what: 'Create entry from --input file.',
      source: 'user',
      planned_touches: ['src/a.js'],
    }, true);
    const added = run(['add', '--input', addFile], null);
    assert.equal(added.status, 0);
    assert.equal(added.json.entry.id, '001');

    const statusFile = writeJson('status.json', { id: '001', status: 'in_progress', notes: 'started' });
    const updated = run(['update-status', '--input', statusFile], null);
    assert.equal(updated.status, 0);
    assert.equal(updated.json.entry.status, 'in_progress');

    const noteFile = writeJson('note.json', { id: '001', notes: 'progress note' });
    const annotated = run(['annotate', '--input', noteFile], null);
    assert.equal(annotated.status, 0);
    assert.match(annotated.json.entry.notes, /progress note/);

    const dupFile = writeJson('dup.json', { title: 'Add via file', why: 'Avoid shell heredoc quoting.' });
    const dup = run(['check-duplicate', '--input', dupFile], null);
    assert.equal(dup.status, 0);
    assert.equal(dup.json.duplicate, true);
  });

  test('fails cleanly on missing or invalid --input file', () => {
    writeRoadmap(project, []);
    const missing = run(['add', '--input', path.join(project, 'nope.json')], null);
    assert.equal(missing.status, 1);
    assert.match(missing.json.error, /could not read --input/);

    const badPath = path.join(project, 'tmp', 'bad.json');
    fs.mkdirSync(path.dirname(badPath), { recursive: true });
    fs.writeFileSync(badPath, '{not json', 'utf-8');
    const invalid = run(['add', '--input', badPath], null);
    assert.equal(invalid.status, 1);
    assert.match(invalid.json.error, /invalid JSON in --input/);
  });
});

describe('roadmap.js batch (transactional)', () => {
  test('executes chained add, update-deps, update-status, annotate, correct, and archive under one lock', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'Old done', status: 'done', notes: 'completed' }),
      entry({ id: '002', title: 'Existing task', updated_at: '2026-06-01', planned_touches: ['src/b.js'] }),
    ]);
    const batchFile = writeJson('batch.json', {
      operations: [
        { op: 'add', title: 'Third task', why: 'W3', what: 'Do 3', source: 'user', planned_touches: ['src/c.js'] },
        { op: 'update-deps', id: '003', add_depends_on: ['002'] },
        { op: 'update-status', id: '002', status: 'in_progress' },
        { op: 'annotate', id: '002', notes: 'picked in batch' },
        {
          op: 'correct',
          id: '003',
          expected_updated_at: run(['show', '002']).json.entry.updated_at ? new Date().toISOString().slice(0, 10) : '2026-12-05',
          expected: { priority: null },
          priority: 'high',
        },
        { op: 'archive', ids: ['001'] },
      ],
    });
    // Use local today() for expected_updated_at of newly added 003
    const { today } = require(path.join(SCRIPTS_DIR, 'roadmap.js'));
    const parsed = JSON.parse(fs.readFileSync(batchFile, 'utf-8'));
    parsed.operations[4].expected_updated_at = today();
    fs.writeFileSync(batchFile, JSON.stringify(parsed), 'utf-8');

    const res = run(['batch', '--input', batchFile], null);
    assert.equal(res.status, 0, res.stdout);
    assert.equal(res.json.count, 6);
    assert.equal(res.json.results[0].entry.id, '003');
    assert.deepEqual(res.json.results[1].entry.depends_on, ['002']);
    assert.equal(res.json.results[4].entry.priority, 'high');
    assert.deepEqual(res.json.results[5].archived, ['001']);

    assert.deepEqual(run(['list', '--summary']).json.entries.map((e) => e.id), ['002', '003']);
    assert.deepEqual(run(['list', '--archived', '--summary']).json.entries.map((e) => e.id), ['001']);
  });

  test('rolls back completely (writes 0 bytes) when a later operation fails', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'Task 1', status: 'planned' }),
    ]);
    const roadmapPath = path.join(project, 'ROADMAP.jsonl');
    const before = fs.readFileSync(roadmapPath, 'utf-8');

    const res = run(['batch'], [
      { op: 'add', title: 'Should not persist', why: 'w', what: 'x', source: 'user' },
      { op: 'update-status', id: '001', status: 'in_progress' },
      { op: 'update-status', id: '999', status: 'done' },
    ]);
    assert.equal(res.status, 1);
    assert.match(res.json.error, /batch\[2\] \(update-status\): no entry with id 999/);
    assert.equal(fs.readFileSync(roadmapPath, 'utf-8'), before, 'ROADMAP.jsonl must remain untouched');
  });

  test('refuses staged:true and credentials inside batch before touching disk', () => {
    writeRoadmap(project, [entry({ id: '001' })]);
    const before = fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8');

    const staged = run(['batch'], { operations: [{ op: 'update-status', id: '001', status: 'done', staged: true }] });
    assert.equal(staged.status, 1);
    assert.match(staged.json.error, /staged:true is not supported inside batch/);

    const secret = run(['batch'], { operations: [{ op: 'annotate', id: '001', notes: 'token ghp_1234567890abcdefghij1234' }] });
    assert.equal(secret.status, 1);
    assert.match(secret.json.error, /GitHub token/);
    assert.equal(fs.readFileSync(path.join(project, 'ROADMAP.jsonl'), 'utf-8'), before);
  });
});

describe('roadmap.js pick-batch', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'In flight', status: 'in_progress', planned_touches: ['src/busy.js', 'CHANGELOG.md'] }),
      entry({ id: '002', title: 'Clean A', priority: 'high', wave: 'wave-1', planned_touches: ['src/a.js', 'CHANGELOG.md'] }),
      entry({ id: '003', title: 'Overlaps A', priority: 'high', wave: 'wave-1', planned_touches: ['src/a.js'] }),
      entry({ id: '004', title: 'Overlaps busy', wave: 'wave-1', planned_touches: ['src/busy.js'] }),
      entry({ id: '005', title: 'Clean B', wave: 'wave-1', planned_touches: ['src/b.js', 'CHANGELOG.md'] }),
      entry({ id: '006', title: 'No touches', wave: 'wave-1', planned_touches: [] }),
      entry({ id: '007', title: 'Wave 2 clean', wave: 'wave-2', planned_touches: ['src/c.js'] }),
    ]);
  });

  test('picks disjoint candidates respecting --max, --shared, --wave, and --skip', () => {
    // Without --shared, 002 and 005 both collide with in-progress 001 on CHANGELOG.md
    const withoutShared = run(['pick-batch', '--max', '3', '--wave', 'wave-1']);
    assert.equal(withoutShared.status, 0);
    assert.deepEqual(withoutShared.json.picked.map((p) => p.id), ['003']);
    assert.equal(withoutShared.json.skipped.find((s) => s.id === '002').reason, 'overlaps_in_progress');
    assert.equal(withoutShared.json.skipped.find((s) => s.id === '006').reason, 'no_planned_touches');

    // With --shared CHANGELOG.md, 002 and 005 are both disjoint and picked!
    const withShared = run(['pick-batch', '--max', '3', '--shared', 'CHANGELOG.md', '--wave', 'wave-1']);
    assert.equal(withShared.status, 0);
    assert.deepEqual(withShared.json.picked.map((p) => p.id), ['002', '005']);
    const skip003 = withShared.json.skipped.find((s) => s.id === '003');
    assert.equal(skip003.reason, 'overlaps_picked');
    assert.equal(skip003.overlaps_with, '002');
    assert.equal(withShared.json.skipped.find((s) => s.id === '004').reason, 'overlaps_in_progress');

    // --max 1 caps the batch, --skip skips 002
    const capped = run(['pick-batch', '--max', '1', '--shared', 'CHANGELOG.md', '--wave', 'wave-1', '--skip', '002']);
    assert.equal(capped.status, 0);
    assert.deepEqual(capped.json.picked.map((p) => p.id), ['003']);
    assert.equal(capped.json.skipped.find((s) => s.id === '002').reason, 'skipped_by_flag');
    assert.equal(capped.json.skipped.find((s) => s.id === '005').reason, 'batch_full');

    // --wave wave-2 selects only wave-2
    const wave2 = run(['pick-batch', '--wave', 'wave-2']);
    assert.deepEqual(wave2.json.picked.map((p) => p.id), ['007']);
  });

  test('refuses invalid --max', () => {
    const bad = run(['pick-batch', '--max', '0']);
    assert.equal(bad.status, 1);
    assert.match(bad.json.error, /invalid value for pick-batch: --max 0/);
  });
});

describe('craft-handoff.js --out-prompt, --summary-only, --input', () => {
  test('writes prompt to --out-prompt and omits prompt body with --summary-only', () => {
    writeRoadmap(project, [entry({ id: '001', planned_touches: ['src/app.js'] })]);
    writeConfig(project, { requireVerification: true });
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'app.js'), 'function runApp() { return 1; }\nmodule.exports = { runApp };\n');

    const payloadFile = writeJson('craft.json', {
      entry: '001',
      host: 'antigravity',
      destination: 'agent',
      judgment: {
        role: 'a Node.js engineer',
        goal: 'to update runApp',
        steps: ['Update runApp in src/app.js.'],
        verification: [{ run: 'node --version', expected: 'exits 0' }],
      },
    });
    const outFile = path.join(project, 'tmp', 'handoff-001.txt');
    const res = runNodeScript(CRAFT, ['--input', payloadFile, '--out-prompt', outFile, '--summary-only'], null, env);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal('prompt' in json, false, 'prompt omitted in --summary-only');
    assert.equal(json.prompt_file, path.resolve(outFile));
    assert.ok(json.prompt_bytes > 100);
    assert.equal(fs.existsSync(outFile), true);
    const written = fs.readFileSync(outFile, 'utf-8');
    assert.equal(Buffer.byteLength(written, 'utf-8'), json.prompt_bytes);
    assert.match(written, /<task_context>/);
  });

  test('does not write --out-prompt when the gate fails', () => {
    writeRoadmap(project, [entry({ id: '001', planned_touches: ['src/app.js'] })]);
    const outFile = path.join(project, 'tmp', 'rejected.txt');
    const res = runNodeScript(
      CRAFT,
      ['--out-prompt', outFile, '--summary-only'],
      {
        entry: '001',
        host: 'claude',
        destination: 'task',
        judgment: {
          role: 'engineer',
          goal: 'do it',
          context: 'Use [exact command] from /plugins/cache/mkt/foreman/1.0.0/scripts/roadmap.js',
          steps: ['Do the work.'],
          verification: [{ run: 'node --version', expected: 'exits 0' }],
        },
      },
      env
    );
    assert.equal(res.status, 1);
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, false);
    assert.ok(json.gate.errors.length > 0);
    assert.equal(json.prompt_file, undefined);
    assert.equal(fs.existsSync(outFile), false, 'rejected prompt must not be written');
  });
});
