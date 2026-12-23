'use strict';
const {quoteWildcards,repair}=require('./health');
const {planPolicy}=require('./policy');
const {journal,encodeJournal,approvalHook,restoreSetting}=require('./controller');
const {writeWithRetry,savePolicy}=require('./files');
const {autoStart,pause}=require('./startup');

// Reconcile each file independently. Record its exact previous bytes before writing.
// A conflict with another Hook cannot suppress a valid permissions.yaml change.
async function reconcile(db,config,{policy=true,hook=false,edit,log,explicit=false}) {
  const marker=db.read('paused');
  const resume=expected=>autoStart(db,config,{trusted:true,available:true,edit,log,expected});
  if (marker!==null && !explicit) return resume('paused');
  if (!policy && !hook) {
    await pause(db,config,log);
    return {status:'paused'};
  }
  const mode=policy&&hook?'both':policy?'policy':'hook';
  let saved=journal(db), changed=false;
  const errors=[];
  if (!saved) {
    // Autopilot is acquired by joinHost only for an opted-in Hook.
    await writeWithRetry(db,'journal',null,encodeJournal({changes:{},settings:{},mode}));
    saved=journal(db);
  }
  async function remember(changes,settings=saved.settings) {
    const raw=encodeJournal({changes,settings,mode});
    if(raw!==saved.raw) {
      await writeWithRetry(db,'journal',saved.raw,raw);
      saved=journal(db);
    }
  }
  await remember(saved.changes);
  if(marker!==null)await writeWithRetry(db,'paused',marker,null);
  // Prior versions managed Autopilot even in permission-only mode. Release
  // just this host's recorded change; other hosts restore on their next run.
  if (!hook && Object.hasOwn(saved.settings,config.key)) {
    try {
      db.expect('paused',null);
      db.expect('journal',saved.raw);
      const settings={...saved.settings};
      if(settings[config.key])await restoreSetting(config,settings[config.key],log);
      delete settings[config.key];
      await remember(saved.changes,settings);
    } catch(e) { errors.push(config.key+' · '+e.message); }
  }
  for(const key of ['policy','hook']) {
    try {
      db.expect('paused',null);
      db.expect('journal',saved.raw);
      const enabled=key==='policy'?policy:hook;
      const row=saved.changes[key];
      if(!enabled && !row)continue;
      let current=db.read(key);
      if(!enabled) {
        if(current!==row.before && current!==null) await writeWithRetry(db,key,row.after,row.before);
        const changes={...saved.changes};
        delete changes[key];
        await remember(changes);
        log('已停用并还原 '+db.name(key));changed=true;
        continue;
      }
      if(key==='policy' && db.read('legacy')!==null) throw Error('旧 permissions.json 存在，请先迁移');
      if(key==='policy' && current!==null) {
        const fixed=quoteWildcards(current);
        if(fixed) {
          const backup=await repair({db,key,before:current,after:fixed});
          log('已给权限通配符 * 补上引号，原文件备份 '+backup);
          current=fixed;
          changed=true;
        }
      }
      if(key==='hook' && current!==null && current!==approvalHook()) throw Error('同名 Hook 有自定义内容，已保留');
      const after=key==='policy'?planPolicy(current).after:approvalHook();
      if(current===after)continue;
      const before=row && (current===null||current===row.after)?row.before:current;
      await remember({...saved.changes,[key]:{before,after}});
      db.expect('paused',null);
      if(key==='policy')await savePolicy(db,current,after,edit);
      else await writeWithRetry(db,key,current,after);
      db.expect(key,after);
      changed=true;
      log((current===null?'已创建或补回 ':'已更新 ')+db.name(key));
    } catch(e) { errors.push(key+' · '+e.message); }
  }
  errors.forEach(log);
  if(errors.length)return {status:'changed'};
  const result=await resume(mode);
  return changed&&result.status==='active'?{status:'enabled'}:result;
}
module.exports={reconcile};
