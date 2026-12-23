'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runProcess } = require('../scripts/live-process.cjs');

const run = (source, options) => runProcess(process.execPath, ['-e', source], {
  wallMs: 8000, env: {}, ...options
});
const progress = JSON.stringify({ data: { update: { sessionUpdate: 'tool_call_update', status: 'in_progress' } } });
const emitProgress = `console.log('${progress}');`;

test('process forwards UTF-8 JSON objects, skips noise and stderr, keeps no transcript', async () => {
  const seen = [];
  const result = await run(`
    process.stderr.write('{"private":"discard"}\\n');
    process.stdout.write('diagnostics\\r\\n{malformed}\\nnull\\n42\\n[]\\n');
    const part = Buffer.from('{"v":"中"}\\r\\n');
    process.stdout.write(part.subarray(0, 7));
    setTimeout(() => {
      process.stdout.write(part.subarray(7));
      process.stdout.write(JSON.stringify({v: process.env.TEST_VALUE}));
      process.exitCode = 7;
    }, 20);
  `, { cwd: __dirname, env: { TEST_VALUE: 'last' }, onEvent: e => seen.push(e.v) });
  assert.deepEqual(seen, ['中', 'last']);
  assert.ok(result.elapsedMs > 0);
  assert.deepEqual(result, { code: 7, signal: null, timeout: null, elapsedMs: result.elapsedMs });
});

test('process tool timer starts at first matching progress and repeated events cannot extend it', async () => {
  const seen = [];
  const result = await run(`
    console.log('{"data":{"update":{"sessionUpdate":"tool_call","status":"in_progress"}}}');
    console.log('{"data":{"update":{"sessionUpdate":"tool_call_update","status":"completed"}}}');
    setTimeout(() => {
      ${emitProgress}
      setInterval(() => { ${emitProgress} }, 20);
    }, 260);
  `, { toolMs: 120, onEvent: e => seen.push(e.data.update.status) });
  assert.deepEqual(seen.slice(0, 3), ['in_progress', 'completed', 'in_progress']);
  assert.equal(result.timeout, 'tool');
  assert.ok(result.elapsedMs >= 350);
});

test('process wall timeout terminates an idle child even without progress events', async () => {
  const result = await run('setInterval(() => {}, 1000)', { wallMs: 200, toolMs: 20 });
  assert.equal(result.timeout, 'wall');
  assert.ok(result.elapsedMs >= 180);
});

test('process tool cutoff is optional and a natural exit cancels pending timers', async () => {
  for (const toolMs of [0, 5000]) {
    const result = await run(emitProgress, { toolMs });
    assert.equal(result.timeout, null);
    assert.equal(result.code, 0);
  }
});

test('process rejects launch and callback errors without echoing private details', async () => {
  await assert.rejects(runProcess('missing-private-test-executable-xyz', [], { wallMs: 2000 }),
    error => !error.message.includes('private') && /child process/i.test(error.message));
  await assert.rejects(run(emitProgress + 'setInterval(() => {}, 1000)', {
    onEvent() { throw new Error('private value'); }
  }), { message: 'Child event handler failed' });
  await assert.rejects(run('', { toolMs: -1 }), RangeError);
});

test('process timeout cleans up an owned descendant as well as its parent', async () => {
  let descendant;
  const result = await run(`
    const { spawn } = require('node:child_process');
    process.on('SIGTERM', () => {});
    const child = spawn(process.execPath, ['-e',
      'console.log(JSON.stringify({pid: process.pid})); ' + ${JSON.stringify(emitProgress)} +
      'setInterval(() => {}, 1000);'
    ], { stdio: ['ignore', 'inherit', 'ignore'] });
    child.on('exit', () => process.exit(0));
  `, {
    toolMs: 150,
    onEvent(event) { if (event.pid) descendant = event.pid; }
  });
  assert.equal(result.timeout, 'tool');
  assert.ok(Number.isInteger(descendant) && descendant > 1);
  assert.throws(() => process.kill(descendant, 0), { code: 'ESRCH' });
});
