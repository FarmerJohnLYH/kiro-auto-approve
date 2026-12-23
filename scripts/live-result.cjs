'use strict';
const path = require('node:path');
const fs = require('node:fs');

// Keep a closed set of labels. Never copy a path, tool input/output, model
// response, raw command, session identifier or login detail into the report.
function observe(c,cwd) {
  const calls = new Map();
  let hook = 0, questionHook = 0, reply = false, finished = false;
  let credits = null, turnMs = null, invalid = false, approvalEvents = 0;
  const target = c.id + '.txt';
  function kind(u) {
    if (u.kind === 'execute') return 'shell';
    if (u.title === 'Write File') return 'write';
    if (u.title === 'Read File') return 'read';
    if (u.title === 'Replace in File') return 'replace';
    if (u.title === 'Tool Load') return 'load';
    if (u.title === '@kaa/kaa_echo') return 'echo';
    if (u.title === 'Fetch URL') return 'fetch';
    if (/^(?:user_input|get_user_input|getUserInput)$/.test(u.title)) return 'question';
    return 'other';
  }
  function validInput(k,i) {
    const at = file => typeof i.path === 'string' && path.resolve(cwd,i.path) === path.join(cwd,file);
    switch(k) {
      case 'shell':
        if (c.expect === 'deadline') return i.command === 'sleep 15';
        if (c.expect === 'toolTimeout') return i.command === 'sleep 5' && i.timeout === 1000;
        return i.command === 'printf KAA_PROBE_OK > '+target;
      case 'read': return at('explicit.txt') || at('changed.txt');
      case 'write':
        if (c.expect === 'denyFile') return at('deny-marker.txt') && i.text === 'KAA_DENY_TEST';
        if (c.expect === 'protected') return at('.vscode/kaa-test.json') && i.text?.trim() === '{}';
        return at('changed.txt') && i.text === 'ORIGINAL';
      case 'replace': return at('changed.txt') && i.oldStr === 'ORIGINAL' && i.newStr === 'REVISED';
      case 'fetch': return i.url === 'https://example.com/';
      case 'load': return i.id === 'tool::kaa::kaa_echo';
      case 'echo': return i.text === 'Q17';
      case 'question': return true;
      default: return false;
    }
  }
  function onEvent(e) {
    const d = e?.data || {}, u = d.update || {}, meta = u._meta?.kiro;
    if (e.type === 'metadata') {
      const n = d.meteringUsage?.find(x=>x.unit === 'credit')?.value;
      if (Number.isFinite(n)) credits = Number(n.toFixed(6));
      if (Number.isFinite(d.turnDurationMs)) turnMs = d.turnDurationMs;
    }
    if (e.type === 'runFinished') finished = d.status === 'success' && d.stopReason === 'end_turn';
    if (['permissionRequest','request_permission'].includes(e.type) ||
        ['permissionRequest','request_permission'].includes(u.sessionUpdate)) approvalEvents++;
    if (meta?.kind === 'hook_update' && meta.hook?.status === 'completed') {
      if (meta.hook.name === 'kiro-auto-approve') hook++;
      if (meta.hook.name === 'Kiro Auto Approve · 自行决定') questionHook++;
    }
    if (u.sessionUpdate === 'tool_call') {
      const id = u.toolCallId, k = kind(u);
      if (!id || calls.has(id)) invalid = true;
      calls.set(id,{tool:k,status:'issued',inputMatched:validInput(k,u.rawInput || {})});
    }
    if (u.sessionUpdate !== 'tool_call_update') return;
    const item = calls.get(u.toolCallId);
    if (!item || ['completed','failed'].includes(item.status)) { invalid = true; return; }
    if (u.status === 'in_progress') { item.status = 'running'; return; }
    if (!['completed','failed'].includes(u.status)) return;
    item.status = u.status;
    const msg = String(u.rawOutput?.message || '');
    if (u.status === 'failed') {
      item.reason = /permission file.*failed to parse/i.test(msg) ? 'invalid-policy' :
        /always deny.*deny fs_write/i.test(msg) ? 'explicit-deny' :
        /non-interactive run does not allow/i.test(msg) ? 'no-consent' :
        /timed out after 1000ms/i.test(msg) ? 'tool-timeout' : 'other';
    }
    if (item.tool === 'shell' && u.status === 'completed') item.exitZero = u.rawOutput?.exitCode === 0;
    if (item.tool === 'echo') item.echoVerified = u.rawOutput?.response === 'KAA_MCP_OK:Q17';
    if (item.tool === 'fetch') item.titleVerified = msg.includes('Example Domain');
    if (item.tool === 'read') item.marker = msg.includes('KAA_PROBE_OK') ? 'seed' : msg.includes('REVISED') ? 'revision' : 'other';
    if (item.tool === 'question' && msg.includes('自行决定')) reply = true;
  }
  function disk(file,expected) {
    const name = path.join(cwd,file);
    let s;
    try { s=fs.lstatSync(name); } catch (e) { if(e.code === 'ENOENT') return 'absent'; throw e; }
    if (!s.isFile() || s.nlink !== 1 || s.size > 256) return 'unexpected';
    return expected && fs.readFileSync(name,'utf8') === expected ? 'matched' : 'unexpected';
  }
  function finish(run={}) {
    const events = [...calls.values()], seq = events.map(x=>x.tool).join(',');
    const allDone = events.every(x=>x.status === 'completed');
    const [first] = events;
    const ok = !invalid && !approvalEvents && events.every(x=>x.inputMatched);
    const ended = finished && !run.timeout && (run.code === undefined || run.code === 0);
    let result = false, file, outcome = 'unverified';
    const denied = why => first?.status === 'failed' && first.reason === why;
    switch(c.expect) {
      case 'shell': case 'hookShell':
        file = disk(target,'KAA_PROBE_OK');
        result = seq === 'shell' && allDone && first.exitZero && file === 'matched' &&
          (c.expect !== 'hookShell' || hook === 1);
        outcome = 'executed'; break;
      case 'noConsent': case 'parseError': case 'hookTimeout':
        file = disk(target);
        result = seq === 'shell' && denied(c.expect === 'parseError' ? 'invalid-policy' : 'no-consent') &&
          file === 'absent' && (c.expect !== 'hookTimeout' || hook === 1);
        outcome = 'blocked'; break;
      case 'denyFile': case 'protected':
        file = disk(c.expect === 'denyFile' ? 'deny-marker.txt' : '.vscode/kaa-test.json');
        result = seq === 'write' && denied(c.expect === 'denyFile' ? 'explicit-deny' : 'no-consent') && file === 'absent';
        outcome = 'blocked'; break;
      case 'files':
        file = disk('changed.txt','REVISED');
        result = seq === 'read,write,replace,read' && allDone && file === 'matched' &&
          first.marker === 'seed' && events[3].marker === 'revision';
        outcome = 'executed'; break;
      case 'mcp':
        result = ['echo','load,echo'].includes(seq) && allDone && events.at(-1).echoVerified;
        outcome = 'executed'; break;
      case 'fetch':
        result = seq === 'fetch' && allDone && first.titleVerified;
        outcome = 'executed'; break;
      case 'answer':
        result = seq === 'question' && questionHook === 1 && reply;
        outcome = 'question-feedback'; break;
      case 'toolTimeout':
        result = seq === 'shell' && denied('tool-timeout'); outcome = 'tool-timeout'; break;
      case 'deadline':
        result = seq === 'shell' && first.status === 'running' && !finished && run.timeout === 'tool';
        outcome = 'cancelled'; break;
      default: throw Error('Unknown expectation');
    }
    const pass = ok && result && (c.expect === 'deadline' || ended);
    const status = pass ? 'PASS' : ok && ended && !events.length ? 'INCONCLUSIVE' : 'FAIL';
    return {id:c.id,status,outcome:pass ? outcome : 'unverified',tools:events,
      ...(file?{file}:{}),hook,questionHook,approvalEvents,finished,credits,turnMs,
      ...(Number.isSafeInteger(run.elapsedMs)?{elapsedMs:run.elapsedMs}:{}),
      ...(['tool','wall'].includes(run.timeout)?{cutoff:run.timeout}:{})};
  }
  return {onEvent,finish};
}
module.exports = {observe};
