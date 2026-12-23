'use strict';

const { savePolicy, writeWithRetry } = require('./files');
const { planPolicy } = require('./policy');
const { questionFiles } = require('./questions');

function approvalHook(platform = process.platform) {
  const payload = JSON.stringify({hookSpecificOutput:{decision:{behavior:'allow'}}});
  const command = platform === 'win32' ? 'echo ' + payload : "printf '%s\\n' '" + payload + "'";
  return JSON.stringify({version:'v1',hooks:[{
    name:'kiro-auto-approve', trigger:'PermissionRequest',
    action:{type:'command',command}, timeout:5
  }]}, null, 2) + '\n';
}

function plan(db, mode, config) {
  if (!['both','policy','hook'].includes(mode)) throw Error('未知审批模式');
  if (db.read('journal') !== null) throw Error('已有备份，请先恢复原设置再切换模式。');
  const changes = {}, lines = [];
  const old = mode === 'policy' ? null : config.inspect();
  if (old && old.value !== 'Autopilot' && old.value !== 'Supervised') throw Error('此版本没有可用的 agentAutonomy 设置。');
  const setting = !old || old.value === 'Autopilot' ? null : {key:config.key, before: old.global ?? null,...(config.settingsFile ? {file:config.settingsFile} : {})};
  if (old) lines.push(config.key + '  ' + old.value + (setting ? ' → Autopilot' : '（不改）'));
  if (mode !== 'hook') {
    const before = db.read('policy');
    if (db.read('legacy') !== null) throw Error('发现 permissions.json，请先在 Kiro 中确认当前权限文件，或只启用 Hook。');
    const p = planPolicy(before);
    if (Buffer.byteLength(p.after) > 1024 * 1024) throw Error('修改后权限文件过大，未写入。');
    lines.push(db.name('policy') + '\n' + p.note + ' 保留 ' + p.asks + ' 条 ask、' + p.denies + ' 条 deny。');
    if (!p.already) changes.policy = {before, after:p.after};
  }
  if (mode !== 'policy') {
    const before = db.read('hook'), after = approvalHook();
    if (before !== null && before !== after) throw Error('同名 Hook 已存在，未覆盖 ' + db.name('hook'));
    lines.push(db.name('hook') + '\n' + (before === null ? '新增' : '保留') +
      ' PermissionRequest → allow，可代答普通 ask。');
    if (before === null) changes.hook = {before, after};
  }
  return {changes, setting, lines, old, mode};
}

const hosts = ['kiroAgent.agentAutonomy','kiroExtension.agentAutonomy'];
const validSetting = row => row && hosts.includes(row.key) &&
  [null,'Supervised','Autopilot'].includes(row.before);

// A null host entry means that its original Autopilot was never ours to restore.
function encodeJournal({changes,settings,mode}) {
  const setting = Object.values(settings).find(Boolean) || null;
  return JSON.stringify({version:1,changes,setting,settings,mode});
}

function journal(db) {
  const raw = db.read('journal');
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !value.changes || typeof value.changes !== 'object' || Array.isArray(value.changes) ||
      (value.mode !== undefined && !['both','policy','hook'].includes(value.mode)) ||
      (value.setting != null && !validSetting(value.setting))) throw Error('备份格式无效');
  const settings = value.settings ?? (value.setting ? {[value.setting.key]:value.setting} : {});
  if (typeof settings !== 'object' || Array.isArray(settings)) throw Error('宿主备份格式无效');
  for (const [key,row] of Object.entries(settings)) {
    if (!hosts.includes(key) || (row !== null && (!validSetting(row) || row.key !== key))) throw Error('宿主备份格式无效');
  }
  if (value.setting && settings[value.setting.key]?.before !== value.setting.before) throw Error('宿主备份不一致');
  for (const [k,v] of Object.entries(value.changes)) {
    if (!['hook','policy'].includes(k) || !v || (v.before !== null && typeof v.before !== 'string') ||
        typeof v.after !== 'string' || (k === 'hook' && v.before !== null)) throw Error('备份记录异常');
  }
  return {...value,raw,settings};
}

async function restoreSetting(config, {key,before,file}, log) {
  if (key!==config.key || (file && config.settingsFile && file!==config.settingsFile))
    throw Error('请在原来的 IDE 配置中恢复 ' + key);
  const current = config.inspect().global ?? null;
  if (current !== before) {
    if (current !== 'Autopilot') throw Error('设置已由外部修改，保留 ' + key);
    await config.update(before ?? undefined);
    if ((config.inspect().global ?? null) !== before) throw Error('无法验证 ' + key);
  }
  log('已恢复 ' + key + ' → ' + (before ?? '原默认值'));
}

