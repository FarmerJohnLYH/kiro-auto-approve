'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const vscode = require('vscode');
const yaml = require('yaml');
const pkg = require('../package.json');

// Exercise the public settings in the disposable user profile. Observe only
// the two model preferences via the extension's test driver, never editor state.
async function checkModelOverride(driver, report) {
  const { KAA_MODEL_CHECKPOINT:file, KAA_ROOT:root, KAA_TEST_HOME:home } = process.env;
  assert.equal(home,path.join(root,'dev-home'));
  assert.equal(file,path.join(root,'model-initial.sha256'));
  assert.ok(!vscode.env.remoteName && vscode.workspace.isTrusted);
  assert.equal(typeof driver.modelPreferences,'function');
  const key = name => 'kiroAutoApprove.modelOverride.' + name;
  const defaults = {enabled:false,model:'auto',effort:'inherit'};
  const first = {model:'claude-sonnet-4.6',effort:'high'};
  const second = {model:'claude-opus-4.8',effort:'xhigh'};
  const settings = () => vscode.workspace.getConfiguration();
  function checkControls(values) {
    for (const [name,value] of Object.entries(values)) {
      const setting = key(name);
      const meta = settings().inspect(setting);
      assert.equal(meta?.defaultValue,defaults[name], 'Unexpected default ' + setting);
      assert.equal(settings().get(setting),value, 'Unexpected setting ' + setting);
      assert.equal(meta.globalValue,values === defaults ? undefined : value);
    }
  }
  async function set(name,value) {
    await settings().update(key(name),value,vscode.ConfigurationTarget.Global);
    await driver.settle();
    assert.equal(settings().inspect(key(name))?.globalValue,value,'Setting not persisted: ' + name);
  }
  function digest({model,effort}) {
    assert.ok([model,effort].every(v => v == null || typeof v === 'string'));
    return createHash('sha256').update(JSON.stringify([model,effort])).digest('hex');
  }
  async function waitFor(expected,label) {
    // Configuration change events can reach the host after update() resolves.
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await driver.settle();
      if (digest(await driver.modelPreferences()) === expected) return;
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error('Kiro preference readback failed: ' + label);
  }
  if (report.phase === 'regression') {
    checkControls(defaults);
    const initial = digest(await driver.modelPreferences());
    fs.writeFileSync(file, initial, {flag:'wx',mode:0o600});
    await set('model',first.model);
    await set('effort',first.effort);
    await waitFor(initial,'disabled');
    report.tests.push('model-override-default-off');
    await set('enabled',true);
    await waitFor(digest(first),'enabled');
    checkControls({enabled:true,...first});
    report.tests.push('model-override-enable');
    await set('model',second.model);
    await waitFor(digest({...first,model:second.model}),'model changed');
    await set('effort',second.effort);
    await waitFor(digest(second),'effort changed');
    checkControls({enabled:true,...second});
    report.tests.push('model-override-change');

    // Ask the actual Kiro extension, when active in an unsigned-in profile,
    // to persist a new native selection and observe both sides of the change.
    const command = 'kiro.agentModels.setLastSelectedModel';
    report.nativeChange = 'command-unavailable';
    if ((await vscode.commands.getCommands(true)).includes(command)) {
      await vscode.commands.executeCommand(command,{modelId:'auto'});
      const deadline = Date.now()+2500;
      report.nativeChange = 'transition-not-observed';
      while (Date.now() < deadline) {
        if ((await driver.modelPreferences()).model === 'auto') {
          await waitFor(digest(second),'priority after Kiro native change');
          report.nativeChange = 'observed-and-reconciled';
          report.tests.push('model-override-native-priority');
          break;
        }
        await new Promise(r=>setTimeout(r,20));
      }
      await waitFor(digest(second),'native command final state');
    }
    return; // Verify the persisted preference in the next real editor process.
  }
  const initial = fs.readFileSync(file,'utf8');
  assert.match(initial,/^[a-f0-9]{64}$/);
  checkControls({enabled:true,...second});
  await waitFor(digest(second),'after restart');
  report.tests.push('model-override-restart');
  await set('enabled',false);
  await waitFor(initial,'disabled after restart');
  for (const name of ['model','effort','enabled']) await set(name,undefined);
  checkControls(defaults);
  await waitFor(initial,'reset to defaults');
  fs.unlinkSync(file);
  report.tests.push('model-override-restore');
}

