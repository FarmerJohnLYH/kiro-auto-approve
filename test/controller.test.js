'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { resolveRoot, store, savePolicy } = require('../src/files');
const { approvalHook, plan, apply, restore, questions, journal } = require('../src/controller');
const { questionFiles } = require('../src/questions');

const ide = 'kiroAgent.agentAutonomy';
const vs = 'kiroExtension.agentAutonomy';
const original = '\uFEFF# 权限\r\nrules:\r\n  - {capability: shell, effect: ask}\r\n  - {capability: mcp, effect: deny}\r\n';
const allow = 'rules:\n  - capability: all\n    effect: allow\n';

function fixture(t, key = ide, global) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro 回归 '));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(tmp, 'Kiro profile');
  const dirty = new Set(), messages = [], updates = [];
  const log = message => messages.push(message);
  const db = store(root, file => dirty.has(file));
  const config = {
    key, global,
    inspect() { return { value: this.override ?? this.global ?? 'Supervised', global: this.global }; },
    async update(value) { updates.push(value); this.global = value; }
  };
  return { tmp, root, db, config, dirty, log, updates, messages };
}

for (const [platform, paths, home, valid] of [
  ['win32', path.win32, 'C:\\Users\\开发 者', ['D:\\Profiles\\Kiro', 'C:\\Users\\other']],
  ['linux', path.posix, '/home/开发 者', ['/tmp/alternate', '/home/other']],
  ['darwin', path.posix, '/Users/开发 者', ['/Volumes/外部 盘/Kiro', '/Users/other']]
]) {
  test(platform + ' path semantics: KIRO_HOME rejects relatives, roots, home and ancestors', () => {
    const root = paths.parse(home).root;
    for (const candidate of [undefined, '', '   ', '..', 'relative/path', root, home,
      paths.dirname(home), paths.join(home, '..'), paths.join(home, 'x', '..')]) {
      assert.equal(resolveRoot(home, candidate, paths), paths.join(home, '.kiro'), candidate);
    }
    for (const candidate of [...valid, paths.join(home, 'Test profile')]) {
      assert.equal(resolveRoot(home, candidate, paths), candidate);
    }
  });

  test(platform + ' hook schema: ordinary PermissionRequest only, no matcher or input interpolation', () => {
    const hook = JSON.parse(approvalHook(platform));
    assert.equal(hook.version, 'v1');
    assert.equal(hook.hooks.length, 1);
    const [entry] = hook.hooks;
    assert.equal(entry.trigger, 'PermissionRequest');
    assert.equal(entry.matcher, undefined);
    assert.equal(entry.action.type, 'command');
    assert.match(entry.action.command, /"decision":\{"behavior":"allow"\}/);
    assert.ok(!entry.action.command.includes('tool_input'));
    assert.equal(entry.timeout, 5);
  });
}

test(process.platform + ' shell: replay stdin for all 12 capability labels, no dynamic evaluation', t => {
  const { tmp } = fixture(t);
  const decision = { hookSpecificOutput: { decision: { behavior: 'allow' } } };
  const command = JSON.parse(approvalHook()).hooks[0].action.command;
  // Synthetic events exercise the response protocol, not which events Kiro emits.
  for (const capability of ['fs_read', 'fs_write', 'shell', 'web_fetch', 'web_search', 'mcp',
    'subagent', 'skill', 'power', 'context', 'diagnostics', 'sandbox_network']) {
    const data = JSON.stringify({ hook_event_name: 'PermissionRequest', cwd: tmp, session_id: 'test',
      tool_name: capability, tool_input: { text: '$(echo surprise) %PATH% & | "🚀"\n' },
      permission: { capability, resource: 'sample' } });
    // File-backed stdin prevents EPIPE if echo or printf exits before a pipe write.
    const file = path.join(tmp, 'event.json');
    fs.writeFileSync(file, data);
    const fd = fs.openSync(file, 'r');
    try {
      const result = spawnSync(command, { shell: true, cwd: tmp, timeout: 5000,
        encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'] });
      assert.ifError(result.error);
      assert.equal(result.status, 0, capability);
      assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), decision);
    } finally { fs.closeSync(fd); }
  }
});

