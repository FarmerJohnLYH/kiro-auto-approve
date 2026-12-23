'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomBytes,createHash} = require('node:crypto');
const {fork} = require('node:child_process');
const {createLedger} = require('./webview-stats');

const phases = {idle:'未打开',launch:'启动中',open:'已建立本地管道',waiting:'等待独立窗口确认项目和工作区信任',
  chat:'等待识别 Kiro 聊天界面',active:'已识别 Kiro 聊天界面',failed:'界面适配失败，已暂停',stopped:'已停止',closed:'窗口已关闭'};
function folderStamp(project) {
  const real = fs.realpathSync(project);
  return createHash('sha256').update(process.platform==='linux'?real:real.toLowerCase()).digest('hex');
}
function workspace(ws) {
  const list=ws.workspaceFolders;
  if (ws.isTrusted && list?.length===1 && list[0].uri.scheme==='file' && !ws.workspaceFile) return list[0].uri.fsPath;
}
// Bind the isolated renderer to this trusted extension host without adding UI.
// Registration creates a window-local CSS rule. We never apply it to any range.
function markWindow(vscode,config,env=process.env) {
  const {KAA_VIEW_TOKEN:token,KAA_VIEW_WORKSPACE:stamp}=env;
  if (!/^[0-9a-f]{32}$/.test(token) || !/^[0-9a-f]{64}$/.test(stamp) || vscode.env.remoteName)
    return {dispose(){}};
  const ws=vscode.workspace;
  let proof;
  function refresh() {
    proof?.dispose();
    proof=undefined;
    try {
      const folder=workspace(ws);
      if (!folder || !config.available() || folderStamp(folder)!==stamp) return;
      proof=vscode.window.createTextEditorDecorationType({after:{contentText:'kaa-window-'+token}});
    } catch { /* No proof, no scans. */ }
  }
  const events=[ws.onDidChangeWorkspaceFolders(refresh),ws.onDidGrantWorkspaceTrust(refresh),
    vscode.extensions.onDidChange(refresh)];
  refresh();
  return {dispose(){for(const event of events)event.dispose();proof?.dispose();}};
}
function location(vscode) {
  if (process.platform!=='darwin') return process.execPath;
  const bin=path.resolve(vscode.env.appRoot,'../../MacOS');
  const name=fs.readdirSync(bin).find(name=>/^(?:Electron|Kiro|Code|Visual Studio Code)$/i.test(name));
  if (!name) throw Error('未识别当前 macOS 编辑器的可执行文件。');
  return path.join(bin,name);
}
function companion({vscode,context,config,log,permissions}) {
  let state='idle',worker,timer,ledger=createLedger();
  function set(to) {
    state=to;
    if (to==='failed') void vscode.window.showWarningMessage('Kiro Auto Approve · 界面适配失败。原有权限配置仍保留，请查看输出。');
    log('Webview · '+phases[to]);
  }
  function summary() {
    const s=ledger.snapshot();
    return ['Webview · '+phases[state],
      '可点击 '+s.clickable+'，已点击 '+s.clicked+'，获宿主确认 '+s.approved+'，有按钮后拒绝 '+s.deniedWithButton,
      '无按钮直接拒绝 '+s.directDenied+'，拒绝但按钮历史待证 '+s.deniedUnverified+'，超时 '+s.timeouts,
      '提问 '+s.questions+'，已提交 '+s.answered+'，未决 '+s.unresolved+'，丢弃事件 '+s.overflow];
  }
  function stop() {
    clearInterval(timer);
    const prev=worker;
    worker=null;
    if (prev?.connected) prev.disconnect();
    if (prev) set('stopped');
  }
  function start() {
    if (worker) throw Error('已有一个 Webview 窗口。请查看变更记录。');
    const project=workspace(vscode.workspace);
    if (!project || vscode.env.remoteName || process.env.KAA_VIEW_TOKEN)
      throw Error('请在已信任的本地单文件夹主窗口中启动。');
    const owner=config.id.toLowerCase();
    const exe=location(vscode);
    const registry=path.dirname(context.extensionPath);
    const stamp=folderStamp(project);
    const token=randomBytes(16).toString('hex');
    const profile=path.join(os.homedir(),'.kiro-auto-approve',owner==='kiro.kiroagent'?'kiro':'code');
    for (const dir of [path.dirname(profile),profile]) {
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      const st=fs.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || (process.getuid && (st.uid!==process.getuid() || st.mode & 0o022)))
        throw Error('独立配置目录的所有者、权限或链接状态异常。');
    }
    ledger=createLedger();
    const child=worker=fork(path.join(context.extensionPath,'dist','webview-launch.js'),[],{
      detached:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:''}
    });
    child.unref();
    set('launch');
    log('独立 IDE 用户数据目录 '+profile+'。仅监视本次窗口。请在原窗口配置“自行决定”或停止界面适配。');
    child.on('message',msg=>{
      if (worker!==child) return;
      if (Object.hasOwn(phases,msg.state)) {set(msg.state);return;}
      if (ledger.record(msg)) log('Webview #'+msg.id+' · '+msg.kind);
    });
    const end=()=>{
      if (worker!==child) return;
      clearInterval(timer);
      worker=null;
      set(['launch','failed'].includes(state)?'failed':'closed');
    };
    child.on('error',end);
    child.on('exit',end);
    child.on('disconnect',end);
    child.send({exe,profile,registry,project,owner,token,stamp});
    function refresh() {
      if (worker!==child || !child.connected) return;
      try {
        if (workspace(vscode.workspace)!==project || !config.available()) return stop();
        child.send(permissions(),err=>{if(err) end();});
      } catch {stop();}
    }
    timer=setInterval(refresh,600);
    refresh();
  }
  return {start,stop,summary,dispose:stop};
}
module.exports={companion,workspace,markWindow,folderStamp};
