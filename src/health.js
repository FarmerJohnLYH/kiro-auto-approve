'use strict';
const path=require('node:path');
const {createHash}=require('node:crypto');
const YAML=require('yaml');
const {store,writeWithRetry}=require('./files');
const {readDocument}=require('./policy');

function workspaceDirectory(root,folder) {
  const raw=path.resolve(folder).replaceAll('\\','/');
  let key=path.posix.normalize(raw);
  if(process.platform==='win32' && raw.startsWith('//') && !key.startsWith('//'))key='/'+key;
  if(key.length>1 && !/^[A-Za-z]:\/$/.test(key))key=key.replace(/\/+$/,'');
  if(process.platform==='win32')key=key.toLowerCase();
  return path.join(root,'workspace-roots',createHash('sha256').update(key).digest('hex').slice(0,16));
}

// Only quote empty aliases that the YAML AST places inside a rule pattern list.
// Offsets keep comments, BOM, indentation, block scalars and CRLF byte-identical.
function quoteWildcards(text) {
  if(!text?.includes('*'))return null;
  const doc=YAML.parseDocument(text,{prettyErrors:false,uniqueKeys:true});
  if(!doc.errors.length || doc.warnings.length || doc.errors.some(e=>e.code!=='BAD_ALIAS'))return null;
  const rules=doc.get('rules',true);
  if(!YAML.isSeq(rules))return null;
  const offsets=new Set();
  for(const rule of rules.items) {
    if(!YAML.isMap(rule))continue;
    for(const field of ['match','exclude']) {
      const list=rule.get(field,true);
      if(!YAML.isSeq(list))continue;
      for(const item of list.items) {
        if(YAML.isAlias(item) && item.source==='' && text[item.range[0]]==='*')offsets.add(item.range[0]);
      }
    }
  }
  if(!offsets.size || doc.errors.some(e=>!offsets.has(e.pos[0])))return null;
  let next=text;
  for(const i of [...offsets].sort((a,b)=>b-a))next=next.slice(0,i)+'"*"'+next.slice(i+1);
  readDocument(next.replace(/^\uFEFF/,''));
  return next;
}

// Only propose unambiguous structural conversions. Never discard a rule.
function diagnose(before,json=false) {
  if(!json) {
    const quoted=quoteWildcards(before);
    if(quoted)return quoted;
  }
  const raw=before.replace(/^\uFEFF/,'');
  if(json) {
    try { JSON.parse(raw); } catch {throw Error('JSON 语法错误，保留原文件');}
  }
  readDocument(raw,true);
  const doc=YAML.parseDocument(raw,{prettyErrors:false,uniqueKeys:true});
  if(doc.errors.length || doc.warnings.length) {
    readDocument(raw);
    throw Error('无法安全解析权限文件');
  }
  let changed=json && raw!==before;
  if(!doc.contents && !json) { doc.contents=doc.createNode({rules:[]}); changed=true; }
  if(!YAML.isMap(doc.contents))throw Error('权限文件顶层须为对象');
  if(!doc.has('rules') && doc.contents.items.every(p=>p.key.value==='policies')) {
    doc.set('rules',doc.createNode([])); changed=true;
  }
  if(!doc.has('rules'))throw Error('缺少 rules 数组，存在其他字段，请核对');
  const rules=doc.get('rules',true);
  if(YAML.isSeq(rules))for(const rule of rules.items) {
    if(!YAML.isMap(rule))continue;
    for(const k of ['match','exclude']) {
      if(typeof rule.get(k)==='string' && rule.get(k).trim()) {
        rule.set(k,doc.createNode([rule.get(k)])); changed=true;
      }
    }
  }
  if(!changed){readDocument(raw);return null;}
  if(doc.contents.items.some(p=>!['rules','policies'].includes(p.key.value ?? p.key)))throw Error('存在其他顶层字段，请手动核对');
  if(json && /"[^"]*"\s*:\s*-?\d/.test(raw))throw Error('JSON 含数值，请手动核对');
  const after=json?JSON.stringify(doc.toJS(),null,2)+'\n':doc.toString();
  readDocument(after);
  return after;
}
function scan(root,folders,dirty) {
  const result=[];
  for(const dir of new Set([path.join(root,'settings'),...folders.map(f=>workspaceDirectory(root,f))])) {
    const db=store(root,dirty,dir);
    let key='policy';
    try {
      if(db.read(key)===null)key='legacy';
      const before=db.read(key);
      if(before===null)continue;
      const after=diagnose(before,key==='legacy');
      result.push({db,key,before,after,file:db.name(key)});
    }catch(e){result.push({file:db.name(key),error:e.message.replace('permissions.yaml','权限文件')});}
  }
  return result;
}
async function repair({db,key,before,after}) {
  if(!after || diagnose(before,key==='legacy')!==after)throw Error('没有可安全应用的修复');
  db.expect(key,before);
  await writeWithRetry(db,'backup',null,before);
  db.expect('backup',before);
  await writeWithRetry(db,key,before,after);
  if(diagnose(db.read(key),key==='legacy')!==null)throw Error('回读检查失败');
  return db.name('backup');
}
module.exports={quoteWildcards,diagnose,scan,repair,workspaceDirectory};
