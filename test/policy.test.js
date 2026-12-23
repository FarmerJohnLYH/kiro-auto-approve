'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const YAML = require('yaml');
const { planPolicy } = require('../src/policy');

const allow = { capability: 'all', effect: 'allow' };

function apply(before) {
  const result = planPolicy(before);
  assert.equal(result.already, false);
  assert.match(result.note, /[\u4e00-\u9fff]/);
  const replay = planPolicy(result.after);
  assert.equal(replay.already, true);
  assert.equal(replay.after, result.after);
  assert.equal(replay.asks, result.asks);
  assert.equal(replay.denies, result.denies);
  return result;
}

test('Missing, blank, comment-only and empty YAML documents get one preset', () => {
  for (const before of [null, '', '\n', '\r\n', '  ', '# allow-all', '---\n# hi\n...\n', '{}']) {
    assert.deepEqual(YAML.parse(apply(before).after), { policies: ['allow-all'] });
  }
  assert.equal(apply(null).after, 'policies: [allow-all]\n');
  assert.equal(apply('\uFEFF# 说明\r\n').after, '\uFEFF# 说明\r\npolicies: [allow-all]\r\n');
});

test('Rules-only YAML preserves BOM, CRLF, indentation, comments, unknown fields, and ask/deny', () => {
  const before = '\uFEFF# 私人策略\r\nrules:\r\n' +
    '    - capability: shell\r\n      effect: ask # confirm\r\n' +
    '    - {capability: fs_write, effect: deny, match: ["**/*.key"]}\r\n' +
    '    - {capability: mcp, effect: deny}\r\n' +
    '# 保留以下字段\r\nother: {count: 0x123, memo: "yes"}';
  const result = apply(before);
  assert.equal(result.asks, 1);
  assert.equal(result.denies, 2);
  assert.equal(result.after, before.replace('# 保留', '    - capability: all\r\n      effect: allow\r\n# 保留'));
});

test('Both sections keep existing rule order and append to the presets', () => {
  const before = 'policies:\n- edit-workspace\n- "approve-for-me" # preserve\nrules: [{capability: web_fetch, effect: ask}]';
  const result = apply(before);
  assert.equal(result.after, before.replace('\nrules:', '\n- allow-all\nrules:'));
  assert.equal(result.asks, 1);
});

test('Flow collections, trailing commas, and multiline comments survive', () => {
  for (const before of ['policies: []', 'policies: [read-all,]', '{policies: ["read-all"], other: xyz}',
    'policies: [read-all, # note\n  dev-shell, # tail\n]\n', 'rules: []',
    'rules: [{capability: fs_read, effect: ask}, ]\n', 'rules: [{capability: mcp, effect: evaluate}]']) {
    const expected = YAML.parse(before);
    if (expected.policies) expected.policies.push('allow-all');
    else expected.rules.push(allow);
    const { after } = apply(before);
    assert.deepEqual(YAML.parse(after), expected);
    assert.equal(after.endsWith('\n'), before.endsWith('\n'));
    if (before.includes('# note')) assert.match(after, /# note[\s\S]*# tail/);
  }
});

test('Existing broad grants return the original bytes and counts', () => {
  for (const before of ['policies: [allow-all]\n', 'rules:\n  - effect: allow\n    capability: all\n',
    'policies: [read-all]\nrules: [{capability: all, effect: allow}]']) {
    const input = before + '\nextra: "注释" # ok\n';
    const result = planPolicy(input);
    assert.equal(result.already, true);
    assert.equal(result.after, input);
    assert.equal(result.asks + result.denies, 0);
  }
});

test('Scoped allows, deny or ask on all, and comments do not masquerade as a broad grant', () => {
  for (const rule of ['effect: allow, match: ["src/**"]', 'effect: allow, exclude: ["test"]',
    'effect: deny', 'effect: ask']) {
    const input = '# policies: [allow-all]\nrules:\n- {capability: all, ' + rule + '}';
    const { after } = apply(input);
    assert.deepEqual(YAML.parse(after).rules, [...YAML.parse(input).rules, allow]);
  }
});

test('Unknown non-rule fields and document boundaries are retained', () => {
  for (const before of ['---\nworkspaceTrusted: false\n...\n', 'note: |\n  policies: [allow-all]\n',
    '  meta: 0123\n  tags: [alpha, beta]\n', '{metadata: {mode: default}}']) {
    const expected = { ...YAML.parse(before), policies: ['allow-all'] };
    assert.deepEqual(YAML.parse(apply(before).after), expected);
  }
});

test('Malformed or ambiguous YAML and nonstandard nodes fail closed without leaking parser context', () => {
  for (const invalid of [undefined, {}, 0, 'null', '[]', '>', 'rules: [', 'rules: []\nrules: []',
    'policies: [allow-all]\npolicies: []', 'rules: [{effect: deny, effect: allow, capability: all}]',
    'rules: []\n---\npolicies: []', '%YAML 1.1\n---\nrules: []', 'rules: !!seq []',
    'x: &tag [allow-all]\npolicies: *tag', 'x: &unused foo', 'x: *unknown', 'rules: !mytag []',
    '<<: {policies: [allow-all]}', '__proto__: {}', 'nested: {constructor: {}}', '? [a,b]\n: y',
    'rules: []\x00', 'policies: [PRIVATE_SECRET']) {
    assert.throws(() => planPolicy(invalid), err => /permissions.yaml/.test(err.message) && !err.message.includes('PRIVATE_SECRET'));
  }
});

test('Unsupported policy and rule shapes are rejected even when an allow-all preset is present', () => {
  for (const invalid of ['policies: {}', 'policies: allow-all', 'policies: [true]', 'policies: [""]',
    'rules: null', 'rules: {}', 'rules: [null]', 'rules: [allow]', 'rules: [{effect: allow}]',
    'rules: [{capability: all, effect: skip}]', 'rules: [{capability: 7, effect: ask}]',
    'rules: [{capability: mcp, effect: allow, exclude: 123}]',
    'policies: [allow-all]\nrules: [{capability: shell, effect: deny, match: "cmd"}]']) {
    assert.throws(() => planPolicy(invalid), /permissions.yaml/);
  }
});
