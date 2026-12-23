'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {owned,workbench,chatDocument,launchOptions} = require('../dist/webview-launch');
const {workspace} = require('../src/webview');

const owner='kiro.kiro-for-vscode';
const main='vscode-file://vscode-app/path/out/vs/code/electron-browser/workbench/workbench.html';
const base='vscode-webview://unique-id/index.html?extensionId=';
const child='vscode-webview://unique-id/fake.html?id=a';
function frame(outer=base+owner,page=main,inner=child,nested=false) {
  const root={url:()=>page};
  const wrapper={parentFrame:()=>nested?{}:root,url:()=>outer};
  return {parentFrame:()=>wrapper,page:()=>({mainFrame:()=>root,url:root.url}),url:()=>inner};
}
test('bundled driver limits access to the editor, owner and direct descendant only',()=>{
  const f=frame();
  assert.ok(workbench(f.page()));
  assert.ok(owned(f,owner));
  assert.ok(owned(frame(base+'kiro.kiroAgent'),'kiro.kiroagent'));
  for (const invalid of [base+'kiro.kiroAgent',base+owner+'&extensionId=other',base+owner+'.fake',base+'other',
    'https://example.org/index.html?extensionId='+owner]) assert.equal(owned(frame(invalid),owner),false);
  assert.equal(workbench(frame(undefined,'https://example.org/workbench.html').page()),false);
  assert.equal(owned(frame(undefined,main,'https://example.org/fake.html'),owner),false);
  assert.equal(owned(frame(undefined,main,child,true),owner),false);
  assert.equal(owned(frame(base+'other'),'other'),false);
});
test('only the packaged Kiro chat entrypoints qualify',()=>{
  const root='https://file+.vscode-resource.vscode-cdn.net/extension/packages/kiro-ui-agent-chat/dist/';
  const check=src=>require('node:vm').runInNewContext('('+chatDocument.toString()+')()',{URL,document:{scripts:[{src}]}});
  for(const entry of ['session-view','session-manager','standalone']) assert.equal(check(root+entry+'/main.js'),true);
  for(const src of ['https://example.org/'+root+'session-view/main.js',root+'workflow-runs/main.js',root+'session-view/main.js.bak','']) assert.equal(check(src),false);
});
test('launch uses an isolated pipe without trust switches, shell or account exports',()=>{
  const input={exe:'/editor',profile:'/tmp/unique',registry:'/plugins',project:'/a & b',token:'t',stamp:'s'};
  const option=launchOptions(input,{VSCODE_IPC_HOOK_CLI:'x',ELECTRON_RUN_AS_NODE:'1',VSCE_PAT:'test',HOME:'home'});
  assert.deepEqual(option.env,{HOME:'home',KAA_VIEW_TOKEN:'t',KAA_VIEW_WORKSPACE:'s'});
  assert.ok(option.pipe && option.ignoreDefaultArgs);
  assert.ok(option.args.includes('--remote-debugging-pipe'));
  assert.equal(option.args.at(-1),input.project);
  assert.doesNotMatch(option.args.join(' '),/--(?:remote-debugging-port|disable-workspace-trust|no-sandbox|disable-web-security)/);
});
test('empty, untrusted, virtual and multi-root folders have no desktop target',()=>{
  const dir={uri:{scheme:'file',fsPath:'/tmp/foo'}};
  const ws={isTrusted:true,workspaceFolders:[dir]};
  assert.equal(workspace(ws),dir.uri.fsPath);
  for(const diff of [{isTrusted:false},{workspaceFolders:[]},{workspaceFolders:[dir,dir]},{workspaceFile:{}},{workspaceFolders:[{uri:{scheme:'vscode-remote'}}]}]) assert.equal(workspace({...ws,...diff}),undefined);
});
test('isolated marker has no UI and is withdrawn when trust, folder or extension changes',()=>{
  const {markWindow,folderStamp}=require('../src/webview');
  const token='a'.repeat(32);
  const env={KAA_VIEW_TOKEN:token,KAA_VIEW_WORKSPACE:folderStamp(process.cwd())};
  const dir={uri:{scheme:'file',fsPath:process.cwd()}};
  const listeners=new Set(),rules=new Set();
  const listen=cb=>{const wrapped=()=>cb();listeners.add(wrapped);return {dispose(){listeners.delete(wrapped);}};};
  const refresh=()=>listeners.forEach(cb=>cb());
  const ws={workspaceFolders:[dir],isTrusted:false,onDidGrantWorkspaceTrust:listen,onDidChangeWorkspaceFolders:listen};
  const vscode={env:{},workspace:ws,extensions:{onDidChange:listen},window:{
    createTextEditorDecorationType(options){
      rules.add(options);
      return {dispose(){rules.delete(options);}};
    }
  }};
  let enabled=true;
  const config={available:()=>enabled};
  const marker=markWindow(vscode,config,env);
  assert.equal(rules.size,0);
  ws.isTrusted=true; refresh();
  assert.deepEqual([...rules],[{after:{contentText:'kaa-window-'+token}}]);
  ws.workspaceFolders=[{uri:{scheme:'file',fsPath:__dirname}}];refresh();
  assert.equal(rules.size,0);
  ws.workspaceFolders=[dir];refresh();
  assert.equal(rules.size,1);
  enabled=false;refresh();
  assert.equal(rules.size,0);
  enabled=true;refresh();
  assert.equal(rules.size,1);
  marker.dispose();
  assert.equal(rules.size,0);
  assert.equal(listeners.size,0);
  for(const delta of [{KAA_VIEW_TOKEN:'bad'},{KAA_VIEW_WORKSPACE:'b'.repeat(64)}]){
    const bad=markWindow(vscode,config,{...env,...delta});
    assert.equal(rules.size,0);
    bad.dispose();
  }
  vscode.env.remoteName='ssh-remote';
  markWindow(vscode,config,env).dispose();
  assert.equal(rules.size,0);
});
test('only exact live scoped CSS markers qualify in a renderer without a status bar',()=>{
  const {windowMarker}=require('../dist/webview-launch');
  const token='a'.repeat(32);
  const accepted={selectorText:'.monaco-editor .ced-1-TextEditorDecorationType7-4::after',style:{content:'"kaa-window-'+token+'"'}};
  const check=(rule,disabled=false)=>require('node:vm').runInNewContext('('+windowMarker.toString()+')(token)',{
    token,document:{head:{querySelectorAll:()=>[{sheet:{disabled,cssRules:[rule]}}]}}
  });
  assert.equal(check(accepted),true);
  assert.equal(check(accepted,true),false);
  assert.equal(check({...accepted,selectorText:'body::after'}),false);
  assert.equal(check({...accepted,style:{content:'"kaa-window-'+token+'0"'}}),false);
});
