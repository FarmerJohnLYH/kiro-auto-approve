'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const { store } = require('../src/files');
const { plan, journal, approvalHook } = require('../src/controller');
const { autoStart, pause, manual } = require('../src/startup');

const grant = 'rules:\n  - capability: all\n    effect: allow\n';
const legacy = 'policies: [allow-all]\n';
const hasExplicitRule = text => YAML.parse(text).rules.some(rule =>
  rule.capability === 'all' && rule.effect === 'allow' && !('match' in rule) && !('exclude' in rule));

function setup(t, key = 'kiroAgent.agentAutonomy') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kaa-startup-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(tmp, '.kiro');
  const db = store(root);
  const updates = [], logs = [];
  const log = message => logs.push(message);
  const config = {
    key, global: 'Supervised',
    inspect() { return { value: this.global ?? 'Supervised', global: this.global }; },
    async update(value) { this.global = value; updates.push(value); }
  };
  // A new store per call models a fresh extension host loading the same home.
  const start = (overrides = {}) => autoStart(store(root), config,
    { trusted: true, available: true, log, ...overrides });
  return { db, root, config, updates, start, log };
}

for (const [reason, options] of [
  ['untrusted', { trusted: false }],
  ['missing', { available: false }]
]) {
  test('Startup in ' + reason + ' host makes no persistent changes', async t => {
    const { start, updates, root } = setup(t);
    const result = await start(options);
    assert.equal(result.status, reason);
    assert.deepEqual(updates, []);
    assert.equal(fs.existsSync(root), false);
  });
}

for (const key of ['kiroAgent.agentAutonomy', 'kiroExtension.agentAutonomy']) {
  test(key + ' first startup enables once, restart leaves journal and settings untouched', async t => {
    const { start, db, updates } = setup(t, key);
    assert.equal((await start()).status, 'enabled');
    assert.equal(db.read('policy'), grant);
    assert.equal(db.read('hook'), approvalHook());
    const saved = journal(db);
    assert.equal(saved.setting.key, key);
    assert.equal(saved.changes.policy.before, null);
    assert.equal(saved.changes.policy.after, grant);
    assert.equal((await start()).status, 'active');
    assert.equal(db.read('journal'), saved.raw);
    assert.equal(db.read('policy'), grant);
    assert.equal(db.read('hook'), approvalHook());
    assert.deepEqual(updates, ['Autopilot']);
  });
}

test('Pause restores old bytes and prevents re-enabling after restarting the host', async t => {
  const { start, db, config, log, updates } = setup(t);
  const before = '# keep\r\nrules: [{capability: shell, effect: deny}]\r\n';
  db.write('policy', null, before);
  assert.equal((await start()).status, 'enabled');
  assert.ok(hasExplicitRule(db.read('policy')));
  await pause(db, config, log);
  const marker = db.read('paused');
  assert.notEqual(marker, null);
  assert.equal((await start()).status, 'paused');
  assert.equal(db.read('paused'), marker);
  assert.equal(db.read('policy'), before);
  assert.equal(db.read('journal'), null);
  assert.equal(db.read('hook'), null);
  assert.equal(config.global, 'Supervised');
  assert.deepEqual(updates, ['Autopilot', 'Supervised']);
});

for (const mode of ['policy', 'hook']) {
  test('Explicit ' + mode + '-only selection resumes after pause and stays narrow on restart', async t => {
    const { start, db, config, log } = setup(t);
    await start();
    await pause(db, config, log);
    assert.notEqual(db.read('paused'), null);
    const preview = plan(db, mode, config);
    await manual(db, config, preview, undefined, log);
    assert.equal(db.read('paused'), null);
    const snapshot = db.read('journal');
    assert.equal((await start()).status, 'active');
    assert.equal(db.read('journal'), snapshot);
    assert.equal(db.read('policy'), mode === 'policy' ? grant : null);
    assert.equal(db.read('hook'), mode === 'hook' ? approvalHook() : null);
    assert.equal(config.global, 'Autopilot');
  });
}

test('Failed manual apply leaves pause in place and preserves the intervening edit', async t => {
  const { start, db, config, log } = setup(t);
  await start();
  await pause(db, config, log);
  const preview = plan(db, 'both', config);
  db.write('policy', null, '# user edit');
  await assert.rejects(manual(db, config, preview, undefined, log));
  assert.notEqual(db.read('paused'), null);
  assert.equal((await start()).status, 'paused');
  assert.equal(db.read('policy'), '# user edit');
  assert.equal(db.read('hook'), null);
  assert.equal(db.read('journal'), null);
});

test('Owned 0.1 preset-only file migrates exactly once and pause removes the original new file', async t => {
  const { start, db, config, log, updates } = setup(t);
  config.global = 'Autopilot';
  db.write('policy', null, legacy);
  db.write('journal', null, JSON.stringify({
    version: 1, changes: { policy: { before: null, after: legacy } },
    setting: { key: config.key, before: 'Supervised' }
  }));
  assert.equal((await start()).status, 'migrated');
  const migrated = db.read('policy');
  assert.ok(hasExplicitRule(migrated));
  assert.equal(journal(db).changes.policy.before, null);
  assert.equal(journal(db).changes.policy.after, migrated);
  assert.equal(db.read('hook'), null);
  assert.equal((await start()).status, 'active');
  assert.equal(db.read('policy'), migrated);
  await pause(db, config, log);
  assert.equal(db.read('policy'), null);
  assert.equal(db.read('journal'), null);
  assert.equal((await start()).status, 'paused');
  assert.deepEqual(updates, ['Supervised']);
});

test('External edits block legacy migration, even when only a comment changed', async t => {
  const { start, db, config, updates } = setup(t);
  config.global = 'Autopilot';
  db.write('policy', null, legacy + '# changed externally\n');
  const raw = JSON.stringify({ version: 1, changes: { policy: { before: null, after: legacy } }, setting: null });
  db.write('journal', null, raw);
  assert.equal((await start()).status, 'changed');
  assert.equal(db.read('journal'), raw);
  assert.equal(db.read('policy'), legacy + '# changed externally\n');
  assert.equal(db.read('hook'), null);
  assert.deepEqual(updates, []);
});

test('Policy drift after enable is reported without clobbering changed rules or claiming ownership', async t => {
  const { start, db, updates } = setup(t);
  await start();
  const snapshot = db.read('journal');
  const userPolicy = 'rules: [{capability: shell, effect: ask}]\n';
  db.write('policy', db.read('policy'), userPolicy);
  assert.equal((await start()).status, 'changed');
  assert.equal(db.read('policy'), userPolicy);
  assert.equal(db.read('journal'), snapshot);
  assert.deepEqual(updates, ['Autopilot']);
});

test('Equivalent pre-existing settings are left unowned and survive pause', async t => {
  const { start, db, config, log, updates } = setup(t);
  config.global = 'Autopilot';
  db.write('policy', null, grant);
  db.write('hook', null, approvalHook());
  assert.equal((await start()).status, 'preexisting');
  assert.equal(db.read('journal'), null);
  await pause(db, config, log);
  assert.equal((await start()).status, 'paused');
  assert.equal(db.read('policy'), grant);
  assert.equal(db.read('hook'), approvalHook());
  assert.deepEqual(updates, []);
});
