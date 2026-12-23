'use strict';

// Restricted to the disposable, unauthenticated profiles created by hosts.cjs.
// Never attach to a user's IDE, enable a TCP debugging endpoint or print URLs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {folderStamp} = require('../src/webview');
const {workbench,owned,chatDocument,windowMarker,createInspector,launch} = require('../dist/webview-launch');
const {spawnSync} = require('node:child_process');
const {setTimeout:sleep} = require('node:timers/promises');

const owner='local.kaa-webview-probe';
const driverBody = `
  const vscode=require('vscode');
  exports.activate=()=>({
    openPanel:()=>vscode.window.createWebviewPanel(
      'kaa.synthetic.probe','KAA isolated fixture',vscode.ViewColumn.One,
      {enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true}
    )
  });
`;

function ownFrame(frame) {
  try {
    const parent=frame.parentFrame();
    if (!parent || parent.parentFrame()!==frame.page().mainFrame()) return;
    const u=new URL(parent.url()), child=new URL(frame.url());
    const ids=u.searchParams.getAll('extensionId');
    if (u.protocol!=='vscode-webview:' || !u.hostname || ids.length!==1 ||
        ids[0].toLowerCase()!==owner || !['/index.html','/index-no-csp.html'].includes(u.pathname)) return;
    if (child.href!=='about:blank' && (child.protocol!==u.protocol || child.host!==u.host ||
        !['/fake.html','/index.html'].includes(child.pathname))) return;
    return {extensionId:owner,path:u.pathname,childPath:child.pathname};
  } catch {return;}
}

async function exercise(browser,probe,exists) {
  const deadline=Date.now()+150000;
  while (Date.now()<deadline && browser.connected) {
    if (exists('failed') || exists('result.json')) break;
    let pages;
    try { pages=await browser.pages(); } catch {break;}
    for (const page of pages) for (const frame of page.frames()) {
      const proof=ownFrame(frame);
      if (!proof) continue;
      let claimed;
      try {claimed=await frame.evaluate(id=>window.__kaaOwnTest?.claim(id)===true,probe);}
      catch {continue;} // A frame can be replaced while the Webview initializes.
      if (!claimed) continue;
      try {
        const handle=await frame.evaluateHandle(createInspector);
        try {
          for (let i=0;i<3;i++) {
            const events=await handle.evaluate((scan,opts)=>scan(opts),{approve:true,answer:true});
            assert.ok(Array.isArray(events));
            await frame.evaluate(rows=>window.__kaaOwnTest.check(rows),events);
            await sleep(150);
          }
          // Finish after checking the scoped window marker below.
        } finally {await handle.dispose().catch(()=>{});}
      } catch {
        throw Error('Isolated Webview pipe scan failed after claiming fixture');
      }
      proof.workbench=workbench(page);
      // 'onStartupFinished' may run after a test Webview is mounted.
      await page.waitForFunction(windowMarker,{timeout:25000,polling:250},probe);
      proof.marker=await page.evaluate(windowMarker,probe);
      assert.equal(await page.evaluate(windowMarker,probe.replace(/^./,ch=>ch==='0'?'1':'0')),false);
      proof.noStatusBarItem=await page.evaluate(()=>![...document.querySelectorAll('.part.statusbar [aria-label]')]
        .some(el=>el.getAttribute('aria-label')?.startsWith('Kiro Auto Approve')));
      assert.ok(proof.noStatusBarItem,'An extension status item is still present');
      proof.otherOwnerExcluded=!owned(frame,'kiro.kiroagent') && !owned(frame,'kiro.kiro-for-vscode');
      proof.otherScriptExcluded=!await frame.evaluate(chatDocument).catch(()=>true);
      await frame.evaluate(()=>window.__kaaOwnTest.finish());
      return proof;
    }
    await sleep(100);
  }
}

