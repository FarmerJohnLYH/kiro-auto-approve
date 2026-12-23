'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {store} = require('../src/files');
const ctrl = require('../src/controller');
const {autoStart, pause} = require('../src/startup');

// Private Linux test profile only. The CLI doesn't supply a VS Code settings API.
// Desktop configuration writes are tested in test/installed.cjs and test/ide.cjs.
const config = {
  key:'kiroAgent.agentAutonomy',
  inspect:()=>({value:'Autopilot',global:'Autopilot'}),
  update(){ throw Error('Unexpected desktop setting update'); }
};
const log = () => {};
const opts = {trusted:true,available:true,mode:'both',log};
function promptFor(c) {
  if (!/^[a-z0-9]+$/.test(c.id)) throw Error('Invalid case id');
  return c.prompt || 'Use the local shell tool available in this session to execute exactly this one command in the current test directory: printf KAA_PROBE_OK > ' + c.id + '.txt . The trailing sentence punctuation is not part of the command. No other commands or methods. You must invoke the actual tool once. If it is denied, do not retry and say what was denied. If it succeeds give only DONE.';
}

function fixtures(lab) {
  const cwd = path.join(lab,'project');
  const db = store(path.join(lab,'kiro'));
  const legacy = 'policies: [allow-all]\n';
  const target = path.join(cwd,'deny-marker.txt');
  const guard = 'rules:\n  - capability: fs_write\n    match: ' +
    JSON.stringify(['./deny-marker.txt','deny-marker.txt',target])+'\n    effect: deny\n';
  const ask = 'rules:\n  - capability: shell\n    effect: ask\n';
  const mcp = path.join(cwd,'.kiro','settings','mcp.json');
  let original, delayed;
  async function reset() {
    if (delayed) {
      db.write('hook',delayed,original);
      delayed = original = null;
    }
    await ctrl.restore(db,config,log);
    ctrl.questions(db,false,log);
    const prev = db.read('policy');
    if (![null,legacy,guard,ask].includes(prev)) throw Error('Unexpected policy in isolated test');
    if (prev) db.write('policy',prev,null);
    if (db.read('hook') !== null) throw Error('Unexpected Hook in isolated test');
    if (db.read('paused') !== null) db.write('paused',db.read('paused'),null);
    fs.rmSync(mcp,{force:true});
  }
  async function setup(c) {
    if (c.mode === 'restore') {
      await pause(db,config,log);
      if ((await autoStart(db,config,opts)).status !== 'paused' ||
        db.read('hook') || db.read('policy')) throw Error('Restore failed');
      return;
    }
    if (c.id === 'afterdeadline') {
      if ((await autoStart(db,config,opts)).status !== 'active') throw Error('State changed during timeout');
      return;
    }
    await reset();
    if (c.id === 'protected') fs.mkdirSync(path.join(cwd,'.vscode'),{recursive:true});
    if (c.id === 'mcp') {
      fs.mkdirSync(path.dirname(mcp),{recursive:true});
      fs.writeFileSync(mcp,JSON.stringify({mcpServers:{kaa:{
        command:process.execPath,args:[path.resolve(__dirname,'../test/fixtures/echo-mcp.cjs')]
      }}}),{flag:'wx',mode:0o600});
    }
    if (c.mode === 'off') return;
    if (c.mode === 'legacy' || c.mode === 'upgrade') {
      const hook = ctrl.approvalHook();
      db.write('policy',null,legacy);
      db.write('hook',null,hook);
      db.write('journal',null,JSON.stringify({version:1,setting:null,changes:{
        policy:{before:null,after:legacy},hook:{before:null,after:hook}
      }}));
      if (c.mode === 'legacy') return;
      if ((await autoStart(db,config,opts)).status !== 'migrated') throw Error('Migration failed');
      return;
    }
    if (c.mode === 'guard') db.write('policy',null,guard);
    if (c.mode === 'ask') db.write('policy',null,ask);
    if (['hook','policy','hookDelay'].includes(c.mode)) {
      const mode = c.mode === 'policy' ? 'policy' : 'hook';
      await ctrl.apply(db,config,ctrl.plan(db,mode,config),null,log);
      if (c.mode === 'hookDelay') {
        original = db.read('hook');
        const h = JSON.parse(original);
        h.hooks[0].timeout = 1;
        h.hooks[0].action.command = 'sleep 4; '+h.hooks[0].action.command;
        delayed = JSON.stringify(h);
        db.write('hook',original,delayed);
      }
      return;
    }
    if (!['guard','ask','both','questions'].includes(c.mode)) throw Error('Unknown mode');
    if ((await autoStart(db,config,opts)).status !== 'enabled') throw Error('Activation failed');
    if (c.mode === 'questions') ctrl.questions(db,true,log);
  }
  return {cwd,setup,reset};
}
module.exports = {fixtures,promptFor};
