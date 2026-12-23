'use strict';

const vscode = require('vscode');
const os = require('node:os');
const path = require('node:path');
const { store, resolveRoot } = require('./files');
const { planPolicy } = require('./policy');
const { autoStart, pause, manual } = require('./startup');
const { approvalHook, plan, questions, journal } = require('./controller');
const { createPreferences, selection, syncStable, createMonitor } = require('./models');
const { companion, markWindow } = require('./webview');
const { questionFiles } = require('./questions');

const ws = vscode.workspace, ui = vscode.window;
const prefix = 'kiroAutoApprove.';
const setting = prefix + 'answerQuestions';
const risk = '会影响此用户目录下的所有项目及共用该目录的 IDE、CLI。Kiro 可执行命令、删除文件、访问项目外数据、调用 MCP 并产生费用。仅在可信、隔离的环境使用。强制人工确认与禁止规则仍有效。卸载后请完整重启。';

function hostConfig() {
  const ide = /kiro/i.test(vscode.env.appName);
  const id = ide ? 'kiro.kiroAgent' : 'kiro.kiro-for-vscode';
  const key = (ide ? 'kiroAgent' : 'kiroExtension') + '.agentAutonomy';
  return {
    key, id, available: () => !!vscode.extensions.getExtension(id),
    inspect: () => ({ value:ws.getConfiguration().get(key), global:ws.getConfiguration().inspect(key)?.globalValue }),
    update: value => ws.getConfiguration().update(key,value,vscode.ConfigurationTarget.Global)
  };
}

function canonical(s) { return process.platform === 'linux' ? s : s.toLowerCase(); }
function dirty(file) {
  return ws.textDocuments.some(d => d.isDirty && canonical(d.uri.fsPath) === canonical(file));
}

async function edit(file, before, after) {
  // A URI must match the workspace host (including SSH).
  const folder = ws.workspaceFolders?.[0]?.uri;
  const local = vscode.Uri.file(file);
  const uri = folder?.scheme === 'vscode-remote' ? folder.with({path:local.path}) : local;
  const doc = await ws.openTextDocument(uri);
  if (doc.isDirty || doc.getText() !== before || before.startsWith('\uFEFF')) return;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(doc.positionAt(0),doc.positionAt(before.length)), after);
  if (await ws.applyEdit(edit) && doc.getText() === after) await doc.save();
}

