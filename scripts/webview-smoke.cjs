'use strict';

// Local browser fixtures only. No running-editor connection, URL argument,
// account, actual tool, transcript or pre-existing user data is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const {fixture} = require('../test/webview-fixtures.cjs');
const {createInspector} = require('../src/webview-dom');

const both = {approve:true,answer:true};
const onlyApprove = {approve:true,answer:false};
const onlyAnswer = {approve:false,answer:true};
const cases = [
  ['ordinary approval','allow',both,['allow-once'],'clicked'],
  ['approval disabled','allow',onlyAnswer,[]],
  ['supervised changes','supervised',both,['accept'],'clicked'],
  ['denial without buttons','deny',both,[],'deny'],
  ['free text off','question',onlyApprove,[]],
  ['free text on','question',onlyAnswer,['submit'],'answered'],
  ...['choice','confirmation','fake','ambiguous','disabled','hidden','draft','cancelled','auth']
    .map(kind=>[kind,kind,both,[]]),
  ['disable before submit','question',[onlyAnswer,onlyApprove,onlyAnswer],[],'question',{
    filled:true,
    after:[[],[],[]]
  }],
  ['enable approval after observation','allow',[onlyAnswer,both,both],['allow-once'],'clicked',{
    after:[[],['allow-once'],['allow-once']]
  }],
  ['hidden card becomes visible','hidden',both,['allow-once'],'clicked',{
    after:[[],['allow-once'],['allow-once']],
    before:pass=>{
      if (pass !== 1) return;
      const card=document.querySelector('.permission-request');
      card.hidden=false;
      card.removeAttribute('aria-hidden');
      card.style.display='';
    }
  }],
  ['same request rendered twice','allow',both,['allow-once'],'clicked',{
    after:[['allow-once'],['allow-once'],['allow-once']],
    before:pass=>{
      const card=document.querySelector('.permission-request');
      if (pass === 0) card.dataset.requestId='test-rerender';
      if (pass === 1) card.replaceWith(card.cloneNode(true));
    }
  }],
  ['running tool then direct denial','deny',both,[],'deny',{
    before:pass=>{
      const tool=document.querySelector('.tool-call-view');
      const label=tool.querySelector('.tool-call-status');
      tool.dataset.toolCallId='test-call';
      // Warm up the observer before seeing this request begin.
      tool.dataset.status=['idle','running','failed'][pass];
      label.textContent=['','Running','Denied by policy'][pass];
    },
    check:frames=>{
      assert.ok(!frames[0].concat(frames[1]).some(x=>x.kind==='deny'));
      const denied=frames[2].filter(x=>x.kind==='deny');
      assert.equal(denied.length,1);
      const tracked=frames[1].find(x=>x.kind==='tracked');
      if (tracked) assert.equal(denied[0].id,tracked.id);
    }
  }]
];

function environment(home) {
  const env = {HOME:home, USERPROFILE:home, TMPDIR:home, TMP:home, TEMP:home,
    XDG_CONFIG_HOME:path.join(home,'config'), XDG_CACHE_HOME:path.join(home,'cache'),
    LOCALAPPDATA:path.join(home,'local'), APPDATA:path.join(home,'roaming')};
  for (const key of ['PATH','LANG','LC_ALL','SystemRoot','WINDIR','ProgramFiles','ComSpec','PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function testCase(context, [name,kind,options,clicks,expected,steps={}]) {
  const page = await context.newPage();
  try {
    await page.setOfflineMode(true);
    await page.setContent(`<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <main>${fixture(kind)}</main>`);
    await page.evaluate(()=>{
      const field = document.querySelector('textarea');
      const submit = document.querySelector('[data-action="submit"]');
      const original = field?.value;
      const result = {clicks:[],validReply:false,inputs:0};
      window.readFixture = () => ({...result,changed:field?.value !== original});
      // Mimic a controlled field whose send button becomes active on a
      // subsequent render. Keep all cards mounted even after a click.
      if (field && submit) {
        submit.disabled = !field.value;
        field.addEventListener('input',()=>{
          result.inputs++;
          setTimeout(()=>{submit.disabled = !field.value.trim();},0);
        });
      }
      document.addEventListener('click',e=>{
        const button = e.target.closest('button');
        if (!button) return;
        e.preventDefault();
        result.clicks.push(button.dataset.action || 'unlabelled');
        if (button === submit) result.validReply = field?.value === '自行决定';
      },true);
    });
    const handle = await page.evaluateHandle(createInspector);
    const observed = new Set();
    const frames = [];
    try {
      for (let pass=0;pass<3;pass++) {
        if (steps.before) await page.evaluate(steps.before,pass);
        const opts = Array.isArray(options) ? options[pass] : options;
        const ledger = await handle.evaluate((scan,opts)=>scan(opts),opts);
        assert.ok(Array.isArray(ledger),name);
        frames.push(ledger);
        for (const event of ledger) {
          assert.ok(event && 'id' in event && typeof event.kind === 'string',name);
          observed.add(event.kind);
        }
        await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,20)));
        if (steps.after) {
          assert.deepEqual(await page.evaluate(()=>window.readFixture().clicks),steps.after[pass],
            name+' pass '+(pass+1));
        }
      }
    } finally { await handle.dispose(); }
    steps.check?.(frames);
    const result = await page.evaluate(()=>window.readFixture());
    assert.deepEqual(result.clicks,clicks,name);
    if (clicks.includes('submit')) {
      assert.equal(result.validReply,true,name);
      assert.equal(result.inputs,1,name);
    } else if (steps.filled) {
      assert.equal(result.inputs,1,name);
      assert.ok(!observed.has('answered'),name);
    } else {
      assert.equal(result.inputs,0,name);
      assert.equal(result.changed,false,name);
    }
    if (expected) assert.ok(observed.has(expected),name+' missing '+expected);
    assert.equal(page.url(),'about:blank');
  } finally { await page.close(); }
}

async function main() {
  const executablePath = process.argv[2] || process.env.KAA_CHROME ||
    process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';
  assert.ok(path.isAbsolute(executablePath) && fs.statSync(executablePath).isFile(),
    'Provide the absolute path to a local Chromium executable');
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'kaa-fixtures-'));
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath, headless:true, pipe:true, timeout:30000,
      userDataDir:path.join(home,'profile'), env:environment(home),
      args:['--disable-background-networking','--disable-component-update','--disable-sync',
        '--disable-extensions','--no-first-run','--disable-gpu','--disable-dev-shm-usage','--no-pings']
    });
    const context = await browser.createBrowserContext();
    try {
      for (const item of cases) {
        await testCase(context,item);
        console.log('PASS synthetic Webview',item[0]);
      }
      console.log('Synthetic Webview fixtures:',cases.length,await browser.version());
    } finally { await context.close(); }
  } finally {
    try { await browser?.close(); }
    finally { fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
  }
}

main().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
