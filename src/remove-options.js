'use strict';
const {createHash}=require('node:crypto');
const {journal}=require('./controller');
const labels={hook:'审批 Hook · 取消普通请求自动放行',policy:'Permission · 恢复 permissions.yaml',
  'kiroAgent.agentAutonomy':'Kiro IDE · 恢复原 Autopilot 设置',
  'kiroExtension.agentAutonomy':'VS Code · 恢复原 Autopilot 设置',
  question:'自行决定 · 删除提问 Hook',steering:'自行决定 · 删除 Steering'};
function snapshot(db) {
  const saved=journal(db);
  const keys=Object.keys(labels).filter(k=>saved?.changes[k]||saved?.settings[k]||
    (['question','steering'].includes(k)&&db.read(k)!==null));
  const stamp=createHash('sha256').update(JSON.stringify([saved?.raw,db.read('question'),db.read('steering')])).digest('hex');
  return {keys,stamp};
}
function readChoice(db) {
  const raw=db.read('selection');
  if (!raw) return null;
  const {stamp,keep}=JSON.parse(raw);
  const current=snapshot(db);
  if (stamp!==current.stamp || !Array.isArray(keep) || keep.some(k=>!current.keys.includes(k))) throw Error('卸载选择与当前配置不符，保留备份');
  return new Set(keep);
}
async function choose(db,ui,uninstall) {
  const {keys,stamp}=snapshot(db);
  const picked=keys.length?await ui.showQuickPick(keys.map(key=>({key,label:labels[key],picked:true})),{
    canPickMany:true,ignoreFocusOut:true,title:'卸载 Kiro Auto Approve · 勾选需要回退的项目',
    placeHolder:'默认全部回退，未勾选的授权可能继续生效。Esc 取消卸载'
  }):[];
  if(!picked)return;
  const keep=keys.filter(k=>!picked.some(item=>item.key===k));
  const detail=keep.length?'以下项目将保留，卸载后仍可能自动执行操作。\n'+keep.map(k=>labels[k]).join('\n'):'回退全部插件管理的审批设置。';
  if(!await ui.showWarningMessage('确认卸载 Kiro Auto Approve？',{modal:true,detail:detail+'\n卸载会自动关闭模型覆盖并恢复原有偏好。卸载后请完全退出并重启 IDE。'},'确认卸载'))return;
  if(snapshot(db).stamp!==stamp)throw Error('配置已变化，请重新选择。');
  const raw=JSON.stringify({stamp,keep});
  db.write('selection',db.read('selection'),raw);
  try {await uninstall();}
  catch(e){if(db.read('selection')===raw)db.write('selection',raw,null);throw e;}
}
module.exports={choose,readChoice,snapshot};
