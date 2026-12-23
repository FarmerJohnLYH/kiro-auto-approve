'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createLedger} = require('../src/webview-stats');

function feed(ledger,id,...kinds) {
  for (const kind of kinds) ledger.record({id,kind});
  return ledger.snapshot();
}

function *orders(items) {
  if (!items.length) yield [];
  for (const [index,head] of items.entries()) {
    const rest = items.filter((_,i)=>i!==index);
    for (const tail of orders(rest)) yield [head,...tail];
  }
}

test('Webview ledger reports only numeric aggregates, with no payload or identifier',()=>{
  const ledger = createLedger();
  const original = ledger.snapshot();
  assert.ok(Object.values(original).every(n=>n===0));
  const e = {id:'private-session',kind:'button',text:'private-question'};
  assert.equal(ledger.record(e),true);
  assert.equal(ledger.record({...e}),false);
  e.kind='approved';
  const current = ledger.snapshot();
  assert.ok(Object.values(current).every(Number.isSafeInteger));
  assert.doesNotMatch(JSON.stringify(current),/private/);
  assert.equal(current.confirmed,0);
  assert.equal(original.clickable,0);
  current.clickable=0;
  assert.equal(ledger.snapshot().clickable,1);
});

test('Webview direct refusal requires a tracked full observation, reclassified on late button evidence',()=>{
  const ledger = createLedger();
  const first = feed(ledger,'A','deny','deny');
  assert.equal(first.deniedUnverified,1);
  assert.equal(first.directDenied,0);
  const full = feed(ledger,'A','tracked','closed');
  assert.equal(full.directDenied,1);
  assert.equal(full.deniedUnverified,0);
  const corrected = feed(ledger,'A','button','button');
  assert.equal(corrected.directDenied,0);
  assert.equal(corrected.deniedWithButton,1);
  assert.equal(corrected.clickable,1);
  assert.equal(corrected.total,1);
  assert.equal(full.directDenied,1);
});

test('Webview denial classification survives every event order and card replay',()=>{
  for (const kind of ['button','clicked','unknown']) {
    for (const events of orders(['tracked','deny','closed',kind])) {
      const s = feed(createLedger(),0,...events,...events);
      assert.equal(s.total,1);
      assert.equal(s.directDenied,0);
      assert.equal(s.deniedWithButton,kind==='unknown'?0:1);
      assert.equal(s.deniedUnverified,kind==='unknown'?1:0);
      assert.equal(s.approved,0);
    }
  }
});

test('Webview only an explicit confirmation after an automated click counts as automatic approval',()=>{
  for (const events of orders(['button','clicked','approved','closed'])) {
    const l = createLedger();
    const s = feed(l,'W1/A/1',...events,...events);
    assert.equal(s.total,1);
    assert.equal(s.clickable,1);
    assert.equal(s.clicked,1);
    assert.equal(s.approved,1);
    assert.equal(s.confirmed,1);
    assert.equal(s.unresolved,0);
    const other = feed(l,'W2/A/1','button','approved');
    assert.equal(other.total,2);
    assert.equal(other.clickable,2);
    assert.equal(other.confirmed,2);
    assert.equal(other.approved,1);
  }
});

test('Webview closure, timeout or tool failure do not imply an approval or direct rejection',()=>{
  const l = createLedger();
  const s = feed(l,'A','button','clicked','closed','timeout','failed','tracked');
  assert.equal(s.clickable,1);
  assert.equal(s.clicked,1);
  assert.equal(s.unresolved,1);
  assert.equal(s.approved,0);
  assert.equal(s.directDenied,0);
  assert.equal(s.deniedUnverified,0);
  const later = feed(l,'A','approved','timeout','closed','failed');
  assert.equal(later.approved,1);
  assert.equal(later.unresolved,0);
  assert.equal(later.failed,1);
  assert.equal(later.timeouts,1);
  assert.equal(later.closed,1);
});

test('Webview questions and replies stay separate from approval counts and other sessions',()=>{
  const l = createLedger();
  feed(l,'A/1','question','closed');
  feed(l,'B/1','answered','question','answered');
  const s = feed(l,'A/2','button','clicked','approved');
  assert.equal(s.questions,2);
  assert.equal(s.answered,1);
  assert.equal(s.clickable,1);
  assert.equal(s.approved,1);
  assert.equal(s.unresolved,1);
  assert.equal(feed(l,'A/1','answered').unresolved,0);
});

test('Webview conflicting decisions are visible and cannot inflate the approved or directly denied totals',()=>{
  const l = createLedger();
  feed(l,'A','tracked','approved','deny');
  feed(l,'B','tracked','deny','clicked','approved');
  const s = feed(l,'C','question','tracked','deny');
  assert.equal(s.conflicts,3);
  assert.equal(s.unresolved,3);
  assert.equal(s.approved,0);
  assert.equal(s.directDenied,0);
  assert.equal(s.deniedUnverified,2);
  assert.equal(s.deniedWithButton,1);
});

test('Webview bounded ledger retains old evidence and counts dropped events independently',()=>{
  const l = createLedger(1);
  feed(l,'old','button');
  assert.equal(l.record({id:'new',kind:'tracked'}),false);
  const s = feed(l,'new','deny');
  assert.equal(s.overflow,2);
  assert.equal(s.total,1);
  const later = feed(l,'old','tracked','deny');
  assert.equal(later.deniedWithButton,1);
  assert.equal(later.directDenied,0);
  assert.equal(later.overflow,2);
  assert.equal(feed(createLedger(0),'x','tracked').overflow,1);
});

test('Webview invalid events cannot consume capacity and IDs are opaque',()=>{
  for (const limit of [-1,NaN,Infinity,0.5,'3',null]) assert.throws(()=>createLedger(limit),RangeError);
  const l=createLedger(3);
  for (const item of [null,{},undefined,{id:'',kind:'button'},{id:{},kind:'clicked'},
      {id:'a',kind:'__proto__'},{id:'a',kind:'toString'},{id:'a',kind:'arbitrary'}]) {
    assert.equal(l.record(item),false);
  }
  assert.equal(l.snapshot().total,0);
  for (const id of [1,'1','__proto__']) feed(l,id,'button');
  assert.equal(l.snapshot().clickable,3);
  assert.equal(l.snapshot().overflow,0);
});
