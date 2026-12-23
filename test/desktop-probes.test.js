'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const test=require('node:test');
const {cases,prepare,check}=require('../qa/desktop-probes.cjs');

test('temporary desktop probes never credit a disk result as an approval or a login',t=>{
  for(const name of Object.keys(cases('F'.repeat(16)))) {
    const p=prepare(name);
    t.after(()=>fs.rmSync(p.root,{recursive:true,force:true}));
    const id=fs.readFileSync(path.join(p.project,'seed.txt'),'utf8');
    assert.match(id,/^[A-F\d]{16}$/);
    assert.equal(check(p.root).authenticatedSessionVerified,false);
    if (p.exact) {
      assert.equal(check(p.root).filesMatch,false);
      for(const f of p.exact) fs.writeFileSync(path.join(p.project,f),'\uFEFF'+id+'\r\n','utf16le');
      assert.equal(check(p.root).filesMatch,true);
    }
    if (p.absent) assert.equal(check(p.root).fileAbsent,true);
    if (p.answer) {
      assert.equal(check(p.root).exactAnswer,false);
      assert.doesNotMatch(p.prompt,/自行决定/);
      fs.writeFileSync(path.join(p.project,p.answer),'自行决定');
      assert.equal(check(p.root).exactAnswer,true);
    }
    assert.equal(check(p.root).approvalVerified,false);
  }
});
test('probe names and redirected output cannot select arbitrary paths',t=>{
  assert.throws(()=>prepare('../../wrong'));
  assert.throws(()=>prepare('__proto__'));
  const p=prepare('file');
  t.after(()=>fs.rmSync(p.root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(p.project,p.exact[0]));
  assert.throws(()=>check(p.root));
});
