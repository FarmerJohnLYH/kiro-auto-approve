'use strict';

// Run one genuine Electron host with a fresh profile and an empty project.
// KAA_HOST=vscode|kiro. Optional KAA_EXE points to the Electron executable.
// KAA_EXTENSIONS can supply an unpacked Kiro for VS Code under its own directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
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

function environment(userHome) {
  fs.mkdirSync(userHome, {recursive:true});
  const env = { ...process.env, HOME: userHome, KAA_TEST_HOME: userHome, KIRO_HOME: join(userHome, '.kiro') };
  if (win) Object.assign(env, { USERPROFILE: userHome, APPDATA: join(userHome, 'Roaming'), LOCALAPPDATA: join(userHome, 'Local') });
  if (platform === 'linux') Object.assign(env, { XDG_CONFIG_HOME: join(userHome, '.config'), XDG_DATA_HOME: join(userHome, '.local/share'), XDG_CACHE_HOME: join(userHome, '.cache') });
  for (const name of ['VSCODE_IPC_HOOK_CLI','ELECTRON_RUN_AS_NODE','VSCODE_PORTABLE']) delete env[name];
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

function main() {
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

  if (process.argv.includes('--install-only')) {
    console.log(JSON.stringify({target, host, editorVersion, installed:id, activation:'not tested'}));
    return;
  }
  function runTests(dir, projectRoot, tests, dataDir, marker, userHome) {
    const args = ['--user-data-dir=' + dataDir, '--extensions-dir=' + dir, '--extensionDevelopmentPath=' + projectRoot,
      '--extensionTestsPath=' + join(root,'test',tests), '--disable-gpu', '--disable-updates',
      '--disable-telemetry', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'];
    if (mac) args.push('--use-mock-keychain','--disable-keytar');
    if (platform === 'linux') args.push('--no-sandbox','--disable-dev-shm-usage');
    const proc = spawnSync(exe, [...args, project], {
      env:{...environment(userHome), KAA_RESULT:marker, KAA_REGISTRY:dir}, stdio:'inherit', timeout:mac ? 90000 : 180000, killSignal:'SIGKILL'
    });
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
    if (output.ok !== true) throw Error('Host assertions incomplete');
    console.log(tests, JSON.stringify(output));
    return output;
  }

  // A separate driver makes the installed extension load in production mode.
  const driver = join(temp, 'driver');
  fs.mkdirSync(driver);
  fs.writeFileSync(join(driver,'package.json'),JSON.stringify({
    name:'kaa-test-driver',publisher:'local',version:'0.0.1',engines:pkg.engines,main:'./main.js',activationEvents:['*']
  }));
  fs.writeFileSync(join(driver,'main.js'), 'exports.activate = () => {};');
  const smoke = runTests(registry, driver, 'installed.cjs', profile, join(temp,'smoke.json'), home);

  // In the second host only the checkout is under development.
  if (host === 'vscode') {
    const item = fs.readdirSync(registry).find(s => /^kiro\.kiro-for-vscode(?:-|$)/i.test(s));
    if (!item) throw Error('Missing installed Kiro directory');
    fs.cpSync(join(registry,item), join(exts,item), {recursive:true});
  }
  const outcome = runTests(exts, root, 'ide.cjs', join(temp,'dev-profile'), result, join(temp,'dev-home'));
  const report = JSON.stringify({target, host, editorVersion, installed:id, smoke, outcome},null,2);
  console.log(report);
  if (process.env.GITHUB_ACTIONS === 'true') fs.writeFileSync(join(root, 'host-result.json'), report + '\n');
}
try { main(); } finally {
  if (process.env.KAA_KEEP === '1') console.log('Test files:',temp);
  else {
    try { fs.rmSync(temp, {recursive:true,force:true,maxRetries:10,retryDelay:200}); }
    catch (error) {
      if (!managedTemp || !['EPERM','EBUSY'].includes(error.code)) throw error;
      console.warn('::warning::A Windows process still holds a lock. The hosted runner will clean its job temp directory after orphan process cleanup.');
    }
  }
}
