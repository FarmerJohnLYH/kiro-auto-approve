'use strict';
const {quoteWildcards,repair}=require('./health');
const {planPolicy}=require('./policy');
const {journal,encodeJournal,approvalHook}=require('./controller');
const {writeWithRetry,savePolicy}=require('./files');
const {autoStart,pause}=require('./startup');

// Reconcile each file independently. Record its exact previous bytes before writing.
// A conflict with another Hook cannot suppress a valid permissions.yaml change.
async function reconcile(db,config,{policy,hook,edit,log,explicit=false}) {
  const marker=db.read('paused');
  if (marker!==null && !explicit) return autoStart(db,config,{trusted:true,available:true,edit,log});
  if (!policy && !hook) {
    await pause(db,config,log);
    return {status:'paused'};
  }
  const mode=policy&&hook?'both':policy?'policy':'hook';
  let saved=journal(db), changed=false;
  const errors=[];
  if (!saved) {
    const old=config.inspect();
    if (!['Supervised','Autopilot'].includes(old.value)) throw Error('无法读取宿主审批设置');
    const row=old.value==='Autopilot'?null:{key:config.key,before:old.global??null,...(config.settingsFile?{file:config.settingsFile}:{})};
    await writeWithRetry(db,'journal',null,encodeJournal({changes:{},settings:{[config.key]:row},mode}));
    saved=journal(db);
    if(row) {
      await config.update('Autopilot');
      log(config.key+' → Autopilot');
      changed=true;
    }
  }
  async function remember(changes) {
    const raw=encodeJournal({...saved,changes,mode});
    if(raw!==saved.raw) {
      await writeWithRetry(db,'journal',saved.raw,raw);
      saved=journal(db);
    }
  }
  await remember(saved.changes);
  if(marker!==null)await writeWithRetry(db,'paused',marker,null);
  for(const key of ['policy','hook']) {
    try {
      db.expect('paused',null);
      db.expect('journal',saved.raw);
      const enabled=key==='policy'?policy:hook;
      let current=db.read(key);
      const row=saved.changes[key];
      if(!enabled) {
        if(!row)continue;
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
  const result=await autoStart(db,config,{trusted:true,available:true,edit,log});
  return changed&&result.status==='active'?{status:'enabled'}:result;
}
module.exports={reconcile};
