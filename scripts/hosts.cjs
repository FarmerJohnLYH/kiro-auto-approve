'use strict';

// Run one genuine Electron host with a fresh profile and an empty project.
// KAA_HOST=vscode|kiro. Optional KAA_EXE points to the Electron executable.
// KAA_EXTENSIONS can supply an unpacked Kiro for VS Code under its own directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { join } = path;
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const host = process.env.KAA_HOST;
const platform = process.platform;
const target = platform + '-' + process.arch;
const win = platform === 'win32', mac = platform === 'darwin';
if (!['vscode', 'kiro'].includes(host)) throw Error('Set KAA_HOST=vscode or kiro');
// Keep macOS IPC socket paths under the Unix-domain length limit.
// On GitHub-hosted Windows, Electron can leave child processes holding
// locks until the runner terminates them in its post-job cleanup. Only use
// the job-owned temporary directory for this case (never the user's home).
const managedTemp = win && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_TEMP;
const temp = fs.realpathSync(fs.mkdtempSync(join(mac ? '/tmp' : managedTemp || os.tmpdir(), 'kaa-')));
const home = join(temp, 'home'), project = join(temp, 'project'), exts = join(temp, 'extensions');
const profile = join(temp, 'profile'), result = join(temp, 'result.json');

// Use only an isolated, disposable home. Never inherit a real Kiro profile,
// account variables, agent sockets, or login-shell initialization.
function privateDir(dir) {
  const relative = path.relative(temp, dir);
  assert.ok(relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..'));
  fs.mkdirSync(dir, {recursive:true, mode:0o700});
  assert.equal(path.relative(dir, fs.realpathSync(dir)), '', 'Test directory is redirected');
  return dir;
}

function environment(userHome) {
  const env = {};
  for (const key of ['PATH','SHELL','LANG','LC_ALL','LC_CTYPE','TZ','DISPLAY','XAUTHORITY',
    'SystemRoot','ComSpec','windir','PATHEXT','ProgramFiles','ProgramFiles(x86)','ProgramW6432',
    'CommonProgramFiles','CommonProgramFiles(x86)','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS',
    'USERNAME','USER','LOGNAME','COMPUTERNAME','CI','GITHUB_ACTIONS','RUNNER_TRACKING_ID']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const folder = sub => privateDir(join(userHome, sub));
  const scratch = folder('tmp');
  Object.assign(env, {
    HOME: privateDir(userHome), USERPROFILE: userHome, KIRO_HOME: folder('.kiro'),
    KAA_TEST_HOME: userHome, KAA_HOST: host, KAA_ROOT:temp, KAA_PROJECT:project,
    TMP:scratch, TEMP:scratch, TMPDIR:scratch, AWS_EC2_METADATA_DISABLED:'true'
  });
  if (win) Object.assign(env, { APPDATA:folder('Roaming'), LOCALAPPDATA:folder('Local') });
  if (platform === 'linux') Object.assign(env, { XDG_CONFIG_HOME:folder('.config'), XDG_DATA_HOME:folder('.local/share'), XDG_CACHE_HOME:folder('.cache'), XDG_RUNTIME_DIR:folder('run') });
  return env;
}

function download(url, file) {
  console.log('Downloading', url);
  const data = execFileSync('curl', ['-q', '-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '300', ...(file ? ['-o', file] : []), url], {encoding:'utf8'});
  if (!file) return JSON.parse(data);
}

function getEditor() {
  if (process.env.KAA_EXE) return path.resolve(process.env.KAA_EXE);
  const code = win ? target + '-archive' : target;
  const codeDownload = code === 'darwin-x64' ? 'darwin' : code;
  let url = 'https://update.code.visualstudio.com/latest/' + codeDownload + '/stable';
  const ext = win || mac ? '.zip' : '.tar.gz';
  if (host === 'kiro') {
    const base = 'https://prod.download.desktop.kiro.dev/';
    const metadata = download(base + 'stable/metadata-' + code + '-stable.json');
    url = metadata.releases.map(r => r.updateTo.url).find(u => u.startsWith(base) && u.endsWith(ext));
    if (!url) throw Error('Missing Kiro archive');
  }
  const archive = join(temp, 'editor' + ext), dir = join(temp, 'editor');
  fs.mkdirSync(dir);
  download(url, archive);
  if (mac) {
    execFileSync('ditto', ['-x', '-k', archive, dir]);
    const bundle = fs.readdirSync(dir).find(s => s.endsWith('.app'));
    const contents = join(dir, bundle, 'Contents');
    const name = execFileSync('plutil', ['-extract','CFBundleExecutable','raw',join(contents,'Info.plist')], {encoding:'utf8'}).trim();
    return join(contents, 'MacOS', name);
  }
  if (win) {
    execFileSync('tar.exe', ['-xf', archive, '-C', dir]);
    return join(dir, host === 'kiro' ? 'Kiro.exe' : 'Code.exe');
  }
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', dir]);
  return join(dir, host === 'kiro' ? 'kiro' : 'code');
}

async function main() {
  for (const dir of [home,project,exts,join(profile,'User')]) fs.mkdirSync(dir, {recursive:true});
  const exe = getEditor();
  const base = path.dirname(exe);
  const candidates = [join(base, mac ? '../Resources' : 'resources', 'app', 'out', 'cli.js')];
  if (win) for (const sub of fs.readdirSync(base)) candidates.push(join(base, sub, 'resources', 'app', 'out', 'cli.js'));
  const cli = candidates.find(p => fs.existsSync(p));
  if (!cli) throw Error('Missing editor CLI');
  const editorVersion = JSON.parse(fs.readFileSync(join(path.dirname(cli),'../package.json'),'utf8')).version;
  console.log('Testing', host, editorVersion, target);
  const baseArgs = ['--user-data-dir=' + profile];
  function command(dir, ...args) {
    const data = execFileSync(exe, [cli,...baseArgs,'--extensions-dir=' + dir,...args],
      {env:{...environment(home),ELECTRON_RUN_AS_NODE:'1'}, encoding:'utf8',timeout:90000});
    console.log(data.trim());
    return data.trim().toLowerCase().split(/\r?\n/);
  }

  const registry = join(temp, 'install-test');
  seedSettings(profile);
  if (host === 'vscode') {
    if (process.env.KAA_EXTENSIONS) {
      const parent = path.resolve(process.env.KAA_EXTENSIONS);
      const item = fs.readdirSync(parent).find(s => /^kiro\.kiro-for-vscode(?:-|$)/i.test(s));
      if (!item) throw Error('Missing Kiro for VS Code');
      fs.cpSync(join(parent,item), join(registry,item), {recursive:true});
    } else {
      const meta = download('https://open-vsx.org/api/kiro/kiro-for-vscode/' + target + '/latest');
      if (meta.targetPlatform !== target || !meta.files.download.startsWith('https://open-vsx.org/api/kiro/kiro-for-vscode/')) throw Error('Unexpected extension metadata');
      const file = join(temp, 'kiro.vsix');
      download(meta.files.download, file);
      command(registry, '--install-extension', file, '--force');
    }
    if (!command(registry, '--list-extensions','--show-versions').some(s => s.startsWith('kiro.kiro-for-vscode@'))) throw Error('Kiro for VS Code installation failed');
  }
  const vsix = join(root, pkg.name + '-' + pkg.version + '.vsix');
  command(registry, '--install-extension', vsix, '--force');
  const id = (pkg.publisher + '.' + pkg.name + '@' + pkg.version).toLowerCase();
  if (!command(registry, '--list-extensions','--show-versions').includes(id)) throw Error('VSIX installation failed');

  const dir = fs.readdirSync(registry).find(name=>name.toLowerCase().startsWith(pkg.publisher.toLowerCase()+'.'+pkg.name+'-'+pkg.version));
  if (!dir) throw Error('No installed files for target version');
  const code = fs.readFileSync(join(registry,dir,'dist','extension.js'));
  assert.deepEqual(code,fs.readFileSync(join(root,'dist','extension.js')));
  for (const file of ['dist/webview-launch.js','dist/uninstall.js','media/icon.png']) {
    assert.deepEqual(fs.readFileSync(join(registry,dir,file)),fs.readFileSync(join(root,file)));
  }
  const codeSha256 = require('node:crypto').createHash('sha256').update(code).digest('hex');
  console.log('Installed extension SHA256',codeSha256);

  if (process.argv.includes('--install-only')) {
    console.log(JSON.stringify({target, host, editorVersion, installed:id, activation:'not tested'}));
    return;
  }
  function seedSettings(dir) {
    const key = host === 'kiro' ? 'kiroAgent.agentAutonomy' : 'kiroExtension.agentAutonomy';
    const user = privateDir(join(dir,'User'));
    fs.writeFileSync(join(user, 'settings.json'),JSON.stringify({
      [key]:'Supervised', 'extensions.autoUpdate':false, 'extensions.autoCheckUpdates':false
    }), {flag:'wx'});
  }
  function runTests(dir, projectRoot, tests, dataDir, marker, userHome, phase) {
    for (const location of [dir, dataDir, project, userHome]) privateDir(location);
    assert.equal(path.dirname(marker),temp);
    assert.ok(!fs.existsSync(marker));
    const args = ['--user-data-dir=' + dataDir, '--extensions-dir=' + dir, '--extensionDevelopmentPath=' + projectRoot,
      '--extensionTestsPath=' + join(root,'test',tests), '--disable-gpu', '--disable-updates',
      '--disable-telemetry', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'];
    if (!win) args.push('--force-disable-user-env');
    if (mac) args.push('--use-mock-keychain','--disable-keytar');
    if (platform === 'linux') args.push('--no-sandbox','--disable-dev-shm-usage');
    const env = {...environment(userHome), KAA_RESULT:marker, KAA_REGISTRY:dir, KAA_PHASE:phase};
    if (tests === 'ide.cjs') {
      // Both test launches share this isolated profile. Never expose or copy a
      // real user profile. The checkpoint holds a digest of two test values.
      assert.equal(userHome, join(temp,'dev-home'));
      assert.equal(dataDir, join(temp,'dev-profile'));
      env.KAA_MODEL_CHECKPOINT = join(temp,'model-initial.sha256');
    }
    if(phase==='removed')args.push('--log','trace');
    const proc = spawnSync(exe, [...args, project], {
      env, stdio:'inherit', timeout:mac ? 150000 : 210000, killSignal:'SIGKILL'
    });
    if (phase==='removed') {
      console.log('Uninstalled package still present',fs.existsSync(join(registry,dir)));
      const logs=join(dataDir,'logs');
      for(const rel of fs.readdirSync(logs,{recursive:true}).filter(x=>/sharedprocess.*log$/i.test(x))) {
        console.log(rel,fs.readFileSync(join(logs,rel),'utf8').split('\n').filter(x=>!x.includes('configuration {') && /uninstall|cleanUp|marked as removed|kiro-auto-approve|lifecycle/i.test(x)).map(x=>x.slice(0,300)).slice(-14));
      }
    }
    if (proc.error || proc.status !== 0) {
      const logs = join(dataDir,'logs');
      if (fs.existsSync(logs)) for (const rel of fs.readdirSync(logs,{recursive:true})) {
        if (!/(?:exthost|renderer|main)\.log$/.test(rel)) continue;
        const lines = fs.readFileSync(join(logs,rel),'utf8').split('\n');
        console.warn(rel, lines.filter(s=>/error|failed|test|kiro-auto-approve/i.test(s)).slice(-10).map(s=>s.slice(0,300)));
      }
    }
    if (proc.error) throw proc.error;
    if (proc.status !== 0) throw Error(tests + ' exited ' + proc.status);
    const output = JSON.parse(fs.readFileSync(marker,'utf8'));
    if (output.ok !== true || output.phase !== phase) throw Error('Host assertions incomplete');
    console.log(tests, JSON.stringify(output));
    return output;
  }

  // A separate driver makes the installed extension load in production mode.
  const driver = join(temp, 'driver');
  fs.mkdirSync(driver);
  fs.writeFileSync(join(driver,'package.json'),JSON.stringify({
    name:'kaa-test-driver',publisher:'local',version:'0.0.1',engines:pkg.engines,main:'./main.js',activationEvents:['*']
  }));
  fs.copyFileSync(join(root,'test','model-uninstall.cjs'),join(driver,'main.js'));
  const smoke = runTests(registry, driver, 'installed.cjs', profile, join(temp,'smoke.json'), home, 'first');
  function snapshot() {
    for(const rel of ['hooks/kiro-auto-approve.json','hooks/kiro-auto-approve-questions.json','steering/kiro-auto-approve-questions.md'])
      assert.ok(!fs.existsSync(join(home,'.kiro',rel)),'Unexpected default file '+rel);
    return ['settings/permissions.yaml','kiro-auto-approve/restore-v1.json'].map(rel => {
      const file = join(home,'.kiro',rel);
      return {data:fs.readFileSync(file), modified:fs.statSync(file,{bigint:true}).mtimeNs};
    });
  }
  const original = snapshot();
  const restart = runTests(registry, driver, 'installed.cjs', profile, join(temp,'restart.json'), home, 'restart');
  assert.deepEqual(snapshot(), original, 'Relaunch rewrote a policy or recovery journal');
  restart.unchangedFiles = true;

  // In the second host only the checkout is under development.
  if (host === 'vscode') {
    const item = fs.readdirSync(registry).find(s => /^kiro\.kiro-for-vscode(?:-|$)/i.test(s));
    if (!item) throw Error('Missing installed Kiro directory');
    fs.cpSync(join(registry,item), join(exts,item), {recursive:true});
  }
  const devProfile = join(temp,'dev-profile'), devHome = join(temp,'dev-home');
  seedSettings(devProfile);
  const outcome = runTests(exts, root, 'ide.cjs', devProfile, result, devHome, 'regression');
  assert.ok(outcome.tests.includes('model-override-change'));
  const optOut = runTests(exts, root, 'ide.cjs', devProfile, join(temp,'opt-out.json'), devHome, 'opt-out');
  assert.ok(optOut.tests.includes('model-override-restart'));
  assert.ok(optOut.tests.includes('model-override-restore'));
  const syntheticRegistry=join(temp,'webview-extensions');
  fs.cpSync(registry,syntheticRegistry,{recursive:true});
  const synthetic = await require("./webview-host.cjs").webviewHost({exe,env:environment(join(temp,"webview-home")),profile:join(temp,"webview-profile"),registry:syntheticRegistry,project,root});
  const uninstall=runTests(registry,driver,'remove-command.cjs',profile,join(temp,'uninstall.json'),home,'uninstall');
  console.log('IDE post-uninstall',fs.existsSync(join(registry,dir)),fs.existsSync(join(registry,'.obsolete')));
  const removed=runTests(registry,driver,'removed.cjs',profile,join(temp,'removed.json'),home,'removed');
  const report = JSON.stringify({uninstall,removed,synthetic,target, host, editorVersion, installed:id, codeSha256, smoke, restart, outcome, optOut},null,2);
  console.log(report);
  if (process.env.GITHUB_ACTIONS === 'true') fs.writeFileSync(join(root, 'host-result.json'), report + '\n');
}
main().finally(()=>{
  if (process.env.KAA_KEEP === '1') console.log('Test files:',temp);
  else {
    try { fs.rmSync(temp, {recursive:true,force:true,maxRetries:10,retryDelay:200}); }
    catch (error) {
      if (!managedTemp || !['EPERM','EBUSY'].includes(error.code)) throw error;
      console.warn('::warning::A Windows process still holds a lock. The hosted runner will clean its job temp directory after orphan process cleanup.');
    }
  }
});