exports.run = async () => {
  const { KAA_ROOT:root, KAA_TEST_HOME:home, KAA_PHASE:phase, KIRO_HOME:profile } = process.env;
  console.log('Starting test/ide.cjs',phase);
  assert.ok(['regression','opt-out'].includes(phase));
  assert.equal(path.dirname(home),root);
  assert.equal(profile,path.join(home,'.kiro'));
  assert.equal(path.relative(profile,fs.realpathSync(profile)),'');
  assert.equal(path.dirname(process.env.KAA_RESULT),root);
  assert.equal(vscode.workspace.isTrusted,true);
  assert.equal(vscode.workspace.workspaceFolders?.length,1);
  assert.equal(path.relative(path.join(root,'project'),fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath)),'');
  const ext = vscode.extensions.getExtension(pkg.publisher + '.' + pkg.name);
  const api = await ext.activate();
  assert.ok(api, 'Test-only API missing');
  const { db, config } = api;
  const host = process.env.KAA_HOST;
  const key = host === 'kiro' ? 'kiroAgent.agentAutonomy' : 'kiroExtension.agentAutonomy';
  const pref = 'kiroAutoApprove.answerQuestions';
  assert.equal(config.key,key);
  assert.equal(db.name('policy'),path.join(profile,'settings','permissions.yaml'));
  assert.ok(config.available(), 'Expected official Kiro extension on workspace host');
  await api.settle();
  assert.equal(vscode.workspace.getConfiguration().get(pref),false);
  assert.equal(db.read('question'),null);
  assert.equal(db.read('steering'),null);
  const report = {phase, app:vscode.env.appName, version:vscode.version, key, tests:[]};
  const finish = () => fs.writeFileSync(process.env.KAA_RESULT, JSON.stringify({...report,ok:true}),{flag:'wx'});
  const paused = () => fs.existsSync(path.join(profile,'kiro-auto-approve','paused-v1.json'));
  const allow = {rules:[{capability:'all',effect:'allow'}]};
  if (phase === 'opt-out') {
    assert.ok(paused(),'Restore did not persist across restart');
    assert.equal(config.inspect().value,'Supervised');
    for (const key of ['policy','hook','journal']) assert.equal(db.read(key),null);
    report.tests.push('opt-out-survives-restart');
    await checkModelOverride(api,report);
    assert.ok(paused());
    assert.equal(config.inspect().value,'Supervised');
    for (const key of ['policy','hook','journal']) assert.equal(db.read(key),null);
    return finish();
  }
  assert.equal(config.inspect().value,'Supervised');
  assert.equal(api.inspect().mode,'权限');
  assert.equal(db.read('hook'),null);
  const prefs=()=>vscode.workspace.getConfiguration('kiroAutoApprove.channels');
  const defaults={permission:true,hook:false,webview:false};
  for(const [k,v] of Object.entries(defaults))assert.equal(prefs().get(k),v);
  const setChannel=async(k,v,expectedMode)=>{
    await prefs().update(k,v,vscode.ConfigurationTarget.Global);
    const deadline=Date.now()+10000;
    do {
      await api.settle();
      if (prefs().get(k)===(v??defaults[k]) && api.inspect().mode===expectedMode)break;
      await new Promise(r=>setTimeout(r,80));
    }while(Date.now()<deadline);
    assert.equal(prefs().get(k),v??defaults[k]);
    assert.equal(api.inspect().mode,expectedMode);
    assert.equal(db.read('question'),null);
    assert.equal(db.read('steering'),null);
  };
  const original=db.read('policy');
  assert.deepEqual(yaml.parse(original),allow);
  assert.deepEqual(JSON.parse(db.read('journal')).settings,{});
  await setChannel('webview',true,'权限');
  await setChannel('webview',undefined,'权限');
  assert.equal(config.inspect().value,'Supervised');
  assert.equal(db.read('policy'),original);
  await setChannel('hook',true,'双通道');
  assert.equal(db.read('policy'),original);
  assert.equal(config.inspect().value,'Autopilot');
  assert.equal(JSON.parse(db.read('journal')).setting.before,'Supervised');
  const hook=db.read('hook');
  assert.equal(JSON.parse(hook).hooks[0].trigger,'PermissionRequest');
  await setChannel('permission',false,'Hook');
  assert.equal(db.read('policy'),null);
  assert.equal(db.read('hook'),hook);
  await setChannel('permission',undefined,'双通道');
  assert.equal(db.read('hook'),hook);
  await setChannel('hook',undefined,'权限');
  assert.equal(config.inspect().value,'Supervised');
  assert.equal(db.read('hook'),null);
  assert.deepEqual(JSON.parse(db.read('journal')).settings,{});
  report.tests.push('native-approval-checkboxes','permission-only-default','hook-opt-in-restores-autonomy');
  assert.deepEqual(yaml.parse(db.read('policy')),allow);
  assert.equal(paused(),false);
  await api.restore();
  assert.ok(paused());
  assert.equal(config.inspect().value,'Supervised');
  assert.equal(db.read('journal'),null);
  assert.equal(db.read('hook'),null);
  report.tests.push('first-launch','restore-pauses-activation');
  const policy = '# keep me\nrules:\n  - capability: shell\n    match: ["private *"]\n    effect: deny\n';
  db.write('policy',db.read('policy'),policy);
  const normal = await api.enable('both');
  assert.equal(paused(),false);
  report.tests.push('manual-enable-clears-pause');
  console.log('Editor path',normal);
  assert.equal(config.inspect().value,'Autopilot');
  assert.ok(db.read('policy').includes('# keep me'));
  assert.deepEqual(yaml.parse(db.read('policy')).rules.at(-1),{capability:'all',effect:'allow'});
  assert.equal(yaml.parse(db.read('policy')).rules[0].effect,'deny');
  assert.equal(JSON.parse(db.read('hook')).hooks[0].trigger,'PermissionRequest');
  assert.equal(api.inspect().mode,'双通道');
  assert.equal(db.read('question'),null);
  report.tests.push('dual-policy-hook','retain-deny','default-off');
  report.usedEditor = normal.some(s=>s.includes('编辑器保存并回读通过'));
  await api.restore();
  assert.equal(config.inspect().value,'Supervised');
  assert.equal(db.read('policy'),policy);
  assert.equal(db.read('hook'),null);
  assert.equal(db.read('journal'),null);
  report.tests.push('exact-restore');
  const fallback = await api.enable('policy',true);
  assert.ok(fallback.some(s=>s.includes('自动回退')));
  assert.equal(api.inspect().mode,'权限');
  assert.equal(config.inspect().value,'Supervised');
  await api.restore();
  report.tests.push('editor-failure-direct-write');
  await api.enable('hook');
  assert.equal(api.inspect().mode,'Hook');
  assert.equal(db.read('policy'),policy);
  const change = async value => {
    await vscode.workspace.getConfiguration().update(pref,value,vscode.ConfigurationTarget.Global);
    for (let i=0;i<80;i++) {
      await api.settle();
      if (!!db.read('question')===value && !!db.read('steering')===value) return;
      await new Promise(r=>setTimeout(r,50));
    }
    throw Error('Question preference did not propagate');
  };
  await change(true);
  assert.match(db.read('steering'),/自行决定/);
  assert.ok(new RegExp(JSON.parse(db.read('question')).hooks[0].matcher).test('user_input'));
  await api.restore();
  assert.ok(db.read('question'));
  await change(false);
  assert.equal(db.read('question'),null);
  assert.equal(db.read('hook'),null);
  assert.equal(db.read('policy'),policy);
  report.tests.push('hook-only','toggle-question-on-off','independent-restore');
  db.write('policy',policy,null);
  await api.enable('both');
  assert.deepEqual(yaml.parse(db.read('policy')),allow);
  await api.restore();
  assert.equal(db.read('policy'),null);
  assert.equal(db.read('journal'),null);
  assert.ok(paused());
  report.tests.push('new-rule','undo-new-files');
  await checkModelOverride(api,report);
  assert.ok(paused());
  assert.equal(config.inspect().value,'Supervised');
  for (const key of ['policy','hook','journal']) assert.equal(db.read(key),null);
  finish();
};
