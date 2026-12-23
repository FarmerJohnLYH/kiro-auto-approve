'use strict';

// Standalone helper. Closing the DevTools pipe can close Electron, so the
// helper lives until its own editor exits. Losing the parent stops all scans.
const puppeteer = require('puppeteer-core');
const {createInspector} = require('./webview-dom');
const {setTimeout:delay} = require('node:timers/promises');

function owned(frame,owner) {
  if (!['kiro.kiroagent','kiro.kiro-for-vscode'].includes(owner)) return false;
  try {
    const outer = frame.parentFrame();
    if (!outer || outer.parentFrame() !== frame.page().mainFrame()) return false;
    const u = new URL(outer.url());
    const ids = u.searchParams.getAll('extensionId');
    if (ids.length !== 1 || ids[0].toLowerCase() !== owner || u.protocol !== 'vscode-webview:' ||
        !u.hostname || !/^\/index(?:-no-csp)?\.html$/.test(u.pathname)) return false;
    const inner = new URL(frame.url());
    return inner.href === 'about:blank' || (inner.protocol === u.protocol && inner.host === u.host &&
      /^\/(?:fake|index)\.html$/.test(inner.pathname));
  } catch { return false; }
}
function workbench(page) {
  try {
    const u = new URL(page.url());
    return u.protocol === 'vscode-file:' && u.hostname === 'vscode-app' &&
      /\/workbench(?:-dev)?\.html$/.test(u.pathname);
  } catch {return false;}
}
function windowMarker(token) {
  if (!/^[0-9a-f]{32}$/.test(token)) return false;
  // Monaco registers decoration types via CSSOM insertRule in an empty
  // style element. Skip static theme sheets and never inspect editor text.
  const expected='"kaa-window-'+token+'"';
  for (const style of document.head.querySelectorAll('style:empty')) {
    if (!style.sheet || style.sheet.disabled) continue;
    for (const rule of style.sheet.cssRules) {
      if (/^\.monaco-editor \.ced-[\w-]+::after$/.test(rule.selectorText) &&
          rule.style?.content===expected) return true;
    }
  }
  return false;
}
function chatDocument() {
  return Array.from(document.scripts).some(script => {
    if (!script.src) return false;
    try {
      const url = new URL(script.src);
      return url.protocol === 'https:' && url.hostname === 'file+.vscode-resource.vscode-cdn.net' &&
        /\/packages\/kiro-ui-agent-chat\/dist\/(session-view|session-manager|standalone)\/main\.js$/.test(decodeURIComponent(url.pathname));
    } catch {return false;}
  });
}
function launchOptions({exe,profile,registry,project,token,stamp},environment) {
  const env = {...environment,KAA_VIEW_TOKEN:token,KAA_VIEW_WORKSPACE:stamp};
  for (const k of Object.keys(env)) {
    if (/^(?:ELECTRON_RUN_AS_NODE|VSCODE_.*|NODE_OPTIONS|NODE_CHANNEL_.*|NODE_INSPECT_RESUME_ON_START|GH_TOKEN|GITHUB_TOKEN|VSCE_PAT|OVSX_PAT)$/i.test(k)) delete env[k];
  }
  return {
    executablePath:exe,env,ignoreDefaultArgs:true,pipe:true,headless:false,
    args:['--user-data-dir='+profile,'--extensions-dir='+registry,'--new-window','--skip-welcome',
      '--skip-release-notes','--disable-updates','--remote-debugging-pipe',project],
    waitForInitialPage:false,defaultViewport:null,protocolTimeout:15000,timeout:30000,
    networkEnabled:false,handleSIGINT:false,handleSIGHUP:false,handleSIGTERM:false
  };
}
async function run(options,control,send) {
  const browser = await puppeteer.launch(launchOptions(options,process.env));
  send({state:'open'});
  let index=0, lastState, misses=0;
  const handles = new WeakMap();
  // Navigation invalidates JS handles. Never replay a failed dispatch on
  // the same document, even if a previous message was lost.
  const watched = new WeakSet();
  function status(state) {
    if (state !== lastState) send({state});
    lastState=state;
  }
  while (browser.connected && control.connected) {
    try {
      const pages = (await browser.pages()).filter(workbench);
      if (pages.length!==1) {status('waiting'); continue;}
      const page=pages[0];
      if (!watched.has(page)) {
        watched.add(page);
        page.on('framenavigated',frame=>handles.delete(frame));
      }
      // The freshly started extension advertises its window only after
      // checking the local folder and workspace trust. No editor text is read.
      const verified=await page.evaluate(windowMarker,options.token);
      if (!verified) { status('waiting'); continue; }
      let found=false;
      for (const frame of page.frames()) {
        if (!owned(frame,options.owner) || !await frame.evaluate(chatDocument)) continue;
        let entry=handles.get(frame);
        if (!entry) {
          entry={key:++index,scan:await frame.evaluateHandle(createInspector)};
          handles.set(frame,entry);
        }
        found=true;
        if (!control.connected || Date.now()-control.at>3000) continue;
        try {
          const events=await entry.scan.evaluate((scan,opts)=>scan(opts),control.options);
          for (const e of events) {
            if (Number.isSafeInteger(e.id)) send({id:entry.key+'-'+e.id,kind:e.kind});
          }
        } catch {
          if (frame.detached || !handles.has(frame)) handles.delete(frame);
          else if (entry.scan.disposed) handles.delete(frame);
          else throw Error('Scanner state lost');
        }
      }
      status(found?'active':'chat');
      misses=0;
    } catch {
      if (++misses>=3) {status('failed'); break;}
    } finally {await delay(450);}
  }
  // Do not call browser.close/disconnect. These can end a session with unsaved files.
  if (browser.connected) await new Promise(resolve=>browser.once('disconnected',resolve));
}
if (require.main === module) {
  const control={connected:true,at:0,options:{approve:false,answer:false}};
  const send=message=>{if(process.connected) process.send(message,()=>{});};
  process.on('disconnect',()=>{control.connected=false;});
  process.once('message',options=>{
    process.on('message',msg=>{
      control.options={approve:msg.approve===true,answer:msg.answer===true};
      control.at=Date.now();
    });
    run(options,control,send).catch(()=>send({state:'failed'})).finally(()=>{
      if (process.connected) process.disconnect();
    });
  });
}
module.exports={owned,workbench,windowMarker,chatDocument,launchOptions,createInspector,launch:puppeteer.launch};
