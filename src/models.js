'use strict';

const {isDeepStrictEqual} = require('node:util');
const keys = {model:'lastSelectedModelId',effort:'lastSelectedEffortLevel'};
const fields = Object.keys(keys);
const hosts = ['kiro.kiroagent','kiro.kiro-for-vscode'];
const levels = ['inherit','none','low','medium','high','xhigh','max'];
const idPattern = /^[a-z0-9][a-z0-9_./:+-]{0,127}$/i;
const problem = () => Error('当前宿主不支持 Kiro 模型偏好适配，未确认偏好变更。请检查 Kiro 的模型面板。');
const conflict = () => Object.assign(Error('Kiro 偏好正在变化，已停止本次写入。请检查设置或稍后重试。'),{code:'KAA_PREF_CHANGED'});

function selection(input) {
  if (input.enabled !== true) return {};
  const model = input.model === 'custom' ? input.customModelId?.trim() : input.model;
  if (typeof model !== 'string' || !idPattern.test(model) || model === 'custom' || model.includes('..')) {
    throw Error('请填写有效的 Kiro 模型 ID，例如 claude-sonnet-4.6。');
  }
  const effort = input.effort ?? 'inherit';
  if (!levels.includes(effort)) throw Error('无效的 Kiro 推理强度。');
  if (['claude-sonnet-4.6','claude-opus-4.6'].includes(model) && effort === 'xhigh') {
    throw Error('此模型不支持 xhigh，请选择其他强度。');
  }
  return effort === 'inherit' ? {model} : {model,effort};
}

function subset(value) {
  const prefs = {};
  for (const f of fields) {
    const v = value[keys[f]];
    if (v === undefined) continue;
    if (v !== null && (typeof v !== 'string' || v.length > 160)) throw problem();
    prefs[f] = v;
  }
  return prefs;
}

// Compatibility with the two desktop Kiro extensions. Their native last-choice
// preferences aren't VS Code settings. Use only the host's in-memory preference
// service, never open state.vscdb, patch executable files or touch SecretStorage.
// No service calls at all by default unless an earlier change needs restoring.
function createPreferences({memento,extensionId}) {
  if (!hosts.includes(extensionId.toLowerCase())) throw problem();
  const key = 'kiroAutoApprove.modelBackup.v1.'+extensionId.toLowerCase();
  function service() {
    const s = memento._storage;
    if (!s || typeof s.initializeExtensionStorage !== 'function' || typeof s.setValue !== 'function') throw problem();
    return s;
  }
  async function snapshot() {
    try {
      const raw = await service().initializeExtensionStorage(true,extensionId,{});
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw problem();
      return raw;
    } catch { throw problem(); }
  }
  const read = async () => subset(await snapshot());
  const hasBackup = () => !!memento.get(key);
  async function save(data) {
    try { await memento.update(key,Object.keys(data).length ? data : undefined); }
    catch { throw Error('无法保存模型还原记录，请检查宿主用户配置。'); }
  }
  async function sync(input) {
    const wanted = selection(input);
    const old = memento.get(key) || {};
    if (!input.enabled && !Object.keys(old).length) return {status:'off'};
    for (const [f,r] of Object.entries(old)) {
      if (!fields.includes(f) || !r || typeof r.after !== 'string' ||
          (r.before !== undefined && r.before !== null && typeof r.before !== 'string')) throw problem();
    }
    const base = await snapshot();
    const now = subset(base);
    const patch = {}, next = {};
    let changed = false;
    for (const f of fields) {
      if (Object.hasOwn(wanted,f)) {
        const before = old[f] ? old[f].before : now[f];
        next[f] = {after:wanted[f],...(before !== undefined?{before}:{})};
        if (now[f] !== wanted[f]) patch[f] = wanted[f];
      } else if (old[f]) {
        // Only undo our value. A newer manual choice wins when turning off.
        if (now[f] === old[f].after) {
          if (now[f] !== old[f].before) patch[f] = old[f].before;
        } else if (now[f] !== old[f].before) changed = true;
      }
    }
    if (Object.keys(patch).length) {
      // Persist only the two undo targets. Compare again after the async save
      // and leave a concurrent modification untouched.
      const pending = {...old,...next};
      if (!isDeepStrictEqual(old,pending)) await save(pending);
      const last = await snapshot();
      if (!isDeepStrictEqual(base,last)) {
        if (!isDeepStrictEqual(old,pending)) await save(old);
        throw conflict();
      }
      const value = {...last};
      for (const [f,v] of Object.entries(patch)) {
        if (v === undefined) delete value[keys[f]];
        else value[keys[f]] = v;
      }
      try { await service().setValue(true,extensionId,value); }
      catch { throw problem(); }
      if (!isDeepStrictEqual(await read(),subset(value))) throw conflict();
    }
    if (!isDeepStrictEqual(memento.get(key)||{},next)) await save(next);
    return {status:changed ? 'changed' : !input.enabled ? 'restored' :
      Object.keys(patch).length ? 'applied' : 'active'};
  }
  function watch(onChange) {
    const s=service();
    if (typeof s.onDidChangeStorage !== 'function') throw problem();
    return s.onDidChangeStorage(e=>{
      if (e.shared && e.key?.toLowerCase() === extensionId.toLowerCase()) onChange();
    });
  }
  return {sync,read,watch,hasBackup};
}
// Retry only a compare-before-write collision, never a malformed preference
// or a failed service call. A changed selection invalidates the original task.
async function syncStable(prefs,input,isCurrent,delay = ms=>new Promise(r=>setTimeout(r,ms))) {
  for (const ms of [0,120,360,900]) {
    if (ms) await delay(ms);
    if (!isCurrent()) return;
    try { return await prefs.sync(input); }
    catch (e) {
      if (e.code !== 'KAA_PREF_CHANGED' || ms === 900) throw e;
    }
  }
}

// A stream of unrelated changes must not postpone the first check forever.
// Keep a slow backstop in case the host misses a native change notification.
function createMonitor(check, clock = globalThis) {
  let pending, disposed = false;
  const tick = () => {
    if (disposed || pending !== undefined) return;
    pending = clock.setTimeout(async()=>{
      try { if (!disposed) await check(); }
      finally { pending = undefined; }
    },180);
  };
  const idle = clock.setInterval(tick,4000);
  return {tick,dispose(){
    disposed = true;
    clock.clearInterval(idle);
    clock.clearTimeout(pending);
  }};
}
module.exports = {createPreferences,selection,syncStable,createMonitor};