async function webviewHost({exe,env,profile,registry,project,root}) {
  const temp=env.KAA_ROOT;
  assert.ok(path.isAbsolute(temp) && path.basename(temp).startsWith('kaa-'));
  assert.equal(path.relative(temp,fs.realpathSync(temp)),'');
  assert.equal(env.KAA_TEST_HOME,env.HOME);
  assert.equal(env.KIRO_HOME,path.join(env.HOME,'.kiro'));
  assert.equal(project,env.KAA_PROJECT);
  assert.equal(root,path.resolve(__dirname,'..'));
  for (const p of [profile,registry,project,env.HOME]) {
    assert.equal(path.dirname(p),temp);
    if (p===profile) fs.mkdirSync(p,{recursive:true,mode:0o700});
    assert.equal(path.relative(p,fs.realpathSync(p)),'');
  }
  assert.deepEqual(fs.readdirSync(profile),[]);
  const dir=fs.mkdtempSync(path.join(temp,'wv-'));
  const driver=path.join(dir,'driver');
  const exists=name=>fs.existsSync(path.join(dir,name));
  const probe=randomBytes(16).toString('hex');
  fs.mkdirSync(driver,{mode:0o700});
  fs.writeFileSync(path.join(dir,'probe-id'),probe,{flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(driver,'package.json'),JSON.stringify({
    name:'kaa-webview-probe',publisher:'local',version:'0.0.1',engines:require('../package.json').engines,
    main:'./main.js',activationEvents:['*']
  }),{flag:'wx'});
  fs.writeFileSync(path.join(driver,'main.js'),driverBody,{flag:'wx'});
  function args(data) {
    const flags=['--user-data-dir='+data,'--extensions-dir='+registry,'--extensionDevelopmentPath='+driver,
      '--extensionTestsPath='+path.join(root,'test','webview-host.cjs'),'--disable-gpu','--disable-updates',
      '--disable-telemetry','--skip-welcome','--skip-release-notes','--disable-workspace-trust'];
    if (process.platform!=='win32') flags.push('--force-disable-user-env');
    if (process.platform==='darwin') flags.push('--use-mock-keychain','--disable-keytar');
    if (process.platform==='linux') flags.push('--no-sandbox','--disable-dev-shm-usage');
    return [...flags,project];
  }
  const vars=mode=>({...env,KAA_WEBVIEW_DIR:dir,KAA_WEBVIEW_MODE:mode,KAA_VIEW_TOKEN:probe,KAA_VIEW_WORKSPACE:folderStamp(project)});
  let browser, frame;
  try {
    // Some Electron builds ignore Chromium's pipe switch. In that case our
    // own panel executes its nonce-bound script and reports via postMessage.
    // launch() can reject when that editor exits without a CDP handshake.
    try {
      browser=await launch({
        executablePath:exe, ignoreDefaultArgs:true, pipe:true, headless:false,
        args:args(profile),env:vars('pipe'),waitForInitialPage:false,defaultViewport:null,
        networkEnabled:false,protocolTimeout:120000,timeout:150000,signal:AbortSignal.timeout(180000)
      });
    } catch {
      if (exists('claimed') || exists('failed')) throw Error('Webview fixture failed before exit');
      if (!exists('started') && !exists('result.json')) {
        // Only a launch failure before the fixture starts permits this path.
        const data=fs.mkdtempSync(path.join(temp,'wv-profile-'));
        const proc=spawnSync(exe,args(data),{
          env:vars('postMessage'),stdio:'ignore',timeout:180000,killSignal:'SIGKILL'
        });
        if (proc.error || proc.status!==0) throw Error('Isolated Webview host startup or assertion failed');
      }
    }
    if (browser) frame=await exercise(browser,probe,exists);
    for(let i=0;i<60 && !exists('result.json') && !exists('failed');i++) await sleep(100);
    if (exists('failed') || !exists('result.json')) throw Error('Webview did not complete its fixture assertions');
    const result=JSON.parse(fs.readFileSync(path.join(dir,'result.json'),'utf8'));
    assert.equal(result.ok,true);
    assert.equal(result.synthetic,true);
    assert.equal(result.authenticated,false);
    assert.equal(result.transport,frame?'pipe':'postMessage');
    assert.equal(exists('claimed'),!!frame);
    assert.ok(frame && frame.workbench && frame.marker && frame.otherOwnerExcluded && frame.otherScriptExcluded,
      'Synthetic DOM only: editor pipe, owner exclusion or trusted marker was not verified');
    return {...result,pipeVerified:!!frame,ownerFrame:frame||null};
  } finally {
    if (browser) {
      const child=browser.process();
      if (child && child.exitCode===null && child.signalCode===null) {
        const closed=new Promise(resolve=>child.once('exit',resolve));
        await Promise.race([closed,sleep(5000,undefined,{ref:false})]);
        if (child.exitCode===null && child.signalCode===null) await browser.close().catch(()=>{});
      }
    }
  }
}
module.exports={webviewHost};
