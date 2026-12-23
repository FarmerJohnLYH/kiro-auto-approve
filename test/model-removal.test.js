'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict');
const test=require('node:test');
const {spawnSync}=require('node:child_process');
const {store}=require('../src/files');
const {watchRemoval,rememberProfile,enabledKey,releaseModel}=require('../src/model-uninstall');
const pkg=require('../package.json');
const id=pkg.publisher+'.'+pkg.name;
const entry={identifier:{id:id.toLowerCase()},version:'1.0.2'};
function lab(t) {
  const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaa-model-')));
  const root=path.join(temp,'.kiro');
  const profile=path.join(temp,'User','profiles','work');
  fs.mkdirSync(profile,{recursive:true});
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:4}));
  const extension={id,extensionPath:path.join(temp,id+'-1.0.3')};
  const file=path.join(profile,'settings.json');
  const registry=path.join(temp,'extensions.json');
  fs.writeFileSync(registry,JSON.stringify([entry]));
  return {temp,root,profile,file,extension,registry};
}
test('a same-ID upgrade, malformed registry and unrelated profile never trigger cleanup',async t=>{
  const {profile,file,extension,registry}=lab(t);
  const custom=path.join(profile,'extensions.json');
  fs.writeFileSync(custom,JSON.stringify([entry]));
  let count=0;
  const watcher=watchRemoval(extension,file,()=>count++);
  try {
    fs.writeFileSync(registry,'[]');
    for(const text of [JSON.stringify([{...entry,version:'1.0.3'}]),'[{','[{}]']){
      fs.writeFileSync(custom,text);
      await delay(220);
      assert.equal(count,0);
    }
    fs.writeFileSync(custom,'[]');
    for(let n=0;n<60&&!count;n++)await delay(50);
    assert.equal(count,1);
    fs.writeFileSync(custom,'[]');
    await delay(220);
    assert.equal(count,1);
  }finally{watcher.dispose();}
});
test('a missing registration is never treated as a confirmed removal',t=>{
  const {registry,extension,file}=lab(t);
  fs.writeFileSync(registry,'[]');
  assert.equal(watchRemoval(extension,file,()=>assert.fail()),undefined);
});
test('packaged post-uninstall also disables the switch with no approval journal, preserves choices and comments',t=>{
  const {temp,root,file}=lab(t), db=store(root);
  fs.writeFileSync(file,'\uFEFF{\n// preserved\n"'+enabledKey+'":true,"kiroAutoApprove.modelOverride.model":"auto","other":42,\n}');
  rememberProfile(db,file,true);
  const result=spawnSync(process.execPath,['./dist/uninstall.js','--type=extension-post-uninstall'],
    {env:{...process.env,HOME:temp,USERPROFILE:temp,KIRO_HOME:root},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const data=fs.readFileSync(file,'utf8');
  assert.match(data,/^\uFEFF\{\n\/\/ preserved/);
  assert.ok(data.includes('"'+enabledKey+'":false'));
  assert.ok(data.includes('"kiroAutoApprove.modelOverride.model":"auto","other":42'));
  assert.equal(db.read('modelProfiles'),null);
});
test('an unavailable native service does not prevent switching off, and vice versa',async()=>{
  let disabled=0,restored=0;
  await assert.rejects(releaseModel({hasBackup:()=>true,sync:async()=>{throw Error('offline');}},()=>disabled++,()=>{}),/offline/);
  await assert.rejects(releaseModel({hasBackup:()=>true,sync:async()=>{restored++;}},()=>{throw Error('locked');},()=>{}),/locked/);
  assert.equal(disabled,1);
  assert.equal(restored,1);
});
test('installed bundle contains no status bar registration or manual uninstall prompt',()=>{
  for(const name of ['extension','webview-launch']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../dist',name+'.js'),'utf8'),/createStatusBarItem|\.part\.statusbar/);
  }
  assert.doesNotMatch(JSON.stringify(pkg.contributes),/卸载前/);
});

// Run the real packaged entry point with an isolated, in-memory editor API.
// A partial rollback must not accidentally opt out of releasing model control.
for (const name of ['Kiro','Visual Studio Code'])for(const mode of ['selected','native','hook-only'])test(name+' '+mode+' uninstall restores active settings with no status API',async t=>{
  const {temp,profile,extension,registry}=lab(t);
  const previous=process.env.KAA_TEST_HOME;
  process.env.KAA_TEST_HOME=temp;
  const settings={[enabledKey]:mode!=='hook-only','kiroAutoApprove.modelOverride.model':'auto','kiroAutoApprove.modelOverride.effort':'medium',
    [(name==='Kiro'?'kiroAgent':'kiroExtension')+'.agentAutonomy']:'Supervised'};
  const initial={lastSelectedModelId:'original',lastSelectedEffortLevel:'low',other:42};
  let native={...initial},removed=0,cancel=true,changed;
  const saved=new Map(),commands=new Map(),errors=[];
  const disposable={dispose(){}};
  const context={extension,extensionPath:extension.extensionPath,extensionMode:3,subscriptions:[],
    globalStorageUri:{fsPath:path.join(profile,'globalStorage',id)},
    globalState:{get:k=>saved.get(k),update:async(k,v)=>v?saved.set(k,v):saved.delete(k),
      _storage:{initializeExtensionStorage:async()=>({...native}),setValue:async(_,__,v)=>{native={...v};},onDidChangeStorage:()=>disposable}}};
  t.after(()=>{
    for(const d of context.subscriptions)d.dispose();
    if(previous===undefined)delete process.env.KAA_TEST_HOME;else process.env.KAA_TEST_HOME=previous;
  });
  const api={ExtensionMode:{Test:3},ConfigurationTarget:{Global:1},env:{appName:name},
    workspace:{textDocuments:[],isTrusted:true,onDidGrantWorkspaceTrust:()=>disposable,onDidChangeConfiguration:fn=>{changed=fn;return disposable;},
      getConfiguration(section){return {get:(k,f)=>settings[section?section+'.'+k:k]??f,
        inspect:k=>({globalValue:settings[k]}),update:async(k,v)=>{settings[k]=v;}};}},
    commands:{registerCommand(k,fn){commands.set(k,fn);return disposable;},getCommands:async()=>['workbench.extensions.uninstallExtension'],
      executeCommand:async(k,target)=>{assert.equal(target,id);assert.equal(settings[enabledKey],false);assert.deepEqual(native,initial);removed++;}},
    extensions:{getExtension:id=>({id}),onDidChange:()=>disposable},
    window:{createOutputChannel:()=>({...disposable,appendLine(){},show(){}}),showErrorMessage:async m=>{errors.push(m);},
      showQuickPick:async items=>cancel?undefined:items.filter(x=>x.key!=='hook'),showWarningMessage:async()=>true}};
  const Module=require('node:module');
  const m=new Module(path.resolve(__dirname,'../dist/extension.js'));
  m.filename=m.id;
  m.require=k=>k==='vscode'?api:require(k);
  m._compile(fs.readFileSync(m.filename,'utf8'),m.filename);
  const driver=m.exports.activate(context);
  await driver.settle();
  assert.deepEqual(errors,[]);
  assert.deepEqual(native,mode==='hook-only'?initial:{lastSelectedModelId:'auto',lastSelectedEffortLevel:'medium',other:42});
  assert.equal(driver.config.inspect().value,'Supervised');
  assert.equal(driver.inspect().mode,'权限');
  assert.equal(driver.inspect().issue,false);
  for(const key of ['hook','question','steering'])assert.equal(driver.db.read(key),null);
  assert.deepEqual(JSON.parse(driver.db.read('journal')).settings,{});
  const key='kiroAutoApprove.channels.hook';
  settings[key]=true;
  changed({affectsConfiguration:section=>key===section||key.startsWith(section+'.')});
  await driver.settle();
  assert.equal(driver.config.inspect().value,'Autopilot');
  assert.equal(driver.inspect().mode,'双通道');
  if(mode!=='selected'){
    fs.writeFileSync(registry,'[]');
    for(let i=0;i<60 && driver.config.inspect().value!=='Supervised';i++)await delay(50);
    await driver.settle();
    assert.equal(driver.config.inspect().value,'Supervised');
    assert.deepEqual(native,initial);
    assert.equal(settings[enabledKey],false);
    assert.deepEqual(errors,[]);
    assert.equal(saved.size,0);
    return;
  }
  await commands.get('kiroAutoApprove.uninstall')();
  assert.equal(removed,0);
  assert.equal(settings[enabledKey],true);
  cancel=false;
  await commands.get('kiroAutoApprove.uninstall')();
  assert.deepEqual(errors,[]);
  assert.equal(removed,1);
  assert.equal(saved.size,0);
  assert.ok(driver.db.read('hook'));
  assert.equal(driver.db.read('policy'),null);
});
