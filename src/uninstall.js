'use strict';
// VS Code runs this in a separate Node process with no extension API.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const json = require('jsonc-parser');
const {store,resolveRoot,writeWithRetry} = require('./files');
const {journal,restore,encodeJournal} = require('./controller');
const {enabledKey,profilePaths,rememberProfile}=require('./model-uninstall');
const {questionFiles} = require('./questions');

function defaultFile(key) {
  const base = process.platform==='darwin' ? path.join(os.homedir(),'Library','Application Support')
    : process.platform==='win32' ? process.env.APPDATA : process.env.XDG_CONFIG_HOME || path.join(os.homedir(),'.config');
  if (!base) throw Error('找不到配置目录');
  return path.join(base,key==='kiroAgent.agentAutonomy'?'Kiro':'Code','User','settings.json');
}

function settingsAdapter(row) {
  const {key}=row;
  const file=row.file ?? defaultFile(key);
  if (!path.isAbsolute(file) || path.normalize(file)!==file ||
      !/[/\\]User(?:[/\\]profiles[/\\][^/\\]+)?[/\\]settings\.json$/i.test(file))
    throw Error('无法确认原设置文件');
  function read() {
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if (!st) return {};
    if (!st.isFile() || st.nlink!==1 || st.size>8388608 ||
        fs.realpathSync(file)!==path.join(fs.realpathSync(path.dirname(file)),path.basename(file))) throw Error('设置文件异常');
    const bytes=fs.readFileSync(file);
    const raw=bytes.toString('utf8');
    if (!Buffer.from(raw).equals(bytes)) throw Error('设置编码异常');
    const bom=raw.startsWith('\uFEFF')?'\uFEFF':'';
    const text=raw.slice(bom.length);
    const errors=[];
    const tree=json.parseTree(text,errors,{allowTrailingComma:true});
    if (errors.length || tree?.type!=='object' ||
        tree.children.filter(p=>p.children[0].value===key).length>1) throw Error('设置格式异常');
    const node=json.findNodeAtLocation(tree,[key]);
    return {raw,text,bom,mode:st.mode & 0o777,global:node?json.getNodeValue(node):undefined};
  }
  return {key,inspect:read,update(value) {
    const old=read();
    if (old.global!==(key===enabledKey?true:'Autopilot')) throw Error('已保留外部修改');
    const next=old.bom+json.applyEdits(old.text,json.modify(old.text,[key],value,{}));
    const tmp=file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,next,{flag:'wx',mode:old.mode});
      if (read().raw!==old.raw) throw Error('设置已变动');
      fs.renameSync(tmp,file);
    } finally {fs.rmSync(tmp,{force:true});}
  }};
}

async function cleanup(root,log=console.log,active) {
  const db=active?.db ?? store(root);
  const issues=[];
  // An inactive editor has no preference service. Still turn off the machine
  // switch so a later reinstall never enforces a stale model preference.
  if(!active) {
    try {
      for(const file of profilePaths(db).files) {
        try {
          const pref=settingsAdapter({file,key:enabledKey});
          if(pref.inspect().global===true)pref.update(false);
          if(pref.inspect().global===true)throw Error('模型开关仍开启');
          rememberProfile(db,file,false);
        } catch(e){issues.push(e.message);}
      }
    } catch(e){issues.push(e.message);}
  }
  let saved;
  try {saved=journal(db);} catch(e){issues.push(e.message);}
  const files=questionFiles();
  const selection=db.read('selection');
  const keep=require('./remove-options').readChoice(db) || new Set();
  if (selection!==null) db.write('selection',selection,null);
  if (saved && keep.size) {
    const filter=obj=>Object.fromEntries(Object.entries(obj).filter(([k])=>!keep.has(k)));
    const next=encodeJournal({changes:filter(saved.changes),settings:filter(saved.settings),mode:saved.mode});
    db.write('journal',saved.raw,next);
    saved=journal(db);
  }
  if (!saved && !issues.length && Object.keys(files).every(k=>db.read(k)===null)) return;
  if (db.read('paused')===null) await writeWithRetry(db,'paused',null,'{"paused":true}\n');
  // Clear common permissions even if a host profile cannot be opened.
  if(saved) {
    try {await restore(db,active?.config ?? {key:''},log,{deferOther:true});}
    catch(e){issues.push(e.message);}
    for(const row of Object.values(saved.settings).filter(Boolean)) {
      if (row.key===active?.config.key) continue;
      try {await restore(db,settingsAdapter(row),log,{deferOther:true,settingsOnly:true});}
      catch(e){issues.push(e.message);}
    }
  }
  for (const [k,expected] of Object.entries(files)) {
    if(keep.has(k)) continue;
    try {
      const value=db.read(k);
      if (value===null) continue;
      if (value!==expected) throw Error('保留手动修改的 '+db.name(k));
      await writeWithRetry(db,k,value,null);
    } catch(e){issues.push(e.message);}
  }
  if (issues.length) throw Error(issues.join('\n'));
  if(active && (keep.has('question') || keep.has('steering'))) {
    const {keys,stamp}=require('./remove-options').snapshot(db);
    db.write('selection',null,JSON.stringify({stamp,keep:keys.filter(k=>keep.has(k))}));
  }
  log('Kiro Auto Approve 已恢复所选审批配置。');
}
if (require.main===module || process.argv.includes('--type=extension-post-uninstall')) cleanup(resolveRoot(os.homedir(),process.env.KIRO_HOME))
  .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={cleanup,settingsAdapter};
