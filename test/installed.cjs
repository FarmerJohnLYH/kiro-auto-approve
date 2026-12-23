'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const yaml = require('yaml');
const pkg = require('../package.json');
const { join } = path;

// Neither executeCommand nor Extension.activate is used. Observing startup is
// what catches a missing activation event or an accidental first-run prompt.
exports.run = async () => {
  const { KAA_ROOT:root, KAA_TEST_HOME:home, KAA_PHASE:phase, KIRO_HOME:profile } = process.env;
  console.log('Starting test/installed.cjs', phase);
  assert.ok(['first','restart'].includes(phase));
  assert.equal(path.dirname(home), root);
  assert.equal(profile, join(home,'.kiro'));
  assert.equal(path.relative(profile, fs.realpathSync(profile)), '');
  assert.equal(path.dirname(process.env.KAA_RESULT),root);
  assert.equal(vscode.workspace.isTrusted,true);
  assert.equal(vscode.workspace.workspaceFolders?.length,1);
  assert.equal(path.relative(join(root,'project'),fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath)), '');
  const id = pkg.publisher + '.' + pkg.name;
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, 'Installed VSIX was not found');
  const registry = fs.realpathSync(process.env.KAA_REGISTRY);
  const installation = fs.realpathSync(extension.extensionPath);
  assert.equal(path.relative(registry, path.dirname(installation)), '', 'Not running installed copy');
  assert.equal(extension.packageJSON.version, pkg.version);
  const ide = process.env.KAA_HOST === 'kiro';
  const kiroId = ide ? 'kiro.kiroAgent' : 'kiro.kiro-for-vscode';
  const key = ide ? 'kiroAgent.agentAutonomy' : 'kiroExtension.agentAutonomy';
  const kiro = vscode.extensions.getExtension(kiroId);
  assert.ok(kiro, 'Missing Kiro extension ' + kiroId);

  const policy = join(profile,'settings','permissions.yaml');
  const hook = join(profile,'hooks','kiro-auto-approve.json');
  const journal = join(profile,'kiro-auto-approve','restore-v1.json');
  const config = () => vscode.workspace.getConfiguration();
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (extension.isActive && [policy,journal].every(f=>fs.existsSync(f))) break;
    await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(extension.isActive,'Installed VSIX did not activate on startup');
  assert.equal(config().get(key),'Supervised');
  assert.equal(config().inspect(key)?.globalValue,'Supervised');
  for (const [name,value] of Object.entries({permission:true,hook:false,webview:false})) {
    const setting='kiroAutoApprove.channels.'+name;
    assert.equal(config().inspect(setting)?.defaultValue,value,setting);
    assert.equal(config().get(setting),value,setting);
  }
  const policyText = fs.readFileSync(policy,'utf8');
  assert.deepEqual(yaml.parse(policyText),{rules:[{capability:'all',effect:'allow'}]});
  assert.equal(fs.existsSync(hook),false);
  const saved = JSON.parse(fs.readFileSync(journal,'utf8'));
  assert.equal(saved.mode,'policy');
  assert.equal(saved.setting,null);
  assert.deepEqual(saved.settings,{});
  assert.deepEqual(Object.keys(saved.changes),['policy']);
  assert.equal(saved.changes.policy.after,policyText);
  assert.equal(fs.existsSync(join(profile,'kiro-auto-approve','paused-v1.json')),false);
  assert.equal(config().get('kiroAutoApprove.answerQuestions'),false);
  assert.equal(fs.existsSync(join(profile,'hooks','kiro-auto-approve-questions.json')),false);
  assert.equal(fs.existsSync(join(profile,'steering','kiro-auto-approve-questions.md')),false);
  const available = await vscode.commands.getCommands(true);
  const expected = pkg.contributes.commands.map(c => c.command);
  for (const command of expected) assert.ok(available.includes(command), 'Missing command ' + command);
  fs.writeFileSync(process.env.KAA_RESULT,JSON.stringify({
    ok:true, phase, app:vscode.env.appName, kiro:kiro.id, kiroVersion:kiro.packageJSON.version,
    commands:expected, startupActivated:true, key, previous:'Supervised', current:'Supervised',
    explicitAllowRule:true, permissionHook:false, webview:false, recoveryJournal:true, answerQuestions:false
  }),{flag:'wx'});
};