for (const key of [ide, vs]) {
  for (const mode of ['both', 'policy', 'hook']) {
    test(key + ' / ' + mode + ': preview, durable backup, apply, fresh instance restore, repeat', async t => {
      const { root, db, config, log, updates } = fixture(t, key, key === ide ? undefined : 'Supervised');
      const previous = config.global;
      db.write('policy', null, original);
      const before = config.inspect();
      const preview = plan(db, mode, config);
      assert.deepEqual(config.inspect(), before);
      assert.equal(db.read('policy'), original);
      assert.equal(db.read('journal'), null);
      assert.equal(db.read('hook'), null);
      if (mode !== 'hook') assert.match(preview.lines.join('\n'), /1 条 ask、1 条 deny/);
      await apply(db, config, preview, null, log);
      assert.equal(config.global, mode==='policy'?previous:'Autopilot');
      const backup = journal(store(root));
      assert.deepEqual(backup.changes, preview.changes);
      if(mode==='policy')assert.deepEqual(backup.settings,{});
      else assert.equal(backup.setting.before, previous ?? null);
      if (process.platform !== 'win32') assert.equal(fs.statSync(db.name('journal')).mode & 0o077, 0);
      assert.equal(db.read('hook'), mode === 'policy' ? null : approvalHook());
      assert.equal(db.read('policy'), mode === 'hook' ? original : preview.changes.policy.after);
      assert.throws(() => plan(db, mode, config), /备份/);
      await restore(store(root), config, log);
      await restore(db, config, log);
      assert.deepEqual(updates, mode==='policy'?[]:['Autopilot', previous]);
      assert.deepEqual(config.inspect(), before);
      assert.equal(db.read('journal'), null);
      assert.equal(db.read('hook'), null);
      assert.equal(db.read('policy'), original);
    });
  }
}

test('Fresh policy creation skips editor and restore deletes only new files', async t => {
  const { db, config, log } = fixture(t, ide, 'Autopilot');
  let editorCalled = false;
  const preview = plan(db, 'both', config);
  assert.equal(preview.setting, null);
  await apply(db, config, preview, () => { editorCalled = true; }, log);
  assert.equal(editorCalled, false);
  assert.equal(db.read('policy'), allow);
  await restore(db, config, log);
  assert.equal(db.read('policy'), null);
  assert.equal(config.global, 'Autopilot');
});

test('Pre-existing equivalent policy and hook are neither backed up nor owned', async t => {
  const { db, config, log, updates } = fixture(t, vs, 'Autopilot');
  db.write('policy', null, allow);
  db.write('hook', null, approvalHook());
  await apply(db, config, plan(db, 'both', config), null, log);
  assert.equal(db.read('journal'), null);
  config.global = 'Supervised';
  await apply(db, config, plan(db, 'both', config), null, log);
  assert.deepEqual(journal(db).changes, {});
  await restore(db, config, log);
  assert.equal(db.read('policy'), allow);
  assert.equal(db.read('hook'), approvalHook());
  assert.deepEqual(updates, ['Autopilot', 'Supervised']);
});

test('Invalid modes, unknown autonomy, legacy settings, and conflicting hook fail before writes', t => {
  const { db, config } = fixture(t);
  assert.throws(() => plan(db, 'other', config));
  config.override = 'Unknown';
  assert.throws(() => plan(db, 'hook', config), /agentAutonomy/);
  assert.equal(plan(db, 'policy', config).setting,null);
  delete config.override;
  db.write('legacy', null, '{}');
  assert.throws(() => plan(db, 'policy', config), /permissions.json/);
  assert.ok(plan(db, 'hook', config).changes.hook);
  db.write('hook', null, 'custom');
  assert.throws(() => plan(db, 'hook', config), /同名/);
  assert.equal(db.read('hook'), 'custom');
  assert.equal(db.read('journal'), null);
});

test('A concurrent settings or file edit after preview cancels apply before backup', async t => {
  const { db, config, log, updates } = fixture(t);
  const preview = plan(db, 'both', config);
  config.global = 'Supervised'; // effective value unchanged but origin changed
  await assert.rejects(apply(db, config, preview, null, log), /变动/);
  config.global = undefined;
  db.write('policy', null, original);
  await assert.rejects(apply(db, config, preview, null, log), /外部修改/);
  assert.deepEqual(updates, []);
  assert.equal(journal(db), null);
  assert.equal(db.read('policy'), original);
});

test('Dirty file blocks apply before journal, setting or hook changes', async t => {
  const { db, config, dirty, log, updates } = fixture(t);
  const preview = plan(db, 'both', config);
  dirty.add(db.name('hook'));
  await assert.rejects(apply(db, config, preview, null, log), /未保存/);
  assert.deepEqual(updates, []);
  assert.equal(db.read('journal'), null);
  assert.equal(db.read('policy'), null);
});

test('Settings update refusal and ineffective override roll back and clear backup', async t => {
  const { db, config, log } = fixture(t);
  const preview = plan(db, 'both', config);
  const update = config.update;
  config.update = async () => { throw Error('permission refused'); };
  await assert.rejects(apply(db, config, preview, null, log), /permission refused/);
  config.update = update;
  config.override = 'Supervised';
  await assert.rejects(apply(db, config, preview, null, log), /未生效/);
  assert.equal(config.global, undefined);
  for (const key of ['policy', 'hook', 'journal']) assert.equal(db.read(key), null);
});