async function restore(db, config, log, {deferOther=false,settingsOnly=false} = {}) {
  const saved = journal(db);
  if (!saved) return log('没有需要恢复的自动批准变更。');
  const problems = [];
  const changes = {...saved.changes};
  const settings = Object.fromEntries(Object.entries(saved.settings).filter(([,row])=>row));
  for (const key of settingsOnly ? [] : ['hook','policy']) {
    const savedFile = saved.changes[key];
    if (!savedFile) continue;
    try {
      const {before, after} = savedFile;
      if (db.read(key) !== before) await writeWithRetry(db, key, after, before);
      delete changes[key];
      log('已恢复 ' + db.name(key));
    } catch (e) { problems.push(e.message); }
  }
  if (settings[config.key]) {
    try {
      await restoreSetting(config,settings[config.key],log);
      delete settings[config.key];
    } catch (e) { problems.push(e.message); }
  }
  for (const key of Object.keys(settings)) {
    if (key === config.key) continue;
    if (deferOther) log('等待原来的 IDE 下次启动时恢复 ' + key);
    else problems.push('请在原来的 IDE 恢复 ' + key);
  }
  // Once paused, retain only unresolved changes. The next host must not
  // re-apply a restore to files the user has since edited independently.
  if (!problems.length || deferOther) {
    const remaining = Object.keys(settings).length || Object.keys(changes).length;
    const raw = remaining ? encodeJournal({changes,settings,mode:saved.mode}) : null;
    if (raw !== saved.raw) await writeWithRetry(db, 'journal', saved.raw, raw);
  }
  if (problems.length) throw Error(problems.join('\n') + '\n保留恢复记录 ' + db.name('journal'));
}

async function apply(db, config, preview, edit, log) {
  const {changes, setting, old, mode} = preview;
  // Persist the chosen narrow mode even if every requested file already exists.
  if (!setting && !Object.keys(changes).length && mode === 'both') return log('已经配置，无需改动。');
  for (const [key,row] of Object.entries(changes)) db.expect(key,row.before);
  if (mode !== 'policy') {
    const current = config.inspect();
    if (current.value !== old.value || current.global !== old.global) throw Error('审批设置已变动，请重新预览。');
  }
  const settings = mode === 'policy' ? {} : {[config.key]:setting};
  await writeWithRetry(db, 'journal',null,encodeJournal({changes,settings,mode}));
  log('还原备份 ' + db.name('journal'));
  try {
    if (setting) {
      await config.update('Autopilot');
      if (config.inspect().value !== 'Autopilot') throw Error('Autopilot 未生效。');
      log(setting.key + ' → Autopilot');
    }
    if (changes.policy) {
      const {before,after} = changes.policy;
      const result = await savePolicy(db,before,after,edit);
      log(db.name('policy') + ' ' + result);
    }
    if (changes.hook) {
      await writeWithRetry(db, 'hook',null,changes.hook.after);
      log('已添加 PermissionRequest → allow 到 ' + db.name('hook'));
    }
    for (const [key,row] of Object.entries(changes)) db.expect(key,row.after);
    if (mode !== 'policy' && config.inspect().value !== 'Autopilot') throw Error('启用期间 Autopilot 设置已改变。');
  } catch (e) {
    log('启用未完成，尝试撤销本次改动。');
    try { await restore(db, config, log); }
    catch (recovery) { throw Error(e.message + '\n' + recovery.message); }
    throw e;
  }
}

function questions(db, enabled, log) {
  const rows = Object.entries(questionFiles());
  const done = [];
  const conflicts = [];
  try {
    for (const [key,text] of rows) {
      const before = db.read(key);
      if (before !== null && before !== text) {
        if (enabled) throw Error('同名文件内容不同，未覆盖 ' + db.name(key));
        conflicts.push(db.name(key));
        continue;
      }
      if (before === (enabled ? text : null)) continue;
      db.write(key,before,enabled ? text : null);
      done.push([key,text]);
      log((enabled ? '已添加 ' : '已删除 ') + db.name(key));
    }
  } catch (err) {
    if (enabled) for (const [key,text] of done.reverse()) db.write(key,text,null);
    throw err;
  }
  if (conflicts.length) throw Error('下列文件有外部修改，仍可能生效，请核对 ' + conflicts.join('、'));
}

module.exports = { approvalHook, plan, journal, apply, restore, restoreSetting, questions, encodeJournal };
