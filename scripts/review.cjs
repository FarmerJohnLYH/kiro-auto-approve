'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const puppeteer=require('puppeteer-core');
const host=process.argv[2],pkg=require('../package.json');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-'));
const p=s=>path.join(dir,s);
const env={PATH:process.env.PATH,HOME:p('home'),DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY,LANG:'C.UTF-8',SHELL:'/bin/bash',KIRO_HOME:p('home/.kiro'),XDG_CONFIG_HOME:p('home/.config')};
for(const name of ['home/.kiro','home/.config','editor','registry','profile/User','driver','project'])fs.mkdirSync(p(name),{recursive:true});
fs.mkdirSync('review',{recursive:true});
const download=url=>execFileSync('curl',['-fsSL','--retry','3',url],{encoding:'utf8'});
const url=host==='vscode'?'https://update.code.visualstudio.com/latest/linux-x64/stable':JSON.parse(download('https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json')).releases.map(r=>r.updateTo.url).find(x=>x.startsWith('https://prod.download.desktop.kiro.dev/')&&x.endsWith('.tar.gz'));
execFileSync('curl',['-fsSL','--retry','3',url,'-o',p('desktop.tar.gz')]);
execFileSync('tar',['-xf',p('desktop.tar.gz'),'-C',p('editor'),'--strip-components=1']);
const exe=p(host==='vscode'?'editor/code':'editor/kiro');
const base=['--user-data-dir='+p('profile'),'--extensions-dir='+p('registry')];
execFileSync(exe,[p('editor/resources/app/out/cli.js'),...base,'--install-extension',path.resolve(pkg.name+'-'+pkg.version+'.vsix'),'--force'],{env:{...env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit'});
fs.writeFileSync(p('profile/User/settings.json'),JSON.stringify({'extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'telemetry.telemetryLevel':'off','workbench.startupEditor':'none','workbench.colorTheme':'Default Dark Modern','workbench.settings.settingsSearchTocBehavior':'hide','window.zoomLevel':0,'window.commandCenter':false,'workbench.secondarySideBar.defaultVisibility':'hidden','workbench.settings.enableNaturalLanguageSearch':false}));
fs.writeFileSync(p('driver/package.json'),JSON.stringify({name:'native-settings-preview',publisher:'local',version:'0.0.1',engines:pkg.engines,main:'./main.js',activationEvents:['*']}));
fs.writeFileSync(p('driver/main.js'),`
const vscode=require('vscode');
exports.activate=async()=>{
  const action=(...args)=>vscode.commands.executeCommand(...args);
  await new Promise(r=>setTimeout(r,2200));
  await action('workbench.action.closeSidebar').catch(()=>{});
  await action('workbench.action.closeAuxiliaryBar').catch(()=>{});
  await action('workbench.action.openSettings','@ext:YuanhaoLiu.kiro-auto-approve');
};`);
(async()=>{
 const browser=await puppeteer.launch({executablePath:exe,env,ignoreDefaultArgs:true,pipe:true,headless:false,waitForInitialPage:false,defaultViewport:null,timeout:60000,
  args:[...base,'--extensionDevelopmentPath='+p('driver'),'--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--skip-welcome','--skip-release-notes','--disable-updates','--disable-telemetry','--force-disable-user-env','--disable-workspace-trust','--remote-debugging-pipe',p('project')]});
 try {
  const target=await browser.waitForTarget(t=>t.type()==='page'&&t.url().startsWith('vscode-file:')&&t.url().includes('workbench'),{timeout:60000});
  const page=await target.page();
  await page.setViewport({width:1040,height:1420,deviceScaleFactor:1.6});
  await delay(6600);
  const key=async k=>{await page.keyboard.down('Control');await page.keyboard.press(k);await page.keyboard.up('Control');};
  await page.bringToFront();
  await page.screenshot({path:'review/'+host+'-initial.png'});
  if(!await page.$('.settings-editor')) {
    await key('Comma');
    await delay(2000);
  }
  if (await page.$('.settings-editor')){
    await key('f');await delay(400);
    await key('a');await page.keyboard.insertText('@ext:YuanhaoLiu.kiro-auto-approve');
    await delay(2000);
  }
  console.log(await page.evaluate(()=>document.body.innerText.slice(0,1600)));
  await page.screenshot({path:'review/'+host+'-search.png'});
  await delay(2600);
  await page.keyboard.press('Tab');
  await page.mouse.move(2,2);
  await delay(700);
  await page.screenshot({path:'review/'+host+'-full.png'});
  const rects=await page.evaluate(()=>Array.from(document.querySelectorAll('[data-key^="kiroAutoApprove."]')).map(e=>{const node=e.closest('.monaco-list-row')||e;const {x,y,width,height}=node.getBoundingClientRect();return {name:e.dataset.key,x,y,width,height,checked:e.querySelector('[role=checkbox]')?.getAttribute('aria-checked')};}));
  console.log(rects);
  fs.writeFileSync('review/'+host+'.json',JSON.stringify(rects));
  assert.ok(rects.length>=8);
  const y=Math.max(...rects.map(r=>r.y+r.height))+22;
  await page.screenshot({path:'review/'+host+'.png',clip:{x:Math.max(0,rects[0].x),y:rects[0].y-8,width:Math.min(rects[0].width,995),height:y-rects[0].y+8}});
 }finally{browser.process().kill('SIGKILL');}
})().catch(e=>{console.error(e);process.exitCode=1;});
