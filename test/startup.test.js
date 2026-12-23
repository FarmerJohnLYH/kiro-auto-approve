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
    { trusted: true, available: true, log, mode:'both', ...overrides });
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
  test(key + ' explicit dual mode enables once, restart leaves journal and settings untouched', async t => {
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
    assert.equal(config.global, mode==='policy'?'Supervised':'Autopilot');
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

const vsKey = 'kiroExtension.agentAutonomy';
function otherHost(config, global) {
  return { ...config, key:vsKey, global, async update(value) { this.global=value; } };
}

for (const pauseFrom of ['first','second']) {
  test('Shared files, independent settings and deferred undo when pausing from ' + pauseFrom, async t => {
    const { db, config, start, log } = setup(t);
    const vs = otherHost(config,undefined);
    await start();
    const files = journal(db).changes;
    assert.equal((await start({})).status,'active');
    const resume = host => autoStart(db, host, { trusted:true,available:true,log });
    assert.equal((await resume(vs)).status,'enabled');
    assert.equal(vs.global,'Autopilot');
    const saved = journal(db);
    assert.deepEqual(saved.changes,files);
    assert.equal(saved.settings[vs.key].before,null);
    assert.equal(saved.settings[config.key].before,'Supervised');
    const [current, pending] = pauseFrom === 'first' ? [config,vs] : [vs,config];
    await pause(db,current,log);
    assert.equal(current.inspect().value,'Supervised');
    assert.equal(pending.global,'Autopilot');
    assert.equal(db.read('policy'),null);
    assert.equal(db.read('hook'),null);
    assert.deepEqual(Object.keys(journal(db).settings),[pending.key]);
    assert.deepEqual(journal(db).changes,{});
    db.write('policy',null,'# my new policy');
    assert.equal((await resume(pending)).status,'paused');
    assert.equal(db.read('policy'),'# my new policy');
    assert.equal(vs.global,undefined);
    assert.equal(config.global,'Supervised');
    assert.equal(db.read('journal'),null);
    assert.equal((await resume(current)).status,'paused');
  });
}

for (const mode of ['policy','hook']) {
  test('Preexisting ' + mode + ' only remains narrow after restart and secondary host activation', async t => {
    const {db,config,start,log} = setup(t);
    config.global='Autopilot';
    const original = mode === 'policy' ? grant : approvalHook();
    const other = mode === 'policy' ? 'hook' : 'policy';
    db.write(mode,null,original);
    await pause(db,config,log);
    await manual(db,config,plan(db,mode,config),undefined,log);
    assert.equal(journal(db).mode,mode);
    assert.deepEqual(journal(db).changes,{});
    assert.equal((await start()).status,'active');
    const vs = otherHost(config,'Supervised');
    assert.equal((await autoStart(db,vs,{trusted:true,available:true,log})).status,mode==='policy'?'active':'enabled');
    assert.equal(vs.global,mode==='policy'?'Supervised':'Autopilot');
    assert.equal(db.read(other),null);
    await pause(db,vs,log);
    assert.equal(db.read(mode),original);
    assert.equal(db.read('journal'),null);
    assert.equal(config.global,'Autopilot');
  });
}

test('Host setting drift is preserved and reported, including unowned Autopilot', async t => {
  for (const previous of ['Supervised','Autopilot']) {
    const {start,config,db,updates} = setup(t);
    config.global=previous;
    await start();
    const original=db.read('journal');
    config.global='Supervised';
    assert.equal((await start()).status,'changed');
    assert.equal(db.read('journal'),original);
    assert.equal(config.global,'Supervised');
    assert.equal(updates.length,previous === 'Supervised' ? 1 : 0);
  }
});

test('Legacy owner survives migration and a second IDE refusing the setting update', async t => {
  const {db,config,start,log} = setup(t);
  config.global='Autopilot';
  db.write('policy',null,legacy);
  db.write('journal',null,JSON.stringify({version:1,setting:{key:config.key,before:'Supervised'},
    changes:{policy:{before:null,after:legacy}}}));
  assert.equal((await start()).status,'migrated');
  const snapshot = db.read('journal');
  const vs=otherHost(config,'Supervised');
  vs.update=async()=>{throw Error('blocked')};
  await assert.rejects(autoStart(db,vs,{trusted:true,available:true,log}),/blocked/);
  assert.equal(db.read('journal'),snapshot);
  assert.equal(db.read('policy'),grant);
  assert.equal(journal(db).setting.key,config.key);
});

test('Changed setting in a pending IDE is never overwritten after another IDE pauses', async t => {
  const {db,config,start,log} = setup(t);
  await start();
  const vs=otherHost(config,'Supervised');
  await autoStart(db,vs,{trusted:true,available:true,log});
  await pause(db,vs,log);
  config.global=undefined;
  await assert.rejects(start(),/外部修改/);
  assert.equal(config.global,undefined);
  assert.ok(journal(db).settings[config.key]);
});

const {reconcile}=require('../src/channels');
test('SSH stale journal repairs missing Permission and Hook independently without replacing a custom Hook',async t=>{
 const {db,config,log,start}=setup(t,'kiroExtension.agentAutonomy');
 await start();
 db.write('hook',db.read('hook'),'{"custom":true}');
 db.write('policy',db.read('policy'),null);
 const sync=()=>reconcile(db,config,{policy:true,hook:true,log});
 assert.equal((await sync()).status,'changed');
 assert.ok(hasExplicitRule(db.read('policy')));
 assert.equal(db.read('hook'),'{"custom":true}');
 db.write('hook',db.read('hook'),null);
 await sync();
 assert.equal(db.read('hook'),approvalHook());
 await pause(db,config,log);
 await sync();
 assert.equal(db.read('policy'),null);assert.equal(db.read('hook'),null);
});
test('channel checkboxes are independent, round-trip original rules and opt out when both clear',async t=>{
 const {db,config,log}=setup(t);
 const orig='rules:\n  - capability: shell\n    effect: ask\n';
 db.write('policy',null,orig);
 for(const [policy,hook] of [[true,false],[true,true],[false,true],[true,false],[false,false],[true,true]]) {
  await reconcile(db,config,{policy,hook,log,explicit:true});
  assert.equal(db.read('hook'),hook?approvalHook():null);
  if(policy)assert.ok(hasExplicitRule(db.read('policy')));else assert.equal(db.read('policy'),orig);
  assert.equal(config.global,hook?'Autopilot':'Supervised');
 }
});
test('SSH wildcard repair survives rollback with separate byte-exact backup',async t=>{
 const {db,config,log}=setup(t,'kiroExtension.agentAutonomy');
 const raw='rules:\n  - capability: shell\n    effect: deny\n    match:\n      - *\n';
 db.write('policy',null,raw);
 const sync=()=>reconcile(db,config,{policy:true,hook:true,log});
 await sync();await sync();
 assert.equal(db.read('backup'),raw);
 assert.ok(hasExplicitRule(db.read('policy')));
 await pause(db,config,log);
 assert.equal(db.read('policy'),raw.replace('- *','- "*"'));
});

for (const host of ['kiroAgent.agentAutonomy','kiroExtension.agentAutonomy']) {
  test(host+' native defaults change only user permissions, never enable Autopilot or touch auxiliary files',async t=>{
    const {db,config,updates,log}=setup(t,host);
    config.inspect=()=>assert.fail('permission-only does not depend on host autonomy');
    const guarded={...db,read(key){
      assert.ok(!['hook','question','steering'].includes(key),key+' must not be read');
      return db.read(key);
    }};
    assert.equal((await reconcile(guarded,config,{log})).status,'enabled');
    const first=journal(db);
    assert.equal(first.mode,'policy');
    assert.deepEqual(first.settings,{});
    assert.deepEqual(first.changes,{policy:{before:null,after:grant}});
    assert.equal((await reconcile(guarded,config,{log})).status,'active');
    assert.equal(db.read('journal'),first.raw);
    for (const key of ['hook','question','steering'])assert.equal(db.read(key),null);
    await pause(db,config,log);
    assert.equal(db.read('policy'),null);
    assert.equal((await reconcile(db,config,{log})).status,'paused');
    assert.deepEqual(updates,[]);
  });
}
test('default upgrade removes owned approval Hook and safely unwinds each IDE without losing original policy',async t=>{
  const {db,config,log,start}=setup(t);
  const vs=otherHost(config,undefined);
  const original='rules: [{capability: shell, effect: ask}]\n';
  db.write('policy',null,original);
  await start();
  await autoStart(db,vs,{trusted:true,available:true,log});
  const previous=journal(db);
  assert.equal(config.global,'Autopilot');
  assert.equal(vs.global,'Autopilot');
  await reconcile(db,config,{log});
  assert.equal(db.read('hook'),null);
  assert.equal(config.global,'Supervised');
  assert.equal(vs.global,'Autopilot');
  assert.deepEqual(journal(db).settings,{[vs.key]:previous.settings[vs.key]});
  assert.deepEqual(journal(db).changes,{policy:previous.changes.policy});
  await reconcile(db,vs,{log});
  assert.equal(vs.global,undefined);
  assert.deepEqual(journal(db).settings,{});
  assert.equal(db.read('policy'),previous.changes.policy.after);
  await pause(db,vs,log);
  assert.equal(db.read('journal'),null);
  assert.equal(db.read('policy'),original);
});
test('upgrade preserves a pre-existing Autopilot and user-owned Hook, including matching contents',async t=>{
  const {db,config,log,start,updates}=setup(t);
  config.global='Autopilot';
  db.write('hook',null,approvalHook());
  await start();
  await reconcile(db,config,{log});
  await pause(db,config,log);
  assert.equal(config.global,'Autopilot');
  assert.deepEqual(updates,[]);
  assert.equal(db.read('hook'),approvalHook());
});
test('upgrade leaves manually edited Hook and externally changed autonomy untouched',async t=>{
  const {db,config,log,start,updates}=setup(t);
  await start();
  db.write('hook',db.read('hook'),'custom');
  config.global=undefined;
  assert.equal((await reconcile(db,config,{log})).status,'changed');
  assert.equal(config.global,undefined);
  assert.deepEqual(updates,['Autopilot']);
  assert.equal(db.read('hook'),'custom');
  assert.ok(journal(db).settings[config.key]);
});
test('no hidden fallback to dual mode when a concurrent process removes the journal',async t=>{
  const {db,config,log,updates}=setup(t);
  const raced={...db,write(k,...args){
    db.write(k,...args);
    if(k==='policy')db.write('journal',db.read('journal'),null);
  }};
  assert.equal((await reconcile(raced,config,{log})).status,'changed');
  assert.equal(db.read('hook'),null);
  assert.equal(db.read('journal'),null);
  assert.deepEqual(updates,[]);
});

test('the manifest and standalone startup agree on permission-only defaults',async t=>{
  const props=require('../package.json').contributes.configuration.properties;
  assert.deepEqual(Object.keys(props).filter(k=>props[k].default===true),['kiroAutoApprove.channels.permission']);
  const {db,config,log,updates}=setup(t);
  await autoStart(db,config,{trusted:true,available:true,log});
  assert.equal(journal(db).mode,'policy');
  assert.equal(db.read('policy'),grant);
  for(const k of ['hook','steering','question'])assert.equal(db.read(k),null);
  assert.deepEqual(updates,[]);
});
