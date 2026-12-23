'use strict';

// Local MCP stdio fixture. The tool treats its argument as opaque text.
const { createInterface } = require('node:readline');
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const tool = {
  name: 'kaa_echo',
  description: 'Return the supplied text prefixed with KAA_MCP_OK: for an integration test.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false
  }
};

function send(id, payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
}

function handleLine(line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return send(null, { error: { code: -32700, message: 'Parse error' } });
  }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return send(null, { error: { code: -32600, message: 'Invalid request' } });
  }
  const { id, method, params } = request;
  if (id === undefined) return; // Notifications, including notifications/initialized.
  if (method === 'initialize') {
    return send(id, { result: {
      protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'kaa-echo-fixture', version: '1.0.0' }
    } });
  }
  if (method === 'ping') return send(id, { result: {} });
  if (method === 'tools/list') return send(id, { result: { tools: [tool] } });
  if (method === 'tools/call') {
    const args = params?.arguments;
    if (params?.name !== tool.name || typeof args?.text !== 'string' || Object.keys(args).length !== 1) {
      return send(id, { error: { code: -32602, message: 'Expected kaa_echo with one text string' } });
    }
    const content = [{ type: 'text', text: 'KAA_MCP_OK:' + args.text }];
    return send(id, { result: { content } });
  }
  send(id, { error: { code: -32601, message: 'Method not found' } });
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', handleLine);
