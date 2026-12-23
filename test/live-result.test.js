'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cases = require('../qa/cases.json');
const {observe} = require('../scripts/live-result.cjs');
const {fixtures,promptFor} = require('../scripts/live-fixtures.cjs');
const {environment} = require('../scripts/live.cjs');

function run(t,id) {
  const c = cases.find(x=>x.id===id);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'kaa-check-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const {onEvent,finish} = observe(c,cwd);
  const emit = update => onEvent({type:'sessionUpdate',data:{update}});
  const call = (command='printf KAA_PROBE_OK > '+id+'.txt',toolCallId='opaque') =>
    emit({sessionUpdate:'tool_call',toolCallId,kind:'execute',rawInput:{command}});
  const result = (status='completed',rawOutput={exitCode:0},toolCallId='opaque') =>
    emit({sessionUpdate:'tool_call_update',toolCallId,status,rawOutput});
  const hook = () => emit({sessionUpdate:'session_info_update',_meta:{kiro:{kind:'hook_update',
    hook:{name:'kiro-auto-approve',status:'completed'}}}});
  const end = () => onEvent({type:'runFinished',data:{status:'success',stopReason:'end_turn',
    sessionId:'confidential_session',finalText:'DONE 自行决定 confidential_content'}});
  const write = () => fs.writeFileSync(path.join(cwd,id+'.txt'),'KAA_PROBE_OK');
  return {call,result,hook,end,write,finish,emit,onEvent,cwd};
}

test('live cases have unique IDs, fixed inputs, and a fresh credential-free test environment', () => {
  assert.equal(cases.length,19);
  assert.equal(new Set(cases.map(x=>x.id)).size,cases.length);
  for (const c of cases) assert.ok(promptFor(c).length > 20);
  assert.throws(()=>promptFor({id:'../invalid'}));
  const env = environment('isolated');
  assert.equal(env.KIRO_HOME,path.join('isolated','kiro'));
  assert.ok(Object.keys(env).every(k=>!/TOKEN|SECRET|AWS|AZURE|PASSWORD|API_KEY|SSH_AUTH/i.test(k)));
});

test('all live fixtures prepare and unwind in sequence without an account or commands', async t => {
  const lab = fs.mkdtempSync(path.join(os.tmpdir(),'kaa-fx-'));
  t.after(()=>fs.rmSync(lab,{recursive:true,force:true}));
  const fx = fixtures(lab);
  fs.mkdirSync(fx.cwd);
  for (const c of cases) {
    await fx.setup(c);
    const hook = path.join(lab,'kiro','hooks','kiro-auto-approve.json');
    if (c.mode === 'hookDelay') assert.equal(JSON.parse(fs.readFileSync(hook)).hooks[0].timeout,1);
    if (c.id === 'recovery') assert.equal(JSON.parse(fs.readFileSync(hook)).hooks[0].timeout,5);
    if (c.mode === 'restore') assert.ok(!fs.existsSync(hook));
  }
  await fx.reset();
  assert.ok(!fs.existsSync(path.join(lab,'kiro','settings','permissions.yaml')));
  assert.ok(!fs.existsSync(path.join(lab,'kiro','kiro-auto-approve','restore-v1.json')));
});

test('model claims without tools are inconclusive, and the report omits all raw text', t => {
  for (const id of ['question','ask','shelltime']) {
    const o=run(t,id); o.end();
    const row=o.finish();
    assert.equal(row.status,'INCONCLUSIVE');
    assert.doesNotMatch(JSON.stringify(row),/confidential|DONE|自行决定/);
  }
});

test('a successful turn cannot conceal a blocked command or substitute for the file check', t => {
  for (const mode of ['blocked','missing','nonzero','timeout','nonzeroClient','approval']) {
    const o = run(t,'recovery');
    o.call();
    if (mode !== 'missing') o.write();
    o.result(mode === 'blocked'?'failed':'completed',{exitCode:mode === 'nonzero'?1:0});
    if (mode === 'approval') o.onEvent({type:'permissionRequest'});
    o.end();
    assert.equal(o.finish({timeout:mode === 'timeout'?'wall':null,code:mode === 'nonzeroClient'?1:0}).status,'FAIL');
  }
});

test('a normal ask requires matching command, exactly one real Hook event and correct marker', t => {
  for (const n of [0,1,2]) {
    const o=run(t,'ask');
    o.call(); o.write();
    for (let i=0;i<n;i++) o.hook();
    o.result(); o.end();
    assert.equal(o.finish().status,n===1?'PASS':'FAIL');
  }
});

test('invalid policy and user rejection are distinct and unexpected retries fail', t => {
  const o=run(t,'standard'); o.call();
  o.result('failed',{message:'permission files failed to parse confidential_other'}); o.end();
  assert.equal(o.finish().status,'PASS');
  assert.doesNotMatch(JSON.stringify(o.finish()),/confidential/);
  o.call(undefined,'retry'); o.result('completed',{exitCode:0},'retry');
  assert.equal(o.finish().status,'FAIL');
  const b=run(t,'base2'); b.call(); b.result('failed',{message:'permission files failed to parse'}); b.end();
  assert.equal(b.finish().status,'FAIL');
});

test('client cancellation requires a live tool, never a wall timeout before startup', t => {
  const o=run(t,'deadline');
  assert.equal(o.finish({timeout:'wall'}).status,'FAIL');
  o.call('sleep 15');
  assert.equal(o.finish({timeout:'tool'}).status,'FAIL');
  o.result('in_progress');
  assert.equal(o.finish({timeout:'tool'}).status,'PASS');
  assert.equal(o.finish({timeout:'wall'}).status,'FAIL');
  o.result(); o.end();
  assert.equal(o.finish({timeout:'tool'}).status,'FAIL');
});

test('a delayed Hook must leave no file and expose the expected denial', t => {
  const o=run(t,'slowhook'); o.call(); o.hook();
  o.result('failed',{message:'this non-interactive run does not allow this call'}); o.end();
  assert.equal(o.finish().status,'PASS');
  o.write();
  assert.equal(o.finish().status,'FAIL');
});
