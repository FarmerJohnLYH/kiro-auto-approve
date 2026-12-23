'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const vscode=require('vscode');
exports.run=async()=>{
  const {KAA_ROOT:root,KAA_RESULT:out,KAA_REGISTRY:dir}=process.env;
  const id='YuanhaoLiu.kiro-auto-approve';
  assert.equal(path.dirname(out),root);
  assert.equal(path.dirname(dir),root);
  const installed=vscode.extensions.getExtension(id);
  assert.equal(path.dirname(installed.extensionPath),dir);
  await installed.activate();
  const {readModel,digest,checkpoint,flags}=await require('./model-uninstall.cjs').probe(root);
  const original=await readModel();
  fs.writeFileSync(checkpoint,digest(original),{flag:'wx',mode:0o600});
  assert.ok(flags().every(v=>v===undefined || v===false),'Override unexpectedly on before test');
  const model=original.model==='claude-sonnet-4.6'?'claude-opus-4.8':'claude-sonnet-4.6';
  const effort=original.effort==='high'?'low':'high';
  for(const [name,value] of Object.entries({model,effort,enabled:true})) {
    await vscode.workspace.getConfiguration().update('kiroAutoApprove.modelOverride.'+name,value,vscode.ConfigurationTarget.Global);
  }
  const expected=digest({model,effort});
  const deadline=Date.now()+15000;
  while(digest(await readModel())!==expected && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(digest(await readModel()),expected,'Production extension did not apply both model and effort');
  assert.deepEqual(flags(),[true,true,true],'Enabled flag must be saved before uninstall');
  // Do not disable the feature, invoke the extension's own rollback, or edit its files.
  await vscode.commands.executeCommand('workbench.extensions.uninstallExtension',id);
  await new Promise(resolve=>setTimeout(resolve,1200));
  fs.writeFileSync(out,JSON.stringify({phase:'uninstall',ok:true,modelOverrideEnabled:true,nativeBothChanged:true}),{flag:'wx'});
};