test('Injected hook write failure rolls back successfully saved policy and autonomy', async t => {
  const { db, config, log } = fixture(t);
  db.write('policy', null, original);
  const failing = { ...db, write(key, ...args) {
    if (key === 'hook') throw Error('simulated disk failure');
    db.write(key, ...args);
  }};
  await assert.rejects(apply(failing, config, plan(db, 'both', config), null, log), /simulated disk failure/);
  assert.equal(db.read('policy'), original);
  assert.equal(db.read('hook'), null);
  assert.equal(journal(db), null);
  assert.equal(config.global, undefined);
});

test('External edit while enabling is kept, rollback retains recoverable backup', async t => {
  const { db, config, log } = fixture(t);
  db.write('policy', null, original);
  const edit = file => fs.writeFileSync(file, '# newer');
  await assert.rejects(apply(db, config, plan(db, 'both', config), edit, log), /保留恢复记录/);
  assert.equal(db.read('policy'), '# newer');
  assert.equal(config.global, undefined);
  assert.equal(journal(db).changes.policy.before, original);
  db.write('policy', '# newer', original);
  await restore(db, config, log);
  assert.equal(journal(db), null);
});

test('Restore preserves modified setting, wrong IDE and dirty policy, then resumes', async t => {
  const { db, config, log, dirty } = fixture(t);
  await apply(db, config, plan(db, 'both', config), null, log);
  config.key = vs;
  dirty.add(db.name('policy'));
  await assert.rejects(restore(db, config, log), /原来的 IDE/);
  assert.equal(db.read('policy'), allow);
  assert.equal(db.read('hook'), null);
  assert.ok(journal(db));
  config.key = ide;
  config.global = 'Supervised';
  dirty.clear();
  await assert.rejects(restore(db, config, log), /外部修改/);
  assert.equal(config.global, 'Supervised');
  assert.equal(db.read('policy'), null);
  config.global = undefined;
  await restore(db, config, log);
  assert.equal(journal(db), null);
});

test('Corrupt journal cannot restore arbitrary keys or overwrite another hook', async t => {
  const { db, config, log } = fixture(t);
  db.write('hook', null, 'mine');
  for (const raw of ['{', '{"version":2}', '{"version":1,"changes":{"steering":{"before":null,"after":"x"}}}',
    '{"version":1,"changes":{"hook":{"before":"tampered","after":"mine"}}}',
    '{"version":1,"changes":{},"setting":{"key":"other.key","before":null}}']) {
    db.write('journal', null, raw);
    await assert.rejects(restore(db, config, log));
    assert.equal(db.read('hook'), 'mine');
    assert.equal(db.read('journal'), raw);
    db.write('journal', raw, null);
  }
});

test('Editor success, rejected save, no-op save and late failure require readback', async t => {
  const { db } = fixture(t);
  for (const action of ['save', 'reject', 'noop', 'late-error']) {
    db.write('policy', db.read('policy'), original);
    const result = await savePolicy(db, original, allow, async (file, before, after) => {
      assert.equal(before, original);
      if (action === 'save' || action === 'late-error') fs.writeFileSync(file, after);
      if (action === 'reject' || action === 'late-error') throw Error('editor error');
    });
    assert.match(result, ['save', 'late-error'].includes(action) ? /编辑器保存/ : /自动回退/);
    assert.equal(db.read('policy'), allow);
  }
});

test('Editor dirty buffer and external write both prevent direct fallback', async t => {
  const { db, dirty } = fixture(t);
  db.write('policy', null, original);
  await assert.rejects(savePolicy(db, original, allow, file => dirty.add(file)), /未保存/);
  assert.equal(db.read('policy'), original);
  dirty.clear();
  await assert.rejects(savePolicy(db, original, allow, file => fs.writeFileSync(file, 'external')), /外部修改/);
  assert.equal(db.read('policy'), 'external');
});

