'use strict';

// [Foreman: 1385] Tests for show <id>, search, optional Format-2 fields
// (priority, wave, verify) in ranking & doctor, and auto-archive on write.

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  makeTmpProject,
  writeRoadmap,
  writeConfig,
  runRoadmap,
  roadmapText,
} = require('./helpers');

let project;
let env;

function run(argv, stdin) {
  const res = runRoadmap(argv, stdin, env);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json: JSON.parse(res.stdout) };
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

function writeArchiveFile(dir, entries) {
  fs.mkdirSync(path.join(dir, '.foreman'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.foreman', 'archive.jsonl'), roadmapText(entries), 'utf-8');
}

beforeEach(() => {
  project = makeTmpProject();
  env = { FOREMAN_PROJECT_DIR: project };
});

describe('show <id>', () => {
  test('returns active entry with depends_on_docs and archived:false', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'Decision', status: 'done', doc: 'docs/decision.md' }),
      entry({ id: '002', title: 'Implementation', depends_on: ['001'], priority: 'high', wave: 'wave-1', verify: ['npm test'] }),
    ]);
    const res = run(['show', '002']);
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.archived, false);
    assert.equal(res.json.entry.id, '002');
    assert.deepEqual(res.json.entry.depends_on_docs, ['docs/decision.md']);
    assert.equal(res.json.entry.priority, 'high');
    assert.equal(res.json.entry.wave, 'wave-1');
    assert.deepEqual(res.json.entry.verify, ['npm test']);
  });

  test('falls back to .foreman/archive.jsonl and returns archived:true', () => {
    writeRoadmap(project, [entry({ id: '002', title: 'Active task' })]);
    writeArchiveFile(project, [
      entry({ id: '001', title: 'Old done task', status: 'done', notes: 'shipped', commits: ['abcdef1'] }),
    ]);
    const res = run(['show', '001']);
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.archived, true);
    assert.equal(res.json.entry.id, '001');
    assert.equal(res.json.entry.title, 'Old done task');
    assert.ok(res.json.entry.commit_evidence);
  });

  test('fails clearly when id is missing or absent from both files', () => {
    writeRoadmap(project, [entry({ id: '001' })]);
    const missingArg = run(['show']);
    assert.equal(missingArg.status, 1);
    assert.match(missingArg.json.error, /show requires <id>/);

    const notFound = run(['show', '999']);
    assert.equal(notFound.status, 1);
    assert.match(notFound.json.error, /no entry with id 999/);
  });

  test('refuses duplicated active id', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'First' }),
      entry({ id: '001', title: 'Second' }),
    ]);
    const res = run(['show', '001']);
    assert.equal(res.status, 1);
    assert.match(res.json.error, /held by 2 entries/);
  });
});

describe('search', () => {
  beforeEach(() => {
    writeRoadmap(project, [
      entry({
        id: '001',
        title: 'Add auth middleware',
        why: 'Sessions expire silently.',
        what: 'Refresh JWT in src/auth/middleware.js',
        status: 'planned',
        priority: 'high',
        wave: 'wave-1a',
        planned_touches: ['src/auth/middleware.js'],
      }),
      entry({
        id: '002',
        title: 'Refactor billing export',
        why: 'CSV formatting bug.',
        what: 'Fix escaping in src/billing/export.js',
        status: 'in_progress',
        wave: 'wave-2',
        planned_touches: ['src/billing/export.js'],
      }),
      entry({
        id: '003',
        title: 'Auth docs update',
        why: 'Explain middleware.',
        what: 'Update docs/auth.md',
        status: 'done',
        wave: 'wave-1a',
        planned_touches: ['docs/auth.md'],
        observed_touches: ['docs/auth.md', 'src/auth/README.md'],
      }),
    ]);
    writeArchiveFile(project, [
      entry({
        id: '000',
        title: 'Legacy auth prototype',
        why: 'Initial auth spike.',
        what: 'Prototype in src/auth/legacy.js',
        status: 'done',
        wave: 'wave-0',
        planned_touches: ['src/auth/legacy.js'],
        observed_touches: ['src/auth/legacy.js'],
      }),
    ]);
  });

  test('requires at least one filter', () => {
    const res = run(['search']);
    assert.equal(res.status, 1);
    assert.match(res.json.error, /at least one filter/);
  });

  test('searches by --query across active only by default, and includes archive with --include-archive', () => {
    const activeOnly = run(['search', '--query', 'auth']);
    assert.equal(activeOnly.status, 0);
    assert.deepEqual(activeOnly.json.entries.map((e) => e.id), ['003', '001']);
    assert.equal(activeOnly.json.total, 2);

    const withArchive = run(['search', '--query', 'auth', '--include-archive']);
    assert.equal(withArchive.status, 0);
    assert.deepEqual(withArchive.json.entries.map((e) => e.id), ['003', '001', '000']);
    assert.equal(withArchive.json.entries[2].archived, true);
  });

  test('supports multi-term --query, --file (folder + basename), --status, --wave, and --limit', () => {
    const multi = run(['search', '--query', 'jwt sessions']);
    assert.deepEqual(multi.json.entries.map((e) => e.id), ['001']);

    const byDir = run(['search', '--file', 'src/auth', '--include-archive']);
    assert.deepEqual(byDir.json.entries.map((e) => e.id), ['003', '001', '000']);

    const byBase = run(['search', '--file', 'export.js']);
    assert.deepEqual(byBase.json.entries.map((e) => e.id), ['002']);

    const byWave = run(['search', '--wave', 'WAVE-1A', '--status', 'planned']);
    assert.deepEqual(byWave.json.entries.map((e) => e.id), ['001']);

    const limited = run(['search', '--query', 'auth', '--include-archive', '--limit', '2']);
    assert.equal(limited.json.entries.length, 2);
    assert.equal(limited.json.total, 3);
    assert.equal(limited.json.truncated, true);
  });
});

