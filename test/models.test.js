'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPreferences } = require('../src/models');

const ide = 'kiro.kiroAgent';
const vs = 'kiro.kiro-for-vscode';
const modelKey = 'lastSelectedModelId';
const effortKey = 'lastSelectedEffortLevel';
const on = { enabled: true, model: 'auto', customModelId: '', effort: 'low' };
const off = { ...on, enabled: false };
const unrelated = { layout: { panes: ['left', 'right'] }, note: 'UNRELATED_PREFERENCE' };

// Both sides are in memory. Copy every write so later edits cannot change a backup by reference.
function fixture(extensionId = ide, initial = unrelated) {
  const state = { native: structuredClone(initial), reads: 0, writes: 0, history: [] };
  const saved = new Map();
  const listeners = new Set();
  state.notify = event => listeners.forEach(listener => listener(event));
  function checkTarget(shared, id) {
    assert.equal(shared, true);
    assert.equal(id.toLowerCase(), extensionId.toLowerCase());
  }
  state.memento = {
    get(key, fallback) { return structuredClone(saved.has(key) ? saved.get(key) : fallback); },
    async update(key, value) {
      state.history.push(structuredClone({ key, value }));
      if (value === undefined) saved.delete(key);
      else saved.set(key, structuredClone(value));
    },
    _storage: {
      async initializeExtensionStorage(shared, id, fallback) {
        state.reads++;
        checkTarget(shared, id);
        return structuredClone(state.native ?? fallback);
      },
      async setValue(shared, id, value) {
        state.writes++;
        checkTarget(shared, id);
        if (state.writeError) throw new Error('Storage write failed');
        state.native = structuredClone(value);
      },
      onDidChangeStorage(fn) {
        listeners.add(fn);
        return { dispose() { listeners.delete(fn); } };
      }
    }
  };
  state.open = () => createPreferences({ memento: state.memento, extensionId });
  return state;
}

test('Disabled model preferences never access native storage or create a backup', async () => {
  const s = fixture();
  await s.open().sync(off);
  assert.equal(s.reads, 0);
  assert.equal(s.writes, 0);
  assert.deepEqual(s.history, []);
});

for (const id of [ide, vs]) {
  test(id + ' applies, reads, reconciles native changes and restores the first selection after restart', async () => {
    const before = { ...unrelated, [modelKey]: 'original-model', [effortKey]: 'high' };
    const s = fixture(id, before);
    const prefs = s.open();
    await prefs.sync(on);
    assert.deepEqual(s.native, { ...unrelated, [modelKey]: 'auto', [effortKey]: 'low' });
    assert.deepEqual(await prefs.read(), { model: 'auto', effort: 'low' });
    const writes = s.writes;
    await prefs.sync(on);
    assert.equal(s.writes, writes);
    s.native[modelKey] = 'manual-change';
    s.native[effortKey] = 'medium';
    s.native.layout.panes.push('bottom');
    await prefs.sync(on);
    assert.deepEqual(await prefs.read(), { model: 'auto', effort: 'low' });
    await s.open().sync(off);
    assert.deepEqual(s.native, { ...before, layout: { panes: ['left', 'right', 'bottom'] } });
    assert.doesNotMatch(JSON.stringify(s.history), /UNRELATED_PREFERENCE|panes/);
  });
}

test('Restoring a profile with no prior model or effort removes both keys', async () => {
  const s = fixture();
  const prefs = s.open();
  await prefs.sync({ ...on, model: 'custom', customModelId: 'claude-sonnet-4.5' });
  assert.equal(s.native[modelKey], 'claude-sonnet-4.5');
  assert.equal(s.native[effortKey], 'low');
  await prefs.sync(off);
  assert.deepEqual(s.native, unrelated);
});

test('Inherit leaves native effort alone, including edits made while enabled', async () => {
  const s = fixture(vs, { ...unrelated, [effortKey]: 'high' });
  const prefs = s.open();
  const inherit = { ...on, effort: 'inherit' };
  await prefs.sync(inherit);
  assert.deepEqual(s.native, { ...unrelated, [effortKey]: 'high', [modelKey]: 'auto' });
  s.native[effortKey] = 'medium';
  await prefs.sync(inherit);
  await prefs.sync({ ...inherit, enabled: false });
  assert.deepEqual(s.native, { ...unrelated, [effortKey]: 'medium' });
});

test('An invalid custom model cannot change preferences', async () => {
  const s = fixture();
  for (const customModelId of ['', '   ', 'invalid\nmodel', 'bad\u0000id']) {
    await assert.rejects(async () => s.open().sync({ ...on, model: 'custom', customModelId }));
  }
  assert.equal(s.writes, 0);
  assert.deepEqual(s.native, unrelated);
});

