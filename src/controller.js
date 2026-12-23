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
  const old = config.inspect();
  if (old.value !== 'Autopilot' && old.value !== 'Supervised') throw Error('此版本没有可用的 agentAutonomy 设置。');
  const setting = old.value === 'Autopilot' ? null : {key:config.key, before: old.global ?? null};
  lines.push(config.key + '  ' + old.value + (setting ? ' → Autopilot' : '（不改）'));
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
  return {changes, setting, lines, old};
}

function journal(db) {
  const raw = db.read('journal');
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (value?.version !== 1 || !value.changes || typeof value.changes !== 'object' ||
      (value.setting && (!['kiroAgent.agentAutonomy','kiroExtension.agentAutonomy'].includes(value.setting.key) ||
      ![null,'Supervised','Autopilot'].includes(value.setting.before)))) throw Error('备份格式无效');
  for (const [k,v] of Object.entries(value.changes)) {
    if (!['hook','policy'].includes(k) || !v || (v.before !== null && typeof v.before !== 'string') ||
        typeof v.after !== 'string' || (k === 'hook' && v.before !== null)) throw Error('备份记录异常');
  }
  return {raw, ...value};
}

async function restore(db, config, log) {
  const saved = journal(db);
  if (!saved) return log('没有需要恢复的自动批准变更。');
  const problems = [];
  for (const key of ['hook','policy']) {
    const savedFile = saved.changes[key];
    if (!savedFile) continue;
    try {
      const {before, after} = savedFile;
      if (db.read(key) !== before) await writeWithRetry(db, key, after, before);
      log('已恢复 ' + db.name(key));
    } catch (e) { problems.push(e.message); }
  }
  if (saved.setting) {
    try {
      const {key, before} = saved.setting;
      if (key !== config.key) throw Error('请在原来的 IDE 恢复 ' + key);
      const current = config.inspect().global ?? null;
      if (current !== before) {
        if (current !== 'Autopilot') throw Error('设置已由外部修改，保留 ' + key);
        await config.update(before ?? undefined);
        if ((config.inspect().global ?? null) !== before) throw Error('无法验证 ' + key);
      }
      log('已恢复 ' + key + ' → ' + (before ?? '原默认值'));
    } catch (e) { problems.push(e.message); }
  }
  if (problems.length) throw Error(problems.join('\n') + '\n保留恢复记录 ' + db.name('journal'));
  await writeWithRetry(db, 'journal', saved.raw, null);
}

async function apply(db, config, preview, edit, log) {
  const {changes, setting, old} = preview;
  if (!setting && !Object.keys(changes).length) return log('已经配置，无需改动。');
  for (const [key,row] of Object.entries(changes)) db.expect(key,row.before);
  const current = config.inspect();
  if (current.value !== old.value || current.global !== old.global) throw Error('审批设置已变动，请重新预览。');
  await writeWithRetry(db, 'journal',null,JSON.stringify({version:1,changes,setting}));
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
    if (config.inspect().value !== 'Autopilot') throw Error('启用期间 Autopilot 设置已改变。');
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

module.exports = { approvalHook, plan, journal, apply, restore, questions };