function activate(context) {
  const config = hostConfig();
  const storage = context.globalStorageUri?.fsPath;
  if (storage && path.basename(path.dirname(storage)).toLowerCase()==='globalstorage') {
    config.settingsFile = path.join(path.dirname(path.dirname(storage)),'settings.json');
  }
  const test = context.extensionMode === vscode.ExtensionMode.Test && process.env.KAA_TEST_HOME;
  const root = test ? path.join(test,'.kiro') : resolveRoot(os.homedir(),process.env.KIRO_HOME);
  const db = store(root, dirty);
  const output = ui.createOutputChannel('Kiro Auto Approve');
  const bar = ui.createStatusBarItem(vscode.StatusBarAlignment.Right, 42);
  bar.name = 'Kiro Auto Approve';
  bar.command = prefix + 'menu';
  const log = line => output.appendLine('[' + new Date().toLocaleTimeString() + '] ' + line);
  const subscribe = (...items) => context.subscriptions.push(...items);
  subscribe(output,bar);
  const modelSection = prefix + 'modelOverride';
  let preferences, modelEvents, monitor, closed = false, generation = 0;
  let modelSummary = '模型优先设置 · 关闭';
  let writes = [];
  const modelOptions = () => {
    const c = ws.getConfiguration(modelSection);
    return {enabled:c.get('enabled',false),model:c.get('model','auto'),
      customModelId:c.get('customModelId',''),effort:c.get('effort','inherit')};
  };
  function adapter() {
    const ext = vscode.extensions.getExtension(config.id);
    if (!ext || ext.id.toLowerCase() !== config.id.toLowerCase()) throw Error('未找到本机 Kiro 扩展。');
    return preferences ??= createPreferences({memento:context.globalState,extensionId:ext.id});
  }
  function stopWatching() {
    monitor?.dispose();
    monitor = undefined;
    modelEvents?.dispose();
    modelEvents = undefined;
  }
  subscribe({dispose(){ closed = true; stopWatching(); }});
  async function syncModel(notify) {
    if (closed || !ws.isTrusted || !config.available()) return;
    const options = modelOptions();
    const prefs = adapter();
    if (!options.enabled) {
      stopWatching();
      if (!prefs.hasBackup()) {
        modelSummary = '模型优先设置 · 关闭';
        return;
      }
    }
    try {
      if (options.enabled && !modelEvents) {
        monitor = createMonitor(()=>enqueue(()=>syncModel(false)));
        modelEvents = prefs.watch(monitor.tick);
      }
      const current = generation;
      const r = await syncStable(prefs,options,()=>!closed && current === generation && ws.isTrusted && config.available());
      if (!r) return;
      const wanted = selection(options);
      modelSummary = options.enabled
        ? '新会话偏好已回读 · ' + wanted.model + ' · ' + (wanted.effort || '沿用 Kiro 强度')
        : r.status === 'changed' ? '已关闭模型优先设置，保留之后的手动修改' : '已还原模型偏好';
      if (r.status === 'applied') {
        writes = writes.filter(at=>Date.now()-at < 5000);
        writes.push(Date.now());
        if (writes.length > 6) throw Error('检测到模型设置反复变化。请检查其他窗口，已暂停本窗口的偏好同步。');
      }
      if (notify || r.status !== 'active') log(modelSummary);
      if (notify && !test) void ui.showInformationMessage('Kiro · '+modelSummary+'。新建本地会话后，请在模型面板核对账号支持的实际档位。');
    } catch (e) {
      stopWatching();
      modelSummary = '模型适配未确认，请检查输出';
      throw e;
    }
  }
  function requireHost() {
    if (!ws.isTrusted) throw Error('请先在可信工作区启用。');
    if (!config.available()) throw Error('当前窗口未找到 ' + config.id + '。请在 Kiro 所在的扩展宿主安装和启用插件。');
  }
  const web = companion({vscode,context,config,log,update:()=>{if (!closed) inspect();},
    permissions:()=>{
      const active = !closed && ws.isTrusted;
      const enabled = active && db.read('paused') === null &&
        config.inspect().value === 'Autopilot' && db.read('hook')===approvalHook() &&
        journal(db)?.mode!=='policy';
      const answer = active && ws.getConfiguration().get(setting,false) &&
        Object.entries(questionFiles()).every(([key,value])=>db.read(key)===value);
      return {approve:enabled,answer};
    }
  });
  subscribe(web);
  function startWebview() {
    requireHost();
    web.start();
    void ui.showInformationMessage('已请求打开独立配置窗口。请在其中信任测试项目、登录 Kiro 并打开聊天。界面操作仅适用于可识别的卡片。主窗口可查看状态或停止适配。');
  }
  function inspect() {
    const details = [vscode.env.appName + ' · ' + (vscode.env.remoteName || '本地') + ' · ' + process.platform,root];
    details.push(modelSummary,...web.summary());
    let policy = false, hook = false, answer = false, issue = false;
    if (!config.available()) details.push('未找到 ' + config.id);
    details.push(config.key + ' = ' + (config.inspect().value ?? '未知'));
    try {
      const saved = journal(db);
      if (db.read('paused') !== null) {
        details.push('自动启用已停用。');
        const pending = Object.values(saved?.settings || {}).filter(Boolean);
        if (pending.length || Object.keys(saved?.changes || {}).length) {
          issue = true;
          details.push('仍有设置待恢复。请在原宿主中检查变更记录。');
          for (const row of pending) details.push('待恢复 ' + row.key);
        }
      }
      if (saved) {
        details.push('还原备份 ' + db.name('journal'));
        for (const [key,v] of Object.entries(saved.changes)) {
          if (db.read(key) !== v.after) { issue=true; details.push('与备份记录不符 ' + db.name(key)); }
        }
      }
      const p = planPolicy(db.read('policy'));
      policy = p.already;
      details.push(db.name('policy') + '  ' + (policy ? '已含全量允许策略' : '无全量允许策略') +
        '，ask ' + p.asks + '，deny ' + p.denies);
      hook = db.read('hook') === approvalHook();
      details.push(db.name('hook') + '  ' + (hook ? '已配置普通授权代答' : '未配置本插件的授权 Hook'));
      const files = questionFiles();
      const count = Object.entries(files).filter(([k,s])=>db.read(k)===s).length;
      answer = count === 2;
      if (count === 1 || ws.getConfiguration().get(setting,false) !== answer) {
        issue = true;
        details.push('提问文件与本机开关不同步。请通过菜单重新开启或关闭。');
      }
      details.push('自行决定  ' + count + '/2 个文件匹配');
    } catch (e) { issue = true; details.push(e.message); }
    const mode = policy && hook ? '双通道' : policy ? '权限' : hook ? 'Hook' : '未配置';
    if ((policy || hook) && config.inspect().value !== 'Autopilot') issue = true;
    bar.text = (issue ? '$(warning) ' : '$(shield) ') + 'Kiro · ' + mode + (answer ? ' · 自决' : '');
    if (process.env.KAA_VIEW_TOKEN) {
      bar.accessibilityInformation=undefined;
      try { if (config.available()) markWindow(vscode,bar); } catch { /* Remain unverified */ }
      bar.text += ' · Webview';
    }
    bar.tooltip = details.join('\n') + '\n显示配置状态，不能证明每个请求都已获批。点击管理。';
    if (config.available() || issue || policy || hook || answer) bar.show(); else bar.hide();
    return {details,mode,answer,issue};
  }
  let pending = Promise.resolve();
  function enqueue(fn) {
    pending = pending.then(fn).catch(e => {
      log('未完成 ' + e.message);
      void ui.showErrorMessage('Kiro Auto Approve · ' + e.message, '查看详情').then(r=>{if(r) output.show(true);});
    }).finally(inspect);
    return pending;
  }
  const run = (name,fn) => subscribe(vscode.commands.registerCommand(prefix+name,()=>enqueue(fn)));
  function report() {
    for (const line of inspect().details) log(line);
    log('配置供新会话使用。若版本未热加载，请重载窗口。受保护路径、组织策略及沙箱网络限制仍生效。');
    output.show(true);
  }
  async function enable() {
    requireHost();
    const mode = await ui.showQuickPick([
      {label:'双通道（推荐）',description:'优先使用权限规则，仍需普通确认时由 Hook 代答',id:'both'},
      {label:'仅权限规则',description:'保留原本的 ask 提示，不创建 Hook',id:'policy'},
      {label:'仅审批 Hook',description:'不修改 permissions.yaml，普通 ask 自动代答',id:'hook'}
    ],{title:'Kiro Auto Approve · 选择自动批准方式',ignoreFocusOut:true});
    if (!mode) return;
    const preview = plan(db,mode.id,config);
    const detail = [risk,...preview.lines,'备份位置 ' + db.name('journal')].join('\n\n');
    const ok = await ui.showWarningMessage('启用 Kiro 用户级自动批准？',{modal:true,detail},'确认启用');
    if (!ok) return;
    requireHost();
    preview.lines.forEach(log);
    await manual(db,config,preview,edit,log);
    report();
    void ui.showInformationMessage('Kiro · 已处理' + mode.label + '。请新建会话。实际变更见输出。');
  }
  async function rollback() {
    if (!journal(db) && db.read('paused') !== null) return report();
    const ok = await ui.showWarningMessage('恢复本插件改动的审批配置？',{modal:true,detail:
      '停用自动启用。只还原本插件备份过的改动，保留用户原有的授权和独立的“自行决定”设置。备份路径 ' + db.name('journal')},'恢复原设置');
    if (!ok) return;
    await pause(db,config,log);
    report();
    const remaining = Object.values(journal(db)?.settings || {}).filter(Boolean);
    if (remaining.length) {
      void ui.showWarningMessage('已停用。请在卸载前重启另一宿主以恢复 ' + remaining.map(x=>x.key).join('、'));
    } else {
      void ui.showInformationMessage('已停止自动启用，保留已有用户授权。请新建会话。');
    }
  }
  function switchQuestions(value) {
    if (value) requireHost();
    questions(db,value,log);
    log('普通提问“自行决定”' + (value ? '已配置' : '已关闭'));
    if (!test) void ui.showInformationMessage('“自行决定”' + (value?'已配置':'已关闭') +
      '，仅适用于后续支持的提问。' + db.name('question') + ' 和 ' + db.name('steering'));
  }
  async function uninstall() {
    await require('./remove-options').choose(db,ui,async()=>{
      const action='workbench.extensions.uninstallExtension';
      if (!(await vscode.commands.getCommands()).includes(action)) throw Error('当前宿主不提供卸载命令，请直接使用手动恢复。');
      web.stop();
      await require('./uninstall').cleanup(root,log,{db,config});
      await vscode.commands.executeCommand(action,context.extension.id);
    });
  }
  run('uninstall',uninstall);
  run('enable',enable);
  run('restore',rollback);
  run('status',report);
  run('webview',startWebview);
  run('stopWebview',()=>{web.stop();report();});
  run('menu',async()=>{
    const {mode,answer} = inspect();
    const item = await ui.showQuickPick([
      {label:'$(play) 启用自动批准',fn:enable},
      {label:'$(history) 恢复原审批设置',fn:rollback},
      {label:'$(settings-gear) 默认模型与推理强度',description:modelSummary,fn:()=>vscode.commands.executeCommand('workbench.action.openSettings','@ext:YuanhaoLiu.kiro-auto-approve modelOverride')},
      {label:'$(settings-gear) 普通提问 · 自行决定',description:'打开设置',fn:()=>vscode.commands.executeCommand('workbench.action.openSettings','@id:'+setting)},
      {label:answer ? '$(close) 关闭自行决定' : '$(comment-discussion) 开启自行决定',description:'全局提问 Hook 与 Steering',fn:async()=>{
        if (ws.getConfiguration().get(setting,false) === !answer) switchQuestions(!answer);
        else await ws.getConfiguration().update(setting,!answer,vscode.ConfigurationTarget.Global);
      }},
      {label:'$(window) 在独立窗口启动 Webview 兜底',description:'独立 IDE 配置，需在新窗口登录',fn:startWebview},
      {label:'$(debug-stop) 停止 Webview 兜底',fn:()=>{web.stop();report();}},
      {label:'$(list-unordered) 查看配置与变更记录',fn:report},
      {label:'$(trash) 选择回退项并卸载',fn:uninstall}
    ],{title:'Kiro Auto Approve · ' + mode,ignoreFocusOut:true});
    if (item) await item.fn();
  });
  let started = false;
  function scheduleStart() {
    if (started || !ws.isTrusted || !config.available()) return;
    started = true;
    void enqueue(()=>syncModel(false));
    void enqueue(async()=>{
      const state = await autoStart(db,config,{
        trusted:ws.isTrusted,available:config.available(),edit,log
      });
      if (test) return;
      if (state.status === 'changed') {
        void ui.showWarningMessage('Kiro Auto Approve · 检测到外部修改，已保留当前配置。请检查权限。','查看详情')
          .then(button=>{if(button) report();});
      }
      if (state.status !== 'enabled' && state.status !== 'migrated') return;
      const what = state.status === 'migrated' ? '已将旧预设迁移为显式授权规则' : '已自动启用命令、文件和普通工具审批';
      void ui.showWarningMessage('Kiro Auto Approve · '+what+'。所有共用该用户目录的项目均受影响。可运行命令、改写文件、产生费用。卸载后请完整重启，立即撤销请点“撤销并停用”。目录 '+root,
        '撤销并停用','查看详情').then(button=>{
          if (button === '查看详情') report();
          if (button === '撤销并停用') void enqueue(async()=>{ await pause(db,config,log); report(); });
        });
    });
  }
  subscribe(ws.onDidChangeWorkspaceFolders(inspect),ws.onDidGrantWorkspaceTrust(scheduleStart),ws.onDidChangeConfiguration(e=>{
    if (e.affectsConfiguration(modelSection)) {
      generation++;
      writes = [];
      void enqueue(()=>syncModel(true));
    }
    if (e.affectsConfiguration(setting)) void enqueue(()=>switchQuestions(ws.getConfiguration().get(setting,false)));
    else if (e.affectsConfiguration(config.key)) inspect();
  }),vscode.extensions.onDidChange(()=>{inspect();scheduleStart();}),ui.onDidChangeWindowState(s=>{if(s.focused) inspect();}));
  inspect();
  scheduleStart();
  // Test driver is available only to explicitly launched extension tests with a private home.
  if (test) return {
    config,db,inspect,settle:()=>pending,modelPreferences:()=>adapter().read(),
    async enable(mode,failEditor=false) {
      requireHost();
      const p=plan(db,mode,config);
      const events=[];
      await manual(db,config,p,failEditor?async()=>{throw Error('test');}:edit,s=>events.push(s));
      return events;
    },
    restore:()=>pause(db,config,log)
  };
}

module.exports = { activate };
