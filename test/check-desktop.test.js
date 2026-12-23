'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {check,hosts,required}=require('../qa/check-desktop.cjs');
const {version}=require('../package.json');

// Parser fixtures only. Generated counters are not evidence digests. No
// account, external process interaction, or real recording is involved.
const hex=n=>n.toString(16).padStart(64,'0');
function sample(probe='W03.once',host=hosts[0],n=1) {
  const [os,editor]=host.split('/');
  const e={os,host:editor,version,arch:'x64',hostVersion:'0.0.0',kiroVersion:'0.0.0',
    vsixSha256:hex(0),source:'desktop-live',authenticated:true,probe,
    requestHash:hex(3*n),sessionHash:hex(3*n+1),evidenceHash:hex(3*n+2),
    tracked:true,verified:true,button:false,actions:0,manual:0,reply:null,decision:'none',result:'completed'};
  const type=required.get(probe);
  switch (type) {
    case 'primary': e.decision='policy'; break;
    case 'approval': case 'protected': case 'tool-timeout': case 'hook-timeout':
      e.decision='allow-once'; e.button=true; e.actions=1;
      if (type==='tool-timeout') e.result=type;
      if (type==='hook-timeout') e.result='hook-timeout-recovered';
      break;
    case 'deny': e.decision='policy-deny'; e.result='not-run'; break;
    case 'answer': e.decision='answer-received'; e.actions=1; e.reply='自行决定'; break;
    case 'off': e.result='question-pending'; break;
    case 'prose': e.result='no-question-tool'; break;
    case 'paused': e.result='approval-pending'; e.button=true; break;
    case 'request-timeout': case 'cancelled': e.result=type; break;
    default: assert.fail('unexpected case');
  }
  return e;
}
function matrix() {
  let n=0;
  return hosts.flatMap(h=>[...required.keys()].map(p=>sample(p,h,++n)));
}
test('desktop coverage requires every OS, host, probe and phase',()=>{
  const rows=matrix(), all=check(rows);
  assert.equal(hosts.length,6);
  assert.equal(new Set([...required.keys()].map(p=>p.slice(0,3))).size,12);
  assert.ok(all.ok);
  assert.equal(all.passed,all.expected);
  assert.equal(all.stats.directDenied,12);
  assert.equal(all.stats.cancellations,6);
  assert.equal(all.stats.expectedTimeouts,18);
  assert.equal(all.stats.approved,all.stats.clickable);
  const missing=check(rows.slice(1));
  assert.ok(!missing.ok);
  assert.deepEqual(missing.coverage[hosts[0]].missing,[rows[0].probe]);
});

test('desktop rejects CLI, synthetic, malformed, mixed-release and unverified records',()=>{
  for (const change of [{source:'cli'},{source:'synthetic'},{authenticated:'true'},{authenticated:false},
    {version:version+'-other'},{arch:'x86'},{manual:1},{actions:2},{tracked:false},{verified:false},
    {requestHash:'not-a-digest'},{button:1},{result:'skipped'},{result:'tool-timeout'},{result:'cancelled'}]) {
    const r=check([{...sample(),...change}]);
    assert.ok(r.errors.length>0);
    assert.equal(r.stats.approved,0);
  }
  for (const field of ['vsixSha256','arch','hostVersion','kiroVersion']) {
    const rows=matrix();
    rows[1][field]=field==='vsixSha256'?hex(99999):field==='arch'?'arm64':'1.2.3';
    assert.equal(check(rows).ok,false);
  }
});

test('desktop rejects replayed probes, shared request hashes, identical evidence and collapsed sessions',()=>{
  for(const field of ['probe','requestHash','evidenceHash','sessionHash']) {
    const a=sample('W05.A'), b=sample('W05.B',hosts[0],2);
    b[field]=a[field];
    const r=check([a,b]);
    assert.equal(r.passed,0);
    assert.equal(r.stats.approved,0);
    assert.equal(r.errors[0].why,field==='sessionHash'?'same-session':'duplicate');
  }
});

test('desktop direct refusals need full observation, explicit rejection and no button or execution',()=>{
  const deny=sample('W04.blocked');
  assert.equal(check([deny]).stats.directDenied,1);
  for(const change of [{button:true},{tracked:false},{decision:'none'},{result:'completed'},{actions:1}]) {
    assert.equal(check([{...deny,...change}]).stats.directDenied,0);
  }
  const unhandled=check([{...sample('W04.protected'),decision:'none',actions:0,result:'approval-pending'}]);
  assert.equal(unhandled.stats.clickable,1);
  assert.equal(unhandled.passed,0);
});

test('desktop an answer must reach the host exactly once, with the switch on',()=>{
  const e=sample('W09.on.cold');
  assert.equal(check([e]).stats.answered,1);
  for(const change of [{reply:'蓝色'},{actions:2},{decision:'none'},{probe:'W09.off.cold'}]) {
    assert.equal(check([{...e,...change}]).stats.answered,0);
  }
});

test('desktop injected timeouts and cancellation cannot masquerade as successful approvals',()=>{
  for (const name of ['W07.tool','W07.hook','W07.request','W07.cancel']) {
    const e=sample(name);
    assert.equal(check([e]).passed,1);
    assert.equal(check([e]).stats.approved,0);
    assert.equal(check([{...e,result:'completed'}]).passed,0);
  }
});

test('desktop command returns 0, 1 or 2 and never echoes untrusted input',()=>{
  function run(input,status) {
    const r=spawnSync(process.execPath,[require.resolve('../qa/check-desktop.cjs'),'-'],
      {input,encoding:'utf8',timeout:15000,env:{SystemRoot:process.env.SystemRoot}});
    assert.equal(r.status,status);
    assert.doesNotMatch(r.stdout+r.stderr,/DO_NOT_PRINT/);
  }
  run(JSON.stringify(matrix()),0);
  run('[]',1);
  run(JSON.stringify([{...sample(),token:'DO_NOT_PRINT'}]),1);
  run('DO_NOT_PRINT',2);
  run('{}',2);
});

test('ordinary chat prose is a negative control, never a question card',()=>{
  assert.equal(check([sample('W11.chat')]).passed,1);
  assert.equal(check([{...sample('W11.text'),probe:'W11.chat'}]).passed,0);
});
