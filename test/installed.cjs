'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const pkg = require('../package.json');

exports.run = async () => {
  console.log('Starting test/installed.cjs');
  const id = pkg.publisher + '.' + pkg.name;
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, 'Installed VSIX was not found');
  const registry = fs.realpathSync(process.env.KAA_REGISTRY);
  const installation = fs.realpathSync(extension.extensionPath);
  assert.equal(path.relative(registry, path.dirname(installation)), '', 'Not running installed copy');
  assert.equal(extension.packageJSON.version, pkg.version);
  const kiroId = process.env.KAA_HOST === 'vscode' ? 'kiro.kiro-for-vscode' : 'kiro.kiroAgent';
  const kiro = vscode.extensions.getExtension(kiroId);
  assert.ok(kiro, 'Missing Kiro extension ' + kiroId);
  await extension.activate();
  assert.ok(extension.isActive);
  const available = await vscode.commands.getCommands(true);
  const expected = pkg.contributes.commands.map(c => c.command);
  for (const command of expected) assert.ok(available.includes(command), 'Missing command ' + command);
  const policy = path.join(process.env.KAA_TEST_HOME, '.kiro','settings','permissions.yaml');
  if (fs.existsSync(policy)) {
    const value = require('yaml').parse(fs.readFileSync(policy,'utf8'));
    assert.ok(!value?.policies?.includes('allow-all'), 'Activation enabled an approval preset without consent');
    assert.ok(!value?.rules?.some(r => r.capability === 'all' && r.effect === 'allow'), 'Unexpected grant on activation');
  }
  fs.writeFileSync(process.env.KAA_RESULT,JSON.stringify({
    ok:true, app:vscode.env.appName, kiro:kiro.id, kiroVersion:kiro.packageJSON.version,
    commands:expected, activationEnabledAllowAll:false
  }));
};
