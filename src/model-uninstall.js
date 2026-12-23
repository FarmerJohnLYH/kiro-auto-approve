'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {syncStable}=require('./models');

const enabledKey='kiroAutoApprove.modelOverride.enabled';

// Per extension directory, independent of the approval journal. Never save
// model IDs, chat content, or native storage data in this file.
function profilePaths(db) {
  const raw=db.read('modelProfiles');
  const files=raw===null?[]:JSON.parse(raw);
  if(!Array.isArray(files)||files.length>128||files.some(f=>typeof f!=='string'))throw Error('模型设置路径记录异常');
  return {raw,files};
}
function rememberProfile(db,file,enabled) {
  if(!file)return;
  const {raw,files}=profilePaths(db);
  if(files.includes(file)===enabled)return;
  const next=enabled?[...files,file]:files.filter(f=>f!==file);
  db.write('modelProfiles',raw,next.length?JSON.stringify(next):null);
}

// The post-uninstall Node process has no access to the IDE memento service.
// Catch the transition while the active extension host still has that service.
function listed(file,id) {
  try {
    const st=fs.lstatSync(file);
    if(!st.isFile() || st.size>16*1024*1024)return;
    const rows=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!Array.isArray(rows) || !rows.every(row=>typeof row?.identifier?.id==='string'))return;
    return rows.some(row=>row.identifier.id.toLowerCase()===id.toLowerCase());
  }catch{ /* Missing or unreadable metadata is not proof of removal. */ }
}
function registryFile(extension,settingsFile) {
  const base=path.join(path.dirname(extension.extensionPath),'extensions.json');
  const profile=settingsFile && path.join(path.dirname(settingsFile),'extensions.json');
  if(profile && listed(profile,extension.id))return profile;
  if(listed(base,extension.id))return base;
}

function watchRemoval(extension,settingsFile,onRemoval) {
  const file=registryFile(extension,settingsFile);
  if(!file)return;
  let watcher,timer,disposed=false;
  function dispose(){
    disposed=true;
    clearTimeout(timer);
    watcher?.close();
    fs.unwatchFile(file,check);
  }
  function check(){
    if(disposed || timer)return;
    // Coalesce a replace/rename. Upgrades retain the same extension identifier.
    timer=setTimeout(()=>{
      timer=undefined;
      if(!disposed && listed(file,extension.id)===false){
        dispose();
        onRemoval();
      }
    },90);
  }
  try {
    watcher=fs.watch(path.dirname(file),{persistent:false},(_,name)=>{
      if(!name || name.toLowerCase()==='extensions.json')check();
    });
    watcher.on('error',()=>watcher.close());
  } catch { /* Polling also covers unsupported directory watchers. */ }
  fs.watchFile(file,{persistent:false,interval:500},check);
  check();
  return {dispose};
}

async function releaseModel(prefs,disable,log) {
  // Try both even when one service is down. A failed restore keeps the undo
  // record for a retry, and a disabled switch cannot re-apply the override.
  const results=await Promise.allSettled([
    prefs?.hasBackup()?syncStable(prefs,{enabled:false},()=>true):undefined,
    Promise.resolve().then(disable)
  ]);
  const failures=results.filter(r=>r.status==='rejected');
  if(failures.length)throw Error('模型设置清理未完成。'+failures.map(r=>r.reason.message).join(' '));
  log(results[0].value?.status==='changed'?'已关闭模型覆盖，保留后续手动选择':'已关闭模型覆盖并恢复原有偏好');
}
module.exports={profilePaths,rememberProfile,listed,registryFile,watchRemoval,releaseModel,enabledKey};
