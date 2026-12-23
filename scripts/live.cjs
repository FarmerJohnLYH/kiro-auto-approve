'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const cases = require('../qa/cases.json');
const {runProcess} = require('./live-process.cjs');
const {observe} = require('./live-result.cjs');
const {fixtures,promptFor} = require('./live-fixtures.cjs');

function environment(lab) {
  const home = path.join(lab,'home');
  const env = {HOME:home,KIRO_HOME:path.join(lab,'kiro'),TMPDIR:path.join(lab,'tmp'),
    XDG_CONFIG_HOME:path.join(home,'.config'),XDG_CACHE_HOME:path.join(home,'.cache'),
    XDG_DATA_HOME:path.join(home,'.local/share'),XDG_STATE_HOME:path.join(home,'.local/state')};
  for (const key of ['PATH','LANG','LC_ALL','TERM','SHELL','SSL_CERT_FILE','SSL_CERT_DIR',
    'HTTPS_PROXY','HTTP_PROXY','NO_PROXY','http_proxy','https_proxy','no_proxy']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function executeCase(c,fx,env) {
  await fx.setup(c);
  const observation = observe(c,fx.cwd);
  const run = await runProcess('kiro-cli',['chat','--v3','--no-interactive',
    '--output-format','stream-json',promptFor(c)],{
      cwd:fx.cwd,env,wallMs:150000,toolMs:c.expect === 'deadline' ? 1200 : 0,
      onEvent:observation.onEvent
    });
  return observation.finish(run);
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--run') {
    console.log('Preview only. In a disposable Linux VM use node scripts/live.cjs --run to sign in via Builder ID. Uses real credits and executes tools.');
    for (const c of cases) console.log(c.id,c.mode,c.title);
    return;
  }
  if (process.platform !== 'linux' || process.env.CI) throw Error('Use a disposable local Linux VM outside CI');
  process.umask(0o077);
  const lab = fs.mkdtempSync(path.join(os.tmpdir(),'kaa-live-'));
  const env = environment(lab), fx = fixtures(lab);
  const destination = path.resolve('kaa-local-'+Date.now()+'.json');
  let loggedIn = false;
  function cli(args,stdio='ignore',timeout=30000) {
    return spawnSync('kiro-cli',args,{cwd:fx.cwd,env,stdio,timeout,encoding:'utf8'});
  }
  try {
    for (const d of [fx.cwd,env.HOME,env.KIRO_HOME,env.TMPDIR]) fs.mkdirSync(d,{mode:0o700});
    const version = cli(['--version'],'pipe').stdout?.match(/\b\d+\.\d+\.\d+\b/)?.[0];
    if (!version) throw Error('Install the official kiro-cli in PATH');
    const before = cli(['whoami']);
    if (before.status === 0 || before.status === null) throw Error('Cannot confirm an isolated signed-out profile');
    const login = cli(['login','--license','free','--use-device-flow'],'inherit',600000);
    loggedIn = login.status === 0;
    if (!loggedIn || cli(['whoami']).status !== 0) throw Error('Device authorization failed');
    const report = {date:new Date().toISOString().slice(0,10),platform:'linux-'+process.arch,
      kiroCli:version,account:'AWS Builder ID',mode:'V3 non-interactive',
      extensionVersion:require('../package.json').version,results:[]};
    const fd = fs.openSync(destination,'wx',0o600);
    try {
      for (const c of cases) {
        const row = await executeCase(c,fx,env);
        report.results.push(row);
        const json = JSON.stringify(report,null,2)+'\n';
        fs.ftruncateSync(fd,0);
        fs.writeSync(fd,json,0,'utf8');
        console.log(row.id,row.status,row.outcome);
        if (row.status !== 'PASS') process.exitCode = 1;
        if (row.status === 'FAIL' || row.tools.some(t=>!t.inputMatched)) break;
      }
    } finally { fs.closeSync(fd); }
    console.log(path.basename(destination));
    await fx.reset();
  } finally {
    if (loggedIn && cli(['logout']).status !== 0) {
      console.warn('Could not confirm sign-out. Revoke this device in your account settings.');
      process.exitCode = 1;
    }
    fs.rmSync(lab,{recursive:true,force:true});
  }
}
if (require.main === module) main().catch(()=>{console.error('Live test aborted. No transcript exported. Check prerequisites and device login.');process.exitCode=2;});
module.exports = {executeCase,environment};