describe('Format-2 optional fields: priority, wave, verify', () => {
  test('add stores valid priority/wave/verify and rejects invalid values', () => {
    writeRoadmap(project, []);
    const ok = run(['add'], {
      title: 'Scoped task',
      why: 'Test optional fields.',
      what: 'Store them cleanly.',
      source: 'user',
      priority: 'critical',
      wave: 'wave-1',
      verify: ['node --test tests/roadmap.test.js'],
    });
    assert.equal(ok.status, 0);
    assert.equal(ok.json.entry.priority, 'critical');
    assert.equal(ok.json.entry.wave, 'wave-1');
    assert.deepEqual(ok.json.entry.verify, ['node --test tests/roadmap.test.js']);

    assert.equal(run(['add'], { title: 'Bad prio', why: 'a', what: 'b', source: 'user', priority: 'urgent' }).status, 1);
    assert.equal(run(['add'], { title: 'Bad wave', why: 'a', what: 'b', source: 'user', wave: 'a\nb' }).status, 1);
    assert.equal(run(['add'], { title: 'Bad verify', why: 'a', what: 'b', source: 'user', verify: 'npm test' }).status, 1);
  });

  test('correct updates and clears priority/wave/verify with CAS guard', () => {
    writeRoadmap(project, [entry({ id: '001', updated_at: '2026-06-01' })]);
    const missingExpected = run(['correct'], {
      id: '001',
      expected_updated_at: '2026-06-01',
      priority: 'high',
    });
    assert.equal(missingExpected.status, 1);
    assert.match(missingExpected.json.error, /expected\.priority/);

    const setRes = run(['correct'], {
      id: '001',
      expected_updated_at: '2026-06-01',
      expected: { priority: null, wave: null, verify: [] },
      priority: 'high',
      wave: 'wave-2',
      verify: ['npm test'],
    });
    assert.equal(setRes.status, 0);
    assert.deepEqual(setRes.json.changed, ['priority', 'wave', 'verify']);
    assert.equal(setRes.json.entry.priority, 'high');
    assert.equal(setRes.json.entry.wave, 'wave-2');
    assert.deepEqual(setRes.json.entry.verify, ['npm test']);

    const clearRes = run(['correct'], {
      id: '001',
      expected_updated_at: setRes.json.entry.updated_at,
      expected: { priority: 'high', wave: 'wave-2', verify: ['npm test'] },
      priority: null,
      wave: null,
      verify: [],
    });
    assert.equal(clearRes.status, 0);
    assert.equal('priority' in clearRes.json.entry, false);
    assert.equal('wave' in clearRes.json.entry, false);
    assert.equal('verify' in clearRes.json.entry, false);
  });

  test('next-candidates ranks critical > high > unset/medium > low, while --hint still leads', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'Low task', priority: 'low', created_at: '2026-01-01' }),
      entry({ id: '002', title: 'Unset task', created_at: '2026-01-02' }),
      entry({ id: '003', title: 'Medium task', priority: 'medium', created_at: '2026-01-03' }),
      entry({ id: '004', title: 'High task', priority: 'high', created_at: '2026-01-04' }),
      entry({ id: '005', title: 'Critical task', priority: 'critical', created_at: '2026-01-05' }),
    ]);
    const res = run(['next-candidates', '--limit', '5']);
    assert.equal(res.status, 0);
    assert.deepEqual(res.json.candidates.map((c) => c.id), ['005', '004', '002', '003', '001']);
    assert.equal(res.json.candidates[0].reason, 'priority critical');
    assert.equal(res.json.candidates[1].reason, 'priority high');

    const hinted = run(['next-candidates', '--limit', '5', '--hint', 'low']);
    assert.equal(hinted.json.candidates[0].id, '001');
  });

  test('doctor validates priority, wave, verify, hidden characters, and autoArchive config', () => {
    writeRoadmap(project, [
      entry({ id: '001', title: 'Bad fields', priority: 'p0', wave: '', verify: ['ok', ''] }),
      entry({ id: '002', title: 'Hidden wave', wave: 'w\u200B1', verify: ['npm\u200B test'] }),
    ]);
    writeConfig(project, { autoArchive: { afterDays: -1 } });
    const res = run(['doctor']);
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, false);
    const codes = res.json.findings.map((f) => `${f.code}:${f.field || ''}`);
    assert.ok(codes.includes('unknown_priority:priority'));
    assert.ok(codes.includes('invalid_wave:wave'));
    assert.ok(codes.includes('invalid_type:verify'));
    assert.ok(codes.includes('hidden_characters:wave'));
    assert.ok(codes.includes('hidden_characters:verify'));
    assert.ok(codes.includes('invalid_config_value:autoArchive'));
  });
});

