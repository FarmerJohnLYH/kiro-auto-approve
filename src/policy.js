'use strict';

const YAML = require('yaml');
const { isDeepStrictEqual } = require('node:util');

function check(valid) {
  // Never show parser excerpts. Existing rules may contain private paths or commands.
  if (!valid) throw new Error('permissions.yaml 格式无效或有歧义，已停止修改。请检查 YAML、规则和预设列表。');
}

function readDocument(text, repairable = false) {
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\uFEFF]|\r(?!\n)/.test(text));
  const doc = YAML.parseDocument(text, { strict: true, uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) {
    const pos = doc.errors[0].pos?.[0] ?? 0;
    throw Error('permissions.yaml 语法错误，第 ' + text.slice(0,pos).split('\n').length + ' 行');
  }
  check(!doc.warnings.length && !doc.directives.yaml.explicit &&
    Object.keys(doc.directives.tags).length === 1);
  YAML.visit(doc, (_key, node, path) => {
    check(path.length < 64 && !YAML.isAlias(node) && !node?.anchor && !node?.tag);
    if (YAML.isPair(node)) {
      const key = node.key;
      check(YAML.isScalar(key) && typeof key.value === 'string' && key.value.trim() &&
        !['<<', '__proto__', 'constructor', 'prototype'].includes(key.value));
    }
  });
  const root = doc.contents;
  if (!root || (YAML.isScalar(root) && root.value === null && root.range[0] === root.range[1])) {
    return { root: null, value: {} };
  }
  check(YAML.isMap(root));
  const value = doc.toJS({ maxAliasCount: 0 });
  const isText = x => typeof x === 'string' && x.trim().length > 0;
  const isList = xs => Array.isArray(xs) && xs.every(isText);
  if (root.has('policies')) check(isList(value.policies));
  if (root.has('rules')) {
    check(Array.isArray(value.rules));
    for (const [index, rule] of value.rules.entries()) {
      if (rule && typeof rule === 'object' && Object.keys(rule).some(k=>!['capability','effect','match','exclude'].includes(k)))
        throw Error('permissions.yaml 第 '+(index+1)+' 条规则含未知字段，仅支持 capability、effect、match、exclude');
      check(rule && isText(rule.capability) && ['deny', 'ask', 'allow', 'evaluate'].includes(rule.effect));
      for (const field of ['match', 'exclude']) {
        if (Object.hasOwn(rule, field)) check(isList(rule[field]) || (repairable && isText(rule[field])));
      }
    }
  }
  return { root, value };
}

// Insert at an AST boundary, preserving comments, scalar spelling, unknown keys,
// indentation, and the original newline convention. Never reserialize a user file.
function insert(text, root) {
  const eol = text.match(/\r?\n/)?.[0] || '\n';
  const seq = root?.get('rules', true);
  const inlineRule = '{ capability: all, effect: allow }';
  const at = (offset, addition) => text.slice(0, offset) + addition + text.slice(offset);
  if (seq?.flow) {
    const last = seq.items.at(-1);
    return last ? at(last.range[1], ', ' + inlineRule) : at(seq.range[0] + 1, inlineRule);
  }
  if (!seq && root?.flow) {
    return at(root.range[0] + 1, 'rules: [' + inlineRule + ']' + (root.items.length ? ', ' : ''));
  }
  const block = seq || root;
  const start = block?.range[0] ?? 0;
  const end = block?.range[1] ?? text.search(/^\.\.\.(?=\s|$)/m);
  const offset = end < 0 ? text.length : end;
  const indent = ' '.repeat(start - text.slice(0, start).lastIndexOf('\n') - 1);
  const ruleIndent = seq ? indent : indent + '  ';
  const rule = ruleIndent + '- capability: all' + eol + ruleIndent + '  effect: allow';
  const before = offset && text[offset - 1] !== '\n' ? eol : '';
  const after = !text || offset < text.length || text.endsWith('\n') ? eol : '';
  return at(offset, before + (seq ? '' : indent + 'rules:' + eol) + rule + after);
}

function planPolicy(before) {
  check(before === null || typeof before === 'string');
  const bom = before?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = (before ?? '').slice(bom.length);
  const { root, value } = readDocument(text);
  const rules = value.rules ?? [];
  const asks = rules.filter(r => r.effect === 'ask').length;
  const denies = rules.filter(r => r.effect === 'deny').length;
  // Kiro CLI 3.14 rejects a policies-only document. Preserve presets but
  // require an explicit unconditional rule, including for older installations.
  const already = rules.some(r =>
    r.capability === 'all' && r.effect === 'allow' && !('match' in r) && !('exclude' in r));
  if (already) return { after: before, note: '已有全量允许策略，保留原文。', asks, denies, already };

  const next = insert(text, root);
  const expected = { ...value, rules: [...rules, { capability: 'all', effect: 'allow' }] };
  check(isDeepStrictEqual(readDocument(next).value, expected));
  const note = '添加允许全部工具的规则（all / allow）。';
  return { after: bom + next, note, asks, denies, already };
}

module.exports = { planPolicy, readDocument };