test('Unsupported host storage fails on enable but allows an unused switch to stay off', async () => {
  const s = fixture();
  delete s.memento._storage;
  await s.open().sync(off);
  await assert.rejects(async () => s.open().sync(on));
  assert.deepEqual(s.history, []);
});

test('Unrelated extensions cannot be targeted', async () => {
  const s = fixture('other.example');
  await assert.rejects(async () => s.open().sync(on));
  assert.equal(s.reads, 0);
  assert.equal(s.writes, 0);
});

test('A failed host write neither copies other preferences into our state nor changes the host', async () => {
  const s = fixture();
  s.writeError = true;
  await assert.rejects(async () => s.open().sync(on));
  assert.equal(s.writes, 1);
  assert.deepEqual(s.native, unrelated);
  assert.doesNotMatch(JSON.stringify(s.history), /UNRELATED_PREFERENCE|panes/);
});

test('Switching to a named model and releasing effort preserves the original backup', async () => {
  const before = { ...unrelated, [modelKey]: 'original-model', [effortKey]: 'medium' };
  const s = fixture(vs, before);
  const prefs = s.open();
  await prefs.sync(on);
  await prefs.sync({ ...on, model: 'claude-sonnet-4.6', effort: 'inherit' });
  assert.deepEqual(await prefs.read(), { model: 'claude-sonnet-4.6', effort: 'medium' });
  await prefs.sync(off);
  assert.deepEqual(s.native, before);
});

test('A newer manual choice survives disabling while the other field is restored', async () => {
  const s = fixture(ide, { [modelKey]: 'original-model', [effortKey]: 'high' });
  const prefs = s.open();
  await prefs.sync(on);
  s.native[modelKey] = 'newer-choice';
  await prefs.sync(off);
  assert.deepEqual(s.native, { [modelKey]: 'newer-choice', [effortKey]: 'high' });
});

test('A concurrent change during backup aborts rather than overwrites the newer host state', async () => {
  const s = fixture();
  const save = s.memento.update;
  s.memento.update = async (key, data) => {
    await save(key, data);
    s.native.layout.panes = ['modified-elsewhere'];
  };
  await assert.rejects(s.open().sync(on));
  assert.equal(s.writes, 0);
  assert.deepEqual(s.native.layout.panes, ['modified-elsewhere']);
  assert.equal(s.open().hasBackup(), false);
});

test('Watch filters by shared store and extension identity, then detaches on dispose', () => {
  const s = fixture();
  let calls = 0;
  const subscription = s.open().watch(() => calls++);
  s.notify({ shared: false, key: ide });
  s.notify({ shared: true, key: vs });
  assert.equal(calls, 0);
  s.notify({ shared: true, key: ide.toLowerCase() });
  assert.equal(calls, 1);
  subscription.dispose();
  s.notify({ shared: true, key: ide });
  assert.equal(calls, 1);
});

test('model preference conflicts retry only while this selection is current',async()=>{
  const {syncStable} = require('../src/models');
  let attempts = 0;
  const conflict = Object.assign(Error('busy'),{code:'KAA_PREF_CHANGED'});
  const prefs = {async sync(){if (++attempts<3) throw conflict; return {status:'applied'};}};
  const delays = [];
  assert.equal((await syncStable(prefs,on,()=>true,ms=>delays.push(ms))).status,'applied');
  assert.deepEqual(delays,[120,360]);
  attempts=0;
  assert.equal(await syncStable(prefs,on,()=>attempts===0,()=>{}),undefined);
  assert.equal(attempts,1);
  await assert.rejects(syncStable({sync(){throw Error('unavailable');}},on,()=>true,()=>assert.fail()),/unavailable/);
  let tries=0;
  await assert.rejects(syncStable({sync(){tries++;throw conflict;}},on,()=>true,()=>{}),/busy/);
  assert.equal(tries,4);
});

test('monitor coalesces continuous notifications, checks missing events and stops on disable',async()=>{
  const {createMonitor}=require('../src/models');
  let timer,heartbeat,called=0;
  const clock = {
    setTimeout(fn,ms){assert.equal(ms,180);assert.ok(!timer);timer=fn;return 12;},
    clearTimeout(){timer=undefined;},
    setInterval(fn,ms){assert.equal(ms,4000);heartbeat=fn;return 13;},
    clearInterval(){heartbeat=undefined;}
  };
  const m=createMonitor(async()=>{called++;},clock);
  const fire=async()=>{const f=timer;timer=undefined;await f();};
  for(let i=0;i<20;i++)m.tick();
  await fire(); assert.equal(called,1);
  heartbeat(); await fire(); assert.equal(called,2);
  m.tick(); m.dispose(); m.tick();
  assert.equal(timer,undefined);
  assert.equal(heartbeat,undefined);
});