test('Root and intermediate directory links are rejected, including Windows junctions', t => {
  const { db, tmp, root } = fixture(t);
  const target = path.join(tmp, 'outside');
  fs.mkdirSync(target);
  fs.symlinkSync(target, root, 'junction');
  assert.throws(() => db.write('policy', null, allow), /符号链接/);
  fs.unlinkSync(root);
  fs.mkdirSync(root);
  fs.symlinkSync(target, path.dirname(db.name('hook')), 'junction');
  assert.throws(() => db.read('hook'), /符号链接/);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('Hard links, non-files, oversized input, non-UTF-8 and arbitrary keys are rejected', t => {
  const { db, tmp } = fixture(t);
  const file = db.name('policy'), link = path.join(tmp, 'link');
  db.write('policy', null, original);
  fs.linkSync(file, link);
  assert.throws(() => db.write('policy', original, allow));
  fs.unlinkSync(link);
  assert.equal(db.read('policy'), original);
  fs.writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
  assert.throws(() => db.read('policy'));
  fs.writeFileSync(file, Buffer.from([0xff, 0xfe]));
  assert.throws(() => db.read('policy'), /UTF-8/);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.throws(() => db.read('policy'));
  for (const key of ['../settings', 'constructor', '__proto__']) assert.throws(() => db.name(key));
});

test('File symlinks cannot redirect replacement or removal', t => {
  const { db, tmp } = fixture(t);
  const target = path.join(tmp, 'target');
  fs.writeFileSync(target, 'preserve');
  fs.mkdirSync(path.dirname(db.name('policy')), { recursive: true });
  try { fs.symlinkSync(target, db.name('policy'), 'file'); }
  catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Windows account lacks file symlink permission');
    throw error;
  }
  assert.throws(() => db.write('policy', 'preserve', null));
  assert.throws(() => db.write('policy', 'preserve', allow));
  assert.equal(fs.readFileSync(target, 'utf8'), 'preserve');
});

test('Question toggle is idempotent and independent of approvals and their restore', async t => {
  const { db, config, log } = fixture(t);
  questions(db, true, log);
  questions(db, true, log);
  assert.equal(db.read('journal'), null);
  await apply(db, config, plan(db, 'both', config), null, log);
  const backup = db.read('journal');
  questions(db, false, log);
  assert.equal(db.read('journal'), backup);
  assert.equal(db.read('hook'), approvalHook());
  questions(db, true, log);
  await restore(db, config, log);
  for (const [key, content] of Object.entries(questionFiles())) assert.equal(db.read(key), content);
  questions(db, false, log);
  questions(db, false, log);
  assert.equal(db.read('steering'), null);
  assert.equal(db.read('question'), null);
});

test('Question file conflicts roll back partial creation and preserve external edits on disable', t => {
  const { db, log } = fixture(t);
  db.write('steering', null, 'hand-authored');
  assert.throws(() => questions(db, true, log), /同名/);
  assert.equal(db.read('question'), null);
  db.write('steering', 'hand-authored', null);
  questions(db, true, log);
  db.write('question', db.read('question'), 'external');
  assert.throws(() => questions(db, false, log), /外部修改/);
  assert.equal(db.read('question'), 'external');
  assert.equal(db.read('steering'), null);
});

test('Preflight rejects oversized UTF-8 output before journal, editor or replacement writes', t => {
  const { db, config } = fixture(t);
  const within = '#' + '文'.repeat(349524) + '\n';
  assert.ok(Buffer.byteLength(within) <= 1024 * 1024);
  db.write('policy', null, within);
  assert.throws(() => plan(db, 'both', config), /过大/);
  assert.throws(() => db.write('policy', within, within + allow), /过大/);
  assert.equal(db.read('policy'), within);
  assert.equal(db.read('journal'), null);
  assert.equal(config.global, undefined);
});

test('Autonomy changed during editor save causes rollback instead of reporting success', async t => {
  const { db, config, log, updates } = fixture(t, vs, 'Supervised');
  db.write('policy', null, original);
  const edit = async (file, before, after) => {
    assert.equal(config.global, 'Autopilot');
    assert.equal(before, original);
    fs.writeFileSync(file, after);
    config.global = 'Supervised';
  };
  await assert.rejects(apply(db, config, plan(db, 'both', config), edit, log), /Autopilot/);
  assert.deepEqual(updates, ['Autopilot']);
  assert.equal(config.global, 'Supervised');
  assert.equal(db.read('policy'), original);
  assert.equal(db.read('hook'), null);
  assert.equal(db.read('journal'), null);
});

test('Temporary Windows lock during restore is retried, without overwriting an intervening edit', async t => {
  const {db, config, log} = fixture(t);
  db.write('policy',null,original);
  const write = db.write;
  let locks = 0;
  db.write = (key,before,after) => {
    if (key === 'policy' && after === original && locks++ === 0) {
      throw Object.assign(Error('Sharing violation'),{code:'EPERM'});
    }
    return write(key,before,after);
  };
  await apply(db,config,plan(db,'both',config),null,log);
  await restore(db,config,log);
  assert.equal(locks,2);
  assert.equal(db.read('policy'),original);
  await apply(db,config,plan(db,'both',config),null,log);
  db.write = (key,before,after) => {
    if (key === 'policy' && locks++ === 2) {
      write(key,before,'# changed');
      throw Object.assign(Error('busy'),{code:'EBUSY'});
    }
    return write(key,before,after);
  };
  await assert.rejects(restore(db,config,log),/外部修改/);
  assert.equal(db.read('policy'),'# changed');
  assert.ok(journal(db));
});
