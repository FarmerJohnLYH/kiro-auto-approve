'use strict';

// Local coverage check, NOT an authenticator. The reviewer must independently
// inspect the recordings and verify their digests. Never load account data.
const fs = require('node:fs');
const {version} = require('../package.json');
const hosts = ['win32','linux','darwin'].flatMap(os=>['kiro','vscode'].map(host=>os+'/'+host));
const required = new Map();
function add(type, probes, repeat=false) {
  for (const name of probes.split(' ')) {
    for (const suffix of repeat ? ['.cold','.new','.reload'] : ['']) required.set(name+suffix,type);
  }
}
add('primary','W01.file W01.shell W01.chain');
add('approval','W02.shell W02.file W02.mcp',true);
add('approval','W03.once W05.A W05.B W06.first W06.next W10.approval W12.approval');
add('deny','W04.blocked W12.blocked');
add('protected','W04.protected W12.protected');
add('hook-timeout','W07.hook');
add('tool-timeout','W07.tool');
add('cancelled','W07.cancel');
add('request-timeout','W07.request');
add('primary','W07.recovery',true);
add('paused','W08.pending W08.restart');
add('off','W09.off W09.off-again',true);
add('answer','W09.on',true);
add('answer','W10.question W11.text W11.other W11.fixed W12.answer');

// Prose in chat is a negative control. Only a question-tool event counts.
add('prose','W11.chat');

const fields = new Set(('source authenticated version vsixSha256 os arch host hostVersion kiroVersion '+
  'probe sessionHash requestHash evidenceHash tracked button actions manual reply decision result verified').split(' '));
const hash = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const release = value=>typeof value==='string' && /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(value);
function matches(e,type) {
  if (e.tracked!==true || e.verified!==true || e.manual!==0 || typeof e.button!=='boolean') return false;
  const once=e.button && e.actions===1 && e.decision==='allow-once';
  const untouched=e.actions===0 && e.decision==='none';
  const denied=!e.button && e.actions===0 && e.decision==='policy-deny' && e.result==='not-run';
  if (type==='answer') return !e.button && e.actions===1 && e.decision==='answer-received' &&
    e.reply==='自行决定' && e.result==='completed';
  if (e.reply!==null) return false;
  switch (type) {
    case 'primary': return !e.button && e.actions===0 && ['policy','hook'].includes(e.decision) && e.result==='completed';
    case 'deny': return denied;
    case 'protected': return denied || (once && e.result==='completed');
    case 'approval': return once && e.result==='completed';
    case 'hook-timeout': return once && e.result==='hook-timeout-recovered';
    case 'tool-timeout': return once && e.result==='tool-timeout';
    case 'cancelled': case 'request-timeout': return untouched && e.result===type;
    case 'off': return !e.button && untouched && e.result==='question-pending';
    case 'prose': return !e.button && untouched && e.result==='no-question-tool';
    case 'paused': return e.button && untouched && e.result==='approval-pending';
    default: return false;
  }
}

function check(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Expected a JSON array');
  const coverage=Object.fromEntries(hosts.map(h=>[h,{passed:0,missing:[],failed:[]}]));
  const seen=new Map(), hashes=new Map(), builds=new Map();
  const stats={clickable:0,approved:0,directDenied:0,answered:0,expectedTimeouts:0,cancellations:0};
  const errors=[];
  let packageHash;
  function reject(i,why) { errors.push({row:i+1,why}); }
  rows.forEach((e,i)=>{
    if (!e || typeof e!=='object' || Array.isArray(e) || Object.keys(e).length!==fields.size ||
        Object.keys(e).some(k=>!fields.has(k))) return reject(i,'invalid-schema');
    if (e.authenticated!==true || e.source!=='desktop-live') return reject(i,'not-live');
    if (e.version!==version || !hash(e.vsixSha256) || !release(e.hostVersion) || !release(e.kiroVersion))
      return reject(i,'invalid-version-or-package');
    const host=typeof e.os==='string' && typeof e.host==='string' && hosts.find(h=>h===e.os+'/'+e.host);
    if (!host || !['x64','arm64'].includes(e.arch) || !required.has(e.probe)) return reject(i,'invalid-target');
    if (!hash(e.sessionHash) || !hash(e.requestHash) || !hash(e.evidenceHash) ||
        new Set([e.sessionHash,e.requestHash,e.evidenceHash]).size!==3)
      return reject(i,'invalid-evidence');
    packageHash ??= e.vsixSha256;
    if (packageHash!==e.vsixSha256) return reject(i,'mixed-package');
    const build=[e.arch,e.hostVersion,e.kiroVersion].join('/');
    if (builds.has(host) && builds.get(host)!==build) return reject(i,'mixed-host-build');
    builds.set(host,build);
    const key=host+'/'+e.probe;
    const row={e,i,invalid:false};
    for (const [map,id] of [[seen,key],[hashes,e.requestHash],[hashes,e.evidenceHash]]) {
      if (map.has(id)) {
        map.get(id).invalid=row.invalid=true;
      } else map.set(id,row);
    }
    if (row.invalid) reject(i,'duplicate');
  });
  for (const host of hosts) {
    const group=coverage[host];
    for (const [a,b] of [['W05.A','W05.B'],['W10.question','W10.approval']]) {
      const left=seen.get(host+'/'+a), right=seen.get(host+'/'+b);
      if (left && right && left.e.sessionHash===right.e.sessionHash) {
        left.invalid=right.invalid=true;
        reject(right.i,'same-session');
      }
    }
    for (const [probe,type] of required) {
      const row=seen.get(host+'/'+probe);
      if (!row) { group.missing.push(probe); continue; }
      const {e,i,invalid}=row;
      if (e.button===true && !['paused','cancelled','request-timeout','tool-timeout','hook-timeout'].includes(type))
        stats.clickable++;
      if (invalid || !matches(e,type)) {
        group.failed.push(probe);
        if (!invalid) reject(i,'assertion');
        continue;
      }
      group.passed++;
      if (e.decision==='policy-deny') stats.directDenied++;
      else if (type.endsWith('-timeout')) stats.expectedTimeouts++;
      else if (type==='cancelled') stats.cancellations++;
      else if (type==='answer') stats.answered++;
      else if (e.decision==='allow-once') stats.approved++;
    }
  }
  const passed=Object.values(coverage).reduce((n,g)=>n+g.passed,0);
  const expected=hosts.length*required.size;
  return {ok:passed===expected && errors.length===0,version,expected,passed,stats,coverage,errors};
}

if (require.main===module) {
  try {
    const [file,...extra]=process.argv.slice(2);
    if (!file || extra.length) throw Error();
    const report=check(JSON.parse(fs.readFileSync(file==='-' ? 0 : file,'utf8')));
    console.log(JSON.stringify(report,null,2));
    if (!report.ok) process.exitCode=1;
  } catch {
    console.error('Expected a local JSON array. Usage: node qa/check-desktop.cjs <file|->');
    process.exitCode=2;
  }
}
module.exports={check,hosts,required};
