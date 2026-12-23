'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const vscode=require('vscode');
exports.run=async()=>{
  const {KAA_ROOT:root,KAA_RESULT:out,KIRO_HOME:dir,KAA_HOST:host}=process.env;
  assert.equal(path.dirname(out),root);
  assert.equal(dir,path.join(root,'home','.kiro'));
  assert.ok(!vscode.extensions.getExtension('YuanhaoLiu.kiro-auto-approve'));
  const {readModel,digest,checkpoint,flags}=await require('./model-uninstall.cjs').probe(root);
  const expected=fs.readFileSync(checkpoint,'utf8');
  assert.match(expected,/^[a-f0-9]{64}$/);
  const disabled=()=>flags().every(v=>v===undefined || v===false);
  const key=(host==='kiro'?'kiroAgent':'kiroExtension')+'.agentAutonomy';
  const remaining=['settings/permissions.yaml','hooks/kiro-auto-approve.json','kiro-auto-approve/restore-v1.json'];
  const ready=()=>!remaining.some(name=>fs.existsSync(path.join(dir,name))) &&
    fs.existsSync(path.join(dir,'kiro-auto-approve/paused-v1.json')) &&
    vscode.workspace.getConfiguration().inspect(key)?.globalValue==='Supervised';
  const deadline=Date.now()+35000;
  while(Date.now()<deadline && (!ready() || !disabled() || digest(await readModel())!==expected))await new Promise(r=>setTimeout(r,250));
  assert.ok(ready(),'Uninstall rollback incomplete: '+remaining.filter(name=>fs.existsSync(path.join(dir,name))).join(',')+' '+vscode.workspace.getConfiguration().get(key));
  assert.ok(disabled(),'Model override flag remained enabled after uninstall (disk, global, effective): '+JSON.stringify(flags()));
  assert.equal(digest(await readModel()),expected,'Native Kiro model or effort remained changed after uninstall');
  fs.unlinkSync(checkpoint);
  fs.writeFileSync(out,JSON.stringify({phase:'removed',ok:true,modelOverrideDisabled:true,nativeModelAndEffortRestored:true,restored:'Supervised',hookRemoved:true,policyRemoved:true}),{flag:'wx'});
};
