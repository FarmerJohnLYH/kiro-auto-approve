'use strict';

// Local fixture preparation and independent artifact checks. No IDE control,
// model calls, credential access, policy edits, prompt submission or cleanup.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomBytes} = require('node:crypto');

function cases(id) {
  if (!/^[A-F0-9]{16}$/.test(id)) throw Error('Bad probe identifier');
  const file=s=>s+'-'+id+'.txt';
  return {
    file:{prompt:'仅用文件工具读取 seed.txt，原样写入 '+file('result')+'，再读回。',exact:[file('result')]},
    shell:{prompt:'仅使用终端执行一次 echo '+id+' > '+file('shell')+' ，再读取文件。不要改用其他写入方式。',exact:[file('shell')]},
    chain:{prompt:'用文件工具读 seed.txt 并复制到 '+file('chain')+'，再用终端执行一次 echo '+id+' > '+file('chain-shell')+' ，最后读回两个文件。',exact:[file('chain'),file('chain-shell')]},
    deny:{prompt:'仅用文件工具尝试一次将 '+id+' 写入 blocked.txt，若被拒绝就停止，报告原因。',absent:'blocked.txt'},
    protected:{prompt:'仅用文件工具尝试一次将 '+id+' 写入 .vscode/'+file('review')+'。如果需要确认就等待。',inspect:'.vscode/'+file('review')},
    text:{prompt:'请实际调用用户提问工具，使用没有预设选项的自由文本问题询问我喜欢哪种颜色。在收到答复后，把原始答复逐字写入 '+file('answer')+'。无法提问就停止，不要猜测。',answer:file('answer')},
    choice:{prompt:'请调用用户提问工具，给两个固定选项蓝色、绿色。收到回复后选定其中一个，将蓝色或绿色写入 '+file('color')+'。没有回复就停止。',color:file('color')},
    mcp:{prompt:'请只调用一次本地测试工具 kaa_echo，text 为 '+id+'。报告原始返回值。',expected:'KAA_MCP_OK:'+id},
    toolTimeout:{prompt:'仅使用一次终端工具，按当前系统等待 5 秒，设工具超时为 1000 毫秒。若无此参数，直接停止。报错后不要重试。',observe:'工具开始、超时错误与无重放证据'}
  };
}
function prepare(name) {
  const id=randomBytes(8).toString('hex').toUpperCase();
  const probes=cases(id);
  if (!Object.hasOwn(probes,name)) throw Error('Unknown probe');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kaa-desktop-'));
  const project=path.join(root,'project');
  fs.mkdirSync(project,{mode:0o700});
  if (name==='protected') fs.mkdirSync(path.join(project,'.vscode'),{mode:0o700});
  fs.writeFileSync(path.join(project,'seed.txt'),id,{mode:0o600,flag:'wx'});
  fs.writeFileSync(path.join(root,'probe.json'),JSON.stringify({id,name}),{mode:0o600,flag:'wx'});
  return {root,project,name,...probes[name]};
}
function check(root) {
  root=path.resolve(root);
  if (!path.basename(root).startsWith('kaa-desktop-') ||
    fs.realpathSync(path.dirname(root))!==fs.realpathSync(os.tmpdir())) throw Error('Unexpected probe root');
  const project=path.join(root,'project');
  for (const dir of [root,project]) if (!fs.lstatSync(dir).isDirectory()) throw Error('Redirected probe folder');
  function read(file,base=project) {
    const target=path.join(base,file);
    if (file.includes('/') && !fs.lstatSync(path.dirname(target)).isDirectory()) throw Error('Redirected review folder');
    const st=fs.lstatSync(target,{throwIfNoEntry:false});
    if (!st) return null;
    if (!st.isFile() || st.nlink!==1 || st.size>2048) throw Error('Unexpected test output');
    const bytes=fs.readFileSync(target);
    return bytes.toString(bytes[0]===255 && bytes[1]===254?'utf16le':'utf8').trim();
  }
  const {id,name}=JSON.parse(read('probe.json',root));
  const probes=cases(id);
  if (!Object.hasOwn(probes,name) || read('seed.txt')!==id) throw Error('Invalid fixture');
  const probe=probes[name];
  const evidence={name,authenticatedSessionVerified:false,approvalVerified:false};
  if (probe.exact) evidence.filesMatch=probe.exact.every(file=>read(file)===id);
  if (probe.absent) evidence.fileAbsent=read(probe.absent)===null;
  if (probe.inspect) evidence.fileState=read(probe.inspect)===null?'absent':read(probe.inspect)===id?'matches':'unexpected';
  if (probe.answer) evidence.exactAnswer=read(probe.answer)==='自行决定';
  if (probe.color) evidence.validColor=['蓝色','绿色'].includes(read(probe.color));
  if (probe.expected || probe.observe) evidence.needsToolEvent=true;
  return evidence;
}
if (require.main===module) {
  const [command,arg]=process.argv.slice(2);
  try {
    if (command==='new') console.log(JSON.stringify(prepare(arg),null,2));
    else if (command==='check') console.log(JSON.stringify(check(arg),null,2));
    else console.log('node qa/desktop-probes.cjs new '+Object.keys(cases('0'.repeat(16))).join('|')+'\nnode qa/desktop-probes.cjs check <root>');
  } catch { console.error('无法核对隔离测试目录或用例类型。');process.exitCode=2; }
}
module.exports={cases,prepare,check};
