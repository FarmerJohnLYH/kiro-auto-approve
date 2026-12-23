'use strict';

// Test runner for our own inert Webview. It shows no real Kiro messages,
// loads no project resources and never asks the user to sign in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const vscode = require('vscode');
const {fixture} = require('./webview-fixtures.cjs');
const {createInspector} = require('../src/webview-dom.js');

const owner = 'local.kaa-webview-probe';
const cases = ['allow','supervised','question','deny','draft','auth','fake','hidden',
  'disabled','cancelled','ambiguous','confirmation','choice'];

// This runs inside the test panel under its own nonce-based CSP. The ordinary
// renderer listener, not the inspector's return value, witnesses each click.
function renderer(probe,makeScanner,allowPipe) {
  const api = acquireVsCodeApi();
  const clicks = [], observations = [];
  let answer = false, phase = 'idle', edits = 0;
  function fail() { api.postMessage({probe,failed:true}); }
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const block = button.closest('[data-fixture]');
    const name = block?.dataset.fixture;
    clicks.push(name + '/' + (button.dataset.action || 'other'));
    if (name === 'question' && button.dataset.action === 'submit') {
      answer = block.querySelector('textarea').value === '自行决定';
    }
  }, true);
  document.addEventListener('input', event => {
    if (event.target.closest('[data-fixture]')?.dataset.fixture !== 'question') edits++;
  }, true);
  function check(rows) {
    if (!Array.isArray(rows)) throw Error('Unexpected scanner result');
    observations.push(rows.map(row=>{
      if (!row || typeof row.kind!=='string' || row.id == null) throw Error('Incomplete evidence');
      return row.kind;
    }));
  }
  function finish() {
    const draft = document.querySelector('[data-fixture="draft"] textarea').value;
    const auth = document.querySelector('[data-fixture="auth"] textarea').value;
    const kinds=observations.flat();
    const count=kind=>kinds.filter(item=>item===kind).length;
    api.postMessage({probe,phase,clicks,answer,edits,untouched:draft==='Keep my draft' && auth==='',
      scans:observations.length,events:kinds.length,
      clicked:count('clicked'),answered:count('answered'),denials:count('deny')});
  }
  // A successful claim disables the alternative permanently. A failed scan
  // or assertion must never be hidden by a second attempt.
  window.__kaaOwnTest = {
    claim(key) {
      if (key !== probe || phase !== 'idle') return false;
      phase = 'pipe';
      api.postMessage({probe,claimed:true});
      return true;
    },
    check,finish
  };
  api.postMessage({probe,ready:true});
  setTimeout(async()=>{
    if (phase!=='idle') return;
    phase='postMessage';
    try {
      const scan=makeScanner();
      for(let i=0;i<3;i++) {
        check(await scan({approve:true,answer:true}));
        await new Promise(r=>setTimeout(r,150));
      }
      finish();
    } catch {fail();}
  },allowPipe?10000:150);
}

exports.run = async () => {
  const { KAA_ROOT:temp,KAA_WEBVIEW_DIR:dir,KAA_WEBVIEW_MODE:mode,KAA_PROJECT:project } = process.env;
  assert.ok(path.isAbsolute(temp) && path.dirname(dir)===temp && path.basename(dir).startsWith('wv-'));
  assert.equal(path.relative(dir,fs.realpathSync(dir)),'');
  fs.writeFileSync(path.join(dir,'started'),'1',{flag:'wx'});
  assert.ok(mode==='pipe'||mode==='postMessage');
  assert.equal(vscode.workspace.workspaceFolders?.length,1);
  assert.equal(path.relative(project,fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath)),'');
  const probe=fs.readFileSync(path.join(dir,'probe-id'),'utf8');
  assert.match(probe,/^[a-f0-9]{32}$/);
  const driver=vscode.extensions.getExtension(owner);
  assert.ok(driver && path.relative(path.join(dir,'driver'),fs.realpathSync(driver.extensionPath))==='');
  const provider=await driver.activate();
  const panel=provider.openPanel();
  const nonce=randomBytes(18).toString('hex');
  let timer,listener;
  try {
    const result=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Fixture Webview did not finish')),60000);
      listener=panel.webview.onDidReceiveMessage(m=>{
        if (!m || m.probe!==probe) return;
        try {
          if (m.ready || m.claimed) {
            fs.writeFileSync(path.join(dir,m.ready?'ready':'claimed'),'1',{flag:'wx'});
            return;
          }
          assert.equal(m.failed,undefined,'The Webview scanner threw');
          assert.ok(['pipe','postMessage'].includes(m.phase));
          assert.equal(m.scans,3);
          assert.ok(Number.isSafeInteger(m.events) && m.events>0);
          assert.equal(m.clicked,2);
          assert.equal(m.answered,1);
          assert.equal(m.denials,1);
          assert.deepEqual(m.clicks.slice().sort(),['allow/allow-once','question/submit','supervised/accept']);
          assert.equal(m.answer,true,'Question answer must match exactly');
          assert.equal(m.untouched,true);
          assert.equal(m.edits,0);
          resolve({ok:true,synthetic:true,authenticated:false,transport:m.phase,
            scans:m.scans,observations:m.events,fixtureCount:cases.length,
            oneTimeApprovals:1,fileAccepts:1,questionSubmissions:1,
            visibleDenials:m.denials,unexpectedClicks:0});
        } catch(e) { reject(e); }
      });
      const body=cases.map(name=>'<div data-fixture="'+name+'">'+fixture(name)+'</div>').join('');
      const boot='('+renderer.toString()+')('+JSON.stringify(probe)+',('+createInspector.toString()+'),'+(mode==='pipe')+');';
      assert.ok(!/<\/script/i.test(boot));
      panel.webview.html='<!DOCTYPE html><html><head><meta charset="UTF-8">'+
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'nonce-'+nonce+'\';">'+
        '<style>body{margin:0;padding:4px}button{min-height:26px}textarea{height:34px}section{margin:3px 0}</style>'+
        '</head><body>'+body+'<script nonce="'+nonce+'">'+boot+'</script></body></html>';
    });
    const tmp=path.join(dir,'result.tmp');
    fs.writeFileSync(tmp,JSON.stringify(result),{flag:'wx'});
    fs.renameSync(tmp,path.join(dir,'result.json'));
    // Let an outstanding pipe acknowledgement reach the launcher before exit.
    await new Promise(r=>setTimeout(r,350));
  } catch(e) {
    fs.writeFileSync(path.join(dir,'failed'),'1',{flag:'wx'});
    throw e;
  } finally {
    clearTimeout(timer);
    listener?.dispose();
    panel.dispose();
  }
};
