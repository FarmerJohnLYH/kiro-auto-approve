'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {diagnose,scan,repair,workspaceDirectory}=require('../src/health');
const {planPolicy}=require('../src/policy');
const YAML=require('yaml');
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kaa-health-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'settings'));
  return root;
}
test('unsupported rule keys must not pass even on unconditional allow',()=>{
  const input='rules: [{capability: all, effect: allow, secret: PRIVATE}]';
  for(const fn of [planPolicy,diagnose])assert.throws(()=>fn(input),e=>e.message.includes('未知字段')&&!e.message.includes('PRIVATE'));
});
test('presets, empty and comments get empty rules without adding grants',()=>{
  for(const raw of ['','{}','# note\n','policies: [allow-all]']){
    const after=diagnose(raw);
    assert.deepEqual(YAML.parse(after).rules,[]);
    assert.equal(diagnose(after),null);
    if(raw.startsWith('policies'))assert.deepEqual(YAML.parse(after).policies,['allow-all']);
  }
});
test('repair keeps deny, ask and original bytes, prefers YAML, isolates workspace JSON',async t=>{
  const root=fixture(t),dir=workspaceDirectory(root,root);
  fs.mkdirSync(dir,{recursive:true});
  const yaml=path.join(root,'settings','permissions.yaml'),json=path.join(dir,'permissions.json');
  const raw='rules:\n  - capability: shell\n    effect: deny\n    match: "abc"\n';
  fs.writeFileSync(yaml,raw);
  fs.writeFileSync(path.join(root,'settings','permissions.json'),'bad');
  fs.writeFileSync(json,'\uFEFF{"rules":[{"capability":"all","effect":"ask","exclude":"x"}]}');
  const rows=scan(root,[root,root]);
  assert.equal(rows.length,2);
  for(const item of rows)assert.equal(fs.readFileSync(await repair(item),'utf8'),item.before);
  assert.deepEqual(YAML.parse(fs.readFileSync(yaml,'utf8')).rules,[{capability:'shell',effect:'deny',match:['abc']}]);
  assert.deepEqual(JSON.parse(fs.readFileSync(json,'utf8')).rules,[{capability:'all',effect:'ask',exclude:['x']}]);
  assert.ok(scan(root,[root]).every(x=>x.after===null));
});
test('syntax, duplicate, truncated and invalid files never get overwritten',()=>{
  for(const raw of ['rules: [PRIVATE','rules: []\nrules: []','rules: null','rules: [7]','rules: &r []','wrong: true'])
    assert.throws(()=>diagnose(raw),e=>!e.message.includes('PRIVATE'));
  assert.throws(()=>diagnose('rules: []',true),/JSON/);
});
test('repair refuses concurrent edits',async t=>{
  const root=fixture(t),file=path.join(root,'settings','permissions.yaml');
  fs.writeFileSync(file,'{}');
  const [row]=scan(root,[]);
  fs.writeFileSync(file,'rules: []');
  await assert.rejects(repair(row),/外部修改/);
  assert.equal(fs.readFileSync(file,'utf8'),'rules: []');
});
test('line 5 column 9 BAD_ALIAS repaired without modifying unrelated bytes',()=>{
  const raw='rules:\n  - capability: shell\n    effect: deny\n    match:\n      - * # pattern\n    exclude: [*, "abc"]\n';
  assert.throws(()=>YAML.parse(raw),/Alias cannot be an empty string at line 5, column 9/);
  for(const text of [raw,'\uFEFF'+raw.replaceAll('\n','\r\n')]){
    const fixed=diagnose(text);
    assert.equal(fixed,text.replace('- *','- "*"').replace('[*,','["*",'));
    assert.equal(diagnose(fixed),null);
  }
  for(const bad of ['other: [*]\nrules: []','rules: [*]',raw+'bad: *\n',raw+'rules: []'])assert.throws(()=>diagnose(bad));
});