describe('auto-archive on write', () => {
  test('auto-archives terminal entries older than configured afterDays on write, keeping recent & open entries', () => {
    const today = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    writeConfig(project, { autoArchive: { afterDays: 14 } });
    writeRoadmap(project, [
      entry({ id: '001', title: 'Ancient done', status: 'done', updated_at: '2025-01-01', notes: 'done' }),
      entry({ id: '002', title: 'Recent done', status: 'done', updated_at: todayStr, notes: 'done' }),
      entry({ id: '003', title: 'Old planned', status: 'planned', updated_at: '2025-01-01' }),
    ]);
    const res = run(['add'], { title: 'New task', why: 'trigger write', what: 'adds 004', source: 'user' });
    assert.equal(res.status, 0);
    assert.deepEqual(res.json.auto_archived, ['001']);

    const activeIds = run(['list', '--summary']).json.entries.map((e) => e.id);
    assert.deepEqual(activeIds, ['002', '003', '004']);
    const archivedIds = run(['list', '--archived', '--summary']).json.entries.map((e) => e.id);
    assert.deepEqual(archivedIds, ['001']);

    // restore must NOT immediately re-archive the restored entry
    const restored = run(['restore'], { ids: ['001'] });
    assert.equal(restored.status, 0);
    assert.equal(restored.json.auto_archived, undefined);
    assert.ok(run(['list', '--summary']).json.entries.some((e) => e.id === '001'));
  });

  test('triggers automatically with default thresholds at >= 50 terminal entries and respects autoArchive:false', () => {
    const rows = [];
    for (let i = 1; i <= 50; i++) {
      rows.push(entry({
        id: String(i).padStart(3, '0'),
        title: `Old done ${i}`,
        status: 'done',
        updated_at: '2025-01-01',
        notes: 'completed',
      }));
    }
    writeRoadmap(project, rows);

    // Disabled -> nothing auto-archived
    writeConfig(project, { autoArchive: false });
    const disabled = run(['add'], { title: 'Task 51', why: 'a', what: 'b', source: 'user' });
    assert.equal(disabled.status, 0);
    assert.equal(disabled.json.auto_archived, undefined);

    // Default (no config override) -> archives the 50 old terminal entries
    writeConfig(project, {});
    const enabled = run(['add'], { title: 'Task 52', why: 'a', what: 'b', source: 'user' });
    assert.equal(enabled.status, 0);
    assert.equal(enabled.json.auto_archived.length, 50);
    assert.deepEqual(run(['list', '--summary']).json.entries.map((e) => e.id), ['051', '052']);
  });
});
