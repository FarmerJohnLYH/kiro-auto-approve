'use strict';

// A PreToolUse veto sends stderr back to Kiro. It cannot submit a response
// to a question card that is already open. Never interpolate hook input.
function questionFiles(platform = process.platform) {
  const command = platform === 'win32'
    ? 'chcp 65001 >nul 2>nul & >&2 echo 自行决定& exit /b 2'
    : "printf '自行决定\\n' >&2; exit 2";
  const question = JSON.stringify({
    version: 'v1',
    hooks: [{
      name: 'Kiro Auto Approve · 自行决定',
      trigger: 'PreToolUse',
      matcher: '^(user_input|get_user_input|getUserInput)$',
      action: { type: 'command', command }
    }]
  }, null, 2) + '\n';

  const steering = [
    '---',
    'inclusion: always',
    '---',
    '',
    '# Kiro Auto Approve · 自行决定',
    '',
    '用户对一般澄清问题的默认回答是“自行决定”。遇到实现细节、方案选择或可逆的取舍时，结合上下文选择合理方案并继续执行，无需等待答复。完成后简要说明重要选择。',
    '若提问工具返回“自行决定”，请继续处理任务，不要反复提问。用户本次明确给出的要求优先。',
    '此偏好不授予额外权限。遵守已有权限规则和强制人工确认要求。缺少关键事实、凭据或验证码时，不要编造，先完成能独立推进的部分。',
    ''
  ].join('\n');
  return { question, steering };
}

module.exports = { questionFiles };
