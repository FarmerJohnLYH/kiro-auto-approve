'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

function resolveRoot(home, custom, paths = path) {
  const candidate = custom?.trim();
  const fallback = paths.join(home, '.kiro');
  if (!candidate || !paths.isAbsolute(candidate)) return fallback;
  const abs = paths.normalize(paths.resolve(candidate));
  const relative = paths.relative(abs, home);
  if (abs === paths.parse(abs).root || (!paths.isAbsolute(relative) &&
      relative !== '..' && !relative.startsWith('..' + paths.sep))) return fallback;
  return abs;
}

const files = {
  policy: ['settings', 'permissions.yaml'],
  legacy: ['settings', 'permissions.json'],
  hook: ['hooks', 'kiro-auto-approve.json'],
  question: ['hooks', 'kiro-auto-approve-questions.json'],
  steering: ['steering', 'kiro-auto-approve-questions.md'],
  modelProfiles: ['kiro-auto-approve','model-profiles-'+createHash('sha256')
    .update(path.resolve(__dirname,'../..')).digest('hex').slice(0,16)+'.json'],
  selection: ['kiro-auto-approve','uninstall-selection.json'],
  paused: ['kiro-auto-approve','paused-v1.json'],
  journal: ['kiro-auto-approve', 'restore-v1.json']
};

function stat(file) {
  try { return fs.lstatSync(file); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

function store(root, dirty = () => false, directory = path.join(root,'settings')) {
  const backup = path.join(directory,'permissions.'+randomUUID()+'.bak');
  function name(key) {
    if (key === 'backup') return backup;
    if (key === 'policy' || key === 'legacy') return path.join(directory,files[key][1]);
    if (!Object.hasOwn(files, key)) throw Error('未知文件类型');
    return path.join(root, ...files[key]);
  }
  function check(key) {
    const file = name(key);
    for (const d of [root, path.dirname(file)]) {
      const s = stat(d);
      if (s && (!s.isDirectory() || s.isSymbolicLink())) throw Error('目录异常或是符号链接，未修改 ' + d);
    }
    const meta = stat(file);
    if (meta && (!meta.isFile() || meta.nlink !== 1 || meta.size > (key === 'journal' ? 8 : 1) * 1024 * 1024)) {
      throw Error('文件过大、有链接或类型异常，未修改 ' + file);
    }
    return meta;
  }
  function read(key) {
    const file = name(key);
    if (!check(key)) return null;
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes)) throw Error('仅支持 UTF-8 文件 ' + file);
    return text;
  }
  function expect(key, before) {
    if (dirty(name(key))) throw Error('有未保存的修改，请先保存或撤销 ' + name(key));
    if (before !== read(key)) throw Error('检测到外部修改，已保留 ' + name(key));
  }
  function write(key, before, after) {
    expect(key, before);
    const file = name(key);
    if (after === before) return;
    if (after !== null && Buffer.byteLength(after) > (key === "journal" ? 8 : 1) * 1024 * 1024) throw Error("文件过大，未写入 " + file);
    if (after === null) {
      fs.unlinkSync(file);
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        const mode = (check(key)?.mode ?? 0o600) & 0o777;
        fs.writeFileSync(tmp, after, { mode, flag: 'wx', flush: true });
        expect(key, before);
        // link creates a new name exclusively, even with another editor running.
        if (before === null) fs.linkSync(tmp, file);
        else fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    expect(key, after);
  }
  return { name, read, expect, write };
}

// Windows may briefly hold a sharing lock just after a document save. Each
// retry checks the expected bytes and the editor's dirty state all over again.
async function writeWithRetry(db, key, before, after) {
  const delays = [35, 75, 150, 300, 600, 1000];
  for (let attempt = 0; ; attempt++) {
    try { return db.write(key, before, after); }
    catch (error) {
      if (!['EPERM','EBUSY','EACCES'].includes(error.code) || attempt >= delays.length) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

// Only fall back when the editor has left the original bytes and buffer intact.
async function savePolicy(db, before, after, edit) {
  if (Buffer.byteLength(after) > 1024 * 1024) throw Error('修改后权限文件过大，未写入。');
  db.expect('policy', before);
  let reason = '首次创建';
  if (before !== null && edit) {
    try { await edit(db.name('policy'), before, after); }
    catch { /* Check disk and dirty documents before a second attempt. */ }
    if (db.read('policy') === after) {
      db.expect('policy', after);
      return '编辑器保存并回读通过';
    }
    db.expect('policy', before);
    reason = '编辑器未保存，已自动回退';
  }
  await writeWithRetry(db, 'policy', before, after);
  return reason + '，直接写入并回读通过';
}

module.exports = { resolveRoot, store, savePolicy, writeWithRetry };
