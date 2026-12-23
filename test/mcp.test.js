'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const fixture = path.join(__dirname, 'fixtures', 'echo-mcp.cjs');
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const initialize = version => rpc(0, 'initialize', {
  protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1.0' }
});
const ready = rpc(undefined, 'notifications/initialized');
const call = (id, args) => rpc(id, 'tools/call', { name: 'kaa_echo', arguments: args });

function exchange(...messages) {
  const input = messages.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\r\n') + '\r\n';
  const result = spawnSync(process.execPath, [fixture], {
    input, encoding: 'utf8', timeout: 5000, windowsHide: true
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.endsWith('\n'));
  return result.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
}

test('MCP stdio initializes, ignores notifications, advertises one tool and echoes opaque input', () => {
  const text = '中文 / "quoted"\n$(echo literal) & %USERNAME% \\path';
  const replies = exchange(initialize('2025-06-18'), ready, rpc(1, 'ping'), rpc('list', 'tools/list'),
    call('echo', { text }), call(3, { text: '' }));
  assert.deepEqual(replies.map(m => m.id), [0, 1, 'list', 'echo', 3]);
  assert.ok(replies.every(m => m.jsonrpc === '2.0' && !m.error));
  assert.equal(replies[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(replies[0].result.capabilities, { tools: {} });
  assert.equal(replies[0].result.serverInfo.name, 'kaa-echo-fixture');
  assert.deepEqual(replies[1].result, {});
  const { tools } = replies[2].result;
  assert.deepEqual(tools.map(t => t.name), ['kaa_echo']);
  assert.deepEqual(tools[0].inputSchema, {
    type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false
  });
  assert.deepEqual(replies[3].result.content, [{ type: 'text', text: 'KAA_MCP_OK:' + text }]);
  assert.deepEqual(replies[4].result.content, [{ type: 'text', text: 'KAA_MCP_OK:' }]);
});

test('MCP stdio rejects malformed requests and unknown tools but keeps serving', () => {
  const replies = exchange(initialize('unknown'), ready, '{', null, rpc(1, 'other'),
    rpc(2, 'tools/call', { name: 'other', arguments: { text: 'x' } }),
    call(3, {}), call(4, { text: 42 }), call(5, { text: 'x', extra: true }), call(6, { text: 'ok' }));
  assert.equal(replies[0].result.protocolVersion, '2025-11-25');
  assert.deepEqual(replies.slice(1, -1).map(m => [m.id, m.error.code]), [
    [null, -32700], [null, -32600], [1, -32601], [2, -32602], [3, -32602], [4, -32602], [5, -32602]
  ]);
  assert.deepEqual(replies.at(-1).result.content, [{ type: 'text', text: 'KAA_MCP_OK:ok' }]);
});
