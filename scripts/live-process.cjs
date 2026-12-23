'use strict';

const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const path = require('node:path');

const windows = process.platform === 'win32';
const lineLimit = 8 * 1024 * 1024;

// A detached POSIX child leads its own process group. Never target the
// caller's process group, the executable name, or a PID from an event.
function terminateTree(child, done) {
  const pid = child.pid;
  const alive = () => child.exitCode === null && child.signalCode === null;
  if (!Number.isInteger(pid) || pid <= 1) return done();
  if (windows) {
    if (!alive()) return done();
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore', timeout: 3000
    });
    // An unavailable taskkill still emits close after error.
    killer.on('error', () => {});
    killer.once('close', () => {
      if (alive()) child.kill();
      done();
    });
    return;
  }

  function signalGroup(signal) {
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH' && alive()) child.kill(signal);
    }
  }
  signalGroup('SIGTERM');
  // A grandchild can keep running even after the group leader has exited.
  const grace = setTimeout(() => {
    child.removeListener('close', checkGroup);
    signalGroup('SIGKILL');
    done();
  }, 400);
  function checkGroup() {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') {
        clearTimeout(grace);
        done();
      }
    }
  }
  child.once('close', checkGroup);
}

async function runProcess(exe, args, { cwd, env, wallMs = 150000, toolMs = 0, onEvent } = {}) {
  for (const ms of [wallMs, toolMs]) {
    if (!Number.isInteger(ms) || ms < 0 || ms > 0x7fffffff) throw new RangeError('Invalid process timeout');
  }
  const start = performance.now();
  let child;
  try {
    child = spawn(exe, args, {
      cwd, env, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    throw new Error('Could not start child process');
  }

  return new Promise((resolve, reject) => {
    let pending = '';
    let timeout = null, failure = null, closed = false, cleaning = false, toolTimer;
    const wallTimer = setTimeout(() => stop('wall'), wallMs);
    function cancelTimers() {
      clearTimeout(wallTimer);
      clearTimeout(toolTimer);
    }
    function finish() {
      if (!closed || cleaning) return;
      cancelTimers();
      if (failure) return reject(failure);
      resolve({
        code: child.exitCode, signal: child.signalCode, timeout,
        elapsedMs: Math.round(performance.now() - start)
      });
    }
    function stop(reason, error = null) {
      if (cleaning || closed || timeout || failure) return;
      timeout = reason;
      failure = error;
      cleaning = true;
      cancelTimers();
      pending = '';
      child.stdout.destroy();
      terminateTree(child, () => {
        cleaning = false;
        finish();
      });
    }
    function consume(line) {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (!event || typeof event !== 'object' || Array.isArray(event)) return;
      const update = event.data?.update;
      if (toolMs && !toolTimer && update?.sessionUpdate === 'tool_call_update' &&
          update.status === 'in_progress') {
        toolTimer = setTimeout(() => stop('tool'), toolMs);
      }
      try { onEvent?.(event); } catch {
        stop(null, new Error('Child event handler failed'));
      }
    }

    // Hold at most one unfinished JSON line, never a transcript or stderr.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      let offset = 0;
      while (!timeout && !failure && offset < chunk.length) {
        const newline = chunk.indexOf('\n', offset);
        const end = newline < 0 ? chunk.length : newline;
        if (pending.length + end - offset > lineLimit) {
          return stop(null, new Error('Child event exceeds line limit'));
        }
        pending += chunk.slice(offset, end);
        if (newline < 0) break;
        consume(pending);
        pending = '';
        offset = newline + 1;
      }
    });
    child.stdout.once('end', () => {
      if (pending && !timeout && !failure) consume(pending);
      pending = '';
    });
    child.stdout.on('error', () => stop(null, new Error('Child output stream failed')));
    child.on('error', () => stop(null, new Error('Child process failed')));
    child.once('close', () => {
      closed = true;
      finish();
    });
  });
}

module.exports = { runProcess };
