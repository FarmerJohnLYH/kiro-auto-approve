'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { questionFiles } = require('../src/questions');

for (const platform of ['win32', 'linux', 'darwin']) {
  test(`${platform}: only exact question tool names match the PreToolUse hook`, () => {
    const files = questionFiles(platform);
    assert.deepEqual(questionFiles(platform), files);
    const config = JSON.parse(files.question);
    assert.equal(config.version, 'v1');
    assert.equal(config.hooks.length, 1);
    const [hook] = config.hooks;
    assert.equal(hook.trigger, 'PreToolUse');
    assert.equal(hook.action.type, 'command');
    assert.equal(hook.matcher, '^(user_input|get_user_input|getUserInput)$');
    const matcher = new RegExp(hook.matcher);
    for (const id of ['user_input', 'get_user_input', 'getUserInput']) assert.ok(matcher.test(id));
    for (const id of [
      '', ' getUserInput', 'get_user_input_extra', 'GetUserInput', 'getUserInputAsync',
      'mcp_example_get_user_input', '@example/getUserInput', 'execute_bash', 'mcp_server_user_input',
      'user_approval', 'tool_approval', 'analyze_requirements', 'safety_override', 'hook_approval',
      'execute_pwsh', 'read_file', 'PermissionRequest', 'UserPromptSubmit', 'Stop'
    ]) assert.equal(matcher.test(id), false, id);
    assert.equal(hook.action.command, platform === 'win32'
      ? 'chcp 65001 >nul 2>nul & >&2 echo 自行决定& exit /b 2'
      : "printf '自行决定\\n' >&2; exit 2");
  });
}

test('Steering applies to future requests and does not grant new permissions', () => {
  const { steering } = questionFiles();
  assert.match(steering, /^---\ninclusion: always\n---\n/);
  assert.match(steering, /自行决定/);
  assert.match(steering, /不授予额外权限/);
  assert.equal(steering, questionFiles('win32').steering);
  assert.equal(steering, questionFiles('darwin').steering);
});

test(`${process.platform}: actual shell returns only 自行决定 on stderr, exit 2, ignoring event data`, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'kaa-events-'));
  t.after(()=>fs.rmSync(dir,{force:true, recursive:true}));
  assert.deepEqual(questionFiles(), questionFiles(process.platform));
  const { command } = JSON.parse(questionFiles().question).hooks[0].action;
  for (const input of ['', JSON.stringify({
    tool_name: 'user_input',
    tool_input: { question: '$(echo surprise) & echo surprise | "hello" %USER_PROMPT%' }
  })]) {
    // A constant command can exit before spawnSync writes to a pipe.
    // Supply the exact same event on a pre-populated file descriptor.
    const file = path.join(dir, 'event.json');
    fs.writeFileSync(file, input);
    const fd = fs.openSync(file, 'r');
    let result;
    try {
      result = spawnSync(command, {
        shell: true, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 5000,
        env: { ...process.env, USER_PROMPT: 'unexpected data', TOOL_INPUT: input }
      });
    } finally { fs.closeSync(fd); }
    assert.ifError(result.error);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^自行决定\r?\n$/);
  }
});
