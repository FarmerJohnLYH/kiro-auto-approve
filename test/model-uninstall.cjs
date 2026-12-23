'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const vscode=require('vscode');

// Installed in the disposable test driver, not the VSIX. Only this read-only
// two-field probe survives removal of the production extension.
exports.activate=context=>({
  async readModel() {
    const {KAA_HOST:host,KAA_ROOT:root}=process.env;
    assert.ok(['kiro','vscode'].includes(host));
    assert.ok(!vscode.env.remoteName);
    assert.equal(path.relative(path.join(root,'profile','User','globalStorage'),
      path.dirname(context.globalStorageUri.fsPath)),'');
    const id=host==='kiro'?'kiro.kiroAgent':'kiro.kiro-for-vscode';
    const kiro=vscode.extensions.getExtension(id);
    assert.ok(kiro,'Missing Kiro extension');
    const state=await context.globalState._storage.initializeExtensionStorage(true,kiro.id,{});
    assert.ok(state && typeof state==='object' && !Array.isArray(state));
    const prefs={};
    for(const [name,key] of [['model','lastSelectedModelId'],['effort','lastSelectedEffortLevel']]) {
      if (!Object.hasOwn(state,key)) continue;
      assert.ok(state[key]===null || typeof state[key]==='string');
      prefs[name]=state[key];
    }
    return prefs;
  }
});

// These helpers run from the checkout's test entry points, not inside the driver.
exports.probe=async root=>{
  const json=require('jsonc-parser');
  const driver=vscode.extensions.getExtension('local.kaa-test-driver');
  assert.equal(path.relative(path.join(root,'driver'),driver.extensionPath),'');
  const {readModel}=await driver.activate();
  const key='kiroAutoApprove.modelOverride.enabled';
  const settings=path.join(root,'profile','User','settings.json');
  const checkpoint=path.join(root,'model-uninstall.sha256');
  // A missing property and an explicit null hash differently.
  const digest=prefs=>createHash('sha256').update(JSON.stringify(prefs)).digest('hex');
  function flags() {
    const errors=[];
    const saved=json.parse(fs.readFileSync(settings,'utf8').replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
    assert.equal(errors.length,0,'Failed to parse user settings');
    const config=vscode.workspace.getConfiguration();
    return [saved[key],config.inspect(key)?.globalValue,config.get(key)];
  }
  return {readModel,digest,checkpoint,flags};
};
