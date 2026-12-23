'use strict';

// node scripts/notices.cjs [--check] after npm ci. Build in memory only.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'THIRD_PARTY_NOTICES.txt');
const normalize = text => text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
const read = file => normalize(fs.readFileSync(path.resolve(root, file), 'utf8'));

async function bundled() {
  const packages = new Map();
  const options = {absWorkingDir: root, alias:{'jsonc-parser':'jsonc-parser/lib/esm/main.js'}, bundle: true, platform: 'node', target: 'node20', write: false, metafile: true};
  for (const entry of ['src/webview-launch.js', 'src/extension.js', 'src/uninstall.js']) {
    const result = await esbuild.build({...options, entryPoints: [entry], external: ['vscode']});
    for (const out of Object.values(result.metafile.outputs)) {
      for (const [file, input] of Object.entries(out.inputs)) {
        if (!input.bytesInOutput) continue;
        // Resolve the innermost package, including scoped names and nested versions.
        const dir = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
        if (!dir) continue;
        if (!packages.has(dir)) packages.set(dir, new Set());
        packages.get(dir).add(file);
      }
    }
  }
  return packages;
}

function artistic() {
  // cliui incorporates npm's ansi-trim. Read only the Artistic license from npm.
  const bin = path.dirname(process.execPath);
  const files = [
    process.env.npm_execpath && path.resolve(path.dirname(process.env.npm_execpath), '../LICENSE'),
    path.resolve(bin, 'node_modules/npm/LICENSE'),
    path.resolve(bin, '../lib/node_modules/npm/LICENSE'),
    path.resolve(bin, '../share/nodejs/npm/LICENSE')
  ];
  for (const file of files) {
    if (!file || !fs.existsSync(file)) continue;
    const section = read(file).split(/^--------$/m).map(normalize).find(s => s.startsWith('The Artistic License 2.0'));
    if (section?.includes('Disclaimer of Warranty')) return section;
  }
  throw Error('Cannot locate Artistic License 2.0 in npm/LICENSE');
}

function license(dir, pkg) {
  const names = fs.readdirSync(path.resolve(root, dir)).filter(name =>
    /^(?:licen[cs]e|notice|copyrightnotice|copying)(?:\..*)?$/i.test(name)).sort();
  if (names.some(name => /^(licen[cs]e|copying)\b/i.test(name))) {
    return names.map(name => read(dir + '/' + name)).join('\n\n');
  }
  // These npm tarballs omit a standalone LICENSE. Keep the package's own
  // copyright lines and use the full standard Apache text supplied by BiDi.
  if (['puppeteer-core', '@puppeteer/browsers'].includes(pkg.name) && pkg.license === 'Apache-2.0') {
    const text = read('node_modules/chromium-bidi/LICENSE');
    if (text.includes('Version 2.0, January 2004') && text.includes('END OF TERMS AND CONDITIONS')) return text;
  }
  if (pkg.name === 'degenerator' && pkg.license === 'MIT') {
    const text = read(dir + '/README.md').match(/\(The MIT License\)[\s\S]+$/)?.[0];
    if (text?.includes('Permission is hereby granted')) return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  }
  throw Error('Missing license for ' + pkg.name + ' ' + pkg.version);
}

async function generate() {
  const packages = await bundled();
  const groups = new Map();
  function add(label, text) {
    if (!text || text.length < 300) throw Error('Incomplete notice for ' + label);
    if (!groups.has(text)) groups.set(text, new Set());
    groups.get(text).add(label);
  }
  for (const [dir, files] of packages) {
    const pkg = JSON.parse(read(dir + '/package.json'));
    const label = pkg.name + ' ' + pkg.version;
    const text = license(dir, pkg);
    const copyrights = new Set();
    for (const file of files) {
      const source = read(file);
      const vendor = file.match(/\/third_party\/([^/]+)\//)?.[1];
      if (vendor && pkg.name === 'puppeteer-core') {
        add(vendor + ' (embedded in ' + label + ')', source.match(/^\/\*\*([\s\S]*?)\*\//)?.[1]?.trim());
        continue;
      }
      if (pkg.name === 'source-map' && file.endsWith('/base64-vlq.js')) {
        const comment = source.match(/(Copyright 2011 The Closure Compiler Authors[\s\S]*?)\*\//)?.[1];
        add('Closure Compiler Base64 VLQ (embedded in ' + label + ')', comment?.replace(/^ \* ?/gm, '').trim());
      }
      if (pkg.name === '@tootallnate/quickjs-emscripten' && file.includes('/emscripten-module.')) {
        // The embedded WASM identifies its upstream version. The wrapper's MIT
        // terms match quickjs-2021-03-27/LICENSE, but the copyright differs.
        const wasm = source.match(/AGFzb[A-Za-z0-9+/=]{300,}/)?.[0];
        if (pkg.version !== '0.23.0' || !wasm ||
            !Buffer.from(wasm, 'base64').includes('QuickJS memory usage -- BigNum 2021-03-27 version')) {
          throw Error('Review embedded QuickJS license for ' + label);
        }
        add('QuickJS 2021-03-27 (MIT, embedded in ' + label + ')\n' +
          'https://bellard.org/quickjs/quickjs-2021-03-27.tar.xz\n' +
          'Copyright (c) 2017-2021 Fabrice Bellard\nCopyright (c) 2017-2021 Charlie Gordon',
          text.match(/Permission is hereby granted[\s\S]+$/)?.[0]);
      }
      if (pkg.name === 'cliui' && source.includes('The Artistic License 2.0')) {
        const header = source.match(/\/\/ The npm application[\s\S]*?\/\/ See: [^\n]+/)?.[0];
        if (!header) throw Error('Missing npm source reference in ' + label);
        add('ansi-trim (embedded in ' + label + ')\n' + header.replace(/^\/\/ /gm, ''), artistic());
        continue;
      }
      for (const match of source.matchAll(/^[\t /*!]*(Copyright(?:\([cC]\))?[\t ]+(?:\([cC]\)[\t ]+)?(?:[0-9]{4}|[A-Z])[^\r\n]{0,155})/gm)) {
        const line = match[1].replace(/\s*\*\/$/, '').trim();
        if (!text.includes(line)) copyrights.add(line);
      }
    }
    add([label + ' (' + pkg.license + ')', ...[...copyrights].sort()].join('\n'), text);
  }
  const sections = [...groups].map(([text, labels]) => [...labels].sort().join('\n') + '\n\n' + text).sort();
  const header = 'Third-party software notices\n\n' +
    'The extension and its desktop launcher include the following components.\n' +
    'Identical license texts are reproduced once for the components listed above them.';
  return [header, ...sections].join('\n\n' + '-'.repeat(72) + '\n\n') + '\n';
}

generate().then(text => {
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(destination, 'utf8').replace(/\r\n/g, '\n') !== text) {
      throw Error('THIRD_PARTY_NOTICES.txt is stale. Run node scripts/notices.cjs');
    }
  } else fs.writeFileSync(destination, text);
}).catch(error => { console.error(error.message); process.exitCode = 1; });
