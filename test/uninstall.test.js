'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {store}=require('../src/files');
const {autoStart}=require('../src/startup');
const {questions,journal}=require('../src/controller');
const {cleanup}=require('../src/uninstall');
const silent=()=>{};
async function lab(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'auto-undo-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const root=path.join(home,'.kiro'),db=store(root);
  const policy='# mine\nrules:\n  - capability: shell\n    effect: ask\n';
  db.write('policy',null,policy);
  const paths=[];
  for(const key of ['kiroAgent.agentAutonomy','kiroExtension.agentAutonomy']) {
    const file=path.join(home,key,'User','settings.json');
    paths.push(file);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    let value=paths.length===1?'Supervised':undefined;
    const config={key,settingsFile:file,inspect:()=>({value:value??'Supervised',global:value}),
      update(v){value=v;fs.writeFileSync(file,'\uFEFF{\r\n// keep\r\n"other":1,"'+key+'":"'+v+'",\r\n}');}};
    await autoStart(db,config,{trusted:true,available:true,mode:'both',log:silent});
  }
  questions(db,true,silent);
  return {home,root,db,policy,paths};
}
test('packaged uninstall restores both editors, custom home, questions and original YAML twice',async t=>{
  const {home,root,db,policy,paths}=await lab(t);
  for(let i=0;i<2;i++){
    const script=require('../package.json').scripts['vscode:uninstall'].split(' ')[1];
    const r=spawnSync(process.execPath,[script],{env:{...process.env,HOME:home,USERPROFILE:home,KIRO_HOME:root},encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    for(const k of ['question','steering','journal','hook'])assert.equal(db.read(k),null);
    assert.equal(db.read('policy'),policy);assert.ok(db.read('paused'));
    paths.forEach((p,i)=>{
      const s=fs.readFileSync(p,'utf8');
      assert.ok(s.startsWith('\uFEFF'));assert.match(s,/keep/);assert.match(s,/"other":1/);
      if(i===0)assert.match(s,/"Supervised"/);else assert.doesNotMatch(s,/agentAutonomy/);
    });
  }
});
test('external edits survive and do not prevent independent cleanup',async t=>{
  const {root,db,paths}=await lab(t);
  const custom=db.read('policy')+'# custom\n';
  db.write('policy',db.read('policy'),custom);
  fs.writeFileSync(paths[0],'{"kiroAgent.agentAutonomy":"Manual"}');
  await assert.rejects(cleanup(root,silent));
  assert.equal(db.read('policy'),custom);assert.equal(db.read('hook'),null);
  assert.equal(db.read('question'),null);assert.ok(journal(db).changes.policy);
  assert.match(fs.readFileSync(paths[0],'utf8'),/Manual/);
  assert.doesNotMatch(fs.readFileSync(paths[1],'utf8'),/Autopilot/);
});
test('no backup leaves user-owned policy and hook untouched',async t=>{
  const {root,db}=await lab(t);
  db.write('journal',db.read('journal'),null);
  const before=db.read('policy');
  await cleanup(root,silent);
  assert.equal(db.read('policy'),before);assert.ok(db.read('hook'));
});
const {choose}=require('../src/remove-options');
test('all 64 combinations of Hook, permissions, two editors and question files',async t=>{
 for(let mask=0;mask<64;mask++){
   const {db,root,paths}=await lab(t);
   const keys=['hook','policy','kiroAgent.agentAutonomy','kiroExtension.agentAutonomy','question','steering'];
   const selected=k=>Boolean(mask&(1<<keys.indexOf(k)));
   const ui={showQuickPick(items,opts){
     assert.equal(items.length,6);assert.ok(opts.canPickMany&&items.every(x=>x.picked));
     return items.filter(item=>selected(item.key));
   },showWarningMessage:()=>true};
   await choose(db,ui,async()=>cleanup(root,silent));
   for(const k of ['hook','question','steering'])assert.equal(db.read(k)===null,selected(k));
   assert.equal(!db.read('policy').includes('effect: allow'),selected('policy'));
   paths.forEach((p,i)=>assert.equal(!fs.readFileSync(p,'utf8').includes('Autopilot'),selected(keys[i+2])));
   assert.equal(db.read('selection'),null);
   assert.equal(db.read('journal'),null);
 }
});
test('cancelled and failed uninstall leave no selection behind',async t=>{
 const {db}=await lab(t);
 const raw=db.read('journal');
 await choose(db,{showQuickPick:()=>undefined},()=>assert.fail());
 await choose(db,{showQuickPick:()=>[],showWarningMessage:()=>undefined},()=>assert.fail());
 await assert.rejects(choose(db,{showQuickPick:()=>[],showWarningMessage:()=>true},async()=>{throw Error('cancel');}));
 assert.equal(db.read('selection'),null);assert.equal(db.read('journal'),raw);
});
test('pre-uninstall rollback uses active editor and preserves skipped items across the host hook',async t=>{
 const {root,db,paths}=await lab(t);
 let value='Autopilot';
 const config={key:'kiroAgent.agentAutonomy',inspect:()=>({global:value}),update:v=>{value=v;}};
 const ui={showQuickPick:items=>items.filter(x=>!['question','policy'].includes(x.key)),showWarningMessage:()=>true};
 await choose(db,ui,()=>cleanup(root,silent,{db,config}));
 assert.equal(value,'Supervised');
 assert.equal(db.read('hook'),null);
 assert.ok(db.read('question'));
 assert.equal(db.read('steering'),null);
 assert.doesNotMatch(fs.readFileSync(paths[1],'utf8'),/Autopilot/);
 await cleanup(root,silent);
 assert.match(db.read('policy'),/effect: allow/);
 assert.ok(db.read('question'));
 assert.equal(db.read('selection'),null);
});
test('post-uninstall keeps wildcard syntax fix but removes managed all/allow',async t=>{
  const {root,db}=await lab(t);
  const raw='rules:\n  - capability: shell\n    effect: ask\n    match:\n      - *\n';
  db.write('policy',db.read('policy'),raw);
  const config={key:'kiroExtension.agentAutonomy',inspect:()=>({value:'Autopilot',global:'Autopilot'})};
  await require('../src/channels').reconcile(db,config,{policy:true,hook:true,log:silent});
  assert.equal(db.read('backup'),raw);
  assert.match(db.read('policy'),/capability: all/);
  await cleanup(root);
  assert.equal(db.read('policy'),raw.replace('- *','- "*"'));
  assert.equal(db.read('backup'),raw);
});
